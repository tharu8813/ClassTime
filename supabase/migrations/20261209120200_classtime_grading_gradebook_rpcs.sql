-- M-06C (docs/backend/PHASE_6_DATABASE_STORAGE_PLAN.md 2.3):
-- Teacher submission management, local official grading, manual grade override,
-- feedback, resubmission requests, gradebook analytics, and classroom announcements.

create or replace function api.list_workspace_submissions(
  p_actor_id uuid,
  p_workspace_id uuid,
  p_problem_id uuid default null,
  p_enrollment_id uuid default null,
  p_status text default null,
  p_search text default null,
  p_sort text default 'submitted_desc',
  p_limit integer default 50,
  p_cursor_order bigint default null,
  p_cursor_id uuid default null
) returns table(
  enrollment_id uuid,
  student_id uuid,
  student_display_name text,
  problem_id uuid,
  submission_id uuid,
  snapshot_id uuid,
  submitted_at timestamptz,
  submission_order bigint,
  status text,
  official_score numeric,
  max_points numeric,
  official_passed boolean,
  has_open_resubmission_request boolean
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_limit integer := least(greatest(coalesce(p_limit, 50), 1), 200);
  v_search text := nullif(btrim(coalesce(p_search, '')), '');
  v_pub_id uuid;
  v_snap_id uuid;
begin
  if p_actor_id is null or p_workspace_id is null then
    raise exception 'Authorized grader required';
  end if;
  if not private.can_grade_workspace(p_workspace_id, p_actor_id) then
    raise exception 'Authorized grader required';
  end if;

  if p_status = 'unsubmitted' then
    select p.id, p.snapshot_id into v_pub_id, v_snap_id
    from public.publications p
    where p.workspace_id = p_workspace_id;

    if v_pub_id is null or v_snap_id is null then
      return;
    end if;

    return query
    select
      e.id as enrollment_id,
      e.student_id,
      pr.display_name as student_display_name,
      sp.problem_id,
      null::uuid as submission_id,
      v_snap_id as snapshot_id,
      null::timestamptz as submitted_at,
      null::bigint as submission_order,
      'unsubmitted'::text as status,
      null::numeric as official_score,
      sp.max_points,
      null::boolean as official_passed,
      false as has_open_resubmission_request
    from public.enrollments e
    join public.profiles pr on pr.id = e.student_id
    join public.publication_snapshot_problems sp on sp.snapshot_id = v_snap_id
    left join public.enrollment_problem_visibility v
      on v.enrollment_id = e.id and v.problem_id = sp.problem_id
    where e.workspace_id = p_workspace_id
      and e.status = 'active'
      and coalesce(v.visible, true)
      and (p_problem_id is null or sp.problem_id = p_problem_id)
      and (p_enrollment_id is null or e.id = p_enrollment_id)
      and (v_search is null or pr.display_name ilike '%' || v_search || '%')
      and not exists(
        select 1 from public.submissions s
        where s.enrollment_id = e.id
          and s.problem_id = sp.problem_id
      )
      and (
        p_cursor_id is null
        or (e.id, sp.problem_id) > (p_cursor_id, coalesce(p_problem_id, '00000000-0000-0000-0000-000000000000'::uuid))
      )
    order by e.id asc, sp.problem_id asc
    limit v_limit + 1;
    return;
  end if;

  return query
  select
    s.enrollment_id,
    e.student_id,
    pr.display_name as student_display_name,
    s.problem_id,
    s.id as submission_id,
    s.snapshot_id,
    s.submitted_at,
    s.submission_order,
    case
      when latest_grade.id is not null then 'graded'
      when exists(select 1 from public.grading_runs gr where gr.submission_id = s.id) then 'pending_grading'
      else 'submitted'
    end as status,
    latest_grade.score as official_score,
    sp.max_points,
    latest_grade.passed as official_passed,
    exists(
      select 1 from public.resubmission_requests rr
      where rr.submission_id = s.id
        and rr.closed_at is null
        and (rr.expires_at is null or rr.expires_at > now())
    ) as has_open_resubmission_request
  from public.submissions s
  join public.enrollments e on e.id = s.enrollment_id
  join public.profiles pr on pr.id = e.student_id
  join public.publication_snapshot_problems sp
    on sp.snapshot_id = s.snapshot_id and sp.problem_id = s.problem_id
  left join lateral (
    select g.id, g.score, g.passed
    from public.grades g
    where g.submission_id = s.id
    order by g.id desc
    limit 1
  ) latest_grade on true
  where s.workspace_id = p_workspace_id
    and (p_problem_id is null or s.problem_id = p_problem_id)
    and (p_enrollment_id is null or s.enrollment_id = p_enrollment_id)
    and (v_search is null or pr.display_name ilike '%' || v_search || '%')
    and (
      p_status is null
      or p_status = 'submitted'
      or (p_status = 'graded' and latest_grade.id is not null)
      or (p_status = 'pending_grading' and latest_grade.id is null)
    )
    and (
      p_cursor_order is null
      or (
        case
          when p_sort = 'submitted_asc' then s.submission_order > p_cursor_order
          else s.submission_order < p_cursor_order
        end
      )
    )
  order by
    case when p_sort = 'submitted_asc' then s.submission_order end asc,
    case when p_sort <> 'submitted_asc' then s.submission_order end desc
  limit v_limit + 1;
end $$;

create or replace function api.get_workspace_submission_detail(
  p_actor_id uuid,
  p_workspace_id uuid,
  p_submission_id uuid
) returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_sub public.submissions%rowtype;
  v_en public.enrollments%rowtype;
  v_student_name text;
  v_sp public.publication_snapshot_problems%rowtype;
  v_manifest_req_id uuid;
  v_runs jsonb;
  v_grades jsonb;
  v_official jsonb;
  v_feedback jsonb;
  v_resubmissions jsonb;
begin
  if p_actor_id is null or p_workspace_id is null or p_submission_id is null then
    raise exception 'Authorized grader required';
  end if;
  if not private.can_grade_workspace(p_workspace_id, p_actor_id) then
    raise exception 'Authorized grader required';
  end if;

  select * into v_sub
  from public.submissions s
  where s.id = p_submission_id
    and s.workspace_id = p_workspace_id;
  if not found then
    raise exception 'Submission missing';
  end if;

  select * into v_en from public.enrollments e where e.id = v_sub.enrollment_id;
  select pr.display_name into v_student_name from public.profiles pr where pr.id = v_en.student_id;
  select * into v_sp
  from public.publication_snapshot_problems sp
  where sp.snapshot_id = v_sub.snapshot_id
    and sp.problem_id = v_sub.problem_id;

  select so.request_id into v_manifest_req_id
  from public.storage_objects so
  where so.object_key = v_sub.manifest_object_key;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', r.id,
    'source', r.source,
    'graderUserId', r.grader_user_id,
    'outcome', r.outcome,
    'score', r.score,
    'passed', r.passed,
    'engineVersion', r.engine_version,
    'detailsRequestId', dso.request_id,
    'gradedAt', r.graded_at,
    'tests', coalesce((
      select jsonb_agg(jsonb_build_object(
        'testRef', t.test_ref,
        'visibility', t.visibility,
        'outcome', t.outcome,
        'earnedPoints', t.earned_points,
        'maxPoints', t.max_points,
        'durationMs', t.duration_ms
      ) order by t.test_ref)
      from public.grading_test_results t
      where t.grading_run_id = r.id
    ), '[]'::jsonb)
  ) order by r.graded_at desc), '[]'::jsonb)
  into v_runs
  from public.grading_runs r
  left join public.storage_objects dso on dso.object_key = r.details_object_key
  where r.submission_id = v_sub.id;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', g.id,
    'submissionId', g.submission_id,
    'gradingRunId', g.grading_run_id,
    'source', g.source,
    'recordedBy', g.recorded_by,
    'score', g.score,
    'maxPoints', v_sp.max_points,
    'passed', g.passed,
    'reason', g.reason,
    'recordedAt', g.recorded_at
  ) order by g.id desc), '[]'::jsonb)
  into v_grades
  from public.grades g
  where g.submission_id = v_sub.id;

  select jsonb_build_object(
    'gradeId', g.grade_id,
    'score', g.score,
    'maxPoints', g.max_points,
    'passed', g.passed,
    'source', g.source,
    'recordedAt', g.recorded_at
  ) into v_official
  from public.current_official_grades g
  where g.submission_id = v_sub.id
  limit 1;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', f.id,
    'authorId', f.author_id,
    'body', f.body,
    'filePath', f.file_path,
    'lineStart', f.line_start,
    'lineEnd', f.line_end,
    'createdAt', f.created_at
  ) order by f.created_at asc), '[]'::jsonb)
  into v_feedback
  from public.student_feedback f
  where f.submission_id = v_sub.id;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', rr.id,
    'submissionId', rr.submission_id,
    'requestedBy', rr.requested_by,
    'message', rr.message,
    'requestedAt', rr.requested_at,
    'expiresAt', rr.expires_at,
    'fulfilledBy', rr.fulfilled_by,
    'closedAt', rr.closed_at
  ) order by rr.requested_at desc), '[]'::jsonb)
  into v_resubmissions
  from public.resubmission_requests rr
  where rr.submission_id = v_sub.id;

  return jsonb_build_object(
    'id', v_sub.id,
    'workspaceId', v_sub.workspace_id,
    'enrollmentId', v_sub.enrollment_id,
    'studentId', v_en.student_id,
    'studentDisplayName', v_student_name,
    'problemId', v_sub.problem_id,
    'snapshotId', v_sub.snapshot_id,
    'gradingVersion', v_sp.grading_version,
    'maxPoints', v_sp.max_points,
    'submittedAt', v_sub.submitted_at,
    'order', v_sub.submission_order,
    'manifestRequestId', v_manifest_req_id,
    'sha256', v_sub.manifest_sha256,
    'sizeBytes', v_sub.size_bytes,
    'officialGrade', v_official,
    'gradingRuns', v_runs,
    'grades', v_grades,
    'feedback', v_feedback,
    'resubmissionRequests', v_resubmissions
  );
