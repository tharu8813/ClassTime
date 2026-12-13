-- M-LIVE: 실시간 학습 현황과 추후 채점(deferredGrading) 문제의 교사 실시간 채점.
-- 설계: docs/backend/LIVE_LEARNING_MONITOR.md
--
-- 1. student_presence: 세션 식별(다중 PC)과 접속 시각. TTL 판정은 조회 시점에 계산한다(저장 상태 없음).
-- 2. live_review_snapshots: 교사가 확인한 "특정 초안 리비전"의 불변 포인터. 학생 submissions를 만들지 않는다.
--    초안 manifest 객체는 이미 불변(storage_objects ready)이므로 복사하지 않고 참조만 고정하며,
--    storage_live_references에 추가해 정리 대상에서 제외한다.
-- 3. live_review_grades: 추가 전용 채점 이력. 최신 행이 현재 결과이며 supersedes_grade_id로 낙관적 동시성 검사.
-- 4. RPC는 모두 service_role 전용(api 스키마)이며, 교사 권한은 private.can_grade_workspace(향후 공동 교사 모델과 같은 판정),
--    학생 권한은 enrollments.student_id = actor 로 검사한다.

alter table public.student_presence
  add column session_id uuid,
  add column connected_at timestamptz not null default now();

create table public.live_review_snapshots(
 id uuid primary key default gen_random_uuid(),
 workspace_id uuid not null,
 enrollment_id uuid not null,
 problem_id uuid not null,
 snapshot_id uuid not null,
 draft_revision bigint not null check(draft_revision>0),
 object_key text not null references public.storage_objects(object_key) on delete restrict,
 sha256 text not null check(sha256 ~ '^[0-9a-f]{64}$'),
 size_bytes bigint not null check(size_bytes>=0),
 captured_by uuid not null references public.profiles(id) on delete restrict,
 captured_at timestamptz not null default now(),
 unique(enrollment_id,problem_id,draft_revision),
 unique(id,workspace_id,enrollment_id,problem_id),
 foreign key(workspace_id,enrollment_id,problem_id) references public.student_progress(workspace_id,enrollment_id,problem_id) on delete restrict,
 foreign key(workspace_id,snapshot_id) references public.publication_snapshots(workspace_id,id) on delete restrict,
 foreign key(snapshot_id,problem_id) references public.publication_snapshot_problems(snapshot_id,problem_id) on delete restrict,
 check(starts_with(object_key,'student-progress/'||workspace_id::text||'/'||enrollment_id::text||'/'||problem_id::text||'/'))
);
create index live_review_snapshots_object_idx on public.live_review_snapshots(object_key);
create index live_review_snapshots_snapshot_idx on public.live_review_snapshots(snapshot_id,problem_id);
create index live_review_snapshots_actor_idx on public.live_review_snapshots(captured_by);
comment on table public.live_review_snapshots is 'Immutable teacher-review pointer to one synced draft revision. Not a student submission; never written with student identity.';

create table public.live_review_grades(
 id bigint generated always as identity primary key,
 review_snapshot_id uuid not null,
 workspace_id uuid not null,
 enrollment_id uuid not null,
 problem_id uuid not null,
 request_id uuid not null unique,
 supersedes_grade_id bigint unique references public.live_review_grades(id) on delete restrict,
 recorded_by uuid not null references public.profiles(id) on delete restrict,
 passed boolean not null,
 score numeric(12,4) not null check(score>=0),
 max_points numeric(12,4) not null check(max_points>0 and score<=max_points),
 reason text not null default '' check(length(reason)<=2000),
 feedback text not null default '' check(length(feedback)<=20000),
 recorded_at timestamptz not null default now(),
 foreign key(review_snapshot_id,workspace_id,enrollment_id,problem_id) references public.live_review_snapshots(id,workspace_id,enrollment_id,problem_id) on delete restrict
);
create index live_review_grades_problem_idx on public.live_review_grades(enrollment_id,problem_id,id desc);
create index live_review_grades_workspace_idx on public.live_review_grades(workspace_id,id desc);
create index live_review_grades_snapshot_idx on public.live_review_grades(review_snapshot_id,workspace_id,enrollment_id,problem_id);
create index live_review_grades_actor_idx on public.live_review_grades(recorded_by);
comment on table public.live_review_grades is 'Append-only teacher result history for deferred-grading problems. Latest row per (enrollment, problem) is current.';

