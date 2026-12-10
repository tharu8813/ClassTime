BEGIN;
-- CLI-generated rehearsal only; not approved for deployment.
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

-- REVIEW ONLY: single classroom owner boundary; not an applied migration.
-- The private setting has no default identity. Only an authorized DB administrator
-- may configure it, separately from the Worker binding. Existing roles are not deleted.
create table private.classroom_owner (
  singleton boolean primary key default true check (singleton),
  owner_id uuid not null references public.profiles(id) on delete restrict,
  check (owner_id <> '00000000-0000-0000-0000-000000000000'::uuid)
);
alter table private.classroom_owner enable row level security;
revoke all on private.classroom_owner from public, anon, authenticated, service_role;
grant select on private.classroom_owner to service_role;
create policy classroom_owner_service_read on private.classroom_owner for select to service_role using (true);

create function private.is_classroom_owner(u uuid) returns boolean
language sql stable security invoker set search_path = '' as $$
  select exists(select 1 from private.classroom_owner o where o.singleton and o.owner_id = u)
$$;

create or replace function private.can_edit_workspace(w uuid,u uuid) returns boolean language sql security invoker set search_path='' as $$
 select private.is_classroom_owner(u) and exists(select 1 from public.workspaces x join public.billing_accounts a on a.id=x.billing_account_id
 join public.billing_entitlements e on e.billing_account_id=a.id
 where x.id=w and x.deleted_at is null and e.can_write
 and exists(select 1 from public.user_roles r where r.user_id=u and r.role='teacher')
 and ((a.scope='individual' and a.owner_user_id=u) or
 (a.scope='organization' and exists(select 1 from public.organization_members m where m.organization_id=x.organization_id and m.user_id=u and m.role='teacher' and m.revoked_at is null)
 and exists(select 1 from public.licenses l where l.billing_account_id=a.id and l.user_id=u and l.revoked_at is null)
 and (x.created_by=u or exists(select 1 from public.organization_members m where m.organization_id=x.organization_id and m.user_id=u and m.role in ('owner','admin') and m.revoked_at is null)
 or exists(select 1 from public.workspace_shares s where s.workspace_id=w and s.grantee_user_id=u and s.permission='edit' and s.revoked_at is null)))))
$$;

create or replace function private.can_grade_workspace(w uuid,u uuid) returns boolean language sql security invoker set search_path='' as $$
 select private.is_classroom_owner(u) and exists(select 1 from public.workspaces x join public.billing_accounts a on a.id=x.billing_account_id
 join public.billing_entitlements e on e.billing_account_id=a.id
 where x.id=w and x.deleted_at is null and e.can_write
 and exists(select 1 from public.user_roles r where r.user_id=u and r.role='teacher')
 and ((a.scope='individual' and a.owner_user_id=u) or
 (a.scope='organization' and exists(select 1 from public.organization_members m where m.organization_id=x.organization_id and m.user_id=u and m.role='teacher' and m.revoked_at is null)
 and exists(select 1 from public.licenses l where l.billing_account_id=a.id and l.user_id=u and l.revoked_at is null)
 and (x.created_by=u or exists(select 1 from public.organization_members m where m.organization_id=x.organization_id and m.user_id=u and m.role in ('owner','admin') and m.revoked_at is null)
 or exists(select 1 from public.workspace_shares s where s.workspace_id=w and s.grantee_user_id=u and s.permission='grade' and s.revoked_at is null)))))
$$;

create or replace function private.is_service_admin(u uuid) returns boolean language sql stable security invoker set search_path='' as $$
 select private.is_classroom_owner(u) and exists(select 1 from public.user_roles where user_id=u and role='admin')
$$;

