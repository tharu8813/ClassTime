-- ClassTime backup write freeze: OFF. Run as `postgres` with ON_ERROR_STOP, also after a failed freeze or backup.
-- A new session is read-only during the freeze, so lift it for this session first.
set default_transaction_read_only = off;
alter database postgres reset default_transaction_read_only;
alter role authenticator reset pgrst.db_pre_request;
notify pgrst, 'reload config';
select count(pg_terminate_backend(pid)) from pg_stat_activity
 where usename in ('authenticator', 'supabase_auth_admin') and pid <> pg_backend_pid();
drop function if exists public.classtime_write_freeze_guard();
