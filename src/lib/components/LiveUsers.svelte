<script lang="ts">
  import { resolveArtworkUrl } from "$lib/artwork";
  import { playUrl } from "$lib/playLink";
  import { t } from "$lib/i18n";
  import { timelineStore, mutedDidsStore } from "$lib/stores";
  import { Play } from "lucide-svelte";

  const LIVE_WINDOW_MS = 10 * 60 * 1000;
  const MAX_SHOWN = 6;

  interface LiveUser {
    did: string;
    handle: string;
    displayName: string;
    avatar: string | null;
    track: string;
    artist: string;
    artworkUrl: string | null;
    trackUri: string;
    spotifyUrl: string | null;
    ytMusicUrl: string | null;
    appleMusicUrl: string | null;
  }

  function filterLiveUsers(items: any[], mutedDids: Set<string>): LiveUser[] {
    const cutoff = Date.now() - LIVE_WINDOW_MS;
    const recent = items
      .filter(
        (i) =>
          i.type === "history" &&
          new Date(i.indexedAt).getTime() >= cutoff &&
          !mutedDids.has(i.author?.did)
      )
      .sort(
        (a, b) =>
          new Date(b.indexedAt).getTime() - new Date(a.indexedAt).getTime()
      );
    const seen = new Set<string>();
    const result: LiveUser[] = [];
    for (const item of recent) {
      const did = item.author?.did;
      if (!did || seen.has(did)) continue;
      seen.add(did);
      result.push({
        did,
        handle: item.author.handle ?? "",
        displayName: item.author.displayName || item.author.handle || did,
        avatar: item.author.avatar ?? null,
        track: item.record?.track ?? "",
        artist: item.record?.artist ?? "",
        artworkUrl: resolveArtworkUrl(
          item.record?.imgBlob,
          item.record?.img,
          did
        ),
        trackUri: item.record?.trackUri ?? "",
        spotifyUrl: item.record?.links?.spotify ?? null,
        ytMusicUrl: item.record?.links?.youtube ?? null,
        appleMusicUrl: item.record?.links?.appleMusic ?? null,
      });
      if (result.length >= MAX_SHOWN) break;
    }
    return result;
  }

  $: liveUsers = filterLiveUsers($timelineStore.data ?? [], $mutedDidsStore.dids);
  $: isLive = liveUsers.length > 0;

  function play(user: LiveUser) {
    window.open(playUrl(
      { spotify: user.spotifyUrl, youtube: user.ytMusicUrl, appleMusic: user.appleMusicUrl },
      user.artist, user.track,
    ), "_blank");
  }
</script>

<div class="bg-gray-900 border border-gray-800 rounded-2xl p-5">
  <!-- ヘッダー -->
  <div class="flex items-center justify-between mb-4">
    <h2 class="text-sm font-semibold text-white">
      {$t("live.title")}
    </h2>
    <span
      class="flex items-center gap-1.5 text-xs font-semibold {isLive
        ? 'text-green-400'
        : 'text-gray-600'}"
    >
      <span
        class="w-2 h-2 rounded-full {isLive
          ? 'bg-green-400 live-dot'
          : 'bg-gray-600'}"
      ></span>
      Live
    </span>
  </div>

  {#if liveUsers.length === 0}
    <p class="text-xs text-gray-600 text-center py-3">{$t("live.empty")}</p>
  {:else}
    <ul class="space-y-3">
      {#each liveUsers as user (user.did)}
        <li class="flex items-center gap-2 min-w-0">
          <!-- アバター（左端・プロフィールリンク） -->
          <a href="/profile/{user.did}" class="shrink-0">
            {#if user.avatar}
              <img
                src={user.avatar}
                alt={user.handle}
                class="w-7 h-7 rounded-full border border-gray-700"
              />
            {:else}
              <div
                class="w-7 h-7 rounded-full bg-gray-800 border border-gray-700"
              ></div>
            {/if}
          </a>

          <!-- テキスト（中央・flex-1） -->
          <div class="min-w-0 flex-1">
            <a
              href="/profile/{user.did}"
              class="block text-xs font-semibold text-white! truncate hover:underline leading-tight"
            >
              {user.displayName}
            </a>
            <p class="text-[11px] text-gray-500 truncate leading-tight">
              {user.track} — {user.artist}
            </p>
          </div>

          <!-- ジャケット（右端・hover で再生ボタン） -->
          <div class="relative group/jacket shrink-0 w-8 h-8">
            {#if user.artworkUrl}
              <img
                src={user.artworkUrl}
                alt=""
                class="w-8 h-8 rounded object-cover"
              />
            {:else}
              <div class="w-8 h-8 rounded bg-gray-800"></div>
            {/if}
            <button
              on:click={() => play(user)}
              class="absolute inset-0 flex items-center justify-center rounded
                     bg-black/0 group-hover/jacket:bg-black/60 transition-colors
                     opacity-0 group-hover/jacket:opacity-100"
              title={$t("track.play")}
            >
              <Play size={14} class="fill-white text-white" />
            </button>
          </div>
        </li>
      {/each}
    </ul>
  {/if}
</div>

<style>
  /* The one looping motion on the site: only while someone is actually listening. */
  .live-dot { animation: live-dot 2.4s cubic-bezier(0.22, 1, 0.36, 1) infinite; }
  @keyframes live-dot { 0%, 100% { opacity: 1; } 50% { opacity: 0.35; } }
  @media (prefers-reduced-motion: reduce) { .live-dot { animation: none; } }
</style>
