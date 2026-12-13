-- ClassTime backup write freeze: ON. Operator only, separate approval required (docs/backend/BACKUP_WRITE_FREEZE.md).
-- Run as `postgres` in one psql session with ON_ERROR_STOP. Undo with release.sql.
--
-- Why two layers: PostgREST opens every mutating request with an explicit `BEGIN ... READ WRITE`, which overrides
-- default_transaction_read_only (CI and the restored-backup VM both showed a PATCH succeeding under it alone).
-- 1. PostgREST pre-request guard: any request whose transaction is read-write fails with 25006 (HTTP 405).
--    GET and calls to STABLE/IMMUTABLE functions run READ ONLY in PostgREST and pass, so reads and the
--    Worker's live-session check keep working.
-- 2. Database default read-only: Supabase Auth and other direct sessions start read-only.
create or replace function public.classtime_write_freeze_guard() returns void
language plpgsql stable set search_path = '' as $$
begin
  if current_setting('transaction_read_only') <> 'on' then
    raise exception 'ClassTime write freeze' using errcode = '25006', hint = 'Reads stay available.';
  end if;
end $$;
revoke all on function public.classtime_write_freeze_guard() from public;
grant execute on function public.classtime_write_freeze_guard() to anon, authenticated, service_role;
alter role authenticator set pgrst.db_pre_request = 'public.classtime_write_freeze_guard';
alter database postgres set default_transaction_read_only = on;
notify pgrst, 'reload config';
notify pgrst, 'reload schema';
-- New connections pick up both settings; the count is printed for the operator log.
select count(pg_terminate_backend(pid)) from pg_stat_activity
 where usename in ('authenticator', 'supabase_auth_admin') and pid <> pg_backend_pid();
