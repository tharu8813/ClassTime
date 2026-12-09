-- REVIEW CANDIDATE ONLY: not a migration, not deployed.
-- #140: mandatory approval for existing and future publications.
-- Run only inside the disposable CI transaction or a reviewed local environment.
-- Existing function bodies derived from latest archived definitions (8A, 5D, 5A).
-- Promotion requires CLI-generated migration, replay, operator review, and deployment maintenance.
lock table public.publications in access exclusive mode;

create or replace function private.guard_publication()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  w public.workspaces%rowtype;
  e record;
  n bigint;
  was_live boolean := false;
  will_live boolean;
  schedule_changed boolean;
begin
  if TG_OP = 'UPDATE' then
    if (new.id, new.workspace_id) is distinct from (old.id, old.workspace_id) then
      raise exception 'Publication identity is immutable';
    end if;
    if (to_jsonb(new) - 'enrollment_revision') = (to_jsonb(old) - 'enrollment_revision') then
      return new;
    end if;
    -- A one-way approval-only tightening must also work for expired, archived or
    -- read-only publications. No other field (including the snapshot or state) may change.
    if old.approval_required is false and new.approval_required is true
       and new.settings_revision = old.settings_revision + 1
       and (to_jsonb(new) - array['approval_required','settings_revision','updated_at'])
           = (to_jsonb(old) - array['approval_required','settings_revision','updated_at']) then
      new.updated_at := now();
      return new;
    end if;
    was_live := old.status = 'published'
      and old.published_at <= now()
      and (old.scheduled_end_at is null or old.scheduled_end_at > now());
  end if;

  select * into w from public.workspaces where id = new.workspace_id;
  if not found then raise exception 'Workspace missing'; end if;

  update public.billing_accounts set publication_revision = publication_revision + 1 where id = w.billing_account_id;

  if new.status = 'offline' then
    new.updated_at := now();
    return new;
  end if;
  if w.deleted_at is not null then
    raise exception 'Deleted workspace cannot be published';
  end if;

  select * into e from public.billing_entitlements where billing_account_id = w.billing_account_id;
  if not found or e.can_write is not true then
    raise exception 'Billing account is read-only';
  end if;

  if not exists(
    select 1
    from public.publication_snapshots
    where id = new.snapshot_id
      and workspace_id = new.workspace_id
      and sealed_at is not null
  ) then
    raise exception 'Sealed snapshot required';
  end if;

  schedule_changed := new.status = 'scheduled' or new.scheduled_end_at is not null or new.scheduled_start_at is not null;
  if TG_OP = 'UPDATE' then
    schedule_changed := (new.status = 'scheduled' and old.status <> 'scheduled')
      or (new.scheduled_start_at is distinct from old.scheduled_start_at and new.scheduled_start_at is not null)
      or (new.scheduled_end_at is distinct from old.scheduled_end_at and new.scheduled_end_at is not null);
  end if;

  if schedule_changed
     and (new.status = 'scheduled' or new.scheduled_start_at is not null)
     and not private.has_effective_feature(w.billing_account_id, 'cloud.schedule_publish') then
    raise exception 'Scheduled publication requires eligible plan';
  end if;

  if schedule_changed
     and new.scheduled_end_at is not null
     and not private.has_effective_feature(w.billing_account_id, 'cloud.schedule_unpublish') then
    raise exception 'Scheduled end requires eligible plan';
  end if;

  if new.status = 'scheduled' and new.scheduled_start_at <= now() then
    raise exception 'Schedule must start in future';
  end if;

  if new.status = 'published' then
    if new.published_at > now() then raise exception 'Published timestamp cannot be in future'; end if;
    if new.scheduled_start_at is not null and new.scheduled_start_at > now() then raise exception 'Scheduled start not reached'; end if;
    if new.scheduled_end_at is not null and new.scheduled_end_at <= now() then raise exception 'Publication end already passed'; end if;
    if TG_OP = 'UPDATE'
       and old.status = 'scheduled'
       and not private.has_effective_feature(w.billing_account_id, 'cloud.schedule_publish') then
      raise exception 'Scheduled publication requires eligible plan';
    end if;
  end if;

  will_live := new.status = 'published';
  if will_live and not was_live and e.max_published_workspaces is not null then
    select count(*) into n
    from public.publications p
    join public.workspaces x on x.id = p.workspace_id
    where x.billing_account_id = w.billing_account_id
      and x.deleted_at is null
      and p.id <> new.id
      and p.status = 'published'
      and p.published_at <= now()
      and (p.scheduled_end_at is null or p.scheduled_end_at > now());
    if n >= e.max_published_workspaces then
      raise exception 'Published workspace limit exceeded';
    end if;
  end if;

  new.updated_at := now();
  return new;
end $$;

alter table public.publications alter column approval_required set default true;

-- Do not change the live/scheduled state, snapshots, codes, enrollment IDs, or student records.
update public.publications
set approval_required = true, settings_revision = settings_revision + 1
where approval_required is false;

alter table public.publications add constraint publications_teacher_approval_required check (approval_required);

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

  v_next_approval := true;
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

