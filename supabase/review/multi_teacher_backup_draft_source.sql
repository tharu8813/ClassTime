-- REVIEW ONLY. Internal draft-source capture, not a complete course archive.
-- A STABLE function reads the draft and its file registry in one MVCC snapshot.
create function api.review_capture_backup_draft_source(
  p_actor_id uuid,p_session_id uuid,p_workspace_id uuid
) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  draft jsonb; objects jsonb; bad_count bigint; object_count bigint; total_bytes numeric;
  current_revision bigint;
begin
  if not private.review_worker_staff_access(p_actor_id,p_session_id,p_workspace_id,'owner')
    or not private.review_worker_staff_access(p_actor_id,p_session_id,p_workspace_id,'edit') then
    return jsonb_build_object('status','denied');
  end if;
  select w.draft_revision into current_revision from public.workspaces w
    where w.id=p_workspace_id and w.deleted_at is null;
  if not found then return jsonb_build_object('status','denied'); end if;

  -- Capture all direct references represented by get_workspace_draft.
  -- This stage intentionally excludes publication/student/history manifests.
  with refs as (
    select n.object_key,n.sha256,n.size_bytes,'workspace_file'::text as purpose
      from public.problem_project_nodes n where n.workspace_id=p_workspace_id and n.object_key is not null
    union all
    select m.answer_object_key,m.answer_sha256,null::bigint,'private_material'
      from public.problem_private_materials m where m.workspace_id=p_workspace_id and m.answer_object_key is not null
    union all
    select t.payload_object_key,t.sha256,t.size_bytes,'test'
      from public.problem_tests t where t.workspace_id=p_workspace_id
    union all
    select l.object_key,l.sha256,l.size_bytes,'library'
      from public.workspace_libraries l where l.workspace_id=p_workspace_id
  ), checked as (
    select r.object_key,o.request_id,o.sha256,o.size_bytes,o.purpose,
      coalesce(o.workspace_id=p_workspace_id and o.status='ready'
        and o.purpose=r.purpose and o.sha256=r.sha256
        and o.sha256 ~ '^[0-9a-f]{64}$' and o.size_bytes is not null
        and (r.size_bytes is null or o.size_bytes=r.size_bytes)
        and not exists(select 1 from public.storage_object_dependencies d where d.parent_key=o.object_key),false) as valid
    from refs r left join public.storage_objects o on o.object_key=r.object_key
  ), distinct_objects as (
    select distinct object_key,request_id,sha256,size_bytes,purpose from checked where valid
  )
  select (select count(*) from checked where not valid),count(*),coalesce(sum(size_bytes),0),
    case when count(*)<=500 and coalesce(sum(size_bytes),0)<=50000000
      and coalesce(max(size_bytes),0)<=10000000
    then coalesce(jsonb_agg(jsonb_build_object(
      'key',object_key,'objectRequestId',request_id,'sha256',sha256,
      'sizeBytes',size_bytes,'purpose',purpose) order by object_key),'[]'::jsonb)
    else null end
  into bad_count,object_count,total_bytes,objects from distinct_objects;
  if bad_count<>0 then return jsonb_build_object('status','invalid_source'); end if;
  if objects is null then return jsonb_build_object('status','too_large'); end if;
  draft:=api.get_workspace_draft(p_actor_id,p_workspace_id);
  -- The draft DTO's permission array is not restoration authority.
  draft:=draft #- '{workspace,permissions}';
  if octet_length(draft::text)>5000000 then
    return jsonb_build_object('status','too_large');
  end if;
  return jsonb_build_object('status','ok','format','classtime.review.draft-source.v1',
    'workspaceId',p_workspace_id,'draftRevision',current_revision::text,
    'draft',draft,'objects',objects,'objectCount',object_count,'totalBytes',total_bytes);
end $$;
revoke all on function api.review_capture_backup_draft_source(uuid,uuid,uuid)
 from public,anon,authenticated,service_role;
grant execute on function api.review_capture_backup_draft_source(uuid,uuid,uuid)
 to service_role;
