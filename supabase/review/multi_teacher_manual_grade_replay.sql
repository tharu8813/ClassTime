-- REVIEW ONLY. Apply in disposable CI after the multi-teacher scope/session gate.
-- Durable receipts contain no duplicate grade text or response payload. They are
-- inaccessible to browser roles and to direct service_role queries.
create table private.review_manual_grade_receipts (
  actor_id uuid not null,
  workspace_id uuid not null,
  submission_id uuid not null,
  request_id uuid not null,
  body_hash bytea not null check (octet_length(body_hash)=32),
  grade_id bigint not null unique references public.grades(id) on delete cascade,
  primary key (actor_id,workspace_id,submission_id,request_id)
);
alter table private.review_manual_grade_receipts enable row level security;
revoke all on private.review_manual_grade_receipts from public,anon,authenticated,service_role;

-- A grade cell is an enrollment/problem, not just one submitted file.
-- Lock before grade ID allocation; compare revisions in the same transaction.
create function private.review_grade_cell_revision(w uuid,e uuid,p uuid)
returns bigint language sql stable security invoker set search_path='' as $$
  select coalesce(max(g.id),0) from public.submissions s
  join public.grades g on g.submission_id=s.id
  where s.workspace_id=w and s.enrollment_id=e and s.problem_id=p
$$;
revoke all on function private.review_grade_cell_revision(uuid,uuid,uuid)
  from public,anon,authenticated,service_role;

create function api.review_read_grade_revision(
  p_actor_id uuid,p_session_id uuid,p_workspace_id uuid,p_submission_id uuid
) returns jsonb language plpgsql security definer set search_path='' as $$
declare target public.submissions%rowtype;
begin
  if not private.review_worker_staff_access(p_actor_id,p_session_id,p_workspace_id,'grade') then
    return jsonb_build_object('status','denied');
  end if;
  select s.* into target from public.submissions s
    where s.workspace_id=p_workspace_id and s.id=p_submission_id;
  if not found then return jsonb_build_object('status','denied'); end if;
  return jsonb_build_object('status','ok','revision',
    private.review_grade_cell_revision(p_workspace_id,target.enrollment_id,target.problem_id)::text);
end $$;
revoke all on function api.review_read_grade_revision(uuid,uuid,uuid,uuid)
  from public,anon,authenticated,service_role;
grant execute on function api.review_read_grade_revision(uuid,uuid,uuid,uuid)
  to service_role;

-- The displayed submission detail and logical-cell revision use one MVCC
-- snapshot. Do not refresh the revision separately just before a write.
create function api.review_get_workspace_submission_detail(
  p_actor_id uuid,p_session_id uuid,p_workspace_id uuid,p_submission_id uuid
) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare target public.submissions%rowtype; detail jsonb; official jsonb;
begin
  if not private.review_worker_staff_access(p_actor_id,p_session_id,p_workspace_id,'grade') then
    return null;
  end if;
  select s.* into target from public.submissions s
    where s.workspace_id=p_workspace_id and s.id=p_submission_id;
  if not found then return null; end if;
  detail:=api.get_workspace_submission_detail(p_actor_id,p_workspace_id,p_submission_id);
  if detail is null then return null; end if;
  select jsonb_build_object('submissionId',g.submission_id,'score',g.score,
    'maxPoints',g.max_points,'passed',g.passed) into official
    from public.current_official_grades g where g.workspace_id=p_workspace_id
      and g.enrollment_id=target.enrollment_id and g.problem_id=target.problem_id;
  return detail||jsonb_build_object(
    'gradeRevision',private.review_grade_cell_revision(p_workspace_id,target.enrollment_id,target.problem_id)::text,
    'gradeCellOfficial',official);
end $$;
revoke all on function api.review_get_workspace_submission_detail(uuid,uuid,uuid,uuid)
  from public,anon,authenticated,service_role;
grant execute on function api.review_get_workspace_submission_detail(uuid,uuid,uuid,uuid)
  to service_role;

create function api.review_record_manual_grade(
  p_actor_id uuid,p_session_id uuid,p_workspace_id uuid,p_submission_id uuid,
  p_request_id uuid,p_score numeric,p_passed boolean,p_reason text,
  p_expected_revision bigint
) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  receipt private.review_manual_grade_receipts%rowtype;
  body_hash bytea;
  result_row jsonb;
  target public.submissions%rowtype;
  current_revision bigint;
