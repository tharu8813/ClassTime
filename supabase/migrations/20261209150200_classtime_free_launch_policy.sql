-- Phase 8A: Free open launch policy override, server-side usage limits, and retention cleanup RPCs.
-- Preserves all existing public.plans, public.plan_features, and public.subscriptions rows intact.

-- 1. Feature flag (free_launch_mode = true by default during free open launch; payment_checkout stays false).
-- Bootstrap one new flag as schema owner, before any operator exists. The DO statement
-- is atomic and holds the table DDL lock; normal runtime writes retain the admin guard.
do $seed$
begin
  alter table public.service_feature_flags disable trigger guard_service_flag;
  insert into public.service_feature_flags(code, description, enabled)
  values ('free_launch_mode', '무료 온라인 우선 공개 정책 오버라이드', true)
  on conflict (code) do nothing;
  alter table public.service_feature_flags enable trigger guard_service_flag;
end $seed$;

-- 2. Configurable launch policy tables (server-only, RLS enabled).
create table if not exists public.service_launch_policies(
  code text primary key check(code ~ '^[a-z][a-z0-9_]{1,63}$'),
  active boolean not null default true,
  launch_notice text not null check(length(btrim(launch_notice)) > 0),
  max_workspaces integer check(max_workspaces is null or max_workspaces >= 0),
  max_published_workspaces integer check(max_published_workspaces is null or max_published_workspaces >= 0),
  max_students_per_workspace integer check(max_students_per_workspace is null or max_students_per_workspace >= 0),
  storage_bytes bigint not null check(storage_bytes >= 0),
  max_workspace_storage_bytes bigint check(max_workspace_storage_bytes is null or max_workspace_storage_bytes >= 0),
  max_file_bytes bigint check(max_file_bytes is null or max_file_bytes >= 0),
  workspace_history_days integer not null check(workspace_history_days >= 0),
  student_history_days integer not null check(student_history_days >= 0),
  trash_retention_days integer not null check(trash_retention_days >= 0),
  backup_retention_days integer not null check(backup_retention_days >= 0),
  submission_retention_days integer check(submission_retention_days is null or submission_retention_days >= 0),
  updated_at timestamptz not null default now()
);

create table if not exists public.service_launch_policy_features(
  policy_code text not null references public.service_launch_policies(code) on delete cascade,
  feature_code text not null references public.features(code) on delete restrict,
  enabled boolean not null default true,
  primary key(policy_code, feature_code)
);

alter table public.service_launch_policies enable row level security;
alter table public.service_launch_policy_features enable row level security;

revoke all on public.service_launch_policies, public.service_launch_policy_features from public, anon, authenticated;
grant select, insert, update on public.service_launch_policies, public.service_launch_policy_features to service_role;

comment on table public.service_launch_policies is 'Server-only free open launch quota & notice overrides applied when service_feature_flags.free_launch_mode = true.';
comment on table public.service_launch_policy_features is 'Server-only feature codes enabled during free_launch_mode without mutating public.plan_features.';

-- Seed recommended defaults from docs/backend/FREE_LAUNCH_POLICY.md §4.2 & §5.1.
insert into public.service_launch_policies(
  code,
  active,
  launch_notice,
  max_workspaces,
  max_published_workspaces,
  max_students_per_workspace,
  storage_bytes,
  max_workspace_storage_bytes,
  max_file_bytes,
  workspace_history_days,
  student_history_days,
  trash_retention_days,
  backup_retention_days,
  submission_retention_days
) values (
  'free_open_launch',
  true,
  '현재 ClassTime 2.0은 정식 출시 기념 무료 공개 기간으로 운영 중이며, 모든 주요 수업·채점·동기화 기능을 결제 없이 이용하실 수 있습니다. 서비스 안정화를 위해 계정별 저장 용량 및 동시 운영 수업 수에는 기본 한도가 적용됩니다. 추후 유료 요금제 또는 정책 변경이 도입될 경우 최소 30일 전에 공지하며, 로컬 수업 파일(.classtime/.classworkspace) 및 기존 학습 기록은 안전하게 보존됩니다.',
  null,
  5,
  40,
  200000000,
  50000000,
  10000000,
  14,
  14,
  14,
  30,
  180
)
on conflict (code) do nothing;

