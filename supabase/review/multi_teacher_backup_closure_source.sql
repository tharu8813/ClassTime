-- REVIEW ONLY. Internal transitive backup dependency-closure source, not a restorable archive.
-- Reuses review_capture_backup_learning_source in the same STABLE MVCC snapshot,
-- collects historical/publication/learning object roots, and traverses
-- storage_object_dependencies recursively with cycle detection and workspace isolation.
create function api.review_capture_backup_closure_source(
  p_actor_id uuid,p_session_id uuid,p_workspace_id uuid
) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  learning_source jsonb;
  bad_root_count bigint;
  cycle_count bigint;
  max_depth integer;
  bad_closure_count bigint;
  object_count bigint;
  total_bytes numeric;
  dependency_count bigint;
  objects jsonb;
begin
  learning_source:=api.review_capture_backup_learning_source(p_actor_id,p_session_id,p_workspace_id);
  if learning_source->>'status' is distinct from 'ok' then
    return jsonb_build_object('status',coalesce(learning_source->>'status','invalid_source'));
  end if;

  with root_refs as (
    select
      obj->>'key' as object_key,
      obj->>'sha256' as expected_sha256,
      (obj->>'sizeBytes')::bigint as expected_size,
      obj->>'purpose' as purpose
    from jsonb_array_elements(coalesce(learning_source->'draftSource'->'objects','[]'::jsonb)) as obj
    union all
    select ps.student_manifest_key,ps.student_manifest_sha256,null::bigint,'publication_student'::text
      from public.publication_snapshots ps
      where ps.workspace_id=p_workspace_id
    union all
    select ps.private_manifest_key,ps.private_manifest_sha256,null::bigint,'publication_private'::text
      from public.publication_snapshots ps
      where ps.workspace_id=p_workspace_id
    union all
    select sp.draft_object_key,sp.draft_sha256,sp.draft_size_bytes,'student_draft'::text
      from public.student_progress sp
      where sp.workspace_id=p_workspace_id and sp.draft_object_key is not null
    union all
    select scv.object_key,null::text,null::bigint,'student_version'::text
      from public.student_code_versions scv
      where scv.workspace_id=p_workspace_id
    union all
    select s.manifest_object_key,s.manifest_sha256,s.size_bytes,'submission'::text
      from public.submissions s
      where s.workspace_id=p_workspace_id
    union all
    select gr.details_object_key,gr.details_sha256,null::bigint,'grading'::text
      from public.grading_runs gr
      where exists(
        select 1 from public.submissions s
        where s.id=gr.submission_id and s.workspace_id=p_workspace_id
      ) and gr.details_object_key is not null
    union all
    select wv.object_key,null::text,null::bigint,'workspace_version'::text
      from public.workspace_versions wv
      where wv.workspace_id=p_workspace_id
  ), checked_roots as (
    select r.object_key,
      coalesce(
        o.object_key is not null
        and o.workspace_id=p_workspace_id
        and o.status='ready'
        and o.purpose=r.purpose
        and o.sha256 ~ '^[0-9a-f]{64}$'
        and o.size_bytes is not null
        and (r.expected_sha256 is null or o.sha256=r.expected_sha256)
        and (r.expected_size is null or o.size_bytes=r.expected_size),
        false
      ) as valid
    from root_refs r
    left join public.storage_objects o on o.object_key=r.object_key
  )
  select count(*) into bad_root_count from checked_roots where not valid;

  if bad_root_count<>0 then
    return jsonb_build_object('status','invalid_source');
  end if;

  with recursive root_keys as (
    select distinct obj->>'key' as object_key
      from jsonb_array_elements(coalesce(learning_source->'draftSource'->'objects','[]'::jsonb)) as obj
    union
    select ps.student_manifest_key from public.publication_snapshots ps where ps.workspace_id=p_workspace_id
    union
    select ps.private_manifest_key from public.publication_snapshots ps where ps.workspace_id=p_workspace_id
    union
    select sp.draft_object_key from public.student_progress sp where sp.workspace_id=p_workspace_id and sp.draft_object_key is not null
    union
    select scv.object_key from public.student_code_versions scv where scv.workspace_id=p_workspace_id
    union
    select s.manifest_object_key from public.submissions s where s.workspace_id=p_workspace_id
    union
    select gr.details_object_key from public.grading_runs gr
      where exists(select 1 from public.submissions s where s.id=gr.submission_id and s.workspace_id=p_workspace_id)
        and gr.details_object_key is not null
    union
    select wv.object_key from public.workspace_versions wv where wv.workspace_id=p_workspace_id
  ), traversal as (
    select rk.object_key,array[rk.object_key] as path,0 as depth,false as is_cycle
      from root_keys rk
    union all
    select d.child_key,t.path||d.child_key,t.depth+1,(d.child_key=any(t.path)) as is_cycle
      from traversal t
      join public.storage_object_dependencies d on d.parent_key=t.object_key
      where not t.is_cycle and t.depth<32
  ), closure_keys as (
    select distinct object_key from traversal where not is_cycle
  ), edges as (
    select distinct d.parent_key,d.child_key
      from closure_keys ck
      join public.storage_object_dependencies d on d.parent_key=ck.object_key
  ), checked_closure as (
    select ck.object_key,o.request_id,o.sha256,o.size_bytes,o.purpose,
      coalesce(
        o.object_key is not null
        and o.workspace_id=p_workspace_id
        and o.status='ready'
        and o.purpose in (
          'workspace_file','private_material','test','library',
          'publication_student','publication_private',
          'student_draft','student_version','submission','grading','workspace_version'
        )
        and o.sha256 ~ '^[0-9a-f]{64}$'
        and o.size_bytes is not null,
        false
      ) as valid
    from closure_keys ck
    left join public.storage_objects o on o.object_key=ck.object_key
  )
  select
    (select count(*) from traversal where is_cycle),
    coalesce((select max(depth) from traversal),0),
    (select count(*) from checked_closure where not valid),
    (select count(*) from edges),
    count(*),
    coalesce(sum(size_bytes),0),
    case
      when count(*)<=5000
        and coalesce(sum(size_bytes),0)<=250000000
        and coalesce(max(size_bytes),0)<=10000000
      then coalesce(jsonb_agg(jsonb_build_object(
        'key',object_key,'objectRequestId',request_id,'sha256',sha256,
        'sizeBytes',size_bytes,'purpose',purpose
      ) order by object_key),'[]'::jsonb)
      else null
    end
  into cycle_count,max_depth,bad_closure_count,dependency_count,object_count,total_bytes,objects
  from checked_closure where valid;

  if cycle_count<>0 or bad_closure_count<>0 then
    return jsonb_build_object('status','invalid_source');
  end if;
  if max_depth>=32 or objects is null then
    return jsonb_build_object('status','too_large');
  end if;

  return jsonb_build_object(
    'status','ok',
    'format','classtime.review.backup-closure-source.v1',
    'workspaceId',p_workspace_id,
    'draftRevision',learning_source->>'draftRevision',
    'learningSource',learning_source,
    'objects',objects,
    'objectCount',object_count,
    'totalBytes',total_bytes,
    'dependencyCount',dependency_count
  );
end $$;
revoke all on function api.review_capture_backup_closure_source(uuid,uuid,uuid)
 from public,anon,authenticated,service_role;
grant execute on function api.review_capture_backup_closure_source(uuid,uuid,uuid)
 to service_role;