begin
  if p_request_id is null or p_score is null or p_passed is null or
     length(btrim(coalesce(p_reason,'')))=0 or p_expected_revision is null or p_expected_revision<0 then
    return jsonb_build_object('status','invalid');
  end if;
  if not private.review_worker_staff_access(p_actor_id,p_session_id,p_workspace_id,'grade') then
    return jsonb_build_object('status','denied');
  end if;

  select s.* into target from public.submissions s
    where s.workspace_id=p_workspace_id and s.id=p_submission_id;
  if not found then return jsonb_build_object('status','denied'); end if;
  -- Every reviewed manual writer takes the same logical-cell lock.
  -- Separate actors/keys and submissions of the same problem cannot race.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'review-grade-cell:'||p_workspace_id::text||':'||target.enrollment_id::text||':'||target.problem_id::text,0));
  -- Recheck current permission and target identity after any lock wait.
  if not private.review_worker_staff_access(p_actor_id,p_session_id,p_workspace_id,'grade') or
     not exists(select 1 from public.submissions s where s.id=p_submission_id and s.workspace_id=p_workspace_id
       and s.enrollment_id=target.enrollment_id and s.problem_id=target.problem_id) then
    return jsonb_build_object('status','denied');
  end if;
  body_hash:=pg_catalog.sha256(pg_catalog.convert_to(jsonb_build_array(
    p_score,p_passed,p_reason,p_expected_revision)::text,'UTF8'));
  select r.* into receipt from private.review_manual_grade_receipts r
    where r.actor_id=p_actor_id and r.workspace_id=p_workspace_id
      and r.submission_id=p_submission_id and r.request_id=p_request_id;
  if found then
    if receipt.body_hash is distinct from body_hash then
      return jsonb_build_object('status','conflict');
    end if;
    select jsonb_build_object('id',g.id,'submission_id',g.submission_id,
      'grading_run_id',g.grading_run_id,'source',g.source,'recorded_by',g.recorded_by,
      'score',g.score,'max_points',sp.max_points,'passed',g.passed,
      'reason',g.reason,'recorded_at',g.recorded_at) into result_row
    from public.grades g join public.submissions s on s.id=g.submission_id
      join public.publication_snapshot_problems sp on sp.snapshot_id=s.snapshot_id and sp.problem_id=s.problem_id
    where g.id=receipt.grade_id and g.submission_id=p_submission_id and g.recorded_by=p_actor_id;
    if result_row is null then raise exception 'Submission missing'; end if;
    return jsonb_build_object('status','replayed','grade',result_row);
  end if;
  -- A successful retry is resolved before comparing a newer revision.
  current_revision:=private.review_grade_cell_revision(
    p_workspace_id,target.enrollment_id,target.problem_id);
  if current_revision<>p_expected_revision then
    return jsonb_build_object('status','stale','revision',current_revision::text);
  end if;
  -- Existing business RPC enforces grade bounds and writes the audit event.
  -- Both the grade and its receipt commit or roll back together.
  select to_jsonb(g) into strict result_row from api.record_manual_grade(
    p_actor_id,p_workspace_id,p_submission_id,p_score,p_passed,p_reason) g;
  insert into private.review_manual_grade_receipts(actor_id,workspace_id,submission_id,request_id,body_hash,grade_id)
    values(p_actor_id,p_workspace_id,p_submission_id,p_request_id,body_hash,(result_row->>'id')::bigint);
  return jsonb_build_object('status','created','grade',result_row);
end $$;
revoke all on function api.review_record_manual_grade(uuid,uuid,uuid,uuid,uuid,numeric,boolean,text,bigint)
  from public,anon,authenticated,service_role;
grant execute on function api.review_record_manual_grade(uuid,uuid,uuid,uuid,uuid,numeric,boolean,text,bigint)
  to service_role;

-- REVIEW ONLY: share the manual writer's cell lock, and bind verified-run
-- request identity to the complete canonical payload, not just outcome/version.
create table private.review_verified_grade_receipts (
  request_id uuid primary key,
  actor_id uuid not null,
  workspace_id uuid not null,
  submission_id uuid not null,
  body_hash bytea not null check (octet_length(body_hash)=32),
  run_id uuid not null unique references public.grading_runs(id) on delete cascade
);
alter table private.review_verified_grade_receipts enable row level security;
revoke all on private.review_verified_grade_receipts from public,anon,authenticated,service_role;

