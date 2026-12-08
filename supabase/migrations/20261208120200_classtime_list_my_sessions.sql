-- M-09 (docs/backend/AUTH_ARCHITECTURE.md 7): the caller's own signed-in devices.
-- Returns only the session id, creation time and a truncated user agent. IP addresses, refresh-token data,
-- factor ids and tags are never returned (data minimisation). Security definer because auth.sessions is not
-- readable by service_role; the function is the only path and it is scoped to p_actor_id.
create function api.list_my_sessions(p_actor_id uuid)
returns table(id uuid, created_at timestamptz, user_agent text)
language sql stable security definer set search_path='' as $$
 select s.id, s.created_at, left(s.user_agent, 512)
 from auth.sessions s
 join auth.users u on u.id = s.user_id
 where p_actor_id is not null
   and s.user_id = p_actor_id
   and (s.not_after is null or s.not_after > now())
   and u.deleted_at is null
 order by s.created_at desc, s.id
 limit 100
$$;
revoke all on function api.list_my_sessions(uuid) from public, anon, authenticated, service_role;
grant execute on function api.list_my_sessions(uuid) to service_role;
comment on function api.list_my_sessions(uuid) is 'Backend only (grade R). p_actor_id must be the verified JWT subject. Returns id, created_at, user_agent (<=512 chars) of live sessions; never IP or token data.';
