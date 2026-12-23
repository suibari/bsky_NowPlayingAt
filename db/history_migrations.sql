-- Copying legacy com.suibari.nowplayingat.history into fm.teal.feed.play
-- (change: migrate-history-to-teal).
--
-- Run this ONCE against the Postgres behind PostgREST (schema `nowplayingat`).
--
-- status:
--   pending   reserved at re-sign-in, not started
--   running   batches in progress (also while waiting out a PDS 429)
--   done      every legacy record has been visited
--   declined  the user opted out; copied plays stay
--   failed    could not continue (e.g. dead OAuth session); re-sign-in resets to pending
create table if not exists nowplayingat.history_migrations (
  did         text        primary key,
  status      text        not null default 'pending'
              check (status in ('pending', 'running', 'done', 'declined', 'failed')),
  cursor      text,                         -- listRecords cursor into the legacy history (oldest first)
  copied      integer     not null default 0,
  total       integer,                      -- legacy record count, set when the copy finishes (null while running)
  next_run_at timestamptz not null default now(),
  last_error  text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create index if not exists history_migrations_due
  on nowplayingat.history_migrations (next_run_at)
  where status in ('pending', 'running');

grant select, insert, update, delete on nowplayingat.history_migrations to anon_user;

notify pgrst, 'reload schema';
