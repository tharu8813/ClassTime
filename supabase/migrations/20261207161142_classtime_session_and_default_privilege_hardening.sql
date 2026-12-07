
alter default privileges for role postgres in schema public revoke all on tables from anon,authenticated,service_role;
alter default privileges for role postgres in schema public revoke all on sequences from anon,authenticated,service_role;
alter default privileges for role postgres revoke execute on functions from public;
alter default privileges for role postgres in schema public revoke execute on functions from anon,authenticated,service_role;
alter default privileges for role postgres in schema private revoke execute on functions from anon,authenticated,service_role;
revoke trigger,references on all tables in schema public from public,anon,authenticated,service_role;
revoke delete on public.profiles,public.organization_invitations from service_role;

create function private.session_exists_for_user(p_user_id uuid,p_session_id uuid) returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from auth.sessions s join auth.users u on u.id=s.user_id
 where s.id=p_session_id and s.user_id=p_user_id and (s.not_after is null or s.not_after>now())
 and u.deleted_at is null and (u.banned_until is null or u.banned_until<=now()))
$$;
revoke all on function private.session_exists_for_user(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function private.session_exists_for_user(uuid,uuid) to service_role;
create function private.current_session_is_live() returns boolean language plpgsql stable security definer set search_path='' as $$
declare sid text;
begin
 sid:=auth.jwt()->>'session_id';
 if auth.uid() is null or sid is null or sid !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' then return false; end if;
 return private.session_exists_for_user(auth.uid(),sid::uuid);
end $$;
revoke all on function private.current_session_is_live() from public,anon,authenticated,service_role;
grant execute on function private.current_session_is_live() to authenticated;
create function public.verify_live_session(p_user_id uuid,p_session_id uuid) returns boolean language sql stable security invoker set search_path='' as $$
 select private.session_exists_for_user(p_user_id,p_session_id)
$$;
revoke all on function public.verify_live_session(uuid,uuid) from public,anon,authenticated;
grant execute on function public.verify_live_session(uuid,uuid) to service_role;
alter policy profiles_select_own on public.profiles using ((select auth.uid())=id and (select private.current_session_is_live()));
alter policy profiles_update_own on public.profiles using ((select auth.uid())=id and (select private.current_session_is_live())) with check ((select auth.uid())=id and (select private.current_session_is_live()));
alter policy roles_select_own on public.user_roles using ((select auth.uid())=user_id and (select private.current_session_is_live()));
comment on function public.verify_live_session(uuid,uuid) is 'Backend only: use after authenticating JWT signature, issuer, audience, expiry, and extracting subject/session_id. Checks session existence, not_after and ban/deletion only; does not independently verify token or inactivity policy.';