insert into public.service_launch_policy_features(policy_code, feature_code, enabled)
values
  ('free_open_launch', 'grading.hidden_tests', true),
  ('free_open_launch', 'grading.database_tests', true),
  ('free_open_launch', 'grading.custom_rules', true),
  ('free_open_launch', 'grading.resource_limit_settings', true),
  ('free_open_launch', 'authoring.database', true),
  ('free_open_launch', 'authoring.external_ide', true),
  ('free_open_launch', 'authoring.required_gui_controls', true),
  ('free_open_launch', 'cloud.schedule_publish', true),
  ('free_open_launch', 'cloud.schedule_unpublish', true),
  ('free_open_launch', 'history.workspace_history', true),
  ('free_open_launch', 'history.restore_version', true),
  ('free_open_launch', 'history.compare_versions', true),
  ('free_open_launch', 'history.student_history', true),
  ('free_open_launch', 'history.restore_student_code', true),
  ('free_open_launch', 'ai.lesson_generation', true),
  ('free_open_launch', 'ai.workspace_generation', true),
  ('free_open_launch', 'ai.code_relationship', true)
on conflict (policy_code, feature_code) do nothing;

-- 3. Private helpers for free_launch_mode evaluation.
create or replace function private.is_free_launch_mode()
returns boolean
language sql
security invoker
set search_path = ''
as $$
  select exists(
    select 1
    from public.service_feature_flags f
    where f.code = 'free_launch_mode'
      and f.enabled = true
  );
$$;

create or replace function private.has_effective_feature(
  p_billing_account_id uuid,
  p_feature_code text
) returns boolean
language sql
security invoker
set search_path = ''
as $$
  select exists(
    select 1
    from public.billing_entitlements e
    where e.billing_account_id = p_billing_account_id
      and e.can_write = true
      and (
        exists(
          select 1
          from public.plan_features pf
          where pf.plan_code = e.effective_plan_code
            and pf.feature_code = p_feature_code
            and pf.enabled = true
        )
        or (
          private.is_free_launch_mode()
          and exists(
            select 1
            from public.service_launch_policies lp
            join public.service_launch_policy_features lpf
              on lpf.policy_code = lp.code
            where lp.code = 'free_open_launch'
              and lp.active = true
              and lpf.feature_code = p_feature_code
              and lpf.enabled = true
          )
        )
      )
  );
$$;

revoke all on function private.is_free_launch_mode(), private.has_effective_feature(uuid, text) from public, anon, authenticated;
grant execute on function private.is_free_launch_mode(), private.has_effective_feature(uuid, text) to service_role;

