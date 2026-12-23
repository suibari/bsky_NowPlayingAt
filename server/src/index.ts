import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';

// Load .env if present (for local dev)
try {
  const envPath = resolve(process.cwd(), '.env');
  const lines = readFileSync(envPath, 'utf-8').split('\n');
  for (const line of lines) {
    const [key, ...rest] = line.split('=');
    if (key && rest.length) {
      process.env[key.trim()] ??= rest.join('=').trim();
    }
  }
} catch {
  // .env not found — rely on systemd EnvironmentFile or shell env
}

import { getHotContent, scanAllHistory } from './bsky.js';
import { JetstreamDetector, jetstreamConfigFromEnv } from './jetstream.js';
import { MigrationScheduler } from './migration.js';
import { CACHE_PUSH_TIMEOUT_MS, createApiFetch } from './apiFetch.js';

const CACHE_REFRESH_INTERVAL_MS = 5 * 60_000;
// Full history scan is heavier than the hot/timeline refresh, and all-time
// totals don't need fine-grained freshness. Each run writes up to 6 KV entries
// (stats + artists_0..3 + user_stats), so hourly keeps it at <=144 writes/day.
const STATS_REFRESH_INTERVAL_MS = 60 * 60_000;
const API_URL = process.env.NOWPLAYINGAT_API_URL ?? 'https://nowplayingat.suibari.com';
const SHARED_SECRET = process.env.NOWPLAYINGAT_SHARED_SECRET!;

if (!SHARED_SECRET) {
  console.error('NOWPLAYINGAT_SHARED_SECRET is not set');
  process.exit(1);
}

// Workers KV free tier allows 1000 writes/day. Remember what was last pushed
// per key and skip identical payloads. The top-level `updatedAt` is stamped on
// every run, so it is left out of the comparison; when the content is unchanged
// the KV entry keeps its previous `updatedAt`.
const lastPushedHash = new Map<string, string>();
const cacheFetch = createApiFetch(CACHE_PUSH_TIMEOUT_MS);

function contentHash(data: any): string {
  const comparable =
    data && typeof data === 'object' && !Array.isArray(data) && 'updatedAt' in data
      ? { ...data, updatedAt: undefined }
      : data;
  return createHash('sha256').update(JSON.stringify(comparable)).digest('hex');
}

async function pushCache(key: string, data: any) {
  const hash = contentHash(data);
  if (lastPushedHash.get(key) === hash) {
    console.log(`[CACHE] ${key} unchanged, skipping KV write`);
    return;
  }
  try {
    const res = await cacheFetch(`${API_URL}/api/cache`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${SHARED_SECRET}`,
      },
      body: JSON.stringify({ key, data }),
    });
    if (!res.ok) {
      console.error(`[CACHE] Failed to push ${key}: ${res.status}`);
    } else {
      lastPushedHash.set(key, hash);
      console.log(`[CACHE] Successfully pushed ${key} to KV`);
    }
  } catch (e) {
    console.error(`[CACHE] Error pushing ${key}:`, e);
  }
}

async function refreshCache() {
  console.log('[CACHE] Starting refresh...');
  try {
    const hot = await getHotContent();
    // userProfiles feeds the recommendation score; keep it out of the public 'hot' payload.
    const { userProfiles, timeline, ...hotPublic } = hot;
    // Combine the three 5-minute payloads into a single KV write to stay well
    // under the 1000 writes/day limit. The read endpoints split them back out.
    await pushCache('snapshot', {
      hot: hotPublic,
      timeline,
      user_profiles: userProfiles ?? {},
    });
  } catch (e) {
    console.error('[CACHE] Error during refresh:', e);
  }
}

// One full pass over every registered user's PDS history feeds three KV entries:
// the global counter, the cross-user artist index, and the per-user aggregate
// that lets the profile page skip its own scan. Up to six writes per run
// (stats, artists_0..3, user_stats); unchanged entries are skipped in pushCache.
async function refreshStats() {
  console.log('[STATS] Starting global history scan...');
  try {
    const { stats, artists, users } = await scanAllHistory();
    await pushCache('stats', stats);
    for (const shard of artists) {
      await pushCache(`artists_${shard.shard}`, shard);
    }
    await pushCache('user_stats', users);

    const artistCount = artists.reduce((n, s) => n + Object.keys(s.artists).length, 0);
    const shardSizes = artists.map((s) => JSON.stringify(s).length).join('/');
    console.log(
      `[STATS] totalPlays=${stats.totalPlays}, days=${Object.keys(stats.daily).length},`,
      `artists=${artistCount} (shards ${shardSizes}B),`,
      `users=${Object.keys(users.users).length} (${JSON.stringify(users).length}B)`,
    );
  } catch (e) {
    console.error('[STATS] Error during refresh:', e);
  }
}

// `--stats-only` runs just the read-only history scan. Jetstream detection
// makes the Workers post to real users' Bluesky accounts, so local development
// against a dev server must never start it.
const STATS_ONLY = process.argv.includes('--stats-only');

if (STATS_ONLY) {
  console.log('Now Playing poller started in --stats-only mode (no detection, no hot refresh)');
} else {
  console.log('Now Playing poller started: Jetstream detection + history copy + cache refresh');

  // Plays come in through the ListenBrainz-compatible endpoint (Workers) or are
  // written to teal by other clients; the latter are detected here.
  void new JetstreamDetector(jetstreamConfigFromEnv(API_URL, SHARED_SECRET)).start();

  // Copies each user's legacy history into teal plays, a few batches an hour.
  new MigrationScheduler(API_URL, SHARED_SECRET).start();

  // Run cache refresh immediately on start, then on interval
  refreshCache();
  setInterval(refreshCache, CACHE_REFRESH_INTERVAL_MS);
}

// Global play-stats scan (heavier; slower cadence)
refreshStats();
setInterval(refreshStats, STATS_REFRESH_INTERVAL_MS);