create or replace function private.can_read_workspace(w uuid, u uuid)
returns boolean
language sql
stable
security invoker
set search_path = ''
as $$
  select private.is_classroom_owner(u) and exists(
    select 1
    from public.workspaces x
    join public.billing_accounts a on a.id = x.billing_account_id
    where x.id = w
      and x.deleted_at is null
      and exists(select 1 from public.user_roles r where r.user_id = u and r.role = 'teacher')
      and (
        (a.scope = 'individual' and a.owner_user_id = u)
        or (
          a.scope = 'organization'
          and exists(
            select 1 from public.organization_members m
            where m.organization_id = x.organization_id
              and m.user_id = u
              and m.role in ('owner', 'admin', 'teacher')
              and m.revoked_at is null
          )
          and (
            x.created_by = u
            or exists(
              select 1 from public.organization_members m
              where m.organization_id = x.organization_id
                and m.user_id = u
                and m.role in ('owner', 'admin')
                and m.revoked_at is null
            )
            or exists(
              select 1 from public.workspace_shares s
              where s.workspace_id = w
                and s.grantee_user_id = u
                and s.permission in ('edit', 'grade', 'clone')
                and s.revoked_at is null
            )
          )
        )
        or exists(
          select 1 from public.workspace_shares s
          where s.workspace_id = w
            and s.grantee_user_id = u
            and s.permission in ('edit', 'grade', 'clone')
            and s.revoked_at is null
        )
      )
  )
$$;

create or replace function private.is_workspace_owner(w uuid, u uuid)
returns boolean
language sql
stable
security invoker
set search_path = ''
as $$
  select private.is_classroom_owner(u) and exists(
    select 1
    from public.workspaces x
    join public.billing_accounts a on a.id = x.billing_account_id
    where x.id = w
      and exists(select 1 from public.user_roles r where r.user_id = u and r.role = 'teacher')
      and (
        (a.scope = 'individual' and a.owner_user_id = u)
        or (
          a.scope = 'organization'
          and (
            x.created_by = u
            or exists(
              select 1 from public.organization_members m
              where m.organization_id = x.organization_id
                and m.user_id = u
                and m.role in ('owner', 'admin')
                and m.revoked_at is null
            )
          )
        )
      )
  )
$$;

create or replace function private.can_view_workspace_enrollments(w uuid, u uuid)
returns boolean
language sql
stable
security invoker
set search_path = ''
as $$
  select private.is_classroom_owner(u) and exists(
    select 1
    from public.workspaces x
    join public.billing_accounts a on a.id = x.billing_account_id
    where x.id = w
      and x.deleted_at is null
      and exists(select 1 from public.user_roles r where r.user_id = u and r.role = 'teacher')
      and (
        (a.scope = 'individual' and a.owner_user_id = u)
        or (
          a.scope = 'organization'
          and exists(
            select 1 from public.organization_members m
            where m.organization_id = x.organization_id
              and m.user_id = u
              and m.role in ('owner', 'admin', 'teacher')
              and m.revoked_at is null
          )
          and (
            x.created_by = u
            or exists(
              select 1 from public.organization_members m
              where m.organization_id = x.organization_id
                and m.user_id = u
                and m.role in ('owner', 'admin')
                and m.revoked_at is null
            )
            or exists(
              select 1 from public.workspace_shares s
              where s.workspace_id = w
                and s.grantee_user_id = u
                and s.permission in ('edit', 'grade')
                and s.revoked_at is null
            )
          )
        )
        or exists(
          select 1 from public.workspace_shares s
          where s.workspace_id = w
            and s.grantee_user_id = u
            and s.permission in ('edit', 'grade')
            and s.revoked_at is null
        )
      )
  )
$$;

create or replace function private.can_access_storage_scope(
  p_actor_id uuid,
  p_purpose text,
  p_workspace_id uuid,
  p_organization_id uuid,
  p_billing_account_id uuid,
  p_require_write boolean
) returns boolean
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  v_ws public.workspaces%rowtype;
  v_org_id uuid;