-- 4. Update public.billing_entitlements view (preserves exact column names & types).
create or replace view public.billing_entitlements with(security_invoker=true) as
with candidates as (
  select
    a.id as billing_account_id,
    a.scope,
    a.owner_user_id,
    s.id as subscription_id,
    s.plan_code,
    s.source,
    s.billing_cycle,
    s.period_start,
    s.period_end,
    s.cancel_at_period_end,
    case
      when s.status = 'past_due' and not s.cancel_at_period_end then greatest(s.period_end, s.payment_grace_until)
      else s.period_end
    end as scheduled_end,
    s.ended_at,
    s.status
  from public.billing_accounts a
  left join lateral (
    select x.*
    from public.subscriptions x
    where x.billing_account_id = a.id
      and x.period_start <= now()
    order by (x.closed_at is null) desc, x.period_start desc, x.created_at desc, x.id desc
    limit 1
  ) s on true
), resolved as (
  select
    c.*,
    least(c.scheduled_end, coalesce(c.ended_at, c.scheduled_end)) as access_end,
    case
      when c.scope = 'organization' and exists (select 1 from public.organizations o where o.billing_account_id = c.billing_account_id and o.archived_at is not null) then 'read_only'
      when c.status in ('active', 'past_due') and now() < least(c.scheduled_end, coalesce(c.ended_at, c.scheduled_end)) then 'active'
      when c.scope = 'organization' and c.status <> 'revoked' and now() < least(c.scheduled_end, coalesce(c.ended_at, c.scheduled_end)) + interval '720 hours' then 'organization_grace'
      when c.scope = 'organization' then 'read_only'
      else 'free'
    end as access_state
  from candidates c
), effective as (
  select
    r.*,
    case
      when r.access_state in ('active', 'organization_grace') then r.plan_code
      when r.scope = 'individual' then 'free'
      else 'education'
    end as effective_plan_code
  from resolved r
), launch as (
  select lp.*
  from public.service_launch_policies lp
  where lp.code = 'free_open_launch'
    and lp.active = true
    and exists(
      select 1
      from public.service_feature_flags ff
      where ff.code = 'free_launch_mode'
        and ff.enabled = true
    )
  limit 1
)
select
  e.billing_account_id,
  e.scope,
  e.owner_user_id,
  e.subscription_id,
  e.access_state,
  e.effective_plan_code,
  e.access_end,
  e.source,
  e.billing_cycle,
  p.teacher_seats + coalesce(x.seats, 0) as teacher_seats,
  case
    when l.code is not null and e.scope = 'individual' and e.access_state = 'free' then l.max_published_workspaces::numeric
    when p.max_published_workspaces is null then null
    else p.max_published_workspaces + coalesce(x.published, 0)
  end as max_published_workspaces,
  case
    when l.code is not null and e.scope = 'individual' and e.access_state = 'free' then l.max_students_per_workspace::numeric
    when p.max_students_per_workspace is null then null
    else p.max_students_per_workspace + coalesce(x.students, 0)
  end as max_students_per_workspace,
  case
    when l.code is not null and e.scope = 'individual' and e.access_state = 'free' then l.storage_bytes::numeric
    else p.storage_bytes + coalesce(x.storage, 0)
  end as storage_bytes,
  case
    when l.code is not null and e.scope = 'individual' and e.access_state = 'free' then l.workspace_history_days::numeric
    else p.workspace_history_days + coalesce(x.workspace_history, 0)
  end as workspace_history_days,
  case
    when l.code is not null and e.scope = 'individual' and e.access_state = 'free' then l.student_history_days::numeric
    else p.student_history_days + coalesce(x.student_history, 0)
  end as student_history_days,
  case
    when l.code is not null and e.scope = 'individual' and e.access_state = 'free' then l.trash_retention_days::numeric
    else p.trash_retention_days + coalesce(x.trash, 0)
  end as trash_retention_days,
  case
    when l.code is not null and e.scope = 'individual' and e.access_state = 'free' then l.backup_retention_days
    else p.backup_retention_days
  end as backup_retention_days,
  case
    when l.code is not null and e.scope = 'individual' and e.access_state = 'free' then l.submission_retention_days
    else p.submission_retention_days
  end as submission_retention_days,
  (e.access_state = 'active' and e.source = 'paid' and p.addons_allowed and now() < e.period_end and not e.cancel_at_period_end) as can_purchase_addons,
  (e.access_state <> 'read_only') as can_write
from effective e
join public.plans p on p.code = e.effective_plan_code
left join launch l on true
left join lateral (
  select
    sum(d.increment::numeric * a.quantity) filter(where d.metric = 'teacher_seats') seats,
    sum(d.increment::numeric * a.quantity) filter(where d.metric = 'published_workspaces') published,
    sum(d.increment::numeric * a.quantity) filter(where d.metric = 'students_per_workspace') students,
    sum(d.increment::numeric * a.quantity) filter(where d.metric = 'storage_bytes') storage,
    sum(d.increment::numeric * a.quantity) filter(where d.metric = 'workspace_history_days') workspace_history,
    sum(d.increment::numeric * a.quantity) filter(where d.metric = 'student_history_days') student_history,
    sum(d.increment::numeric * a.quantity) filter(where d.metric = 'trash_retention_days') trash
  from public.subscription_addons a
  join public.addons d on d.code = a.addon_code
  where e.access_state in ('active', 'organization_grace')
    and e.source = 'paid'
    and a.subscription_id = e.subscription_id
    and a.period_start <= now()
    and (a.revoked_at is null or a.revoked_at > now())
    and now() < case
      when not a.cancel_at_period_end and a.period_end = e.period_end and e.access_state = 'active' then greatest(a.period_end, e.access_end)
      else a.period_end
    end
) x on true;

