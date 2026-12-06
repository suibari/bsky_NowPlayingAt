-- Discard stored Last.fm usernames (change: remove-lastfm).
--
-- Run MANUALLY after the switch-over deploy, once the Workers and the home
-- server no longer read or write the column (Decision 4 of remove-lastfm):
--
--   1. Deploy Workers and restart the home server with the new code.
--   2. Check that settings save and sign-in still work in production.
--   3. Run this file against the Postgres behind PostgREST.
--
-- Rolling back to a pre-switch build after step 3 leaves the Last.fm field
-- empty; the Last.fm API is no longer usable anyway.

begin;

-- Step 1: blank every username, so nothing survives even if the drop fails.
update nowplayingat.sessions set lastfm_username = '' where lastfm_username <> '';

-- Step 2: remove the column.
alter table nowplayingat.sessions drop column if exists lastfm_username;

commit;

notify pgrst, 'reload schema';
