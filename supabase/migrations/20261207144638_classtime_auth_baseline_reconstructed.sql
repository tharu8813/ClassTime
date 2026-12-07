-- RECONSTRUCTED baseline: STEP 7-1 was executed manually and is absent from remote migration history.
-- Requires a fresh Supabase PostgreSQL 17 project with auth.users and Supabase roles.
-- Do not replay against the existing development database.
create schema if not exists private;
revoke all on schema private from public,anon,authenticated;
-- Match the managed project's automatic RLS helper only when the local platform lacks it.
do $bootstrap$
begin
 if to_regprocedure('public.rls_auto_enable()') is null then
  execute $ddl$CREATE OR REPLACE FUNCTION public.rls_auto_enable()
 RETURNS event_trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $function$
DECLARE
  cmd record;
  tbl name;
BEGIN
  FOR cmd IN
    SELECT *
    FROM pg_event_trigger_ddl_commands()
    WHERE command_tag IN ('CREATE TABLE', 'CREATE TABLE AS', 'SELECT INTO')
      AND object_type IN ('table','partitioned table')
  LOOP
     IF cmd.schema_name IS NOT NULL AND cmd.schema_name IN ('public') AND cmd.schema_name NOT IN ('pg_catalog','information_schema') AND cmd.schema_name NOT LIKE 'pg_toast%' AND cmd.schema_name NOT LIKE 'pg_temp%' THEN
      BEGIN
        SELECT c.relname INTO tbl FROM pg_catalog.pg_class c WHERE c.oid = cmd.objid;
        EXECUTE format('alter table if exists %I.%I enable row level security', cmd.schema_name, tbl);
        RAISE LOG 'rls_auto_enable: enabled RLS on %', cmd.object_identity;
      EXCEPTION
        WHEN OTHERS THEN
          RAISE LOG 'rls_auto_enable: failed to enable RLS on %', cmd.object_identity;
      END;
     ELSE
        RAISE LOG 'rls_auto_enable: skip % (either system schema or not in enforced list: %.)', cmd.object_identity, cmd.schema_name;
     END IF;
  END LOOP;
END;
$function$
$ddl$;
 end if;
 if not exists(select 1 from pg_event_trigger where evtname='ensure_rls') then
  execute 'create event trigger ensure_rls on ddl_command_end when tag in (''CREATE TABLE'',''CREATE TABLE AS'',''SELECT INTO'') execute function public.rls_auto_enable()';
 end if;
end
$bootstrap$;
create table public.profiles(
 id uuid primary key references auth.users(id) on delete cascade,
 display_name text not null default '',
 avatar_url text,
 locale text not null default 'ko-KR',
 created_at timestamptz not null default now()
);
create table public.user_roles(
 user_id uuid not null references auth.users(id) on delete cascade,
 role text not null check(role in ('student','teacher','admin')),
 created_at timestamptz not null default now(),
 primary key(user_id,role)
);
alter table public.profiles enable row level security;
alter table public.user_roles enable row level security;
revoke all on public.profiles,public.user_roles from public,anon,authenticated,service_role;
grant select,insert,update,delete on public.profiles,public.user_roles to service_role;
grant select on public.profiles,public.user_roles to authenticated;
grant update(display_name,avatar_url,locale) on public.profiles to authenticated;
create policy profiles_select_own on public.profiles for select to authenticated using ((select auth.uid())=id);
create policy profiles_update_own on public.profiles for update to authenticated using ((select auth.uid())=id) with check ((select auth.uid())=id);
create policy roles_select_own on public.user_roles for select to authenticated using ((select auth.uid())=user_id);
CREATE OR REPLACE FUNCTION private.handle_new_user()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
    INSERT INTO public.profiles (id)
    VALUES (NEW.id)
    ON CONFLICT (id) DO NOTHING;

    INSERT INTO public.user_roles (user_id, role)
    VALUES (NEW.id, 'student')
    ON CONFLICT (user_id, role) DO NOTHING;

    RETURN NEW;
END;
$function$
;
revoke all on function private.handle_new_user() from public,anon,authenticated,service_role;
create trigger classtime_on_auth_user_created after insert on auth.users for each row execute function private.handle_new_user();
