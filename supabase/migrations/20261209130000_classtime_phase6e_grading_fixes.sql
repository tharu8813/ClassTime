-- M-06E (Phase 6E remote E2E fixes; docs/backend/REMOTE_DEPLOYMENT_PHASE_6E.md):
-- 1. api.record_manual_grade: audit details used keys rejected by private.guard_audit_metadata
--    ("Audit metadata key not allowed"), so every manual grade override failed with 500.
-- 2. api.get_workspace_gradebook: problem statistics nested aggregates inside jsonb_agg with GROUP BY
--    (SQLSTATE 42803), so the gradebook always failed with 500.
-- Signatures, SECURITY DEFINER, search_path and grants are unchanged (create or replace keeps grants).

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
    -- private.guard_audit_metadata allows only structured, non-identifying keys (no ids, scores or pass state).
    jsonb_build_object('reason_code', 'user_requested')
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
