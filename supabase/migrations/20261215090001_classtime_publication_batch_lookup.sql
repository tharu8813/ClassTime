-- Batch publication test lookups; retain existing per-object actor authorization.
-- The service role is the only callable API role; no new direct table grants.
create function api.get_publication_test_objects_for_actor(
  p_actor_id uuid, p_workspace_id uuid, p_request_ids uuid[]
)
returns table(request_id uuid, object_key text, billing_account_id uuid,
  workspace_id uuid, purpose text, status text, reserved_bytes bigint,
  size_bytes bigint, sha256 text, reservation_expires_at timestamptz)
language plpgsql stable security invoker set search_path = ''
as $$
begin
  if p_actor_id is null or p_workspace_id is null or p_request_ids is null
     or cardinality(p_request_ids) > 250 then
    raise exception 'Invalid publication test lookup' using errcode = '22023';
  end if;
  return query
    select obj.* from (select distinct u.id from unnest(p_request_ids) as u(id)) ids
    cross join lateral api.get_storage_object_for_actor(p_actor_id, ids.id, false) obj
    where obj.workspace_id = p_workspace_id and obj.purpose = 'test' and obj.status = 'ready';
end;
$$;
revoke all on function api.get_publication_test_objects_for_actor(uuid, uuid, uuid[]) from public, anon, authenticated;
grant execute on function api.get_publication_test_objects_for_actor(uuid, uuid, uuid[]) to service_role;