begin
  if not private.is_classroom_owner(p_actor_id) then
    return false;
  end if;

  if p_purpose = 'organization_logo' then
    if p_workspace_id is not null then
      return false;
    end if;
    if p_organization_id is not null then
      v_org_id := p_organization_id;
    elsif p_billing_account_id is not null then
      select id into v_org_id
      from public.organizations
      where billing_account_id = p_billing_account_id
        and archived_at is null;
    end if;
    if v_org_id is null then
      return false;
    end if;
    if p_require_write then
      return exists(
        select 1 from public.organization_members m
        where m.organization_id = v_org_id
          and m.user_id = p_actor_id
          and m.role in ('owner', 'admin')
          and m.revoked_at is null
      );
    end if;
    return exists(
      select 1 from public.organization_members m
      where m.organization_id = v_org_id
        and m.user_id = p_actor_id
        and m.revoked_at is null
    );
  end if;

  if p_workspace_id is null then
    return false;
  end if;

  select * into v_ws
  from public.workspaces
  where id = p_workspace_id
    and deleted_at is null;
  if not found then
    return false;
  end if;

  -- Phase 6A: Grading artifacts are strictly restricted to authorized workspace graders.
  if p_purpose = 'grading' then
    return private.can_grade_workspace(v_ws.id, p_actor_id);
  end if;

  -- Phase 6A: Graders can read student drafts, versions, and submissions for this workspace.
  if p_purpose in ('student_draft', 'student_version', 'submission') then
    if not p_require_write and private.can_grade_workspace(v_ws.id, p_actor_id) then
      return true;
    end if;
    return false;
  end if;

  if not exists(
    select 1 from public.user_roles r
    where r.user_id = p_actor_id
      and r.role = 'teacher'
  ) then
    return false;
  end if;

  if v_ws.organization_id is null then
    if exists(
      select 1 from public.billing_accounts a
      where a.id = v_ws.billing_account_id
        and a.scope = 'individual'
        and a.owner_user_id = p_actor_id
    ) then
      return true;
    end if;
  else
    if exists(
      select 1 from public.organization_members m
      join public.licenses l
        on l.billing_account_id = v_ws.billing_account_id
       and l.user_id = p_actor_id
       and l.revoked_at is null
      where m.organization_id = v_ws.organization_id
        and m.user_id = p_actor_id
        and m.role = 'teacher'
        and m.revoked_at is null
    ) and (
      v_ws.created_by = p_actor_id
      or exists(
        select 1 from public.organization_members m
        where m.organization_id = v_ws.organization_id
          and m.user_id = p_actor_id
          and m.role in ('owner', 'admin')
          and m.revoked_at is null
      )
      or exists(
        select 1 from public.workspace_shares s
        where s.workspace_id = v_ws.id
          and s.grantee_user_id = p_actor_id
          and s.permission = 'edit'
          and s.revoked_at is null
      )
    ) then
      return true;
    end if;
  end if;

  if p_require_write then
    return false;
  end if;

  -- Non-owner read access via workspace_shares (grade or clone, or edit for read-only accounts)
  if p_purpose in ('private_material', 'publication_private') then
    return exists(
      select 1 from public.workspace_shares s
      where s.workspace_id = v_ws.id
        and s.grantee_user_id = p_actor_id
        and s.permission in ('edit', 'grade')
        and s.revoked_at is null
    );
  end if;

  return exists(
    select 1 from public.workspace_shares s
    where s.workspace_id = v_ws.id
      and s.grantee_user_id = p_actor_id
      and s.permission in ('edit', 'grade', 'clone')
      and s.revoked_at is null
  );
end $$;

create or replace function api.create_workspace(
  p_actor_id uuid,
  p_title text,
  p_description text default '',
  p_local_workspace_id text default null,
  p_organization_id uuid default null,
  p_settings jsonb default '{}'::jsonb,
  p_source_schema_version integer default null
) returns table(
  id uuid,
  title text,
  description text,
  organization_id uuid,
  local_workspace_id text,
  source_schema_version integer,
  settings jsonb,
  draft_revision bigint,
  permissions text[],
  created_at timestamptz,
  updated_at timestamptz,
  deleted_at timestamptz
)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_billing_id uuid;
  v_ws public.workspaces%rowtype;
begin
  if not private.is_classroom_owner(p_actor_id) or not exists(select 1 from public.user_roles r where r.user_id = p_actor_id and r.role = 'teacher') then
    raise exception 'Teacher role required';
  end if;

  if p_organization_id is null then
    insert into public.billing_accounts(scope, owner_user_id)
    values ('individual', p_actor_id)
    on conflict do nothing;

    select a.id into v_billing_id
    from public.billing_accounts a
    where a.scope = 'individual'
      and a.owner_user_id = p_actor_id;
  else
    select o.billing_account_id into v_billing_id
    from public.organizations o
    where o.id = p_organization_id
      and o.archived_at is null;
    if v_billing_id is null then
      raise exception 'Active organization required';
    end if;
  end if;

  insert into public.workspaces(
    billing_account_id,
    organization_id,
    created_by,
    title,
    description,
    settings,
    source_schema_version,
    legacy_id
  ) values (
    v_billing_id,
    p_organization_id,
    p_actor_id,
    p_title,
    coalesce(p_description, ''),
    coalesce(p_settings, '{}'::jsonb),
    p_source_schema_version,
    p_local_workspace_id
  )
  returning * into v_ws;

  return query select
    v_ws.id,
    v_ws.title,
    v_ws.description,
    v_ws.organization_id,
    v_ws.legacy_id,
    v_ws.source_schema_version,
    v_ws.settings,
    v_ws.draft_revision,
    private.workspace_permissions(v_ws.id, p_actor_id),
    v_ws.created_at,
    v_ws.updated_at,
    v_ws.deleted_at;
