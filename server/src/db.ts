import pg from 'pg';

const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
});

export interface EnabledUser {
  did: string;
  bsky_handle: string;
  lastfm_username: string;
  last_scrobble_key: string | null;
  last_scrobble_ts: Date | null;
  post_probability: number;
}

export async function getAllEnabledUsers(): Promise<EnabledUser[]> {
  const res = await pool.query<EnabledUser>(
    'SELECT did, bsky_handle, lastfm_username, last_scrobble_key, last_scrobble_ts, post_probability FROM nowplayingat.sessions WHERE enabled = true'
  );
  return res.rows;
}

export async function updateLastScrobble(did: string, key: string): Promise<void> {
  await pool.query(
    'UPDATE nowplayingat.sessions SET last_scrobble_key = $1, last_scrobble_ts = now() WHERE did = $2',
    [key, did]
  );
}

export async function updateLastScrobbleKeyOnly(did: string, key: string): Promise<void> {
  await pool.query(
    'UPDATE nowplayingat.sessions SET last_scrobble_key = $1 WHERE did = $2',
    [key, did]
  );
}

export async function getHiddenFromFeedDids(): Promise<string[]> {
  const res = await pool.query<{ did: string }>(
    'SELECT did FROM nowplayingat.sessions WHERE hide_from_feed = true'
  );
  return res.rows.map(r => r.did);
}

// --- artist_genres (artist-level genre cache, see genres.ts) ---

export interface ArtistGenreRow {
  artist_key: string;
  genres: string[];
  status: 'ok' | 'none' | 'error';
  fetched_at: string;
}

export async function loadArtistGenres(): Promise<ArtistGenreRow[]> {
  const res = await pool.query<ArtistGenreRow>(
    'SELECT artist_key, genres, status, fetched_at FROM nowplayingat.artist_genres'
  );
  return res.rows;
}

export async function upsertArtistGenres(rows: ArtistGenreRow[]): Promise<void> {
  if (rows.length === 0) return;
  // Rows travel as one JSON array: genre lists differ in length, which a
  // text[][] parameter (rectangular only) cannot carry.
  await pool.query(
    `INSERT INTO nowplayingat.artist_genres (artist_key, genres, status, fetched_at)
     SELECT x.artist_key, x.genres, x.status, x.fetched_at
     FROM jsonb_to_recordset($1::jsonb) AS x(artist_key text, genres text[], status text, fetched_at timestamptz)
     ON CONFLICT (artist_key) DO UPDATE
       SET genres = excluded.genres, status = excluded.status, fetched_at = excluded.fetched_at`,
    [JSON.stringify(rows)]
  );
}
