-- M-06B (docs/backend/PHASE_6_DATABASE_STORAGE_PLAN.md 2.2):
-- Student online learning progress, code history, attempt recording, and immutable submission RPCs.

create or replace function api.list_enrollment_progress(
  p_actor_id uuid,
  p_enrollment_id uuid
) returns table(
  problem_id uuid,
  snapshot_id uuid,
  state text,
  draft_revision bigint,
  draft_object_request_id uuid,
  draft_sha256 text,
  draft_size_bytes bigint,
  active_seconds bigint,
  attempt_limit integer,
  exhaustion_action text,
  attempts bigint,
  counted_attempts bigint,
  updated_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_en public.enrollments%rowtype;
  v_pub public.publications%rowtype;
begin
  if p_actor_id is null or p_enrollment_id is null then
    raise exception 'Enrollment missing';
  end if;

  select * into v_en
  from public.enrollments e
  where e.id = p_enrollment_id
    and e.student_id = p_actor_id;
  if not found then
    raise exception 'Enrollment missing';
  end if;

  if v_en.status = 'blocked' then
    raise exception 'Enrollment blocked';
  end if;

  select * into v_pub
  from public.publications p
  where p.id = v_en.publication_id;
  if not found or v_pub.snapshot_id is null then
    return;
  end if;

  return query
  select
    sp.problem_id,
    coalesce(x.snapshot_id, v_pub.snapshot_id) as snapshot_id,
    coalesce(x.state, 'not_started') as state,
    x.draft_revision,
    so.request_id as draft_object_request_id,
    x.draft_sha256,
    x.draft_size_bytes,
    coalesce(x.active_seconds, 0::bigint) as active_seconds,
    sp.attempt_limit,
    sp.exhaustion_action,
    coalesce(att.attempts, 0::bigint) as attempts,
    coalesce(att.counted_attempts, 0::bigint) as counted_attempts,
    x.updated_at
  from public.publication_snapshot_problems sp
  left join public.enrollment_problem_visibility v
    on v.enrollment_id = v_en.id
   and v.problem_id = sp.problem_id
  left join public.student_progress x
    on x.enrollment_id = v_en.id
   and x.problem_id = sp.problem_id
  left join public.storage_objects so
    on so.object_key = x.draft_object_key
  left join lateral (
    select
      count(*) as attempts,
      count(*) filter (where a.counted) as counted_attempts
    from public.problem_attempts a
    where a.enrollment_id = v_en.id
      and a.problem_id = sp.problem_id
  ) att on true
  where sp.snapshot_id = v_pub.snapshot_id
    and coalesce(v.visible, true)
  order by sp.problem_id;
end $$;

create or replace function api.get_student_progress(
  p_actor_id uuid,
  p_enrollment_id uuid,
  p_problem_id uuid
) returns table(
  enrollment_id uuid,
  workspace_id uuid,
  problem_id uuid,
  snapshot_id uuid,
  state text,
  draft_revision bigint,
  draft_object_request_id uuid,
  draft_sha256 text,
  draft_size_bytes bigint,
  active_seconds bigint,
  attempt_limit integer,
  exhaustion_action text,
  attempts bigint,
  counted_attempts bigint,
  updated_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_en public.enrollments%rowtype;
  v_pub public.publications%rowtype;
begin
  if p_actor_id is null or p_enrollment_id is null or p_problem_id is null then
    raise exception 'Enrollment missing';
  end if;

  select * into v_en
  from public.enrollments e
  where e.id = p_enrollment_id
    and e.student_id = p_actor_id;
  if not found then
    raise exception 'Enrollment missing';
  end if;

  if v_en.status = 'blocked' then
    raise exception 'Enrollment blocked';
  end if;

  select * into v_pub
  from public.publications p
  where p.id = v_en.publication_id;
  if not found or v_pub.snapshot_id is null then
    raise exception 'Problem missing';
  end if;

  return query
  select
    v_en.id as enrollment_id,
    v_en.workspace_id,
    sp.problem_id,
    coalesce(x.snapshot_id, v_pub.snapshot_id) as snapshot_id,
    coalesce(x.state, 'not_started') as state,
    x.draft_revision,
    so.request_id as draft_object_request_id,
    x.draft_sha256,
    x.draft_size_bytes,
    coalesce(x.active_seconds, 0::bigint) as active_seconds,
    sp.attempt_limit,
    sp.exhaustion_action,
    coalesce(att.attempts, 0::bigint) as attempts,
    coalesce(att.counted_attempts, 0::bigint) as counted_attempts,
    x.updated_at
  from public.publication_snapshot_problems sp
  left join public.enrollment_problem_visibility v
    on v.enrollment_id = v_en.id
   and v.problem_id = sp.problem_id
  left join public.student_progress x
    on x.enrollment_id = v_en.id
   and x.problem_id = sp.problem_id
  left join public.storage_objects so
    on so.object_key = x.draft_object_key
  left join lateral (
    select
      count(*) as attempts,
      count(*) filter (where a.counted) as counted_attempts
    from public.problem_attempts a
    where a.enrollment_id = v_en.id
      and a.problem_id = sp.problem_id
  ) att on true
  where sp.snapshot_id = v_pub.snapshot_id
    and sp.problem_id = p_problem_id
    and coalesce(v.visible, true);

  if not found then
    raise exception 'Problem missing';
  end if;
end $$;

create or replace function api.upsert_student_progress(
  p_actor_id uuid,
  p_enrollment_id uuid,
  p_problem_id uuid,
  p_snapshot_id uuid,
  p_expected_revision bigint default null,
  p_state text default 'in_progress',
  p_active_seconds bigint default 0,
  p_draft_object_request_id uuid default null,
  p_child_request_ids uuid[] default null,
  p_record_version boolean default false
) returns table(
  conflict boolean,
  enrollment_id uuid,
  problem_id uuid,
  snapshot_id uuid,
  state text,
  draft_revision bigint,
  draft_object_request_id uuid,
  draft_sha256 text,
  draft_size_bytes bigint,
  active_seconds bigint,
  updated_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_en public.enrollments%rowtype;
  v_existing public.student_progress%rowtype;
  v_existing_req_id uuid;
  v_draft_obj public.storage_objects%rowtype;
  v_child_id uuid;
  v_child_obj public.storage_objects%rowtype;
  v_prefix text;
  v_row public.student_progress%rowtype;
  v_history_days integer;
  v_draft_key text;
  v_draft_sha text;
  v_draft_size bigint;
begin
  if p_actor_id is null or p_enrollment_id is null or p_problem_id is null or p_snapshot_id is null then
    raise exception 'Enrollment missing';
  end if;

  select * into v_en
  from public.enrollments e
  where e.id = p_enrollment_id
    and e.student_id = p_actor_id;
  if not found then
    raise exception 'Enrollment missing';
  end if;
  if v_en.status = 'blocked' then
    raise exception 'Enrollment blocked';
  end if;
  if v_en.status <> 'active' then
    raise exception 'Enrollment not active';
  end if;

  if not private.learning_context_ok(v_en.workspace_id, v_en.id, p_problem_id, p_snapshot_id) then
    raise exception 'Current visible live problem required';
  end if;

  select * into v_existing
  from public.student_progress x
  where x.enrollment_id = v_en.id
    and x.problem_id = p_problem_id
  for update;

  if found then
    if p_expected_revision is not null and v_existing.draft_revision <> p_expected_revision then
      if v_existing.draft_object_key is not null then
        select so.request_id into v_existing_req_id
        from public.storage_objects so
        where so.object_key = v_existing.draft_object_key;
      end if;
      return query select
        true,
        v_existing.enrollment_id,
        v_existing.problem_id,
        v_existing.snapshot_id,
        v_existing.state,
        v_existing.draft_revision,
        v_existing_req_id,
        v_existing.draft_sha256,
        v_existing.draft_size_bytes,
        v_existing.active_seconds,
        v_existing.updated_at;
      return;
    end if;
  else
    if p_expected_revision is not null and p_expected_revision > 0 then
      return query select
        true,
        v_en.id,
        p_problem_id,
        p_snapshot_id,
        'not_started'::text,
        0::bigint,
        null::uuid,
        null::text,
        null::bigint,
        0::bigint,
        now();
      return;
    end if;
  end if;

  v_prefix := 'student-progress/' || v_en.workspace_id::text || '/' || v_en.id::text || '/' || p_problem_id::text || '/';

  if p_draft_object_request_id is not null then
    select * into v_draft_obj
    from public.storage_objects so
    where so.request_id = p_draft_object_request_id
      and so.workspace_id = v_en.workspace_id
      and so.purpose = 'student_draft'
      and so.status = 'ready'
      and starts_with(so.object_key, v_prefix);
    if not found then
      raise exception 'Ready storage object in matching scope required';
    end if;

    v_draft_key := v_draft_obj.object_key;
    v_draft_sha := v_draft_obj.sha256;
    v_draft_size := v_draft_obj.size_bytes;

    if p_child_request_ids is not null
      and array_length(p_child_request_ids, 1) > 0
      and not exists(select 1 from public.storage_live_references lr where lr.object_key = v_draft_key) then
      foreach v_child_id in array p_child_request_ids loop
        select * into v_child_obj
        from public.storage_objects so
        where so.request_id = v_child_id
          and so.workspace_id = v_en.workspace_id
          and so.status = 'ready';
        if not found then
          raise exception 'Ready storage object in matching scope required';
        end if;
        insert into public.storage_object_dependencies(parent_key, child_key)
        values (v_draft_key, v_child_obj.object_key)
        on conflict do nothing;
      end loop;
    end if;
  else
    v_draft_key := v_existing.draft_object_key;
    v_draft_sha := v_existing.draft_sha256;
    v_draft_size := v_existing.draft_size_bytes;
    if v_draft_key is not null then
      select so.request_id into v_existing_req_id
      from public.storage_objects so
      where so.object_key = v_draft_key;
    end if;
  end if;

  if v_existing.enrollment_id is null then
    insert into public.student_progress(
      workspace_id,
      enrollment_id,
      problem_id,
      snapshot_id,
      state,
      draft_revision,
      draft_object_key,
      draft_sha256,
      draft_size_bytes,
      active_seconds
    ) values (
      v_en.workspace_id,
      v_en.id,
      p_problem_id,
      p_snapshot_id,
      coalesce(p_state, 'in_progress'),
      1,
      v_draft_key,
      v_draft_sha,
      v_draft_size,
      greatest(coalesce(p_active_seconds, 0), 0)
    )
    returning * into v_row;
  else
    update public.student_progress x
    set snapshot_id = p_snapshot_id,
        state = coalesce(p_state, x.state),
        draft_revision = x.draft_revision + 1,
        draft_object_key = v_draft_key,
        draft_sha256 = v_draft_sha,
        draft_size_bytes = v_draft_size,
        active_seconds = greatest(x.active_seconds, coalesce(p_active_seconds, 0))
    where x.enrollment_id = v_en.id
      and x.problem_id = p_problem_id
    returning * into v_row;
  end if;

  if p_record_version and v_row.draft_object_key is not null then
    select coalesce(e.student_history_days, 0) into v_history_days
    from public.workspaces w
    join public.billing_entitlements e on e.billing_account_id = w.billing_account_id
    where w.id = v_en.workspace_id;

    if coalesce(v_history_days, 0) > 0 then
      insert into public.student_code_versions(
        workspace_id,
        enrollment_id,
        problem_id,
        snapshot_id,
        draft_revision,
        object_key,
        retain_until
      ) values (
        v_en.workspace_id,
        v_en.id,
        p_problem_id,
        p_snapshot_id,
        v_row.draft_revision,
        v_row.draft_object_key,
        now() + make_interval(days => v_history_days)
      )
      on conflict (enrollment_id, problem_id, draft_revision) do nothing;
    end if;
  end if;

  return query select
    false,
    v_row.enrollment_id,
    v_row.problem_id,
    v_row.snapshot_id,
    v_row.state,
    v_row.draft_revision,
    coalesce(p_draft_object_request_id, v_existing_req_id),
    v_row.draft_sha256,
    v_row.draft_size_bytes,
    v_row.active_seconds,
    v_row.updated_at;
end $$;

create or replace function api.list_student_code_versions(
  p_actor_id uuid,
  p_enrollment_id uuid,
  p_problem_id uuid,
  p_limit integer default 50,
  p_cursor_created_at timestamptz default null,
  p_cursor_id uuid default null
) returns table(
  id uuid,
  snapshot_id uuid,
  draft_revision bigint,
  object_request_id uuid,
  sha256 text,
  size_bytes bigint,
  created_at timestamptz,
  retain_until timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_en public.enrollments%rowtype;
  v_history_days integer;
  v_limit integer := least(greatest(coalesce(p_limit, 50), 1), 200);
begin
  if p_actor_id is null or p_enrollment_id is null or p_problem_id is null then
    raise exception 'Enrollment missing';
  end if;

  select * into v_en
  from public.enrollments e
  where e.id = p_enrollment_id
    and e.student_id = p_actor_id;
  if not found then
    raise exception 'Enrollment missing';
  end if;
  if v_en.status = 'blocked' then
    raise exception 'Enrollment blocked';
  end if;

  select coalesce(e.student_history_days, 0) into v_history_days
  from public.workspaces w
  join public.billing_entitlements e on e.billing_account_id = w.billing_account_id
  where w.id = v_en.workspace_id;

  if coalesce(v_history_days, 0) <= 0 then
    raise exception 'History not available for plan';
  end if;

  return query
  select
    v.id,
    v.snapshot_id,
    v.draft_revision,
    so.request_id as object_request_id,
    so.sha256,
    so.size_bytes,
    v.created_at,
    v.retain_until
  from public.student_code_versions v
  join public.storage_objects so on so.object_key = v.object_key
  where v.enrollment_id = v_en.id
    and v.problem_id = p_problem_id
    and (
      p_cursor_created_at is null
      or (v.created_at, v.id) < (p_cursor_created_at, p_cursor_id)
    )
  order by v.created_at desc, v.id desc
  limit v_limit + 1;
end $$;

create or replace function api.record_problem_attempt(
  p_actor_id uuid,
  p_enrollment_id uuid,
  p_problem_id uuid,
  p_snapshot_id uuid,
  p_request_id uuid,
  p_outcome text,
  p_practice boolean default false,
  p_reported_score numeric default null,
  p_duration_ms bigint default null
) returns table(
  replayed boolean,
  id uuid,
  problem_id uuid,
  snapshot_id uuid,
  outcome text,
  counted boolean,
  practice boolean,
  reported_score numeric,
  duration_ms bigint,
  recorded_at timestamptz,
  counted_attempts bigint,
  attempt_limit integer,
  remaining_attempts integer,
  exhaustion_action text
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_en public.enrollments%rowtype;
  v_existing public.problem_attempts%rowtype;
  v_counted boolean;
  v_inserted public.problem_attempts%rowtype;
  v_sp public.publication_snapshot_problems%rowtype;
  v_counted_total bigint;
  v_remaining integer;
  v_prog public.student_progress%rowtype;
begin
  if p_actor_id is null or p_enrollment_id is null or p_problem_id is null or p_snapshot_id is null or p_request_id is null then
    raise exception 'Enrollment missing';
  end if;

  select * into v_en
  from public.enrollments e
  where e.id = p_enrollment_id
    and e.student_id = p_actor_id;
  if not found then
    raise exception 'Enrollment missing';
  end if;
  if v_en.status = 'blocked' then
    raise exception 'Enrollment blocked';
  end if;
  if v_en.status <> 'active' then
    raise exception 'Enrollment not active';
  end if;

  select * into v_existing
  from public.problem_attempts a
  where a.enrollment_id = v_en.id
    and a.request_id = p_request_id;
  if found then
    if v_existing.problem_id <> p_problem_id
      or v_existing.snapshot_id <> p_snapshot_id
      or v_existing.outcome <> p_outcome
      or v_existing.practice is distinct from p_practice then
      raise exception 'Idempotency parameter mismatch';
    end if;

    select * into v_sp
    from public.publication_snapshot_problems sp
    where sp.snapshot_id = v_existing.snapshot_id
      and sp.problem_id = v_existing.problem_id;

    select count(*) into v_counted_total
    from public.problem_attempts a
    where a.enrollment_id = v_en.id
      and a.problem_id = v_existing.problem_id
      and a.counted;

    v_remaining := case
      when coalesce(v_sp.attempt_limit, 0) = 0 then null
      else greatest(v_sp.attempt_limit - v_counted_total::integer, 0)
    end;

    return query select
      true,
      v_existing.id,
      v_existing.problem_id,
      v_existing.snapshot_id,
      v_existing.outcome,
      v_existing.counted,
      v_existing.practice,
      v_existing.reported_score,
      v_existing.duration_ms,
      v_existing.recorded_at,
      v_counted_total,
      v_sp.attempt_limit,
      v_remaining,
      v_sp.exhaustion_action;
    return;
  end if;

  if not private.learning_context_ok(v_en.workspace_id, v_en.id, p_problem_id, p_snapshot_id) then
    raise exception 'Current visible live problem required';
  end if;

  select * into v_prog
  from public.student_progress x
  where x.enrollment_id = v_en.id
    and x.problem_id = p_problem_id
  for update;

  if not found then
    insert into public.student_progress(
      workspace_id,
      enrollment_id,
      problem_id,
      snapshot_id,
      state,
      draft_revision
    ) values (
      v_en.workspace_id,
      v_en.id,
      p_problem_id,
      p_snapshot_id,
      case when p_outcome = 'passed' and not p_practice then 'locally_passed' else 'in_progress' end,
      1
    );
  elsif v_prog.snapshot_id <> p_snapshot_id or (p_outcome = 'passed' and not p_practice and v_prog.state = 'in_progress') then
    update public.student_progress x
    set snapshot_id = p_snapshot_id,
        state = case when p_outcome = 'passed' and not p_practice and x.state = 'in_progress' then 'locally_passed' else x.state end,
        draft_revision = x.draft_revision + 1
    where x.enrollment_id = v_en.id
      and x.problem_id = p_problem_id;
  end if;

  v_counted := (not coalesce(p_practice, false)) and (p_outcome not in ('validation_error', 'cancelled'));

  insert into public.problem_attempts(
    workspace_id,
    enrollment_id,
    problem_id,
    snapshot_id,
    request_id,
    outcome,
    counted,
    practice,
    reported_score,
    duration_ms
  ) values (
    v_en.workspace_id,
    v_en.id,
    p_problem_id,
    p_snapshot_id,
    p_request_id,
    p_outcome,
    v_counted,
    coalesce(p_practice, false),
    p_reported_score,
    p_duration_ms
  )
  returning * into v_inserted;

  select * into v_sp
  from public.publication_snapshot_problems sp
  where sp.snapshot_id = p_snapshot_id
    and sp.problem_id = p_problem_id;

  select count(*) into v_counted_total
  from public.problem_attempts a
  where a.enrollment_id = v_en.id
    and a.problem_id = p_problem_id
    and a.counted;

  v_remaining := case
    when coalesce(v_sp.attempt_limit, 0) = 0 then null
    else greatest(v_sp.attempt_limit - v_counted_total::integer, 0)
  end;

  return query select
    false,
    v_inserted.id,
    v_inserted.problem_id,
    v_inserted.snapshot_id,
    v_inserted.outcome,
    v_inserted.counted,
    v_inserted.practice,
    v_inserted.reported_score,
    v_inserted.duration_ms,
    v_inserted.recorded_at,
    v_counted_total,
    v_sp.attempt_limit,
    v_remaining,
    v_sp.exhaustion_action;
end $$;

create or replace function api.submit(
  p_actor_id uuid,
  p_enrollment_id uuid,
  p_problem_id uuid,
  p_snapshot_id uuid,
  p_request_id uuid,
  p_manifest_request_id uuid,
  p_sha256 text,
  p_size_bytes bigint,
  p_child_request_ids uuid[] default null
) returns table(
  replayed boolean,
  id uuid,
  problem_id uuid,
  snapshot_id uuid,
  submitted_at timestamptz,
  submission_order bigint,
  manifest_request_id uuid,
  official_grade_id bigint,
  official_score numeric,
  official_max_points numeric,
  official_passed boolean,
  official_source text,
  official_recorded_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uuid_re constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  v_en public.enrollments%rowtype;
  v_existing public.submissions%rowtype;
  v_existing_req_id uuid;
  v_manifest public.storage_objects%rowtype;
  v_sub_id_text text;
  v_submission_id uuid;
  v_prefix text;
  v_prog public.student_progress%rowtype;
  v_child_id uuid;
  v_child_obj public.storage_objects%rowtype;
  v_inserted public.submissions%rowtype;
  v_grade public.current_official_grades%rowtype;
begin
  if p_actor_id is null or p_enrollment_id is null or p_problem_id is null or p_snapshot_id is null or p_request_id is null or p_manifest_request_id is null then
    raise exception 'Enrollment missing';
  end if;

  select * into v_en
  from public.enrollments e
  where e.id = p_enrollment_id
    and e.student_id = p_actor_id;
  if not found then
    raise exception 'Enrollment missing';
  end if;
  if v_en.status = 'blocked' then
    raise exception 'Enrollment blocked';
  end if;
  if v_en.status <> 'active' then
    raise exception 'Enrollment not active';
  end if;

  select * into v_existing
  from public.submissions s
  where s.enrollment_id = v_en.id
    and s.request_id = p_request_id;
  if found then
    if v_existing.problem_id <> p_problem_id
      or v_existing.snapshot_id <> p_snapshot_id
      or v_existing.manifest_sha256 <> p_sha256
      or v_existing.size_bytes <> p_size_bytes then
      raise exception 'Idempotency parameter mismatch';
    end if;

    select so.request_id into v_existing_req_id
    from public.storage_objects so
    where so.object_key = v_existing.manifest_object_key;

    select * into v_grade
    from public.current_official_grades g
    where g.submission_id = v_existing.id
    limit 1;

    return query select
      true,
      v_existing.id,
      v_existing.problem_id,
      v_existing.snapshot_id,
      v_existing.submitted_at,
      v_existing.submission_order,
      v_existing_req_id,
      v_grade.grade_id,
      v_grade.score,
      v_grade.max_points,
      v_grade.passed,
      v_grade.source,
      v_grade.recorded_at;
    return;
  end if;

  if not private.learning_context_ok(v_en.workspace_id, v_en.id, p_problem_id, p_snapshot_id) then
    raise exception 'Current visible live problem required';
  end if;

  v_prefix := 'submissions/' || v_en.workspace_id::text || '/' || v_en.id::text || '/' || p_problem_id::text || '/';

  select * into v_manifest
  from public.storage_objects so
  where so.request_id = p_manifest_request_id
    and so.workspace_id = v_en.workspace_id
    and so.purpose = 'submission'
    and so.status = 'ready'
    and so.sha256 = p_sha256
    and so.size_bytes = p_size_bytes
    and starts_with(so.object_key, v_prefix);
  if not found then
    raise exception 'Ready storage object in matching scope required';
  end if;

  v_sub_id_text := split_part(v_manifest.object_key, '/', 5);
  if v_sub_id_text !~ v_uuid_re then
    raise exception 'Student file scope mismatch';
  end if;
  v_submission_id := v_sub_id_text::uuid;

  -- Ensure student_progress exists at p_snapshot_id
  select * into v_prog
  from public.student_progress x
  where x.enrollment_id = v_en.id
    and x.problem_id = p_problem_id
  for update;

  if not found then
    insert into public.student_progress(
      workspace_id,
      enrollment_id,
      problem_id,
      snapshot_id,
      state,
      draft_revision
    ) values (
      v_en.workspace_id,
      v_en.id,
      p_problem_id,
      p_snapshot_id,
      'completed',
      1
    );
  else
    update public.student_progress x
    set snapshot_id = p_snapshot_id,
        state = 'completed',
        draft_revision = x.draft_revision + 1
    where x.enrollment_id = v_en.id
      and x.problem_id = p_problem_id;
  end if;

  -- Register manifest child dependencies BEFORE inserting submission (z_guard_manifest_scope)
  if p_child_request_ids is not null
    and array_length(p_child_request_ids, 1) > 0
    and not exists(select 1 from public.storage_live_references lr where lr.object_key = v_manifest.object_key) then
    foreach v_child_id in array p_child_request_ids loop
      select * into v_child_obj
      from public.storage_objects so
      where so.request_id = v_child_id
        and so.workspace_id = v_en.workspace_id
        and so.status = 'ready';
      if not found then
        raise exception 'Ready storage object in matching scope required';
      end if;
      insert into public.storage_object_dependencies(parent_key, child_key)
      values (v_manifest.object_key, v_child_obj.object_key)
      on conflict do nothing;
    end loop;
  end if;

  insert into public.submissions(
    id,
    workspace_id,
    enrollment_id,
    problem_id,
    snapshot_id,
    request_id,
    manifest_object_key,
    manifest_sha256,
    size_bytes
  ) values (
    v_submission_id,
    v_en.workspace_id,
    v_en.id,
    p_problem_id,
    p_snapshot_id,
    p_request_id,
    v_manifest.object_key,
    p_sha256,
    p_size_bytes
  )
  returning * into v_inserted;

  return query select
    false,
    v_inserted.id,
    v_inserted.problem_id,
    v_inserted.snapshot_id,
    v_inserted.submitted_at,
    v_inserted.submission_order,
    v_manifest.request_id,
    null::bigint,
    null::numeric,
    null::numeric,
    null::boolean,
    null::text,
    null::timestamptz;
end $$;

create or replace function api.list_my_submissions(
  p_actor_id uuid,
  p_enrollment_id uuid,
  p_problem_id uuid default null,
  p_limit integer default 50,
  p_cursor_order bigint default null
) returns table(
  id uuid,
  problem_id uuid,
  snapshot_id uuid,
  submitted_at timestamptz,
  submission_order bigint,
  manifest_request_id uuid,
  official_grade_id bigint,
  official_score numeric,
  official_max_points numeric,
  official_passed boolean,
  official_source text,
  official_recorded_at timestamptz,
  feedback_count bigint,
  has_open_resubmission_request boolean
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_en public.enrollments%rowtype;
  v_limit integer := least(greatest(coalesce(p_limit, 50), 1), 200);
begin
  if p_actor_id is null or p_enrollment_id is null then
    raise exception 'Enrollment missing';
  end if;

  select * into v_en
  from public.enrollments e
  where e.id = p_enrollment_id
    and e.student_id = p_actor_id;
  if not found then
    raise exception 'Enrollment missing';
  end if;
  if v_en.status = 'blocked' then
    raise exception 'Enrollment blocked';
  end if;

  return query
  select
    s.id,
    s.problem_id,
    s.snapshot_id,
    s.submitted_at,
    s.submission_order,
    so.request_id as manifest_request_id,
    g.grade_id as official_grade_id,
    g.score as official_score,
    g.max_points as official_max_points,
    g.passed as official_passed,
    g.source as official_source,
    g.recorded_at as official_recorded_at,
    (select count(*) from public.student_feedback f where f.submission_id = s.id) as feedback_count,
    exists(
      select 1 from public.resubmission_requests rr
      where rr.submission_id = s.id
        and rr.closed_at is null
        and (rr.expires_at is null or rr.expires_at > now())
    ) as has_open_resubmission_request
  from public.submissions s
  join public.storage_objects so on so.object_key = s.manifest_object_key
  left join public.current_official_grades g on g.submission_id = s.id
  where s.enrollment_id = v_en.id
    and (p_problem_id is null or s.problem_id = p_problem_id)
    and (p_cursor_order is null or s.submission_order < p_cursor_order)
  order by s.submission_order desc
  limit v_limit + 1;
end $$;

create or replace function api.get_my_submission(
  p_actor_id uuid,
  p_enrollment_id uuid,
  p_submission_id uuid
) returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_en public.enrollments%rowtype;
  v_sub public.submissions%rowtype;
  v_manifest_req_id uuid;
  v_official jsonb;
  v_public_tests jsonb;
  v_feedback jsonb;
  v_resubmissions jsonb;
begin
  if p_actor_id is null or p_enrollment_id is null or p_submission_id is null then
    raise exception 'Submission missing';
  end if;

  select * into v_en
  from public.enrollments e
  where e.id = p_enrollment_id
    and e.student_id = p_actor_id;
  if not found then
    raise exception 'Enrollment missing';
  end if;
  if v_en.status = 'blocked' then
    raise exception 'Enrollment blocked';
  end if;

  select * into v_sub
  from public.submissions s
  where s.id = p_submission_id
    and s.enrollment_id = v_en.id;
  if not found then
    raise exception 'Submission missing';
  end if;

  select so.request_id into v_manifest_req_id
  from public.storage_objects so
  where so.object_key = v_sub.manifest_object_key;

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

  -- Strictly exclude visibility = 'hidden' from student responses!
  select coalesce(jsonb_agg(jsonb_build_object(
    'testRef', t.test_ref,
    'outcome', t.outcome,
    'earnedPoints', t.earned_points,
    'maxPoints', t.max_points,
    'durationMs', t.duration_ms
  ) order by t.test_ref), '[]'::jsonb)
  into v_public_tests
  from (
    select r.id
    from public.grading_runs r
    where r.submission_id = v_sub.id
      and r.outcome = 'completed'
    order by r.graded_at desc
    limit 1
  ) latest_run
  join public.grading_test_results t on t.grading_run_id = latest_run.id
  where t.visibility = 'public';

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
    'enrollmentId', v_sub.enrollment_id,
    'workspaceId', v_sub.workspace_id,
    'problemId', v_sub.problem_id,
    'snapshotId', v_sub.snapshot_id,
    'submittedAt', v_sub.submitted_at,
    'order', v_sub.submission_order,
    'manifestRequestId', v_manifest_req_id,
    'sha256', v_sub.manifest_sha256,
    'sizeBytes', v_sub.size_bytes,
    'officialGrade', v_official,
    'publicTests', v_public_tests,
    'feedback', v_feedback,
    'resubmissionRequests', v_resubmissions
  );
end $$;

revoke all on function
  api.list_enrollment_progress(uuid, uuid),
  api.get_student_progress(uuid, uuid, uuid),
  api.upsert_student_progress(uuid, uuid, uuid, uuid, bigint, text, bigint, uuid, uuid[], boolean),
  api.list_student_code_versions(uuid, uuid, uuid, integer, timestamptz, uuid),
  api.record_problem_attempt(uuid, uuid, uuid, uuid, uuid, text, boolean, numeric, bigint),
  api.submit(uuid, uuid, uuid, uuid, uuid, uuid, text, bigint, uuid[]),
  api.list_my_submissions(uuid, uuid, uuid, integer, bigint),
  api.get_my_submission(uuid, uuid, uuid)
from public, anon, authenticated, service_role;

grant execute on function
  api.list_enrollment_progress(uuid, uuid),
  api.get_student_progress(uuid, uuid, uuid),
  api.upsert_student_progress(uuid, uuid, uuid, uuid, bigint, text, bigint, uuid, uuid[], boolean),
  api.list_student_code_versions(uuid, uuid, uuid, integer, timestamptz, uuid),
  api.record_problem_attempt(uuid, uuid, uuid, uuid, uuid, text, boolean, numeric, bigint),
  api.submit(uuid, uuid, uuid, uuid, uuid, uuid, text, bigint, uuid[]),
  api.list_my_submissions(uuid, uuid, uuid, integer, bigint),
  api.get_my_submission(uuid, uuid, uuid)
to service_role;