end $$;

create or replace function api.list_workspaces(
  p_actor_id uuid,
  p_organization_id uuid default null,
  p_query text default null,
  p_cursor_updated_at timestamptz default null,
  p_cursor_id uuid default null,
  p_limit integer default 50
) returns table(
  id uuid,
  title text,
  description text,
  organization_id uuid,
  local_workspace_id text,
  source_schema_version integer,
  settings jsonb,
  draft_revision bigint,
  permissions text[],
  created_at timestamptz,
  updated_at timestamptz,
  deleted_at timestamptz
)
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  v_limit integer := greatest(1, least(coalesce(p_limit, 50), 200));
  v_q text := nullif(btrim(coalesce(p_query, '')), '');
  v_escaped text;
begin
  if not private.is_classroom_owner(p_actor_id) or not exists(select 1 from public.user_roles r where r.user_id = p_actor_id and r.role = 'teacher') then
    raise exception 'Teacher role required';
  end if;

  if v_q is not null then
    v_escaped := replace(replace(replace(v_q, '\', '\\'), '%', '\%'), '_', '\_');
  end if;

  return query
  select
    w.id,
    w.title,
    w.description,
    w.organization_id,
    w.legacy_id,
    w.source_schema_version,
    w.settings,
    w.draft_revision,
    private.workspace_permissions(w.id, p_actor_id),
    w.created_at,
    w.updated_at,
    w.deleted_at
  from public.workspaces w
  where w.deleted_at is null
    and private.can_read_workspace(w.id, p_actor_id)
    and (p_organization_id is null or w.organization_id = p_organization_id)
    and (v_escaped is null or w.title ilike ('%' || v_escaped || '%') escape '\')
    and (
      p_cursor_updated_at is null
      or (w.updated_at, w.id) < (p_cursor_updated_at, p_cursor_id)
    )
  order by w.updated_at desc, w.id desc
  limit v_limit + 1;
end $$;

revoke all on function private.is_classroom_owner(uuid),
  private.can_edit_workspace(uuid,uuid),
  private.can_grade_workspace(uuid,uuid),
  private.is_service_admin(uuid),
  private.can_read_workspace(uuid,uuid),
  private.is_workspace_owner(uuid,uuid),
  private.can_view_workspace_enrollments(uuid,uuid),
  private.can_access_storage_scope(uuid,text,uuid,uuid,uuid,boolean),
  api.create_workspace(uuid,text,text,text,uuid,jsonb,integer),
  api.list_workspaces(uuid,uuid,text,timestamptz,uuid,integer) from public, anon, authenticated, service_role;
grant execute on function private.is_classroom_owner(uuid),
  private.can_edit_workspace(uuid,uuid),
  private.can_grade_workspace(uuid,uuid),
  private.is_service_admin(uuid),
  private.can_read_workspace(uuid,uuid),
  private.is_workspace_owner(uuid,uuid),
  private.can_view_workspace_enrollments(uuid,uuid),
  private.can_access_storage_scope(uuid,text,uuid,uuid,uuid,boolean),
  api.create_workspace(uuid,text,text,text,uuid,jsonb,integer),
  api.list_workspaces(uuid,uuid,text,timestamptz,uuid,integer) to service_role;

-- Service-role-only identity agreement check for the Worker. Return only a
-- boolean, never the configured UUID. The caller must use the verified JWT
-- subject after the server-binding check, not an ID supplied by the request.
create function api.classroom_owner_matches(p_actor_id uuid)
returns boolean
language sql
stable
security invoker
set search_path = ''
as $$
  select private.is_classroom_owner(p_actor_id)
$$;
revoke all on function api.classroom_owner_matches(uuid) from public, anon, authenticated, service_role;
grant execute on function api.classroom_owner_matches(uuid) to service_role;

COMMIT;
