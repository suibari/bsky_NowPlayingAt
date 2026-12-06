-- Artist-level genre cache (change: add-teal-play-layer).
--
-- teal plays (fm.teal.feed.play) carry no genre, so the poller looks genres up
-- per normalized artist name at aggregation time and fills this table a few
-- artists per stats scan. Pure cache: safe to truncate, it refills over time.
--
-- Run this ONCE against the Postgres behind PostgREST (schema `nowplayingat`).

create table if not exists nowplayingat.artist_genres (
  artist_key text        primary key,           -- shared/keys.ts normalizeArtist()
  genres     text[]      not null default '{}', -- canonical genres (server/src/ollama.ts GENRES)
  status     text        not null check (status in ('ok', 'none', 'error')),
  fetched_at timestamptz not null default now()
);

grant select, insert, update, delete on nowplayingat.artist_genres to anon_user;

notify pgrst, 'reload schema';
