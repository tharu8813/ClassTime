-- Phase 5D: Fix PL/pgSQL RETURNS TABLE OUT-parameter vs ON CONFLICT column ambiguity (42702)
-- in api.set_publication_state, api.set_enrollment_visibility, and api.set_problem_deadline.

create or replace function api.set_publication_state(
  p_actor_id uuid,
  p_workspace_id uuid,
  p_action text,
  p_snapshot_id uuid default null,
  p_approval_required boolean default null,
  p_join_enabled boolean default null,
  p_scheduled_start_at timestamptz default null,
  p_scheduled_end_at timestamptz default null,
  p_expected_revision bigint default null
) returns table(
  workspace_id uuid,
  publication_id uuid,
  snapshot_id uuid,
  published_draft_revision bigint,
  current_draft_revision bigint,
  settings_revision bigint,
  status text,
  is_live boolean,
  can_join boolean,
  approval_required boolean,
  join_enabled boolean,
  scheduled_start_at timestamptz,
  scheduled_end_at timestamptz,
  published_at timestamptz,
  updated_at timestamptz,
  active_students bigint,
  pending_students bigint,
  student_limit integer,
  active_join_code_id uuid,
  active_join_code_created_at timestamptz,
  active_join_code_expires_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_pub public.publications%rowtype;
  v_next_status text;
  v_next_snap uuid;
  v_next_start timestamptz;
  v_next_end timestamptz;
  v_next_pub_at timestamptz;
  v_next_approval boolean;
  v_next_join boolean;
begin
  if p_actor_id is null or p_workspace_id is null then
    raise exception 'Active workspace required';
  end if;

  if not private.can_edit_workspace(p_workspace_id, p_actor_id) then
    if not exists(select 1 from public.user_roles r where r.user_id = p_actor_id and r.role = 'teacher') then
      raise exception 'Teacher role required';
    end if;
    raise exception 'Authorized workspace editor required';
  end if;

  if p_action not in ('publish', 'unpublish', 'patch') then
    raise exception 'Invalid publication action';
  end if;

  insert into public.publications(workspace_id, status)
  values (p_workspace_id, 'offline')
  on conflict (workspace_id) do nothing;

  select * into v_pub
  from public.publications p
  where p.workspace_id = p_workspace_id
  for update;

  if p_expected_revision is not null and v_pub.settings_revision <> p_expected_revision then
    raise exception 'Current workspace revision required';
  end if;

  v_next_approval := coalesce(p_approval_required, v_pub.approval_required);
  v_next_join := coalesce(p_join_enabled, v_pub.join_enabled);

  if p_action = 'publish' then
    v_next_snap := coalesce(p_snapshot_id, v_pub.snapshot_id);
    if v_next_snap is null then
      raise exception 'Sealed snapshot required';
    end if;

    v_next_end := p_scheduled_end_at;
    if p_scheduled_start_at is not null then
      v_next_status := 'scheduled';
      v_next_start := p_scheduled_start_at;
      v_next_pub_at := null;
    else
      v_next_status := 'published';
      v_next_start := null;
      v_next_pub_at := now();
    end if;
  elsif p_action = 'unpublish' then
    v_next_status := 'offline';
    v_next_snap := v_pub.snapshot_id;
    v_next_start := null;
    v_next_end := null;
    v_next_pub_at := v_pub.published_at;
  else
    v_next_status := v_pub.status;
    v_next_snap := v_pub.snapshot_id;
    v_next_start := coalesce(p_scheduled_start_at, v_pub.scheduled_start_at);
    v_next_end := coalesce(p_scheduled_end_at, v_pub.scheduled_end_at);
    v_next_pub_at := v_pub.published_at;
  end if;

  update public.publications p
  set snapshot_id = v_next_snap,
      status = v_next_status,
      approval_required = v_next_approval,
      join_enabled = v_next_join,
      scheduled_start_at = v_next_start,
      scheduled_end_at = v_next_end,
      published_at = v_next_pub_at,
      settings_revision = v_pub.settings_revision + 1
  where p.id = v_pub.id;

  return query select * from api.get_publication_detail(p_actor_id, p_workspace_id);
end $$;

create or replace function api.set_enrollment_visibility(
  p_actor_id uuid,
  p_workspace_id uuid,
  p_enrollment_id uuid,
  p_problem_id uuid,
  p_visible boolean
) returns table(
  enrollment_id uuid,
  problem_id uuid,
  visible boolean,
  updated_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_row public.enrollment_problem_visibility%rowtype;
begin
  if p_actor_id is null or p_workspace_id is null or p_enrollment_id is null or p_problem_id is null then
    raise exception 'Enrollment missing';
  end if;

  if not private.can_edit_workspace(p_workspace_id, p_actor_id) then
    if not exists(select 1 from public.user_roles r where r.user_id = p_actor_id and r.role = 'teacher') then
      raise exception 'Teacher role required';
    end if;
    raise exception 'Authorized workspace editor required';
  end if;

  if not exists(
    select 1 from public.enrollments e
    where e.id = p_enrollment_id and e.workspace_id = p_workspace_id
  ) then
    raise exception 'Enrollment missing';
  end if;

  if not exists(
    select 1 from public.problems p
    where p.id = p_problem_id and p.workspace_id = p_workspace_id and p.deleted_at is null
  ) then
    raise exception 'Problem missing';
  end if;

  insert into public.enrollment_problem_visibility(workspace_id, enrollment_id, problem_id, visible, changed_by)
  values (p_workspace_id, p_enrollment_id, p_problem_id, p_visible, p_actor_id)
  on conflict (enrollment_id, problem_id)
  do update set visible = excluded.visible, changed_by = excluded.changed_by
  returning * into v_row;

  return query select v_row.enrollment_id, v_row.problem_id, v_row.visible, v_row.updated_at;
end $$;

create or replace function api.set_problem_deadline(
  p_actor_id uuid,
  p_workspace_id uuid,
  p_publication_id uuid,
  p_problem_id uuid,
  p_due_at timestamptz default null
) returns table(
  workspace_id uuid,
  publication_id uuid,
  problem_id uuid,
  due_at timestamptz,
  updated_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_pub_id uuid;
  v_row public.problem_deadlines%rowtype;
begin
  if p_actor_id is null or p_workspace_id is null or p_problem_id is null then
    raise exception 'Problem missing';
  end if;

  if not private.can_edit_workspace(p_workspace_id, p_actor_id) then
    if not exists(select 1 from public.user_roles r where r.user_id = p_actor_id and r.role = 'teacher') then
      raise exception 'Teacher role required';
    end if;
    raise exception 'Authorized workspace editor required';
  end if;

  select p.id into v_pub_id
  from public.publications p
  where p.workspace_id = p_workspace_id
    and (p_publication_id is null or p.id = p_publication_id);

  if v_pub_id is null then
    raise exception 'Publication missing';
  end if;

  if not exists(
    select 1 from public.problems pr
    where pr.id = p_problem_id and pr.workspace_id = p_workspace_id and pr.deleted_at is null
  ) then
    raise exception 'Problem missing';
  end if;

  if p_due_at is null then
    delete from public.problem_deadlines d
    where d.publication_id = v_pub_id
      and d.problem_id = p_problem_id;

    return query select p_workspace_id, v_pub_id, p_problem_id, null::timestamptz, now();
    return;
  end if;

  insert into public.problem_deadlines(workspace_id, publication_id, problem_id, due_at, updated_by)
  values (p_workspace_id, v_pub_id, p_problem_id, p_due_at, p_actor_id)
  on conflict (publication_id, problem_id)
  do update set due_at = excluded.due_at, updated_by = excluded.updated_by, updated_at = now()
  returning * into v_row;

  return query select v_row.workspace_id, v_row.publication_id, v_row.problem_id, v_row.due_at, v_row.updated_at;
end $$;
