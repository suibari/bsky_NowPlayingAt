-- ListenBrainz-compatible ingest + Jetstream detection (change: add-listenbrainz-ingest).
--
-- Run this ONCE against the Postgres behind PostgREST (schema `nowplayingat`).

-- One scrobble token per user. Only the SHA-256 of the token is stored; the
-- token itself is shown once when issued. Re-issuing overwrites the hash.
create table if not exists nowplayingat.scrobble_tokens (
  did          text        primary key,
  token_hash   text        not null unique,   -- hex SHA-256 of the full token string
  created_at   timestamptz not null default now(),
  last_used_at timestamptz                    -- updated at most hourly
);

-- Where the home server's Jetstream subscription resumes (single row).
create table if not exists nowplayingat.jetstream_cursor (
  id      smallint    primary key default 1 check (id = 1),
  time_us bigint      not null,
  saved_at timestamptz not null default now()
);

-- Last teal play URI handled by detection (kept apart from last_scrobble_key,
-- which de-duplicates resubmissions to the ingest endpoint).
alter table nowplayingat.sessions
  add column if not exists last_detected_uri text;

grant select, insert, update, delete on nowplayingat.scrobble_tokens to anon_user;
grant select, insert, update, delete on nowplayingat.jetstream_cursor to anon_user;

notify pgrst, 'reload schema';
