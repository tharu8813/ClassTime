-- REVIEW ONLY. Seal both manifest dependency sets in one database transaction.
-- The existing publication RPC remains unchanged for the legacy application.
create function api.review_create_publication_snapshot(
  p_actor_id uuid,p_session_id uuid,p_workspace_id uuid,p_expected_draft_revision bigint,
  p_student_manifest_key text,p_student_manifest_sha256 text,
  p_private_manifest_key text,p_private_manifest_sha256 text,p_problems jsonb,
  p_student_dependency_request_ids uuid[],p_private_dependency_request_ids uuid[]
) returns table(id uuid,workspace_id uuid,version_number bigint,source_draft_revision bigint,
  created_by uuid,created_at timestamptz,sealed_at timestamptz)
language plpgsql security definer set search_path='' as $$
declare
  ws public.workspaces%rowtype;
  snap uuid;
  expected_ids uuid[];
  supplied_ids uuid[];
  dep public.storage_objects%rowtype;
  parent public.storage_objects%rowtype;
  dep_id uuid;
begin
  if private.review_worker_staff_access(p_actor_id,p_session_id,p_workspace_id,'edit') is distinct from true then
    raise exception 'Authorized workspace editor required';
  end if;
  select * into ws from public.workspaces w where w.id=p_workspace_id and w.deleted_at is null for update;
  if not found then raise exception 'Active workspace required'; end if;
  if private.review_worker_staff_access(p_actor_id,p_session_id,p_workspace_id,'edit') is distinct from true then
    raise exception 'Authorized workspace editor required';
  end if;
  if ws.draft_revision is distinct from p_expected_draft_revision then raise exception 'Stale or missing draft revision'; end if;
  if p_problems is null or jsonb_typeof(p_problems)<>'array' or jsonb_array_length(p_problems) not between 1 and 5000
     or p_private_dependency_request_ids is null or p_student_dependency_request_ids is null
     or cardinality(p_private_dependency_request_ids)>5000 or cardinality(p_student_dependency_request_ids)>5000 then
    raise exception 'Snapshot requires valid dependencies';
  end if;
  -- Validate selected live problem identities before computing the exact private set.
  if exists(select 1 from jsonb_array_elements(p_problems) as j(value)
     left join public.problems p on p.id=(j.value->>'problemId')::uuid
     where p.id is null or p.workspace_id is distinct from p_workspace_id or p.deleted_at is not null
       or p.grading_version is distinct from (j.value->>'gradingVersion')::bigint)
     or (select count(distinct j.value->>'problemId') from jsonb_array_elements(p_problems) as j(value))<>jsonb_array_length(p_problems) then
    raise exception 'Snapshot requires valid problems';
  end if;
  -- Match the storage trigger lock order: billing account before objects.
  perform 1 from public.billing_accounts b where b.id=ws.billing_account_id for update;
  snap:=split_part(p_student_manifest_key,'/',3)::uuid;
  select * into parent from public.storage_objects o where o.object_key=p_private_manifest_key for update;
  if not found or parent.workspace_id is distinct from p_workspace_id or parent.billing_account_id is distinct from ws.billing_account_id
    or parent.purpose<>'publication_private' or parent.status<>'ready' or parent.sha256 is distinct from p_private_manifest_sha256
    or parent.object_key<>'published/'||p_workspace_id::text||'/'||snap::text||'/private/'||parent.request_id::text
    or exists(select 1 from public.storage_live_references r where r.object_key=parent.object_key)
    or exists(select 1 from public.storage_object_dependencies d where d.parent_key=parent.object_key) then
    raise exception 'Ready storage object in matching scope required';
  end if;
  -- Derive the pins independently from the locked draft and selected problems.
  -- A left join preserves missing registry objects as NULL, causing rejection.
  with selected as (select (j.value->>'problemId')::uuid as problem_id from jsonb_array_elements(p_problems) j(value)),
  refs as (
    select m.answer_object_key as object_key from public.problem_private_materials m
    join selected s on s.problem_id=m.problem_id where m.workspace_id=p_workspace_id and m.answer_object_key is not null
    union
    select t.payload_object_key from public.problem_tests t join selected s on s.problem_id=t.problem_id
    join public.problems p on p.id=t.problem_id
    where t.workspace_id=p_workspace_id and (p.assessment_mode='assessment' or t.visibility='hidden' or t.official_only)
  )
  select coalesce(array_agg(distinct o.request_id order by o.request_id),'{}'::uuid[]) into expected_ids
    from refs r left join public.storage_objects o on o.object_key=r.object_key;
  select coalesce(array_agg(distinct x order by x),'{}'::uuid[]) into supplied_ids from unnest(p_private_dependency_request_ids) x;
  if array_position(expected_ids,null) is not null or array_position(supplied_ids,null) is not null
    or expected_ids is distinct from supplied_ids or cardinality(supplied_ids)<>cardinality(p_private_dependency_request_ids) then
    raise exception 'Snapshot private dependencies mismatch';
  end if;
  foreach dep_id in array expected_ids loop
    select * into dep from public.storage_objects o where o.request_id=dep_id for share;
    if not found or dep.workspace_id is distinct from p_workspace_id or dep.billing_account_id is distinct from ws.billing_account_id
      or dep.status<>'ready' or dep.purpose not in ('private_material','test')
      or dep.sha256 is null or dep.size_bytes is null
      or exists(select 1 from public.storage_object_dependencies d where d.parent_key=dep.object_key) then
      raise exception 'Ready storage object in matching scope required';
    end if;
    insert into public.storage_object_dependencies(parent_key,child_key) values(p_private_manifest_key,dep.object_key);
  end loop;
  -- Existing RPC validates and inserts the student pins, then seals the pair.
  -- Any error rolls back the private pins as well.
  return query select s.id,s.workspace_id,s.version_number,s.source_draft_revision,s.created_by,s.created_at,s.sealed_at
    from api.create_publication_snapshot(p_actor_id,p_workspace_id,p_expected_draft_revision,
      p_student_manifest_key,p_student_manifest_sha256,p_private_manifest_key,p_private_manifest_sha256,
      p_problems,'{}'::text[],p_student_dependency_request_ids) s;
end $$;
revoke all on function api.review_create_publication_snapshot(uuid,uuid,uuid,bigint,text,text,text,text,jsonb,uuid[],uuid[]) from public,anon,authenticated,service_role;
grant execute on function api.review_create_publication_snapshot(uuid,uuid,uuid,bigint,text,text,text,text,jsonb,uuid[],uuid[]) to service_role;
