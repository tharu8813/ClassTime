-- REVIEW ONLY. No live route or migration. Worker supplies verified JWT identity.
-- No positive authorization cache. Existing business RPCs still recheck scope.
create function private.review_worker_staff_access(a uuid,s uuid,w uuid,op text)
returns boolean language sql stable security definer set search_path='' as $$
 select coalesce(private.review_confirmed_identity(a,s) and
   case
    when op='staff' and w is null then private.review_staff_active(a)
    when w is not null and op in ('read','edit','grade','enrollments','owner')
      then private.review_staff_scope(w,a,op)
    else false
   end,false)
$$;
revoke all on function private.review_worker_staff_access(uuid,uuid,uuid,text) from public,anon,authenticated,service_role;
grant execute on function private.review_worker_staff_access(uuid,uuid,uuid,text) to service_role;
create function api.review_worker_staff_access(p_actor_id uuid,p_session_id uuid,p_workspace_id uuid,p_action text)
returns boolean language sql stable security invoker set search_path='' as $$
 select private.review_worker_staff_access(p_actor_id,p_session_id,p_workspace_id,p_action)
$$;
revoke all on function api.review_worker_staff_access(uuid,uuid,uuid,text) from public,anon,authenticated,service_role;
grant execute on function api.review_worker_staff_access(uuid,uuid,uuid,text) to service_role;