revoke all on public.billing_entitlements from public, anon, authenticated;
grant select on public.billing_entitlements to service_role;

-- 5. Update DB guard triggers so free_launch_mode overrides features & enforces workspace/file/workspace-storage limits atomically.
create or replace function private.guard_problem_project_child()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  k text;
  v_billing_id uuid;
begin
  select problem_type into k
  from public.problems
  where id = new.problem_id
    and workspace_id = new.workspace_id
    and deleted_at is null
  for update;
  if not found or k not in ('console', 'method', 'class') then
    raise exception 'Active code problem required';
  end if;

  if TG_TABLE_NAME = 'problem_project_nodes' then
    if exists(
      select 1
      from public.problem_project_nodes n
      where n.problem_id = new.problem_id
        and n.id <> new.id
        and (
          (n.node_type = 'file' and starts_with(lower(new.path), lower(n.path) || '/'))
          or (new.node_type = 'file' and starts_with(lower(n.path), lower(new.path) || '/'))
        )
    ) then
      raise exception 'Project file/folder path collision';
    end if;
  end if;

  if TG_TABLE_NAME = 'problem_tests' then
    if new.visibility = 'hidden' then
      select w.billing_account_id into v_billing_id
      from public.workspaces w
      where w.id = new.workspace_id;
      if v_billing_id is null or not private.has_effective_feature(v_billing_id, 'grading.hidden_tests') then
        if TG_OP = 'INSERT' then
          raise exception 'Hidden tests require eligible plan';
        end if;
        if new is distinct from old then
          raise exception 'Hidden test editing requires eligible plan';
        end if;
      end if;
    end if;
  end if;

  return new;
end $$;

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

create or replace function private.guard_workspace_owner()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  a public.billing_accounts%rowtype;
  o uuid;
  e record;
  v_max_workspaces integer;
  v_active_workspaces bigint;
begin
  if TG_OP = 'UPDATE' then
    if (new.id, new.billing_account_id, new.organization_id, new.created_by) is distinct from (old.id, old.billing_account_id, old.organization_id, old.created_by) then
      raise exception 'Workspace ownership is immutable';
    end if;
    if new.draft_revision < old.draft_revision then
      raise exception 'Workspace revision cannot decrease';
    end if;
    return new;
  end if;

  select * into a from public.billing_accounts where id = new.billing_account_id for update;
  if not found then raise exception 'Billing account missing'; end if;

  if a.scope = 'individual' then
    if new.organization_id is not null or new.created_by is distinct from a.owner_user_id then
      raise exception 'Invalid personal workspace owner';
    end if;
    if not exists(select 1 from public.user_roles where user_id = new.created_by and role = 'teacher') then
      raise exception 'Teacher role required';
    end if;
  else
    select id into o from public.organizations where billing_account_id = a.id and archived_at is null;
    if o is null or new.organization_id is distinct from o then
      raise exception 'Invalid organization workspace owner';
    end if;
    if not exists(
      select 1 from public.organization_members
      where organization_id = o and user_id = new.created_by and role = 'teacher' and revoked_at is null
    ) or not exists(
      select 1 from public.licenses
      where billing_account_id = a.id and user_id = new.created_by and revoked_at is null
    ) then
      raise exception 'Licensed institution teacher required';
    end if;
  end if;

  select * into e from public.billing_entitlements where billing_account_id = a.id;
  if not found or e.can_write is not true then
    raise exception 'Billing account is read-only';
  end if;

  if private.is_free_launch_mode() and e.scope = 'individual' and e.access_state = 'free' then
    select lp.max_workspaces into v_max_workspaces
    from public.service_launch_policies lp
    where lp.code = 'free_open_launch' and lp.active = true;
  else
    select p.max_workspaces into v_max_workspaces
    from public.plans p
    where p.code = e.effective_plan_code;
  end if;

  if v_max_workspaces is not null then
    select count(*) into v_active_workspaces
    from public.workspaces w
    where w.billing_account_id = a.id
      and w.deleted_at is null;
    if v_active_workspaces >= v_max_workspaces then
      raise exception 'Workspace limit exceeded';
    end if;
  end if;

  return new;
