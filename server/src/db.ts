import pg from 'pg';

const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
});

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

// --- Jetstream detection (see jetstream.ts) ---

/** Users whose teal plays from other clients are checked for auto-posting. */
export async function getAutoPostDids(): Promise<string[]> {
  const res = await pool.query<{ did: string }>(
    'SELECT did FROM nowplayingat.sessions WHERE enabled = true AND post_probability > 0'
  );
  return res.rows.map((r) => r.did);
}

export async function loadJetstreamCursor(): Promise<number | null> {
  const res = await pool.query<{ time_us: string }>('SELECT time_us FROM nowplayingat.jetstream_cursor WHERE id = 1');
  return res.rows[0] ? Number(res.rows[0].time_us) : null;
}

export async function saveJetstreamCursor(timeUs: number): Promise<void> {
  await pool.query(
    `INSERT INTO nowplayingat.jetstream_cursor (id, time_us, saved_at) VALUES (1, $1, now())
     ON CONFLICT (id) DO UPDATE SET time_us = excluded.time_us, saved_at = excluded.saved_at`,
    [timeUs]
  );
}

// --- legacy history copy scheduling (see migration.ts) ---

/**
 * Claim the users whose copy is due (pending or running, next_run_at passed),
 * longest-waiting first, and move their next_run_at `leaseMs` ahead in the
 * same statement. A batch that fails without recording anything (the Workers
 * endpoint returned 500, timed out, or could not write the DB) therefore
 * waits a full interval instead of being retried every tick, and users behind
 * it in the queue get their turn.
 */
export const CLAIM_DUE_MIGRATIONS_SQL = `UPDATE nowplayingat.history_migrations AS m
     SET next_run_at = now() + ($2 * interval '1 millisecond')
     FROM (
       SELECT did FROM nowplayingat.history_migrations
       WHERE status IN ('pending', 'running') AND next_run_at <= now()
       ORDER BY next_run_at, did
       LIMIT $1
       FOR UPDATE SKIP LOCKED
     ) AS due
     WHERE m.did = due.did
     RETURNING m.did`;

export async function claimDueMigrations(limit: number, leaseMs: number): Promise<string[]> {
  const res = await pool.query<{ did: string }>(CLAIM_DUE_MIGRATIONS_SQL, [limit, leaseMs]);
  return res.rows.map((r) => r.did);
}
