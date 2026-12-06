// The one place that decides on and makes Bluesky auto-posts, for both the
// ListenBrainz-compatible endpoint and Jetstream detection (/api/auto-post).
// The play is already in the user's PDS when this runs; a failure here only
// means "not posted" and never loses the record.
import { Agent, RichText } from '@atproto/api';
import { getSession, markAutoPosted, type UserSession } from '$lib/server/db';
import { resolveArtworkUrl } from '$lib/server/artwork';
import { processImage } from '$lib/server/image';
import { fetchArtworkImage } from '$lib/server/artworkImage';
import { createShare } from '$lib/server/plays';
import { decideAutoPost, type AutoPostDecision, type PlaySourceKind } from '$shared/autoPostRules';
import type { StrongRef, TealPlayRecord } from '$shared/teal';

const SITE_ORIGIN = 'https://nowplayingat.suibari.com';
const SITE_LABEL = 'なうぷれあっと';

export interface AutoPostRequest {
  agent: Agent;
  did: string;
  play: StrongRef & { value: TealPlayRecord };
  kind: PlaySourceKind;
  receivedAt: Date;
  /** Pre-fetched settings, to save a DB round trip when the caller has them. */
  settings?: UserSession | null;
  random?: number;
}

export interface AutoPostResult {
  decision: AutoPostDecision;
  postUri?: string;
  share?: StrongRef;
  warnings: string[];
}

function playedAtMs(value: TealPlayRecord, receivedAt: Date): number {
  const t = value.playedTime ? Date.parse(value.playedTime) : NaN;
  return Number.isFinite(t) ? t : receivedAt.getTime();
}

export async function maybeAutoPost(req: AutoPostRequest): Promise<AutoPostResult> {
  const { agent, did, play, kind, receivedAt } = req;
  const warnings: string[] = [];
  const settings = req.settings !== undefined ? req.settings : await getSession(did);
  const now = Date.now();

  const decision = decideAutoPost({
    kind,
    enabled: settings?.enabled ?? false,
    probability: settings?.post_probability ?? 0,
    lastPostedAt: settings?.last_scrobble_ts ? Date.parse(settings.last_scrobble_ts) : null,
    playedAt: playedAtMs(play.value, receivedAt),
    now,
    random: req.random ?? Math.random(),
  });
  if (!decision.post) return { decision, warnings };

  const title = play.value.trackName;
  const artist = play.value.artists?.[0]?.artistName ?? 'Unknown';
  const album = play.value.releaseName;

  // Artwork only (no Odesli lookup) to stay clear of its rate limit.
  const { artworkUrl, isYouTube } = await resolveArtworkUrl(artist, title, album).catch(() => ({
    artworkUrl: undefined,
    isYouTube: false,
  }));
  let thumbBlob: unknown;
  if ((settings?.attach_image ?? true) && artworkUrl) {
    try {
      const res = await fetchArtworkImage(artworkUrl);
      if (res.ok) {
        const { blob } = await processImage(await res.blob(), isYouTube);
        thumbBlob = (await agent.uploadBlob(blob, { encoding: 'image/jpeg' })).data.blob;
      }
    } catch (e) {
      warnings.push(`thumbnail: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  const customText = settings?.custom_text?.trim();
  const rt = new RichText({
    text: customText
      ? `💿 ${title} - ${artist}\n${customText}\n#NowPlaying #なうぷれ #なうぷれあっと`
      : `💿 ${title} - ${artist}\n#NowPlaying #なうぷれ #なうぷれあっと`,
  });
  await rt.detectFacets(agent);

  let postUri: string;
  try {
    const res = await agent.post({
      text: rt.text,
      facets: rt.facets,
      langs: ['ja'],
      createdAt: new Date().toISOString(),
      embed: {
        $type: 'app.bsky.embed.external',
        external: {
          uri: `${SITE_ORIGIN}/profile/${did}`,
          title: `${title} - ${artist}`,
          description: SITE_LABEL,
          thumb: thumbBlob as any,
        },
      },
    });
    postUri = res.uri;
  } catch (e) {
    // The play stays; it just was not posted (no share either). No postUri
    // in the result tells the caller the post did not happen.
    warnings.push(`post: ${e instanceof Error ? e.message : String(e)}`);
    return { decision, warnings };
  }

  await markAutoPosted(did).catch((e) => warnings.push(`last_scrobble_ts: ${e instanceof Error ? e.message : e}`));

  let share: StrongRef | undefined;
  try {
    share = await createShare(agent, did, { uri: play.uri, cid: play.cid }, {
      postUri,
      img: artworkUrl ?? undefined,
      imgBlob: thumbBlob,
    });
  } catch (e) {
    warnings.push(`share: ${e instanceof Error ? e.message : String(e)}`);
  }
  return { decision, postUri, share, warnings };
}