create function api.review_record_grading_run(
  p_actor_id uuid,p_session_id uuid,p_workspace_id uuid,p_submission_id uuid,
  p_request_id uuid,p_outcome text,p_score numeric,p_passed boolean,
  p_engine_version text,p_details_request_id uuid,p_tests_json jsonb,
  p_record_official_grade boolean,p_expected_revision bigint
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  target public.submissions%rowtype;
  receipt private.review_verified_grade_receipts%rowtype;
  body_digest bytea;
  current_revision bigint;
  result_row jsonb;
begin
  if p_request_id is null or p_expected_revision is null or p_expected_revision<0
    or p_outcome is null or p_outcome not in ('completed','failed')
    or p_record_official_grade is null or p_engine_version is null
    or length(p_engine_version) not between 1 and 100
    or p_tests_json is null or jsonb_typeof(p_tests_json)<>'array' then
    return jsonb_build_object('status','invalid');
  end if;
  if jsonb_array_length(p_tests_json)>500 then
    return jsonb_build_object('status','invalid');
  end if;
  if not private.review_worker_staff_access(p_actor_id,p_session_id,p_workspace_id,'grade') then
    return jsonb_build_object('status','denied');
  end if;
  select s.* into target from public.submissions s
    where s.workspace_id=p_workspace_id and s.id=p_submission_id;
  if not found then return jsonb_build_object('status','denied'); end if;

  -- The legacy grading_runs request UUID is globally unique. Lock it first,
  -- then the logical cell. Each RPC writes one cell, including batch items.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'review-verified-request:'||p_request_id::text,0));
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'review-grade-cell:'||p_workspace_id::text||':'||target.enrollment_id::text||':'||target.problem_id::text,0));
  if not private.review_worker_staff_access(p_actor_id,p_session_id,p_workspace_id,'grade') or
     not exists(select 1 from public.submissions s where s.id=p_submission_id and s.workspace_id=p_workspace_id
       and s.enrollment_id=target.enrollment_id and s.problem_id=target.problem_id) then
    return jsonb_build_object('status','denied');
  end if;

  body_digest:=pg_catalog.sha256(pg_catalog.convert_to(jsonb_build_array(
    p_outcome,p_score,p_passed,p_engine_version,p_details_request_id,p_tests_json,
    p_record_official_grade,p_expected_revision)::text,'UTF8'));
  select r.* into receipt from private.review_verified_grade_receipts r
    where r.request_id=p_request_id;
  if found then
    if (receipt.actor_id,receipt.workspace_id,receipt.submission_id,receipt.body_hash)
      is distinct from (p_actor_id,p_workspace_id,p_submission_id,body_digest) then
      return jsonb_build_object('status','conflict');
    end if;
    if not exists(select 1 from public.grading_runs r where r.id=receipt.run_id
      and r.request_id=p_request_id and r.grader_user_id=p_actor_id and r.submission_id=p_submission_id) then
      raise exception 'Submission missing';
    end if;
    -- Replay only an owned receipt with an identical full payload.
    result_row:=api.record_grading_run(p_actor_id,p_workspace_id,p_submission_id,
      p_request_id,p_outcome,p_score,p_passed,p_engine_version,p_details_request_id,
      p_tests_json,p_record_official_grade);
    return jsonb_build_object('status','replayed','result',result_row);
  end if;
  -- Do not adopt legacy receipts or replay another actor's request.
  if exists(select 1 from public.grading_runs r where r.request_id=p_request_id) then
    return jsonb_build_object('status','conflict');
  end if;
  current_revision:=private.review_grade_cell_revision(
    p_workspace_id,target.enrollment_id,target.problem_id);
  if p_record_official_grade and p_outcome='completed' and current_revision<>p_expected_revision then
    return jsonb_build_object('status','stale','revision',current_revision::text);
  end if;
  result_row:=api.record_grading_run(p_actor_id,p_workspace_id,p_submission_id,
    p_request_id,p_outcome,p_score,p_passed,p_engine_version,p_details_request_id,
    p_tests_json,p_record_official_grade);
  if result_row->>'replayed' is distinct from 'false' then
    raise exception 'Idempotency parameter mismatch';
  end if;
  insert into private.review_verified_grade_receipts(request_id,actor_id,workspace_id,submission_id,body_hash,run_id)
    values(p_request_id,p_actor_id,p_workspace_id,p_submission_id,body_digest,
      (result_row->'gradingRun'->>'id')::uuid);
  return jsonb_build_object('status','created','result',result_row);
end $$;
revoke all on function api.review_record_grading_run(uuid,uuid,uuid,uuid,uuid,text,numeric,boolean,text,uuid,jsonb,boolean,bigint)
  from public,anon,authenticated,service_role;
grant execute on function api.review_record_grading_run(uuid,uuid,uuid,uuid,uuid,text,numeric,boolean,text,uuid,jsonb,boolean,bigint)
  to service_role;
