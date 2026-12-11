-- REVIEW ONLY: metadata catalog, not an archive or restore authorization.
-- Existing backup records cannot prove completeness or provenance.
create function api.review_list_workspace_backups(
  p_actor_id uuid,p_session_id uuid,p_workspace_id uuid,
  p_limit integer,p_cursor_created_at timestamptz,p_cursor_id uuid
) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare result_rows jsonb;
begin
  if not private.review_worker_staff_access(p_actor_id,p_session_id,p_workspace_id,'owner')
    or not exists(select 1 from public.workspaces w where w.id=p_workspace_id and w.deleted_at is null) then
    return jsonb_build_object('status','denied');
  end if;
  if p_limit is null or p_limit<1 or p_limit>200
    or (p_cursor_created_at is null)<>(p_cursor_id is null) then
    return jsonb_build_object('status','invalid');
  end if;
  select coalesce(jsonb_agg(to_jsonb(b) order by b.created_at desc,b.id desc),'[]'::jsonb)
    into result_rows
    from (
      select x.id,x.workspace_id,x.draft_revision::text as draft_revision,x.kind,
        x.created_at,x.retain_until
      from public.workspace_backups x
      where x.workspace_id=p_workspace_id
        and (p_cursor_id is null or (x.created_at,x.id)<(p_cursor_created_at,p_cursor_id))
      order by x.created_at desc,x.id desc limit p_limit+1
    ) b;
  return jsonb_build_object('status','ok','rows',result_rows);
end $$;
revoke all on function api.review_list_workspace_backups(uuid,uuid,uuid,integer,timestamptz,uuid)
 from public,anon,authenticated,service_role;
grant execute on function api.review_list_workspace_backups(uuid,uuid,uuid,integer,timestamptz,uuid)
 to service_role;