end $$;

create or replace function private.guard_storage_object()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  e record;
  u record;
  lp public.service_launch_policies%rowtype;
  v_ws_used bigint;
begin
  if TG_OP = 'INSERT' then
    if new.status <> 'reserved' or new.reservation_expires_at <= now() or new.verified_at is not null then
      raise exception 'New object requires active reservation';
    end if;
    update public.billing_accounts set storage_revision = storage_revision + 1 where id = new.billing_account_id;
    if not found then raise exception 'Billing account missing'; end if;

    select * into e from public.billing_entitlements where billing_account_id = new.billing_account_id;
    select greatest(e.storage_bytes - coalesce(sum(case when o.status = 'ready' then o.size_bytes when o.status = 'reserved' then o.reserved_bytes when o.status = 'delete_pending' then coalesce(o.size_bytes, o.reserved_bytes) else 0 end), 0), 0) as available_bytes into u
    from public.storage_objects o where o.billing_account_id = new.billing_account_id and o.status <> 'deleted';
    if e.can_write is not true then raise exception 'Billing account is read-only'; end if;

    if private.is_free_launch_mode() and e.scope = 'individual' and e.access_state = 'free' then
      select * into lp
      from public.service_launch_policies
      where code = 'free_open_launch' and active = true;
      if found then
        if lp.max_file_bytes is not null and new.reserved_bytes > lp.max_file_bytes then
          raise exception 'File size limit exceeded';
        end if;
        if new.workspace_id is not null and lp.max_workspace_storage_bytes is not null and new.reserved_bytes > 0 then
          select coalesce(sum(case when so.status in ('ready', 'delete_pending') then coalesce(so.size_bytes, so.reserved_bytes) else so.reserved_bytes end), 0)
            into v_ws_used
          from public.storage_objects so
          where so.workspace_id = new.workspace_id
            and so.billing_account_id = new.billing_account_id
            and so.status <> 'deleted';
          if v_ws_used + new.reserved_bytes > lp.max_workspace_storage_bytes then
            raise exception 'Workspace storage quota exceeded';
          end if;
        end if;
      end if;
    end if;

    if new.reserved_bytes > 0 and new.reserved_bytes > u.available_bytes then
      raise exception 'Storage quota exceeded';
    end if;
    if new.purpose = 'organization_logo' and not exists(select 1 from public.organizations where billing_account_id = new.billing_account_id and archived_at is null) then
      raise exception 'Active organization required';
    end if;
    if new.workspace_id is not null and not exists(select 1 from public.workspaces where id = new.workspace_id and billing_account_id = new.billing_account_id and deleted_at is null) then
      raise exception 'Active workspace required';
    end if;
    return new;
  end if;

  if (new.object_key, new.billing_account_id, new.workspace_id, new.request_id, new.purpose, new.reserved_bytes, new.created_at, new.reservation_expires_at)
     is distinct from (old.object_key, old.billing_account_id, old.workspace_id, old.request_id, old.purpose, old.reserved_bytes, old.created_at, old.reservation_expires_at) then
    raise exception 'Storage object identity is immutable';
  end if;

  if old.status = 'reserved' and new.status = 'ready' then
    if old.reservation_expires_at <= now() then raise exception 'Upload reservation expired'; end if;
    if new.size_bytes is null or new.sha256 is null then raise exception 'Verified size and hash required'; end if;
    new.verified_at := now();
    return new;
  end if;

  if (new.size_bytes, new.sha256, new.verified_at) is distinct from (old.size_bytes, old.sha256, old.verified_at) then
    raise exception 'Verified object metadata is immutable';
  end if;

  if old.status in ('reserved', 'ready') and new.status = 'delete_pending' then
    if old.status = 'reserved' and old.reservation_expires_at > now() then raise exception 'Reservation still active'; end if;
    if old.status = 'ready' and old.verified_at > now() - interval '24 hours' then raise exception 'Object cleanup grace period active'; end if;
    if exists(select 1 from public.storage_live_references where object_key = old.object_key) then raise exception 'Object is still referenced'; end if;
    new.delete_requested_at := now();
    return new;
  end if;

  if old.status = 'delete_pending' and new.status = 'deleted' then
    if new.delete_requested_at is distinct from old.delete_requested_at then raise exception 'Deletion request is immutable'; end if;
    if exists(select 1 from public.storage_live_references where object_key = old.object_key) then raise exception 'Object is still referenced'; end if;
    new.deleted_at := now();
    return new;
  end if;

  raise exception 'Invalid storage state transition';
