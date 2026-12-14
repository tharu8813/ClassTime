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
  workspace_billing uuid;
  visited text[]:=array[]::text[];
  frontier text[];
  next_frontier text[];
  remaining text[];
  removable text[];
  edge_batch jsonb;
  all_edges jsonb:='[]'::jsonb;
  level_no integer:=0;
  object_count bigint;
  total_bytes numeric;
  dependency_count bigint:=0;
  objects jsonb;
begin
  learning_source:=api.review_capture_backup_learning_source(p_actor_id,p_session_id,p_workspace_id);
  if learning_source->>'status' is distinct from 'ok' then
    return jsonb_build_object('status',coalesce(learning_source->>'status','invalid_source'));
  end if;

  select w.billing_account_id into workspace_billing from public.workspaces w
    where w.id=p_workspace_id and w.deleted_at is null;
  if not found then return jsonb_build_object('status','denied'); end if;

  with root_refs as (
    select
      obj->>'key' as object_key,
      obj->>'sha256' as expected_sha256,
      (obj->>'sizeBytes')::bigint as expected_size,
      obj->>'purpose' as purpose,
      null::text as expected_prefix
    from jsonb_array_elements(coalesce(learning_source->'draftSource'->'objects','[]'::jsonb)) as obj
    union all
    select ps.student_manifest_key,ps.student_manifest_sha256,null::bigint,'publication_student'::text,
      'published/'||ps.workspace_id::text||'/'||ps.id::text||'/student/'
      from public.publication_snapshots ps
      where ps.workspace_id=p_workspace_id
    union all
    select ps.private_manifest_key,ps.private_manifest_sha256,null::bigint,'publication_private'::text,
      'published/'||ps.workspace_id::text||'/'||ps.id::text||'/private/'
      from public.publication_snapshots ps
      where ps.workspace_id=p_workspace_id
    union all
    select sp.draft_object_key,sp.draft_sha256,sp.draft_size_bytes,'student_draft'::text,
      'student-progress/'||sp.workspace_id::text||'/'||sp.enrollment_id::text||'/'||sp.problem_id::text||'/'
      from public.student_progress sp
      where sp.workspace_id=p_workspace_id and sp.draft_object_key is not null
    union all
    -- The retention trigger and upsert_student_progress pin the actual draft object.
    select scv.object_key,null::text,null::bigint,'student_draft'::text,
      'student-progress/'||scv.workspace_id::text||'/'||scv.enrollment_id::text||'/'||scv.problem_id::text||'/'
      from public.student_code_versions scv
      where scv.workspace_id=p_workspace_id
    union all
    select s.manifest_object_key,s.manifest_sha256,s.size_bytes,'submission'::text,
      'submissions/'||s.workspace_id::text||'/'||s.enrollment_id::text||'/'||s.problem_id::text||'/'||s.id::text||'/'
      from public.submissions s
      where s.workspace_id=p_workspace_id
    union all
    select gr.details_object_key,gr.details_sha256,null::bigint,'grading'::text,
      'grading/'||gr.submission_id::text||'/'||gr.id::text||'/private/'
      from public.grading_runs gr
      where exists(
        select 1 from public.submissions s
        where s.id=gr.submission_id and s.workspace_id=p_workspace_id
      ) and gr.details_object_key is not null
    union all
    select wv.object_key,null::text,null::bigint,'workspace_version'::text,null::text
      from public.workspace_versions wv
      where wv.workspace_id=p_workspace_id
  ), checked_roots as (
    select r.object_key,
      coalesce(
        o.object_key is not null
        and o.workspace_id=p_workspace_id
        and o.billing_account_id=workspace_billing
        and o.status='ready'
        and o.purpose=r.purpose
        and o.sha256 ~ '^[0-9a-f]{64}$'
        and o.size_bytes is not null
        and (r.expected_sha256 is null or o.sha256=r.expected_sha256)
        and (r.expected_size is null or o.size_bytes=r.expected_size)
        and (r.expected_prefix is null or o.object_key=r.expected_prefix||o.request_id::text),
        false
      ) as valid
    from root_refs r
    left join public.storage_objects o on o.object_key=r.object_key
  )
  select count(*) filter(where not valid),
    coalesce(array_agg(distinct object_key) filter(where valid),array[]::text[])
    into bad_root_count,frontier from checked_roots;

  if bad_root_count<>0 then
    return jsonb_build_object('status','invalid_source');
  end if;

  -- Traverse each object once, not once per path. Enforce the object and
  -- edge budgets before the next expansion. Reject foreign or non-ready
  -- frontier objects before following their edges.
  while cardinality(frontier)>0 loop
    if level_no>=32 or cardinality(visited)+cardinality(frontier)>5000 then
      return jsonb_build_object('status','too_large');
    end if;
    if exists(select 1 from unnest(frontier) as k(key)
      left join public.storage_objects o on o.object_key=k.key
      where o.object_key is null or o.workspace_id is distinct from p_workspace_id
        or o.billing_account_id is distinct from workspace_billing
        or o.status is distinct from 'ready'
        or o.purpose not in ('workspace_file','private_material','test','library',
          'publication_student','publication_private','student_draft','student_version',
          'submission','grading','workspace_version')
        or o.sha256 is null or o.sha256 !~ '^[0-9a-f]{64}$'
        or o.size_bytes is null or o.size_bytes<0) then
      return jsonb_build_object('status','invalid_source');
    end if;
    visited:=visited||frontier;
    select coalesce(jsonb_agg(jsonb_build_object('parent',d.parent_key,'child',d.child_key)),'[]'::jsonb)
      into edge_batch
      from (select x.parent_key,x.child_key from public.storage_object_dependencies x
        where x.parent_key=any(frontier)
        limit (20001-dependency_count)) d;
    dependency_count:=dependency_count+jsonb_array_length(edge_batch);
    if dependency_count>20000 then return jsonb_build_object('status','too_large'); end if;
    -- Revalidate the manifest-edge policy; never follow private material
    -- under a student publication, even if an imported registry is corrupt.
    if exists(select 1 from jsonb_to_recordset(edge_batch) as e(parent text,child text)
      join public.storage_objects p on p.object_key=e.parent
      left join public.storage_objects c on c.object_key=e.child
      where c.object_key is null
        or p.purpose not in ('publication_student','publication_private','student_draft','submission','workspace_version','student_version')
        or (p.purpose='publication_student' and c.purpose not in ('workspace_file','library','publication_student'))) then
      return jsonb_build_object('status','invalid_source');
    end if;
    all_edges:=all_edges||edge_batch;
    select coalesce(array_agg(distinct e.child),array[]::text[]) into next_frontier
      from jsonb_to_recordset(edge_batch) as e(parent text,child text)
      where not (e.child=any(visited));
    frontier:=next_frontier;
    level_no:=level_no+1;
  end loop;

  -- Topological peeling detects cycles (even when both vertices are roots)
  -- and bounds the longest dependency path, without enumerating all paths.
  remaining:=visited;
  level_no:=0;
  while cardinality(remaining)>0 loop
    select coalesce(array_agg(k.key),array[]::text[]) into removable
      from unnest(remaining) as k(key)
      where not exists(select 1
        from jsonb_to_recordset(all_edges) as e(parent text,child text)
        join unnest(remaining) as parent_keys(key) on parent_keys.key=e.parent
        where e.child=k.key);
    if cardinality(removable)=0 then return jsonb_build_object('status','invalid_source'); end if;
    level_no:=level_no+1;
    if level_no>32 then return jsonb_build_object('status','too_large'); end if;
    select coalesce(array_agg(k.key),array[]::text[]) into remaining
      from unnest(remaining) as k(key) where not (k.key=any(removable));
  end loop;

  select count(*),coalesce(sum(o.size_bytes),0),
    case when coalesce(sum(o.size_bytes),0)<=250000000
      and coalesce(max(o.size_bytes),0)<=10000000
    then coalesce(jsonb_agg(jsonb_build_object(
      'key',o.object_key,'objectRequestId',o.request_id,'sha256',o.sha256,
      'sizeBytes',o.size_bytes,'purpose',o.purpose) order by o.object_key),'[]'::jsonb)
    else null end
  into object_count,total_bytes,objects
  from public.storage_objects o where o.object_key=any(visited);
  if objects is null then return jsonb_build_object('status','too_large'); end if;
  if object_count<>cardinality(visited) then return jsonb_build_object('status','invalid_source'); end if;

  return jsonb_build_object(
    'status','ok',
    'format','classtime.review.backup-closure-source.v1',
    'workspaceId',p_workspace_id,
    'draftRevision',learning_source->>'draftRevision',
    'learningSource',learning_source,
    'objects',objects,
    'objectCount',object_count,
    'totalBytes',total_bytes,
    'dependencyCount',dependency_count,
    'dependencies',(select coalesce(jsonb_agg(jsonb_build_object('parent',e.parent,'child',e.child)
      order by e.parent,e.child),'[]'::jsonb)
      from jsonb_to_recordset(all_edges) as e(parent text,child text))
  );
end $$;
revoke all on function api.review_capture_backup_closure_source(uuid,uuid,uuid)
 from public,anon,authenticated,service_role;
grant execute on function api.review_capture_backup_closure_source(uuid,uuid,uuid)
 to service_role;
