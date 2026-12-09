-- M-06F (Phase 6E): restore teacher submission sorting and late/feedback badges without removing features.
-- 1. api.list_workspace_submissions: sorts by student, problem and score in addition to submission time,
--    over the whole filtered set with a keyset cursor (never per page), and returns is_late and feedback_count.
-- 2. api.get_workspace_submission_detail: adds dueAt and isLate.
-- 3. api.get_workspace_gradebook: problem cells add isLate and feedbackCount; latestSubmissionId falls back to the
--    newest submission when the cell is not graded yet.
-- Lateness is "submitted after the problem's current deadline" (same rule as private.guard_learning_record).
-- SECURITY DEFINER, search_path = '' and service_role-only execute are kept.

-- Signature and result columns change (sort keys, late/feedback badges), so the old overload is dropped first.
drop function if exists api.list_workspace_submissions(uuid, uuid, uuid, uuid, text, text, text, integer, bigint, uuid);

-- Teacher submission list sorted over the WHOLE filtered set (never per page):
-- every row gets an ascending keyset (sort_k1, sort_text, sort_k2, sort_k3, sort_id) for the chosen sort,
-- the database orders by it, and the Worker returns it as an opaque cursor for the next page.
--   submitted_desc / submitted_asc : global submission order
--   student                        : student name, then lesson/problem order, newest submission first
--   problem                        : lesson/problem order, then student name, newest submission first
--   score_desc / score_asc         : official score (ungraded last), then newest submission first
-- Unsubmitted rows (p_status = 'unsubmitted') use the same keys with student-then-problem order for the
-- time/score sorts, and (enrollment, problem) as the unique tail.
create function api.list_workspace_submissions(
  p_actor_id uuid,
  p_workspace_id uuid,
  p_problem_id uuid default null,
  p_enrollment_id uuid default null,
  p_status text default null,
  p_search text default null,
  p_sort text default 'submitted_desc',
  p_limit integer default 50,
  p_cursor_k1 numeric default null,
  p_cursor_text text default null,
  p_cursor_k2 numeric default null,
  p_cursor_k3 numeric default null,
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
  has_open_resubmission_request boolean,
  is_late boolean,
  feedback_count integer,
  sort_k1 text,
  sort_text text,
  sort_k2 text,
  sort_k3 text,
  sort_id uuid
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_limit integer := least(greatest(coalesce(p_limit, 50), 1), 200);
  v_sort text := coalesce(p_sort, 'submitted_desc');
  v_search text := nullif(btrim(coalesce(p_search, '')), '');
  v_pattern text;
  v_pub_id uuid;
  v_snap_id uuid;
  v_missing numeric := 1000000000000000;
begin
  if p_actor_id is null or p_workspace_id is null then
    raise exception 'Authorized grader required';
  end if;
  if not private.can_grade_workspace(p_workspace_id, p_actor_id) then
    raise exception 'Authorized grader required';
  end if;
  if v_sort not in ('submitted_desc', 'submitted_asc', 'student', 'problem', 'score_desc', 'score_asc') then
    raise exception 'Invalid submission list request';
  end if;
  if p_status is not null and p_status not in ('unsubmitted', 'submitted', 'pending_grading', 'graded') then
    raise exception 'Invalid submission list request';
  end if;
  if p_cursor_id is not null and (p_cursor_k1 is null or p_cursor_text is null or p_cursor_k2 is null or p_cursor_k3 is null) then
    raise exception 'Invalid submission list request';
  end if;
  -- Search is a literal substring of the display name: LIKE wildcards in the input are escaped.
  if v_search is not null then
    v_pattern := '%' || replace(replace(replace(v_search, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  end if;

  select p.id, p.snapshot_id into v_pub_id, v_snap_id
  from public.publications p
  where p.workspace_id = p_workspace_id;

  return query
  with problem_order as (
    -- Teacher's current lesson/problem order; problems no longer in the draft sort last.
    select pb.id as problem_id, (l.position::numeric * 1000000 + pb.position::numeric) as ord
    from public.problems pb
    join public.lessons l on l.id = pb.lesson_id
    where pb.workspace_id = p_workspace_id
  ),
  base_rows as (
    select
      s.enrollment_id,
      e.student_id,
      coalesce(pr.display_name, '') as student_display_name,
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
      ) as has_open_resubmission_request,
      exists(
        select 1 from public.problem_deadlines d
        where d.publication_id = e.publication_id
          and d.problem_id = s.problem_id
          and s.submitted_at > d.due_at
      ) as is_late,
      (select count(*)::integer from public.student_feedback f where f.submission_id = s.id) as feedback_count,
      coalesce(po.ord, v_missing) as problem_ord,
      po.problem_id is null as problem_missing
    from public.submissions s
    join public.enrollments e on e.id = s.enrollment_id
    join public.profiles pr on pr.id = e.student_id
    join public.publication_snapshot_problems sp
      on sp.snapshot_id = s.snapshot_id and sp.problem_id = s.problem_id
    left join problem_order po on po.problem_id = s.problem_id
    left join lateral (
      select g.id, g.score, g.passed
      from public.grades g
      where g.submission_id = s.id
      order by g.id desc
      limit 1
    ) latest_grade on true
    where p_status is distinct from 'unsubmitted'
      and s.workspace_id = p_workspace_id
      and (p_problem_id is null or s.problem_id = p_problem_id)
      and (p_enrollment_id is null or s.enrollment_id = p_enrollment_id)
      and (v_pattern is null or coalesce(pr.display_name, '') ilike v_pattern)

    union all

    select
      e.id,
      e.student_id,
      coalesce(pr.display_name, ''),
      sp.problem_id,
      null::uuid,
      v_snap_id,
      null::timestamptz,
      null::bigint,
      'unsubmitted'::text,
      null::numeric,
      sp.max_points,
      null::boolean,
      false,
      false,
      0,
      coalesce(po.ord, v_missing),
      po.problem_id is null
    from public.enrollments e
    join public.profiles pr on pr.id = e.student_id
    join public.publication_snapshot_problems sp on sp.snapshot_id = v_snap_id
    left join problem_order po on po.problem_id = sp.problem_id
    left join public.enrollment_problem_visibility v
      on v.enrollment_id = e.id and v.problem_id = sp.problem_id
    where p_status = 'unsubmitted'
      and v_pub_id is not null
      and v_snap_id is not null
      and e.workspace_id = p_workspace_id
      and e.status = 'active'
      and coalesce(v.visible, true)
      and (p_problem_id is null or sp.problem_id = p_problem_id)
      and (p_enrollment_id is null or e.id = p_enrollment_id)
      and (v_pattern is null or coalesce(pr.display_name, '') ilike v_pattern)
      and not exists(
        select 1 from public.submissions s
        where s.enrollment_id = e.id
          and s.problem_id = sp.problem_id
      )
  ),
  filtered as (
    select r.* from base_rows r
    where p_status is null or p_status = 'unsubmitted' or r.status = p_status
  ),
  keyed as (
    select
      f.*,
      -- Student identity: name, then enrollment id so equal names never interleave.
      (f.student_display_name || chr(1) || f.enrollment_id::text) as student_key,
      (case when f.problem_missing then f.problem_id::text else '' end) as problem_key
    from filtered f
  ),
  sorted as (
    select
      k.*,
      (case
        when k.submission_id is null then (case when v_sort = 'problem' then k.problem_ord else 0 end)
        when v_sort = 'submitted_desc' then -k.submission_order::numeric
        when v_sort = 'submitted_asc' then k.submission_order::numeric
        when v_sort = 'student' then 0
        when v_sort = 'problem' then k.problem_ord
        else (case when k.official_score is null then 1 else 0 end)
      end) as k1,
      (case
        when v_sort = 'student' then k.student_key || chr(1) || k.problem_key
        when v_sort = 'problem' then k.problem_key || chr(1) || k.student_key
        when k.submission_id is null then k.student_key || chr(1) || k.problem_key
        else ''
      end) as ktext,
      (case
        when k.submission_id is null then (case when v_sort = 'problem' then 0 else k.problem_ord end)
        when v_sort = 'student' then k.problem_ord
        when v_sort = 'score_desc' then -coalesce(k.official_score, 0)
        when v_sort = 'score_asc' then coalesce(k.official_score, 0)
        else 0
      end) as k2,
      (case
        when k.submission_id is null then 0
        when v_sort in ('student', 'problem', 'score_desc', 'score_asc') then -k.submission_order::numeric
        else 0
      end) as k3,
      coalesce(k.submission_id, k.problem_id) as kid
    from keyed k
  )
  select
    x.enrollment_id,
    x.student_id,
    x.student_display_name,
    x.problem_id,
    x.submission_id,
    x.snapshot_id,
    x.submitted_at,
    x.submission_order,
    x.status,
    x.official_score,
    x.max_points,
    x.official_passed,
    x.has_open_resubmission_request,
    x.is_late,
    x.feedback_count,
    x.k1::text,
    x.ktext,
    x.k2::text,
    x.k3::text,
    x.kid
  from sorted x
  where p_cursor_id is null
     or (x.k1, x.ktext collate "C", x.k2, x.k3, x.kid) > (p_cursor_k1, p_cursor_text collate "C", p_cursor_k2, p_cursor_k3, p_cursor_id)
  order by x.k1, x.ktext collate "C", x.k2, x.k3, x.kid
  limit v_limit + 1;
end $$;

revoke all on function api.list_workspace_submissions(uuid, uuid, uuid, uuid, text, text, text, integer, numeric, text, numeric, numeric, uuid) from public, anon, authenticated;
grant execute on function api.list_workspace_submissions(uuid, uuid, uuid, uuid, text, text, text, integer, numeric, text, numeric, numeric, uuid) to service_role;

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
  v_due_at timestamptz;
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

  -- Lateness uses the current deadline, like the submission guard (private.guard_learning_record).
  select d.due_at into v_due_at
  from public.problem_deadlines d
  where d.publication_id = v_en.publication_id
    and d.problem_id = v_sub.problem_id;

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
    'dueAt', v_due_at,
    'isLate', coalesce(v_sub.submitted_at > v_due_at, false),
    'officialGrade', v_official,
    'gradingRuns', v_runs,
    'grades', v_grades,
    'feedback', v_feedback,
    'resubmissionRequests', v_resubmissions
  );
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
        -- Graded cells open the officially graded submission; ungraded cells open the newest one.
        'latestSubmissionId', coalesce(cog.submission_id, ls.id),
        'isLate', coalesce(ls.submitted_at > dl.due_at, false),
        'feedbackCount', coalesce((select count(*)::integer from public.student_feedback f where f.submission_id = coalesce(cog.submission_id, ls.id)), 0)
      ) order by ps.problem_id)
      from public.student_problem_summary ps
      left join public.current_official_grades cog
        on cog.enrollment_id = ps.enrollment_id
       and cog.problem_id = ps.problem_id
      left join lateral (
        select s.id, s.submitted_at
        from public.submissions s
        where s.enrollment_id = ps.enrollment_id
          and s.problem_id = ps.problem_id
        order by s.submission_order desc
        limit 1
      ) ls on true
      left join public.problem_deadlines dl
        on dl.publication_id = e.publication_id
       and dl.problem_id = ps.problem_id
      where ps.enrollment_id = gs.enrollment_id
    ), '[]'::jsonb)
  ) order by pr.display_name asc, gs.enrollment_id asc), '[]'::jsonb)
  into v_students
  from public.student_grade_summary gs
  join public.enrollments e on e.id = gs.enrollment_id
  join public.profiles pr on pr.id = gs.student_id
  where gs.workspace_id = p_workspace_id
    and e.status <> 'blocked';

  -- Aggregate per problem first, then build the JSON array (aggregates cannot nest inside jsonb_agg).
  -- Submissions are checked with EXISTS so multiple submissions per student do not skew the averages.
  select coalesce(jsonb_agg(jsonb_build_object(
    'problemId', t.problem_id,
    'submittedStudents', t.submitted_students,
    'gradedStudents', t.graded_students,
    'passedStudents', t.passed_students,
    'averageScore', t.average_score,
    'averageActiveSeconds', t.average_active_seconds
  ) order by t.problem_id), '[]'::jsonb)
  into v_problems
  from (
    select
      sps.problem_id,
      count(distinct sps.enrollment_id) filter (where exists (
        select 1 from public.submissions sub
        where sub.enrollment_id = sps.enrollment_id
          and sub.problem_id = sps.problem_id
      )) as submitted_students,
      count(distinct sps.enrollment_id) filter (where sps.grade_id is not null) as graded_students,
      count(distinct sps.enrollment_id) filter (where sps.official_passed is true) as passed_students,
      avg(sps.official_score) filter (where sps.grade_id is not null) as average_score,
      avg(sps.reported_active_seconds) as average_active_seconds
    from public.student_problem_summary sps
    where sps.workspace_id = p_workspace_id
    group by sps.problem_id
  ) t;

  return jsonb_build_object(
    'workspaceId', p_workspace_id,
    'students', v_students,
    'problemStats', v_problems
  );
end $$;