end $$;

-- 6. Automatic storage retention cleanup RPCs (flag-gated by automatic_storage_cleanup).
create or replace function api.run_storage_retention_cleanup(
  p_batch_limit integer default 100
) returns table(
  skipped boolean,
  reason text,
  pruned_workspace_versions integer,
  pruned_student_versions integer,
  pruned_workspace_backups integer,
  marked_delete_pending integer,
  object_keys_to_delete text[]
)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_limit integer := greatest(1, least(coalesce(p_batch_limit, 100), 500));
  v_ws_ver integer := 0;
  v_st_ver integer := 0;
  v_bk integer := 0;
  v_keys text[] := '{}'::text[];
begin
  if not exists(
    select 1
    from public.service_feature_flags f
    where f.code = 'automatic_storage_cleanup'
      and f.enabled = true
  ) then
    return query select true, 'flag_disabled'::text, 0, 0, 0, 0, '{}'::text[];
    return;
  end if;

  with doomed as (
    select id from public.workspace_versions
    where retain_until <= now()
    order by retain_until asc
    limit v_limit
  ), deleted as (
    delete from public.workspace_versions wv
    using doomed d
    where wv.id = d.id
    returning wv.id
  )
  select count(*)::integer into v_ws_ver from deleted;

  with doomed as (
    select id from public.student_code_versions
    where retain_until <= now()
    order by retain_until asc
    limit v_limit
  ), deleted as (
    delete from public.student_code_versions scv
    using doomed d
    where scv.id = d.id
    returning scv.id
  )
  select count(*)::integer into v_st_ver from deleted;

  with doomed as (
    select id from public.workspace_backups
    where retain_until <= now()
    order by retain_until asc
    limit v_limit
  ), deleted as (
    delete from public.workspace_backups wb
    using doomed d
    where wb.id = d.id
    returning wb.id
  )
  select count(*)::integer into v_bk from deleted;

  with candidates as (
    select so.object_key
    from public.storage_objects so
    where (
      (so.status = 'reserved' and so.reservation_expires_at <= now())
      or (
        so.status = 'ready'
        and so.verified_at <= now() - interval '24 hours'
        and not exists(select 1 from public.storage_live_references lr where lr.object_key = so.object_key)
      )
    )
    order by so.created_at asc
    limit v_limit
    for update skip locked
  ), marked as (
    update public.storage_objects so
    set status = 'delete_pending'
    from candidates c
    where so.object_key = c.object_key
    returning so.object_key
  )
  select coalesce(array_agg(m.object_key), '{}'::text[]) into v_keys from marked m;

  return query select false, 'ok'::text, v_ws_ver, v_st_ver, v_bk, coalesce(array_length(v_keys, 1), 0), v_keys;
end $$;

create or replace function api.mark_storage_objects_deleted(
  p_object_keys text[]
) returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_count integer := 0;
begin
  if p_object_keys is null or coalesce(array_length(p_object_keys, 1), 0) = 0 then
    return 0;
  end if;

  with updated as (
    update public.storage_objects so
    set status = 'deleted'
    where so.object_key = any(p_object_keys)
      and so.status = 'delete_pending'
      and not exists(select 1 from public.storage_live_references lr where lr.object_key = so.object_key)
    returning so.object_key
  )
  select count(*)::integer into v_count from updated;

  return v_count;
end $$;

revoke all on function api.run_storage_retention_cleanup(integer), api.mark_storage_objects_deleted(text[]) from public, anon, authenticated;
grant execute on function api.run_storage_retention_cleanup(integer), api.mark_storage_objects_deleted(text[]) to service_role;
