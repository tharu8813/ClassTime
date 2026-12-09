-- M-06A (docs/backend/PHASE_6_DATABASE_STORAGE_PLAN.md 2.1):
-- Expand storage scope RPCs for student_draft, student_version, submission, and grading,
-- with strict per-(enrollment_id, problem_id) SHA-256 deduplication isolation for student drafts
-- and no deduplication for submission/grading objects.

create or replace function private.can_student_access_object_key(
  p_actor_id uuid,
  p_workspace_id uuid,
  p_purpose text,
  p_object_key text,
  p_require_write boolean
) returns boolean
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  v_uuid_re constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  v_seg1 text;
  v_seg2 text;
  v_seg3 text;
  v_seg4 text;
  v_seg5 text;
  v_seg6 text;
  v_enrollment_id uuid;
  v_problem_id uuid;
  v_enrollment public.enrollments%rowtype;
  v_snapshot_id uuid;
begin
  if p_actor_id is null or p_workspace_id is null or p_object_key is null then
    return false;
  end if;

  v_seg1 := split_part(p_object_key, '/', 1);
  v_seg2 := split_part(p_object_key, '/', 2);
  v_seg3 := split_part(p_object_key, '/', 3);
  v_seg4 := split_part(p_object_key, '/', 4);
  v_seg5 := split_part(p_object_key, '/', 5);
  v_seg6 := split_part(p_object_key, '/', 6);

  if v_seg2 <> p_workspace_id::text then
    return false;
  end if;

  if v_seg3 !~ v_uuid_re or v_seg4 !~ v_uuid_re then
    return false;
  end if;

  if p_purpose = 'student_draft' then
    if v_seg1 <> 'student-progress' or length(v_seg5) = 0 then
      return false;
    end if;
  elsif p_purpose = 'student_version' then
    if v_seg1 <> 'student-progress' or v_seg5 <> 'versions' or length(v_seg6) = 0 then
      return false;
    end if;
  elsif p_purpose = 'submission' then
    if v_seg1 <> 'submissions' or v_seg5 !~ v_uuid_re or length(v_seg6) = 0 then
      return false;
    end if;
  else
    return false;
  end if;

  v_enrollment_id := v_seg3::uuid;
  v_problem_id := v_seg4::uuid;

  select * into v_enrollment
  from public.enrollments e
  where e.id = v_enrollment_id
    and e.workspace_id = p_workspace_id
    and e.student_id = p_actor_id;
  if not found then
    return false;
  end if;

  if not p_require_write then
    return v_enrollment.status <> 'blocked';
  end if;

  if v_enrollment.status <> 'active' then
    return false;
  end if;

  select ps.snapshot_id into v_snapshot_id
  from public.publication_status ps
  where ps.publication_id = v_enrollment.publication_id
    and ps.is_live = true;
  if v_snapshot_id is null then
    return false;
  end if;

  return private.learning_context_ok(p_workspace_id, v_enrollment_id, v_problem_id, v_snapshot_id);
end $$;

revoke all on function private.can_student_access_object_key(uuid, uuid, text, text, boolean) from public, anon, authenticated;
grant execute on function private.can_student_access_object_key(uuid, uuid, text, text, boolean) to service_role;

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
  if p_actor_id is null then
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