do $$ declare t text; begin
 foreach t in array array['live_review_snapshots','live_review_grades'] loop
  execute format('alter table public.%I enable row level security',t);
  execute format('revoke all on public.%I from public,anon,authenticated,service_role',t);
  execute format('grant select,insert on public.%I to service_role',t);
 end loop;
end $$;

create or replace view public.storage_live_references with(security_invoker=true) as
select object_key,'problem_project_nodes'::text as source from public.problem_project_nodes where object_key is not null
union all select answer_object_key,'problem_private_materials' from public.problem_private_materials where answer_object_key is not null
union all select payload_object_key,'problem_tests' from public.problem_tests
union all select object_key,'workspace_libraries' from public.workspace_libraries
union all select student_manifest_key,'publication_student' from public.publication_snapshots
union all select private_manifest_key,'publication_private' from public.publication_snapshots
union all select draft_object_key,'student_progress' from public.student_progress where draft_object_key is not null
union all select manifest_object_key,'submissions' from public.submissions
union all select details_object_key,'grading_runs' from public.grading_runs where details_object_key is not null
union all select logo_object_key,'organizations' from public.organizations where logo_object_key is not null
union all select object_key,'workspace_versions' from public.workspace_versions
union all select object_key,'student_code_versions' from public.student_code_versions
union all select object_key,'workspace_backups' from public.workspace_backups
union all select d.child_key,'manifest_dependency' from public.storage_object_dependencies d join public.storage_objects p on p.object_key=d.parent_key where p.status<>'deleted'
union all select object_key,'live_review_snapshots' from public.live_review_snapshots;