end $$;

create or replace function api.get_workspace_submission_manifest(
  p_actor_id uuid,
  p_workspace_id uuid,
  p_submission_id uuid
) returns table(
  submission_id uuid,
  manifest_request_id uuid,
  manifest_sha256 text,
  size_bytes bigint,
  snapshot_id uuid,
  problem_id uuid,
  enrollment_id uuid
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_actor_id is null or p_workspace_id is null or p_submission_id is null then
    raise exception 'Authorized grader required';
  end if;
  if not private.can_grade_workspace(p_workspace_id, p_actor_id) then
    raise exception 'Authorized grader required';
  end if;

  return query
  select
    s.id as submission_id,
    so.request_id as manifest_request_id,
    s.manifest_sha256,
    s.size_bytes,
    s.snapshot_id,
    s.problem_id,
    s.enrollment_id
  from public.submissions s
  join public.storage_objects so on so.object_key = s.manifest_object_key
  where s.id = p_submission_id
    and s.workspace_id = p_workspace_id;

  if not found then
    raise exception 'Submission missing';
  end if;
end $$;

create or replace function api.record_grading_run(
  p_actor_id uuid,
  p_workspace_id uuid,
  p_submission_id uuid,
  p_request_id uuid,
  p_outcome text,
  p_score numeric,
  p_passed boolean,
  p_engine_version text,
  p_details_request_id uuid default null,
  p_tests_json jsonb default '[]'::jsonb,
  p_record_official_grade boolean default true
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uuid_re constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  v_sub public.submissions%rowtype;
  v_sp public.publication_snapshot_problems%rowtype;
  v_existing public.grading_runs%rowtype;
  v_existing_grade public.grades%rowtype;
  v_details_obj public.storage_objects%rowtype;
  v_run_id uuid;
  v_inserted_run public.grading_runs%rowtype;
  v_inserted_grade public.grades%rowtype;
  v_tests_out jsonb;
  v_run_out jsonb;
  v_grade_out jsonb := null;
begin
  if p_actor_id is null or p_workspace_id is null or p_submission_id is null or p_request_id is null then
    raise exception 'Authorized grader required';
  end if;
  if not private.can_grade_workspace(p_workspace_id, p_actor_id) then
    raise exception 'Authorized grader required';
  end if;

  select * into v_sub
  from public.submissions s
  where s.id = p_submission_id
    and s.workspace_id = p_workspace_id;
  if not found then
    raise exception 'Submission missing';
  end if;

  select * into v_sp
  from public.publication_snapshot_problems sp
  where sp.snapshot_id = v_sub.snapshot_id
    and sp.problem_id = v_sub.problem_id;

  select * into v_existing
  from public.grading_runs r
  where r.request_id = p_request_id;
  if found then
    if v_existing.submission_id <> p_submission_id
      or v_existing.outcome <> p_outcome
      or v_existing.engine_version <> p_engine_version then
      raise exception 'Idempotency parameter mismatch';
    end if;

    select coalesce(jsonb_agg(jsonb_build_object(
      'testRef', t.test_ref,
      'visibility', t.visibility,
      'outcome', t.outcome,
      'earnedPoints', t.earned_points,
      'maxPoints', t.max_points,
      'durationMs', t.duration_ms
    ) order by t.test_ref), '[]'::jsonb)
    into v_tests_out
    from public.grading_test_results t
    where t.grading_run_id = v_existing.id;

    v_run_out := jsonb_build_object(
      'id', v_existing.id,
      'submissionId', v_existing.submission_id,
      'source', v_existing.source,
      'graderUserId', v_existing.grader_user_id,
      'outcome', v_existing.outcome,
      'score', v_existing.score,
      'passed', v_existing.passed,
      'engineVersion', v_existing.engine_version,
      'detailsRequestId', p_details_request_id,
      'gradedAt', v_existing.graded_at,
      'tests', v_tests_out
    );

    select * into v_existing_grade
    from public.grades g
    where g.grading_run_id = v_existing.id
    order by g.id desc
    limit 1;
    if found then
      v_grade_out := jsonb_build_object(
        'id', v_existing_grade.id,
        'submissionId', v_existing_grade.submission_id,
        'gradingRunId', v_existing_grade.grading_run_id,
        'source', v_existing_grade.source,
        'recordedBy', v_existing_grade.recorded_by,
        'score', v_existing_grade.score,
        'maxPoints', v_sp.max_points,
        'passed', v_existing_grade.passed,
        'reason', v_existing_grade.reason,
        'recordedAt', v_existing_grade.recorded_at
      );
    end if;

    return jsonb_build_object(
      'replayed', true,
      'gradingRun', v_run_out,
      'officialGrade', v_grade_out
    );
  end if;

  if p_details_request_id is not null then
    select * into v_details_obj
    from public.storage_objects so
    where so.request_id = p_details_request_id
      and so.workspace_id = p_workspace_id
      and so.purpose = 'grading'
      and so.status = 'ready';
    if not found then
      raise exception 'Ready storage object in matching scope required';
    end if;

    if split_part(v_details_obj.object_key, '/', 1) <> 'grading'
      or split_part(v_details_obj.object_key, '/', 2) <> p_submission_id::text
      or split_part(v_details_obj.object_key, '/', 3) !~ v_uuid_re
      or split_part(v_details_obj.object_key, '/', 4) <> 'private' then
      raise exception 'Student file scope mismatch';
    end if;

    v_run_id := split_part(v_details_obj.object_key, '/', 3)::uuid;
  else
    v_run_id := gen_random_uuid();
  end if;

  insert into public.grading_runs(
    id,
    submission_id,
    request_id,
    source,
    grader_user_id,
    outcome,
    score,
    passed,
    engine_version,
    details_object_key,
    details_sha256
  ) values (
    v_run_id,
    p_submission_id,
    p_request_id,
    'teacher_local',
    p_actor_id,
    p_outcome,
    p_score,
    p_passed,
    p_engine_version,
    v_details_obj.object_key,
    v_details_obj.sha256
  )
  returning * into v_inserted_run;

  if p_tests_json is not null and jsonb_typeof(p_tests_json) = 'array' and jsonb_array_length(p_tests_json) > 0 then
    insert into public.grading_test_results(
      grading_run_id,
      test_ref,
      visibility,
      outcome,
      earned_points,
      max_points,
      duration_ms
    )
    select
      v_inserted_run.id,
      item->>'testRef',
      item->>'visibility',
      item->>'outcome',
      (item->>'earnedPoints')::numeric,
      (item->>'maxPoints')::numeric,
      case when item->>'durationMs' is null then null else (item->>'durationMs')::bigint end
    from jsonb_array_elements(p_tests_json) as item;
  end if;

  if coalesce(p_record_official_grade, true) and p_outcome = 'completed' then
    insert into public.grades(
      submission_id,
      grading_run_id,
      source,
      recorded_by,
      score,
      passed,
      reason
    ) values (
      p_submission_id,
      v_inserted_run.id,
      'verified_run',
      p_actor_id,
      p_score,
      p_passed,
      ''
    )
    returning * into v_inserted_grade;

    v_grade_out := jsonb_build_object(
      'id', v_inserted_grade.id,
      'submissionId', v_inserted_grade.submission_id,
      'gradingRunId', v_inserted_grade.grading_run_id,
      'source', v_inserted_grade.source,
      'recordedBy', v_inserted_grade.recorded_by,
      'score', v_inserted_grade.score,
      'maxPoints', v_sp.max_points,
      'passed', v_inserted_grade.passed,
      'reason', v_inserted_grade.reason,
      'recordedAt', v_inserted_grade.recorded_at
    );
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'testRef', t.test_ref,
    'visibility', t.visibility,
    'outcome', t.outcome,
    'earnedPoints', t.earned_points,
    'maxPoints', t.max_points,
    'durationMs', t.duration_ms
  ) order by t.test_ref), '[]'::jsonb)
  into v_tests_out
  from public.grading_test_results t
  where t.grading_run_id = v_inserted_run.id;

  v_run_out := jsonb_build_object(
    'id', v_inserted_run.id,
    'submissionId', v_inserted_run.submission_id,
    'source', v_inserted_run.source,
    'graderUserId', v_inserted_run.grader_user_id,
    'outcome', v_inserted_run.outcome,
    'score', v_inserted_run.score,
    'passed', v_inserted_run.passed,
    'engineVersion', v_inserted_run.engine_version,
    'detailsRequestId', p_details_request_id,
    'gradedAt', v_inserted_run.graded_at,
    'tests', v_tests_out
  );

  return jsonb_build_object(
    'replayed', false,
    'gradingRun', v_run_out,
    'officialGrade', v_grade_out
  );