create or replace function api.reserve_storage_object(
  p_actor_id uuid,
  p_request_id uuid,
  p_purpose text,
  p_size_bytes bigint,
  p_sha256 text,
  p_workspace_id uuid default null,
  p_organization_id uuid default null,
  p_object_key text default null
) returns table(
  request_id uuid,
  object_key text,
  status text,
  expires_at timestamptz,
  already_stored boolean,
  sha256 text,
  size_bytes bigint
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uuid_re constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  v_billing_id uuid;
  v_existing public.storage_objects%rowtype;
  v_dedup public.storage_objects%rowtype;
  v_inserted public.storage_objects%rowtype;
  v_can_write boolean;
  v_sub_id_text text;
  v_run_id_text text;
  v_dedup_prefix text;
begin
  if p_actor_id is null or p_request_id is null then
    raise exception 'Invalid reservation request';
  end if;

  if p_purpose = 'organization_logo' then
    if p_workspace_id is not null or p_organization_id is null then
      raise exception 'Active organization required';
    end if;
    select o.billing_account_id into v_billing_id
    from public.organizations o
    where o.id = p_organization_id
      and o.archived_at is null;
    if v_billing_id is null then
      raise exception 'Active organization required';
    end if;
  else
    if p_workspace_id is null then
      raise exception 'Active workspace required';
    end if;
    select w.billing_account_id into v_billing_id
    from public.workspaces w
    where w.id = p_workspace_id
      and w.deleted_at is null;
    if v_billing_id is null then
      raise exception 'Active workspace required';
    end if;
  end if;

  if p_purpose in ('student_draft', 'student_version', 'submission') then
    if p_object_key is null or length(btrim(p_object_key)) = 0 then
      raise exception 'Storage object key required';
    end if;
    if not private.can_student_access_object_key(p_actor_id, p_workspace_id, p_purpose, p_object_key, true) then
      raise exception 'Student file scope mismatch';
    end if;
  elsif p_purpose = 'grading' then
    if not private.can_grade_workspace(p_workspace_id, p_actor_id) then
      raise exception 'Authorized grader required';
    end if;
    if p_object_key is null or length(btrim(p_object_key)) = 0 then
      raise exception 'Storage object key required';
    end if;
    v_sub_id_text := split_part(p_object_key, '/', 2);
    v_run_id_text := split_part(p_object_key, '/', 3);
    if split_part(p_object_key, '/', 1) <> 'grading'
      or v_sub_id_text !~ v_uuid_re
      or v_run_id_text !~ v_uuid_re
      or split_part(p_object_key, '/', 4) <> 'private'
      or length(split_part(p_object_key, '/', 5)) = 0
      or not exists(
        select 1 from public.submissions s
        where s.id = v_sub_id_text::uuid
          and s.workspace_id = p_workspace_id
      ) then
      raise exception 'Invalid reservation request';
    end if;
  elsif not private.can_access_storage_scope(p_actor_id, p_purpose, p_workspace_id, p_organization_id, v_billing_id, true) then
    if not exists(select 1 from public.user_roles r where r.user_id = p_actor_id and r.role = 'teacher') then
      raise exception 'Teacher role required';
    end if;
    raise exception 'Authorized workspace editor required';
  end if;

  select e.can_write into v_can_write
  from public.billing_entitlements e
  where e.billing_account_id = v_billing_id;
  if v_can_write is not true then
    raise exception 'Billing account is read-only';
  end if;

  -- Idempotent replay on (billing_account_id, request_id)
  select * into v_existing
  from public.storage_objects o
  where o.billing_account_id = v_billing_id
    and o.request_id = p_request_id;
  if found then
    if v_existing.purpose <> p_purpose
      or v_existing.reserved_bytes <> p_size_bytes
      or v_existing.workspace_id is distinct from p_workspace_id then
      raise exception 'Idempotency parameter mismatch';
    end if;
    return query select
      v_existing.request_id,
      v_existing.object_key,
      v_existing.status,
      v_existing.reservation_expires_at,
      (v_existing.status = 'ready'),
      v_existing.sha256,
      v_existing.size_bytes;
    return;
  end if;

  -- Deduplicate already-ready objects:
  -- - Disabled for `submission` (unique per submission_id) and `grading` (unique per grading_run_id).
  -- - For `student_draft` and `student_version`, strictly isolated within `(workspace_id, enrollment_id, problem_id)`.
  if p_purpose not in ('submission', 'grading') then
    if p_purpose in ('student_draft', 'student_version') then
      v_dedup_prefix := 'student-progress/' || p_workspace_id::text || '/' || split_part(p_object_key, '/', 3) || '/' || split_part(p_object_key, '/', 4) || '/';
      select * into v_dedup
      from public.storage_objects o
      where o.billing_account_id = v_billing_id
        and o.workspace_id = p_workspace_id
        and o.purpose = p_purpose
        and o.status = 'ready'
        and o.sha256 = p_sha256
        and o.size_bytes = p_size_bytes
        and starts_with(o.object_key, v_dedup_prefix)
      order by o.verified_at desc
      limit 1;
    else
      select * into v_dedup
      from public.storage_objects o
      where o.billing_account_id = v_billing_id
        and o.workspace_id is not distinct from p_workspace_id
        and o.purpose = p_purpose
        and o.status = 'ready'
        and o.sha256 = p_sha256
        and o.size_bytes = p_size_bytes
      order by o.verified_at desc
      limit 1;
    end if;

    if found then
      return query select
        v_dedup.request_id,
        v_dedup.object_key,
        v_dedup.status,
        now() + interval '30 minutes',
        true,
        v_dedup.sha256,
        v_dedup.size_bytes;
      return;
    end if;
  end if;

  if p_object_key is null or length(btrim(p_object_key)) = 0 then
    raise exception 'Storage object key required';
  end if;

  insert into public.storage_objects(
    object_key,
    billing_account_id,
    workspace_id,
    request_id,
    purpose,
    status,
    reserved_bytes,
    reservation_expires_at
  ) values (
    p_object_key,
    v_billing_id,
    p_workspace_id,
    p_request_id,
    p_purpose,
    'reserved',
    p_size_bytes,
    now() + interval '30 minutes'
  )
  returning * into v_inserted;

  return query select
    v_inserted.request_id,
    v_inserted.object_key,
    v_inserted.status,
    v_inserted.reservation_expires_at,
    false,
    v_inserted.sha256,
    v_inserted.size_bytes;
end $$;

create or replace function api.complete_storage_object(
  p_actor_id uuid,
  p_request_id uuid,
  p_size_bytes bigint,
  p_sha256 text
) returns table(
  request_id uuid,
  object_key text,
  status text,
  sha256 text,
  size_bytes bigint
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.storage_objects%rowtype;
  v_updated public.storage_objects%rowtype;
  v_allowed boolean := false;
begin
  if p_actor_id is null or p_request_id is null then
    raise exception 'Storage object missing';
  end if;

  select * into v_row
  from public.storage_objects o
  where o.request_id = p_request_id
  for update;
  if not found then
    raise exception 'Storage object missing';
  end if;

  if v_row.purpose in ('student_draft', 'student_version', 'submission') then
    v_allowed := private.can_student_access_object_key(
      p_actor_id,
      v_row.workspace_id,
      v_row.purpose,
      v_row.object_key,
      true
    );
  else
    v_allowed := private.can_access_storage_scope(
      p_actor_id,
      v_row.purpose,
      v_row.workspace_id,
      null,
      v_row.billing_account_id,
      true
    );
  end if;

  if not v_allowed then
    if v_row.purpose in ('student_draft', 'student_version', 'submission') then
      raise exception 'Student file scope mismatch';
    elsif v_row.purpose = 'grading' then
      raise exception 'Authorized grader required';
    end if;
    raise exception 'Authorized workspace editor required';
  end if;

  if v_row.status = 'ready' then
    if v_row.size_bytes is distinct from p_size_bytes or v_row.sha256 is distinct from p_sha256 then
      raise exception 'Storage object metadata mismatch';
    end if;
    return query select v_row.request_id, v_row.object_key, v_row.status, v_row.sha256, v_row.size_bytes;
    return;
  end if;

  if p_size_bytes > v_row.reserved_bytes then
    raise exception 'Storage object metadata mismatch';
  end if;

  update public.storage_objects o
  set status = 'ready',
      size_bytes = p_size_bytes,
      sha256 = p_sha256
  where o.object_key = v_row.object_key
  returning * into v_updated;

  return query select v_updated.request_id, v_updated.object_key, v_updated.status, v_updated.sha256, v_updated.size_bytes;
end $$;

create or replace function api.get_storage_object_for_actor(
  p_actor_id uuid,
  p_request_id uuid,
  p_require_write boolean default false
) returns table(
  request_id uuid,
  object_key text,
  billing_account_id uuid,
  workspace_id uuid,
  purpose text,
  status text,
  reserved_bytes bigint,
  size_bytes bigint,
  sha256 text,
  reservation_expires_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_row public.storage_objects%rowtype;
  v_allowed boolean := false;
begin
  if p_actor_id is null or p_request_id is null then
    return;
  end if;

  select * into v_row
  from public.storage_objects o
  where o.request_id = p_request_id;
  if not found then
    return;
  end if;

  if private.can_access_storage_scope(
    p_actor_id,
    v_row.purpose,
    v_row.workspace_id,
    null,
    v_row.billing_account_id,
    p_require_write
  ) then
    v_allowed := true;
  elsif v_row.purpose in ('student_draft', 'student_version', 'submission') then
    v_allowed := private.can_student_access_object_key(
      p_actor_id,
      v_row.workspace_id,
      v_row.purpose,
      v_row.object_key,
      p_require_write
    );
  elsif not p_require_write
        and v_row.status = 'ready'
        and v_row.purpose not in ('private_material', 'test', 'publication_private', 'grading') then
    if v_row.purpose = 'publication_student' then
      select exists(
        select 1
        from public.enrollments en
        join public.publication_status ps on ps.publication_id = en.publication_id
        join public.publication_snapshots snap on snap.id = ps.snapshot_id
        where en.student_id = p_actor_id
          and en.status = 'active'
          and ps.is_live = true
          and snap.student_manifest_key = v_row.object_key
      ) into v_allowed;
    elsif v_row.purpose in ('workspace_file', 'library') then
      select exists(
        select 1
        from public.enrollments en
        join public.publication_status ps on ps.publication_id = en.publication_id
        join public.publication_snapshots snap on snap.id = ps.snapshot_id
        join public.storage_object_dependencies dep
          on dep.parent_key = snap.student_manifest_key
         and dep.child_key = v_row.object_key
        where en.student_id = p_actor_id
          and en.status = 'active'
          and ps.is_live = true
          and (
            (
              v_row.purpose = 'workspace_file'
              and exists(
                select 1
                from public.problem_project_nodes ppn
                where ppn.workspace_id = en.workspace_id
                  and ppn.object_key = v_row.object_key
                  and private.learning_context_ok(en.workspace_id, en.id, ppn.problem_id, ps.snapshot_id)
              )
            )
            or (
              v_row.purpose = 'library'
              and exists(
                select 1
                from public.publication_snapshot_problems sp
                where sp.snapshot_id = ps.snapshot_id
                  and private.learning_context_ok(en.workspace_id, en.id, sp.problem_id, ps.snapshot_id)
              )
            )
          )
      ) into v_allowed;
    end if;
  end if;

  if not v_allowed then
    return;
  end if;

  return query select
    v_row.request_id,
    v_row.object_key,
    v_row.billing_account_id,
    v_row.workspace_id,
    v_row.purpose,
    v_row.status,
    v_row.reserved_bytes,
    v_row.size_bytes,
    v_row.sha256,
    v_row.reservation_expires_at;
end $$;

revoke all on function
  api.reserve_storage_object(uuid, uuid, text, bigint, text, uuid, uuid, text),
  api.complete_storage_object(uuid, uuid, bigint, text),
  api.get_storage_object_for_actor(uuid, uuid, boolean)
from public, anon, authenticated, service_role;

grant execute on function
  api.reserve_storage_object(uuid, uuid, text, bigint, text, uuid, uuid, text),
  api.complete_storage_object(uuid, uuid, bigint, text),
  api.get_storage_object_for_actor(uuid, uuid, boolean)
to service_role;