-- ---------------------------------------------------------------------------------------------
-- 학생: 접속 상태
-- ---------------------------------------------------------------------------------------------
create or replace function api.touch_student_presence(
  p_actor_id uuid,
  p_enrollment_id uuid,
  p_session_id uuid,
  p_problem_id uuid default null,
  p_closing boolean default false
) returns table(
  accepted boolean,
  other_session_active boolean,
  last_seen_at timestamptz,
  heartbeat_seconds integer,
  offline_after_seconds integer,
  latest_live_grade_id bigint
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_en public.enrollments%rowtype;
  v_existing public.student_presence%rowtype;
  v_snapshot uuid;
  v_problem uuid;
  v_other boolean := false;
  v_seen timestamptz;
begin
  if p_actor_id is null or p_enrollment_id is null or p_session_id is null then
    raise exception 'Enrollment missing';
  end if;
  select * into v_en from public.enrollments e where e.id = p_enrollment_id and e.student_id = p_actor_id;
  if not found then raise exception 'Enrollment missing'; end if;

  select * into v_existing from public.student_presence x where x.enrollment_id = v_en.id for update;

  if coalesce(p_closing, false) then
    -- 다른 PC 세션의 접속 상태는 지우지 않는다.
    delete from public.student_presence x where x.enrollment_id = v_en.id and x.session_id = p_session_id;
    return query select true, (v_existing.enrollment_id is not null and v_existing.session_id is distinct from p_session_id), now(), 25, 75, null::bigint;
    return;
  end if;

  if v_en.status = 'blocked' then raise exception 'Enrollment blocked'; end if;
  if v_en.status <> 'active' then raise exception 'Enrollment not active'; end if;

  select p.snapshot_id into v_snapshot
  from public.publication_status p
  where p.publication_id = v_en.publication_id and p.is_live;
  if not found then raise exception 'Enrollment not active'; end if;

  -- 숨김·삭제된 문제는 오류 대신 "문제 미선택"으로 기록한다.
  v_problem := case
    when p_problem_id is not null and private.learning_context_ok(v_en.workspace_id, v_en.id, p_problem_id, v_snapshot) then p_problem_id
    else null end;

  if v_existing.enrollment_id is not null then
    v_other := v_existing.session_id is distinct from p_session_id
      and v_existing.last_seen_at > now() - interval '75 seconds';
    update public.student_presence x
       set current_problem_id = v_problem,
           session_id = p_session_id,
           connected_at = case when x.session_id is distinct from p_session_id or x.last_seen_at <= now() - interval '75 seconds' then now() else x.connected_at end
     where x.enrollment_id = v_en.id
     returning x.last_seen_at into v_seen;
  else
    insert into public.student_presence(enrollment_id, workspace_id, current_problem_id, session_id, connected_at)
    values (v_en.id, v_en.workspace_id, v_problem, p_session_id, now())
    returning student_presence.last_seen_at into v_seen;
  end if;

  -- 학생은 이 값이 바뀔 때만 결과 목록을 다시 받는다(폴링 요청 절감).
  return query select true, v_other, v_seen, 25, 75,
    (select max(g.id) from public.live_review_grades g where g.enrollment_id = v_en.id);
end $$;

-- ---------------------------------------------------------------------------------------------
-- 학생: 본인 실시간 채점 결과(문제별 최신 1건)
-- ---------------------------------------------------------------------------------------------
create or replace function api.list_my_live_review_grades(
  p_actor_id uuid,
  p_enrollment_id uuid
) returns table(
  problem_id uuid,
  grade_id bigint,
  passed boolean,
  score numeric,
  max_points numeric,
  reason text,
  feedback text,
  reviewed_revision bigint,
  current_revision bigint,
  recorded_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not exists(select 1 from public.enrollments e where e.id = p_enrollment_id and e.student_id = p_actor_id) then
    raise exception 'Enrollment missing';
  end if;
  return query
  select distinct on (g.problem_id)
    g.problem_id, g.id, g.passed, g.score, g.max_points, g.reason, g.feedback,
    s.draft_revision, sp.draft_revision, g.recorded_at
  from public.live_review_grades g
  join public.live_review_snapshots s on s.id = g.review_snapshot_id
  left join public.student_progress sp on sp.enrollment_id = g.enrollment_id and sp.problem_id = g.problem_id
  where g.enrollment_id = p_enrollment_id
  order by g.problem_id, g.id desc;
end $$;

-- ---------------------------------------------------------------------------------------------
-- 교사: 실시간 학습 현황(학생 목록)
-- ---------------------------------------------------------------------------------------------
create or replace function api.get_live_learning_overview(
  p_actor_id uuid,
  p_workspace_id uuid
) returns table(
  enrollment_id uuid,
  student_display_name text,
  enrollment_status text,
  online boolean,
  last_seen_at timestamptz,
  connected_at timestamptz,
  current_problem_id uuid,
  total_problems bigint,
  started_problems bigint,
  completed_problems bigint,
  correct_problems bigint,
  incorrect_problems bigint,
  pending_review_problems bigint,
  last_draft_synced_at timestamptz,
  server_time timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not private.can_grade_workspace(p_workspace_id, p_actor_id) then
    raise exception 'Authorized workspace grader required';
  end if;
  return query
  with live as (
    select distinct on (g.enrollment_id, g.problem_id) g.enrollment_id, g.problem_id, g.passed, s.draft_revision
    from public.live_review_grades g
    join public.live_review_snapshots s on s.id = g.review_snapshot_id
    where g.workspace_id = p_workspace_id
    order by g.enrollment_id, g.problem_id, g.id desc
  ), per_problem as (
    select ps.enrollment_id, ps.problem_id, ps.learning_state, ps.draft_revision,
      coalesce(lv.passed, ps.official_passed) as effective_passed,
      (pr.deferred_grading and ps.draft_revision is not null and ps.grade_id is null
        and (lv.problem_id is null or lv.draft_revision < ps.draft_revision)) as awaiting_review
    from public.student_problem_summary ps
    join public.problems pr on pr.workspace_id = ps.workspace_id and pr.id = ps.problem_id
    left join live lv on lv.enrollment_id = ps.enrollment_id and lv.problem_id = ps.problem_id
    where ps.workspace_id = p_workspace_id
  )
  select e.id,
    coalesce(prof.display_name, ''),
    e.status,
    (e.status = 'active' and pres.last_seen_at > now() - interval '75 seconds'),
    pres.last_seen_at,
    pres.connected_at,
    case when pres.last_seen_at > now() - interval '75 seconds' then pres.current_problem_id end,
    coalesce(agg.total, 0),
    coalesce(agg.started, 0),
    coalesce(agg.completed, 0),
    coalesce(agg.correct, 0),
    coalesce(agg.incorrect, 0),
    coalesce(agg.pending, 0),
    (select max(x.updated_at) from public.student_progress x where x.enrollment_id = e.id and x.draft_object_key is not null),
    now()
  from public.enrollments e
  join public.profiles prof on prof.id = e.student_id
  left join public.student_presence pres on pres.enrollment_id = e.id
  left join lateral (
    select count(*) total,
      count(*) filter (where pp.learning_state <> 'not_started' or pp.draft_revision is not null) started,
      count(*) filter (where pp.learning_state in ('locally_passed','completed') or pp.effective_passed is not null) completed,
      count(*) filter (where pp.effective_passed is true) correct,
      count(*) filter (where pp.effective_passed is false) incorrect,
      count(*) filter (where pp.awaiting_review) pending
    from per_problem pp where pp.enrollment_id = e.id
  ) agg on true
  where e.workspace_id = p_workspace_id
    and e.status in ('active','blocked')
  order by coalesce(prof.display_name, ''), e.id;
end $$;

-- ---------------------------------------------------------------------------------------------
-- 교사: 학생 상세(문제별 진행·초안 포인터·결과)
-- ---------------------------------------------------------------------------------------------
create or replace function api.get_live_student_detail(
  p_actor_id uuid,
  p_workspace_id uuid,
  p_enrollment_id uuid
) returns table(
  problem_id uuid,
  deferred_grading boolean,
  learning_state text,
  draft_revision bigint,
  draft_object_request_id uuid,
  draft_sha256 text,
  draft_size_bytes bigint,
  draft_updated_at timestamptz,
  attempts bigint,
  counted_attempts bigint,
  max_points numeric,
  official_score numeric,
  official_passed boolean,
  live_grade_id bigint,
  live_passed boolean,
  live_score numeric,
  live_max_points numeric,
  live_reason text,
  live_feedback text,
  live_reviewed_revision bigint,
  live_recorded_at timestamptz,
  live_grade_count bigint
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not private.can_grade_workspace(p_workspace_id, p_actor_id) then
    raise exception 'Authorized workspace grader required';
  end if;
  if not exists(select 1 from public.enrollments e where e.id = p_enrollment_id and e.workspace_id = p_workspace_id) then
    raise exception 'Enrollment missing';
  end if;
  return query
  select ps.problem_id, pr.deferred_grading, ps.learning_state, x.draft_revision,
    so.request_id, x.draft_sha256, x.draft_size_bytes, x.updated_at,
    ps.attempts, ps.counted_attempts, ps.current_max_points,
    ps.official_score, ps.official_passed,
    lg.id, lg.passed, lg.score, lg.max_points, lg.reason, lg.feedback, lg.draft_revision, lg.recorded_at,
    coalesce(lg.cnt, 0)
  from public.student_problem_summary ps
  join public.problems pr on pr.workspace_id = ps.workspace_id and pr.id = ps.problem_id
  left join public.student_progress x on x.enrollment_id = ps.enrollment_id and x.problem_id = ps.problem_id
  left join public.storage_objects so on so.object_key = x.draft_object_key
  left join lateral (
    select g.id, g.passed, g.score, g.max_points, g.reason, g.feedback, s.draft_revision, g.recorded_at,
      count(*) over () as cnt
    from public.live_review_grades g
    join public.live_review_snapshots s on s.id = g.review_snapshot_id
    where g.enrollment_id = ps.enrollment_id and g.problem_id = ps.problem_id
    order by g.id desc
    limit 1
  ) lg on true
  where ps.workspace_id = p_workspace_id and ps.enrollment_id = p_enrollment_id;
end $$;

-- ---------------------------------------------------------------------------------------------
-- 교사: 문제별 채점 이력
-- ---------------------------------------------------------------------------------------------
create or replace function api.list_live_review_grades(
  p_actor_id uuid,
  p_workspace_id uuid,
  p_enrollment_id uuid,
  p_problem_id uuid
) returns table(
  grade_id bigint,
  supersedes_grade_id bigint,
  passed boolean,
  score numeric,
  max_points numeric,
  reason text,
  feedback text,
  reviewed_revision bigint,
  review_object_request_id uuid,
  review_sha256 text,
  recorded_by_name text,
  recorded_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not private.can_grade_workspace(p_workspace_id, p_actor_id) then
    raise exception 'Authorized workspace grader required';
  end if;
  return query
  select g.id, g.supersedes_grade_id, g.passed, g.score, g.max_points, g.reason, g.feedback,
    s.draft_revision, so.request_id, s.sha256, coalesce(prof.display_name, ''), g.recorded_at
  from public.live_review_grades g
  join public.live_review_snapshots s on s.id = g.review_snapshot_id
  left join public.storage_objects so on so.object_key = s.object_key
  left join public.profiles prof on prof.id = g.recorded_by
  where g.workspace_id = p_workspace_id and g.enrollment_id = p_enrollment_id and g.problem_id = p_problem_id
  order by g.id desc
  limit 100;
end $$;

-- ---------------------------------------------------------------------------------------------
-- 교사: 추후 채점 문제 결과 기록(정답·오답·점수·사유·피드백, 수정은 새 이력 행)
-- 결과 code: 'recorded' | 'replayed' | 'stale_revision' | 'grade_conflict'
-- ---------------------------------------------------------------------------------------------
create or replace function api.record_live_review_grade(
  p_actor_id uuid,
  p_workspace_id uuid,
  p_enrollment_id uuid,
  p_problem_id uuid,
  p_request_id uuid,
  p_expected_draft_revision bigint,
  p_expected_previous_grade_id bigint,
  p_passed boolean,
  p_score numeric default null,
  p_reason text default '',
  p_feedback text default ''
) returns table(
  code text,
  grade_id bigint,
  passed boolean,
  score numeric,
  max_points numeric,
  reviewed_revision bigint,
  current_revision bigint,
  current_grade_id bigint,
  recorded_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_en public.enrollments%rowtype;
  v_progress public.student_progress%rowtype;
  v_obj public.storage_objects%rowtype;
  v_existing public.live_review_grades%rowtype;
  v_latest bigint;
  v_max numeric;
  v_score numeric;
  v_snapshot uuid;
  v_grade public.live_review_grades%rowtype;
begin
  if p_request_id is null or p_expected_draft_revision is null or p_passed is null then
    raise exception 'Invalid live review request';
  end if;
  if not private.can_grade_workspace(p_workspace_id, p_actor_id) then
    raise exception 'Authorized workspace grader required';
  end if;

  select * into v_existing from public.live_review_grades g where g.request_id = p_request_id;
  if found then
    if v_existing.recorded_by <> p_actor_id or v_existing.enrollment_id <> p_enrollment_id
       or v_existing.problem_id <> p_problem_id or v_existing.passed <> p_passed then
      raise exception 'Idempotency parameter mismatch';
    end if;
    return query select 'replayed'::text, v_existing.id, v_existing.passed, v_existing.score, v_existing.max_points,
      (select s.draft_revision from public.live_review_snapshots s where s.id = v_existing.review_snapshot_id),
      null::bigint, v_existing.id, v_existing.recorded_at;
    return;
  end if;

  select * into v_en from public.enrollments e where e.id = p_enrollment_id and e.workspace_id = p_workspace_id;
  if not found then raise exception 'Enrollment missing'; end if;

  if not exists(select 1 from public.problems pr where pr.workspace_id = p_workspace_id and pr.id = p_problem_id and pr.deferred_grading) then
    raise exception 'Deferred grading problem required';
  end if;

  -- 학생 초안 저장과 같은 행 잠금으로 직렬화: 동시 채점·초안 갱신과 경쟁하지 않는다.
  select * into v_progress from public.student_progress x
   where x.enrollment_id = p_enrollment_id and x.problem_id = p_problem_id
   for update;
  if not found or v_progress.draft_object_key is null then
    raise exception 'Synced draft required';
  end if;

  select g.id into v_latest from public.live_review_grades g
   where g.enrollment_id = p_enrollment_id and g.problem_id = p_problem_id
   order by g.id desc limit 1;

  if v_progress.draft_revision <> p_expected_draft_revision then
    return query select 'stale_revision'::text, null::bigint, null::boolean, null::numeric, null::numeric,
      null::bigint, v_progress.draft_revision, v_latest, null::timestamptz;
    return;
  end if;
  if v_latest is distinct from p_expected_previous_grade_id then
    return query select 'grade_conflict'::text, null::bigint, null::boolean, null::numeric, null::numeric,
      null::bigint, v_progress.draft_revision, v_latest, null::timestamptz;
    return;
  end if;

  select sp.max_points into v_max from public.publication_snapshot_problems sp
   where sp.snapshot_id = v_progress.snapshot_id and sp.problem_id = p_problem_id;
  v_score := coalesce(p_score, case when p_passed then v_max else 0 end);
  if v_score < 0 or v_score > v_max then raise exception 'Score exceeds published maximum'; end if;

  select * into v_obj from public.storage_objects so where so.object_key = v_progress.draft_object_key and so.status = 'ready';
  if not found then raise exception 'Synced draft required'; end if;

  insert into public.live_review_snapshots(workspace_id, enrollment_id, problem_id, snapshot_id, draft_revision, object_key, sha256, size_bytes, captured_by)
  values (p_workspace_id, p_enrollment_id, p_problem_id, v_progress.snapshot_id, v_progress.draft_revision,
          v_progress.draft_object_key, v_progress.draft_sha256, v_progress.draft_size_bytes, p_actor_id)
  on conflict (enrollment_id, problem_id, draft_revision) do nothing;
  select s.id into v_snapshot from public.live_review_snapshots s
   where s.enrollment_id = p_enrollment_id and s.problem_id = p_problem_id and s.draft_revision = v_progress.draft_revision;

  insert into public.live_review_grades(review_snapshot_id, workspace_id, enrollment_id, problem_id, request_id,
    supersedes_grade_id, recorded_by, passed, score, max_points, reason, feedback)
  values (v_snapshot, p_workspace_id, p_enrollment_id, p_problem_id, p_request_id,
    v_latest, p_actor_id, p_passed, v_score, v_max, coalesce(left(p_reason, 2000), ''), coalesce(left(p_feedback, 20000), ''))
  returning * into v_grade;

  return query select 'recorded'::text, v_grade.id, v_grade.passed, v_grade.score, v_grade.max_points,
    v_progress.draft_revision, v_progress.draft_revision, v_grade.id, v_grade.recorded_at;
end $$;

do $$ declare f text; begin
 foreach f in array array[
  'api.touch_student_presence(uuid,uuid,uuid,uuid,boolean)',
  'api.list_my_live_review_grades(uuid,uuid)',
  'api.get_live_learning_overview(uuid,uuid)',
  'api.get_live_student_detail(uuid,uuid,uuid)',
  'api.list_live_review_grades(uuid,uuid,uuid,uuid)',
  'api.record_live_review_grade(uuid,uuid,uuid,uuid,uuid,bigint,bigint,boolean,numeric,text,text)'
 ] loop
  execute format('revoke all on function %s from public,anon,authenticated',f);
  execute format('grant execute on function %s to service_role',f);
 end loop;
end $$;
