-- ClassTime backup write freeze: OFF. Run as `postgres` with ON_ERROR_STOP, also after a failed freeze or backup.
-- A new session is read-only during the freeze, so lift it for this session first.
set default_transaction_read_only = off;
-- Turn the guard into a no-op first. PostgREST keeps calling it until its config reload finishes; dropping it here
-- made requests fail with 404 (function not found) on 2026-12-13. run-final-backup.ps1 drops it after the reload;
-- after a manual release, wait two minutes and drop it yourself (drop function if exists ...guard()).
create or replace function public.classtime_write_freeze_guard() returns void
language plpgsql stable set search_path = '' as $$ begin end $$;
alter database postgres reset default_transaction_read_only;
alter role authenticator reset pgrst.db_pre_request;
notify pgrst, 'reload config';
select count(pg_terminate_backend(pid)) from pg_stat_activity
 where usename in ('authenticator', 'supabase_auth_admin') and pid <> pg_backend_pid();
