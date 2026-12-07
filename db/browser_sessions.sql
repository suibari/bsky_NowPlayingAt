-- Browser sessions (session cookie v2).
-- The npat_session cookie carries a random token; only its SHA-256 hash is
-- stored here. A row lives at most 30 days and is removed when the user signs
-- out, or with its OAuth session (on delete cascade).
-- Apply before deploying the application that uses it.
begin;

create table if not exists nowplayingat.browser_sessions (
  token_hash text primary key,
  sub text not null references nowplayingat.oauth_sessions (sub) on delete cascade,
  expires_at timestamptz not null
);

create index if not exists browser_sessions_sub_idx on nowplayingat.browser_sessions (sub);
create index if not exists browser_sessions_expires_at_idx on nowplayingat.browser_sessions (expires_at);

grant select, insert, delete on nowplayingat.browser_sessions to anon_user;
notify pgrst, 'reload schema';

commit;

-- Periodic cleanup (expired rows are never accepted, but are not deleted by
-- the application). Run e.g. daily:
-- delete from nowplayingat.browser_sessions where expires_at <= now();
