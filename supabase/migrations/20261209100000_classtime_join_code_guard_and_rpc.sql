-- M-04 (docs/backend/PUBLICATION_ENROLLMENT_API_CONTRACT.md 3.2, 5):
-- Join code brute-force attempt guard table and `api.join_publication` RPC.

create table if not exists public.join_code_attempt_guards (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  failed_attempts integer not null default 0 check (failed_attempts >= 0),
  last_failed_at timestamptz,
  locked_until timestamptz,
  updated_at timestamptz not null default now()
);

alter table public.join_code_attempt_guards enable row level security;
revoke all on public.join_code_attempt_guards from public, anon, authenticated;
grant select, insert, update, delete on public.join_code_attempt_guards to service_role;

comment on table public.join_code_attempt_guards is
  'Server-only brute-force protection for 6-digit join codes: 10 consecutive failures lock for 1 hour.';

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
    v_next_status := case when v_pub.approval_required then 'pending' else 'active' end;
    update public.enrollments
    set status = v_next_status
    where id = v_existing.id
    returning * into v_result;
    v_created := true;
  else
    v_next_status := case when v_pub.approval_required then 'pending' else 'active' end;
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

revoke all on function api.join_publication(uuid, text) from public, anon, authenticated, service_role;
grant execute on function api.join_publication(uuid, text) to service_role;