end $$;

create or replace function api.record_manual_grade(
  p_actor_id uuid,
  p_workspace_id uuid,
  p_submission_id uuid,
  p_score numeric,
  p_passed boolean,
  p_reason text
) returns table(
  id bigint,
  submission_id uuid,
  grading_run_id uuid,
  source text,
  recorded_by uuid,
  score numeric,
  max_points numeric,
  passed boolean,
  reason text,
  recorded_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_sub public.submissions%rowtype;
  v_sp public.publication_snapshot_problems%rowtype;
  v_grade public.grades%rowtype;
begin
  if p_actor_id is null or p_workspace_id is null or p_submission_id is null then
    raise exception 'Authorized grader required';
  end if;
  if not private.can_grade_workspace(p_workspace_id, p_actor_id) then
    raise exception 'Authorized grader required';
  end if;
  if length(btrim(coalesce(p_reason, ''))) = 0 then
    raise exception 'Manual grade reason required';
  end if;

  select * into v_sub
  from public.submissions s
  where s.id = p_submission_id
    and s.workspace_id = p_workspace_id;
  if not found then
    raise exception 'Submission missing';
  end if;

  select * into v_sp
  from public.publication_snapshot_problems sp
  where sp.snapshot_id = v_sub.snapshot_id
    and sp.problem_id = v_sub.problem_id;

  insert into public.grades(
    submission_id,
    grading_run_id,
    source,
    recorded_by,
    score,
    passed,
    reason
  ) values (
    p_submission_id,
    null,
    'manual',
    p_actor_id,
    p_score,
    p_passed,
    btrim(p_reason)
  )
  returning * into v_grade;

  insert into public.audit_logs(
    actor_user_id,
    actor_kind,
    action,
    target_type,
    target_id,
    result,
    details
  ) values (
    p_actor_id,
    'user',
    'grade.manual_override',
    'submission',
    p_submission_id::text,
    'success',
    jsonb_build_object(
      'workspaceId', p_workspace_id,
      'gradeId', v_grade.id,
      'score', p_score,
      'passed', p_passed
    )
  );

  return query select
    v_grade.id,
    v_grade.submission_id,
    v_grade.grading_run_id,
    v_grade.source,
    v_grade.recorded_by,
    v_grade.score,
    v_sp.max_points,
    v_grade.passed,
    v_grade.reason,
    v_grade.recorded_at;
end $$;

create or replace function api.create_student_feedback(
  p_actor_id uuid,
  p_workspace_id uuid,
  p_submission_id uuid,
  p_body text,
  p_file_path text default null,
  p_line_start integer default null,
  p_line_end integer default null
) returns table(
  id uuid,
  submission_id uuid,
  author_id uuid,
  body text,
  file_path text,
  line_start integer,
  line_end integer,
  created_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_sub public.submissions%rowtype;
  v_fb public.student_feedback%rowtype;
begin
  if p_actor_id is null or p_workspace_id is null or p_submission_id is null then
    raise exception 'Authorized grader required';
  end if;
  if not private.can_grade_workspace(p_workspace_id, p_actor_id) then
    raise exception 'Authorized grader required';
  end if;

  select * into v_sub
  from public.submissions s
  where s.id = p_submission_id
    and s.workspace_id = p_workspace_id;
  if not found then
    raise exception 'Submission missing';
  end if;

  insert into public.student_feedback(
    submission_id,
    author_id,
    body,
    file_path,
    line_start,
    line_end
  ) values (
    p_submission_id,
    p_actor_id,
    p_body,
    p_file_path,
    p_line_start,
    p_line_end
  )
  returning * into v_fb;

  return query select
    v_fb.id,
    v_fb.submission_id,
    v_fb.author_id,
    v_fb.body,
    v_fb.file_path,
    v_fb.line_start,
    v_fb.line_end,
    v_fb.created_at;
end $$;

create or replace function api.create_resubmission_request(
  p_actor_id uuid,
  p_workspace_id uuid,
  p_submission_id uuid,
  p_message text default '',
  p_expires_at timestamptz default null
) returns table(
  id uuid,
  submission_id uuid,
  requested_by uuid,
  message text,
  requested_at timestamptz,
  expires_at timestamptz,
  fulfilled_by uuid,
  closed_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_sub public.submissions%rowtype;
  v_rr public.resubmission_requests%rowtype;
begin
  if p_actor_id is null or p_workspace_id is null or p_submission_id is null then
    raise exception 'Authorized grader required';
  end if;
  if not private.can_grade_workspace(p_workspace_id, p_actor_id) then
    raise exception 'Authorized grader required';
  end if;

  select * into v_sub
  from public.submissions s
  where s.id = p_submission_id
    and s.workspace_id = p_workspace_id;
  if not found then
    raise exception 'Submission missing';
  end if;

  if exists(
    select 1 from public.resubmission_requests r
    where r.submission_id = p_submission_id
      and r.closed_at is null
  ) then
    raise exception 'Resubmission request already open';
  end if;

  insert into public.resubmission_requests(
    submission_id,
    requested_by,
    message,
    expires_at
  ) values (
    p_submission_id,
    p_actor_id,
    coalesce(p_message, ''),
    p_expires_at
  )
  returning * into v_rr;

  return query select
    v_rr.id,
    v_rr.submission_id,
    v_rr.requested_by,
    v_rr.message,
    v_rr.requested_at,
    v_rr.expires_at,
    v_rr.fulfilled_by,
    v_rr.closed_at;
end $$;

create or replace function api.close_resubmission_request(
  p_actor_id uuid,
  p_workspace_id uuid,
  p_submission_id uuid,
  p_request_id uuid
) returns table(
  id uuid,
  submission_id uuid,
  requested_by uuid,
  message text,
  requested_at timestamptz,
  expires_at timestamptz,
  fulfilled_by uuid,
  closed_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_rr public.resubmission_requests%rowtype;
begin
  if p_actor_id is null or p_workspace_id is null or p_submission_id is null or p_request_id is null then
    raise exception 'Authorized grader required';
  end if;
  if not private.can_grade_workspace(p_workspace_id, p_actor_id) then
    raise exception 'Authorized grader required';
  end if;

  select r.* into v_rr
  from public.resubmission_requests r
  join public.submissions s on s.id = r.submission_id
  where r.id = p_request_id
    and r.submission_id = p_submission_id
    and s.workspace_id = p_workspace_id
  for update of r;
  if not found then
    raise exception 'Resubmission request missing';
  end if;

  if v_rr.closed_at is null then
    update public.resubmission_requests r
    set closed_at = now()
    where r.id = v_rr.id
    returning * into v_rr;
  end if;

  return query select
    v_rr.id,
    v_rr.submission_id,
    v_rr.requested_by,
    v_rr.message,
    v_rr.requested_at,
    v_rr.expires_at,
    v_rr.fulfilled_by,
    v_rr.closed_at;
end $$;

create or replace function api.get_workspace_gradebook(
  p_actor_id uuid,
  p_workspace_id uuid
) returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_students jsonb;
  v_problems jsonb;
begin
  if p_actor_id is null or p_workspace_id is null then
    raise exception 'Authorized grader required';
  end if;
  if not private.can_grade_workspace(p_workspace_id, p_actor_id) then
    raise exception 'Authorized grader required';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'enrollmentId', gs.enrollment_id,
    'studentId', gs.student_id,
    'displayName', pr.display_name,
    'visibleProblems', gs.visible_problems,
    'completedOrGradedProblems', gs.completed_or_graded_problems,
    'gradedProblems', gs.graded_problems,
    'officiallyPassedProblems', gs.officially_passed_problems,
    'officialScoreTotal', gs.official_score_total,
    'gradedMaxPointsTotal', gs.graded_max_points_total,
    'currentMaxPointsTotal', gs.current_max_points_total,
    'reportedActiveSeconds', gs.reported_active_seconds,
    'countedAttempts', gs.counted_attempts,
    'problems', coalesce((
      select jsonb_agg(jsonb_build_object(
        'problemId', ps.problem_id,
        'snapshotId', ps.snapshot_id,
        'learningState', ps.learning_state,
        'attempts', ps.attempts,
        'countedAttempts', ps.counted_attempts,
        'reportedActiveSeconds', ps.reported_active_seconds,
        'officialScore', ps.official_score,
        'officialMaxPoints', ps.official_max_points,
        'officialPassed', ps.official_passed,
        'currentMaxPoints', ps.current_max_points,
        'latestSubmissionId', cog.submission_id
      ) order by ps.problem_id)
      from public.student_problem_summary ps
      left join public.current_official_grades cog
        on cog.enrollment_id = ps.enrollment_id
       and cog.problem_id = ps.problem_id
      where ps.enrollment_id = gs.enrollment_id
    ), '[]'::jsonb)
  ) order by pr.display_name asc, gs.enrollment_id asc), '[]'::jsonb)
  into v_students
  from public.student_grade_summary gs
  join public.enrollments e on e.id = gs.enrollment_id
  join public.profiles pr on pr.id = gs.student_id
  where gs.workspace_id = p_workspace_id
    and e.status <> 'blocked';

  select coalesce(jsonb_agg(jsonb_build_object(
    'problemId', sps.problem_id,
    'submittedStudents', count(distinct sub.enrollment_id),
    'gradedStudents', count(distinct sps.enrollment_id) filter (where sps.grade_id is not null),
    'passedStudents', count(distinct sps.enrollment_id) filter (where sps.official_passed is true),
    'averageScore', avg(sps.official_score) filter (where sps.grade_id is not null),
    'averageActiveSeconds', avg(sps.reported_active_seconds)
  ) order by sps.problem_id), '[]'::jsonb)
  into v_problems
  from public.student_problem_summary sps
  left join public.submissions sub
    on sub.enrollment_id = sps.enrollment_id
   and sub.problem_id = sps.problem_id
  where sps.workspace_id = p_workspace_id
  group by sps.problem_id;

  return jsonb_build_object(
    'workspaceId', p_workspace_id,
    'students', v_students,
    'problemStats', v_problems
  );
end $$;

create or replace function api.list_announcements(
  p_actor_id uuid,
  p_workspace_id uuid,
  p_limit integer default 50,
  p_cursor_created_at timestamptz default null,
  p_cursor_id uuid default null
) returns table(
  id uuid,
  publication_id uuid,
  author_id uuid,
  author_display_name text,
  title text,
  body text,
  created_at timestamptz,
  withdrawn_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_is_staff boolean := false;
  v_is_student boolean := false;
  v_pub_id uuid;
  v_limit integer := least(greatest(coalesce(p_limit, 50), 1), 200);
begin
  if p_actor_id is null or p_workspace_id is null then
    raise exception 'Workspace unavailable';
  end if;

  v_is_staff := private.can_edit_workspace(p_workspace_id, p_actor_id)
    or private.can_grade_workspace(p_workspace_id, p_actor_id);

  if not v_is_staff then
    select exists(
      select 1 from public.enrollments e
      where e.workspace_id = p_workspace_id
        and e.student_id = p_actor_id
        and e.status in ('active', 'completed')
    ) into v_is_student;
  end if;

  if not v_is_staff and not v_is_student then
    raise exception 'Workspace unavailable';
  end if;

  select p.id into v_pub_id
  from public.publications p
  where p.workspace_id = p_workspace_id;
  if v_pub_id is null then
    return;
  end if;

  return query
  select
    a.id,
    a.publication_id,
    a.author_id,
    pr.display_name as author_display_name,
    a.title,
    a.body,
    a.created_at,
    a.withdrawn_at
  from public.classroom_announcements a
  join public.profiles pr on pr.id = a.author_id
  where a.publication_id = v_pub_id
    and (v_is_staff or a.withdrawn_at is null)
    and (
      p_cursor_created_at is null
      or (a.created_at, a.id) < (p_cursor_created_at, p_cursor_id)
    )
  order by a.created_at desc, a.id desc
  limit v_limit + 1;
end $$;

create or replace function api.create_announcement(
  p_actor_id uuid,
  p_workspace_id uuid,
  p_title text,
  p_body text
) returns table(
  id uuid,
  publication_id uuid,
  author_id uuid,
  author_display_name text,
  title text,
  body text,
  created_at timestamptz,
  withdrawn_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_pub_id uuid;
  v_ann public.classroom_announcements%rowtype;
  v_name text;
begin
  if p_actor_id is null or p_workspace_id is null then
    raise exception 'Authorized workspace editor required';
  end if;
  if not private.can_edit_workspace(p_workspace_id, p_actor_id) then
    raise exception 'Authorized workspace editor required';
  end if;

  select p.id into v_pub_id
  from public.publications p
  where p.workspace_id = p_workspace_id;
  if v_pub_id is null then
    raise exception 'Publication missing';
  end if;

  insert into public.classroom_announcements(
    publication_id,
    author_id,
    title,
    body
  ) values (
    v_pub_id,
    p_actor_id,
    p_title,
    p_body
  )
  returning * into v_ann;

  select pr.display_name into v_name from public.profiles pr where pr.id = p_actor_id;

  return query select
    v_ann.id,
    v_ann.publication_id,
    v_ann.author_id,
    v_name,
    v_ann.title,
    v_ann.body,
    v_ann.created_at,
    v_ann.withdrawn_at;
end $$;

create or replace function api.withdraw_announcement(
  p_actor_id uuid,
  p_workspace_id uuid,
  p_announcement_id uuid
) returns table(
  id uuid,
  publication_id uuid,
  author_id uuid,
  author_display_name text,
  title text,
  body text,
  created_at timestamptz,
  withdrawn_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ann public.classroom_announcements%rowtype;
  v_name text;
begin
  if p_actor_id is null or p_workspace_id is null or p_announcement_id is null then
    raise exception 'Authorized workspace editor required';
  end if;
  if not private.can_edit_workspace(p_workspace_id, p_actor_id) then
    raise exception 'Authorized workspace editor required';
  end if;

  select a.* into v_ann
  from public.classroom_announcements a
  join public.publications p on p.id = a.publication_id
  where a.id = p_announcement_id
    and p.workspace_id = p_workspace_id
  for update of a;
  if not found then
    raise exception 'Announcement missing';
  end if;

  if v_ann.withdrawn_at is null then
    update public.classroom_announcements a
    set withdrawn_at = now()
    where a.id = v_ann.id
    returning * into v_ann;
  end if;

  select pr.display_name into v_name from public.profiles pr where pr.id = v_ann.author_id;

  return query select
    v_ann.id,
    v_ann.publication_id,
    v_ann.author_id,
    v_name,
    v_ann.title,
    v_ann.body,
    v_ann.created_at,
    v_ann.withdrawn_at;
end $$;

revoke all on function
  api.list_workspace_submissions(uuid, uuid, uuid, uuid, text, text, text, integer, bigint, uuid),
  api.get_workspace_submission_detail(uuid, uuid, uuid),
  api.get_workspace_submission_manifest(uuid, uuid, uuid),
  api.record_grading_run(uuid, uuid, uuid, uuid, text, numeric, boolean, text, uuid, jsonb, boolean),
  api.record_manual_grade(uuid, uuid, uuid, numeric, boolean, text),
  api.create_student_feedback(uuid, uuid, uuid, text, text, integer, integer),
  api.create_resubmission_request(uuid, uuid, uuid, text, timestamptz),
  api.close_resubmission_request(uuid, uuid, uuid, uuid),
  api.get_workspace_gradebook(uuid, uuid),
  api.list_announcements(uuid, uuid, integer, timestamptz, uuid),
  api.create_announcement(uuid, uuid, text, text),
  api.withdraw_announcement(uuid, uuid, uuid)
from public, anon, authenticated, service_role;

grant execute on function
  api.list_workspace_submissions(uuid, uuid, uuid, uuid, text, text, text, integer, bigint, uuid),
  api.get_workspace_submission_detail(uuid, uuid, uuid),
  api.get_workspace_submission_manifest(uuid, uuid, uuid),
  api.record_grading_run(uuid, uuid, uuid, uuid, text, numeric, boolean, text, uuid, jsonb, boolean),
  api.record_manual_grade(uuid, uuid, uuid, numeric, boolean, text),
  api.create_student_feedback(uuid, uuid, uuid, text, text, integer, integer),
  api.create_resubmission_request(uuid, uuid, uuid, text, timestamptz),
  api.close_resubmission_request(uuid, uuid, uuid, uuid),
  api.get_workspace_gradebook(uuid, uuid),
  api.list_announcements(uuid, uuid, integer, timestamptz, uuid),
  api.create_announcement(uuid, uuid, text, text),
  api.withdraw_announcement(uuid, uuid, uuid)
to service_role;