create or replace function api.join_publication(
  p_actor_id uuid,
  p_code_digest text
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_guard public.join_code_attempt_guards%rowtype;
  v_failed integer;
  v_locked_until timestamptz;
  v_pub record;
  v_existing public.enrollments%rowtype;
  v_result public.enrollments%rowtype;
  v_next_status text;
  v_created boolean := false;
begin
  if p_actor_id is null or p_code_digest is null or p_code_digest !~ '^[0-9a-f]{64}$' then
    raise exception 'Invalid join request';
  end if;

  if not exists(
    select 1 from public.user_roles r
    where r.user_id = p_actor_id
      and r.role = 'student'
  ) then
    raise exception 'Student role required';
  end if;

  insert into public.join_code_attempt_guards(user_id)
  values (p_actor_id)
  on conflict (user_id) do nothing;

  select * into v_guard
  from public.join_code_attempt_guards g
  where g.user_id = p_actor_id
  for update;

  if v_guard.locked_until is not null and v_guard.locked_until > now() then
    raise exception 'Join code rate limit exceeded';
  end if;

  if v_guard.locked_until is not null and v_guard.locked_until <= now() then
    v_failed := 0;
  else
    v_failed := v_guard.failed_attempts;
  end if;

  select
    p.id as publication_id,
    p.workspace_id,
    p.approval_required,
    p.snapshot_id,
    ps.is_live,
    w.title as lesson_title,
    snap.version_number
  into v_pub
  from public.join_codes jc
  join public.publications p on p.id = jc.publication_id
  join public.publication_status ps on ps.publication_id = p.id
  join public.workspaces w on w.id = p.workspace_id
  left join public.publication_snapshots snap on snap.id = p.snapshot_id
  where jc.code_digest = p_code_digest
    and jc.revoked_at is null
    and (jc.expires_at is null or jc.expires_at > now())
    and ps.can_join = true;

  if not found then
    v_failed := v_failed + 1;
    v_locked_until := case when v_failed >= 10 then now() + interval '1 hour' else null end;

    update public.join_code_attempt_guards
    set failed_attempts = v_failed,
        last_failed_at = now(),
        locked_until = v_locked_until,
        updated_at = now()
    where user_id = p_actor_id;

    return jsonb_build_object(
      'outcome', 'not_found',
      'locked', (v_locked_until is not null)
    );
  end if;

  update public.join_code_attempt_guards
  set failed_attempts = 0,
      locked_until = null,
      updated_at = now()
  where user_id = p_actor_id;

  select * into v_existing
  from public.enrollments e
  where e.publication_id = v_pub.publication_id
    and e.student_id = p_actor_id
  for update;

  if found then
    if v_existing.status in ('active', 'pending') then
      return jsonb_build_object(
        'outcome', 'existing',
        'created', false,
        'enrollment', jsonb_build_object(
          'id', v_existing.id,
          'workspace_id', v_existing.workspace_id,
          'lesson_title', v_pub.lesson_title,
          'status', v_existing.status,
          'is_live', v_pub.is_live,
          'approval_required', v_pub.approval_required,
          'snapshot_id', v_pub.snapshot_id,
          'version_number', v_pub.version_number,
          'requested_at', v_existing.requested_at,
          'approved_at', v_existing.approved_at,
          'status_changed_at', v_existing.status_changed_at
        )
      );
    end if;

    if v_existing.status = 'blocked' then
      return jsonb_build_object('outcome', 'blocked');
    end if;

    -- Re-apply from withdrawn or rejected (requested_at is immutable in guard_enrollment)
    v_next_status := 'pending';
    update public.enrollments
    set status = v_next_status
    where id = v_existing.id
    returning * into v_result;
    v_created := true;
  else
    v_next_status := 'pending';
    insert into public.enrollments(publication_id, workspace_id, student_id, status)
    values (v_pub.publication_id, v_pub.workspace_id, p_actor_id, v_next_status)
    returning * into v_result;
    v_created := true;
  end if;

  return jsonb_build_object(
    'outcome', 'joined',
    'created', v_created,
    'enrollment', jsonb_build_object(
      'id', v_result.id,
      'workspace_id', v_result.workspace_id,
      'lesson_title', v_pub.lesson_title,
      'status', v_result.status,
      'is_live', v_pub.is_live,
      'approval_required', v_pub.approval_required,
      'snapshot_id', v_pub.snapshot_id,
      'version_number', v_pub.version_number,
      'requested_at', v_result.requested_at,
      'approved_at', v_result.approved_at,
      'status_changed_at', v_result.status_changed_at
    )
  );
end $$;

-- Keep prior service-role-only execution boundaries (including default PUBLIC grant).
revoke all on function private.guard_publication() from public, anon, authenticated, service_role;
grant execute on function private.guard_publication() to service_role;
revoke all on function api.set_publication_state(uuid, uuid, text, uuid, boolean, boolean, timestamptz, timestamptz, bigint),
  api.join_publication(uuid, text) from public, anon, authenticated, service_role;
grant execute on function api.set_publication_state(uuid, uuid, text, uuid, boolean, boolean, timestamptz, timestamptz, bigint),
  api.join_publication(uuid, text) to service_role;
