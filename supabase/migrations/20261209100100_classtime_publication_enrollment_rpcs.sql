-- M-05 (docs/backend/PUBLICATION_ENROLLMENT_API_CONTRACT.md 2.3, 5):
-- Publication snapshot, publish/unpublish, join code, enrollment, visibility, deadline,
-- student lesson RPCs, and active student storage read extension.

alter table public.publications
  add column if not exists settings_revision bigint not null default 1 check (settings_revision > 0);

create or replace function private.can_view_workspace_enrollments(w uuid, u uuid)
returns boolean
language sql
stable
security invoker
set search_path = ''
as $$
  select exists(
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

revoke all on function private.can_view_workspace_enrollments(uuid, uuid) from public, anon, authenticated;
grant execute on function private.can_view_workspace_enrollments(uuid, uuid) to service_role;

create or replace function api.create_publication_snapshot(
  p_actor_id uuid,
  p_workspace_id uuid,
  p_expected_draft_revision bigint,
  p_student_manifest_key text,
  p_student_manifest_sha256 text,
  p_private_manifest_key text,
  p_private_manifest_sha256 text,
  p_problems jsonb,
  p_student_dependency_keys text[] default '{}',
  p_student_dependency_request_ids uuid[] default '{}'
) returns table(
  id uuid,
  workspace_id uuid,
  version_number bigint,
  source_draft_revision bigint,
  created_by uuid,
  created_at timestamptz,
  sealed_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ws public.workspaces%rowtype;
  v_snapshot_id uuid;
  v_next_version bigint;
  v_dep_key text;
  v_dep_req_id uuid;
  v_dep_obj public.storage_objects%rowtype;
  v_prob jsonb;
  v_prob_id uuid;
  v_grading_ver bigint;
  v_sealed public.publication_snapshots%rowtype;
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

  select * into v_ws
  from public.workspaces w
  where w.id = p_workspace_id
    and w.deleted_at is null
  for update;
  if not found then
    raise exception 'Active workspace required';
  end if;

  if v_ws.draft_revision <> p_expected_draft_revision then
    raise exception 'Stale or missing draft revision';
  end if;

  if p_problems is null or jsonb_typeof(p_problems) <> 'array' or jsonb_array_length(p_problems) = 0 then
    raise exception 'Snapshot requires at least one problem';
  end if;

  begin
    v_snapshot_id := split_part(p_student_manifest_key, '/', 3)::uuid;
  exception when invalid_text_representation then
    raise exception 'Storage object key required';
  end;

  if not starts_with(p_student_manifest_key, 'published/' || p_workspace_id::text || '/' || v_snapshot_id::text || '/student/')
     or not starts_with(p_private_manifest_key, 'published/' || p_workspace_id::text || '/' || v_snapshot_id::text || '/private/') then
    raise exception 'Storage object key required';
  end if;

  -- Record student manifest dependencies BEFORE inserting publication_snapshots (z_guard_manifest_scope)
  if p_student_dependency_keys is not null then
    foreach v_dep_key in array p_student_dependency_keys loop
      select * into v_dep_obj
      from public.storage_objects o
      where o.object_key = v_dep_key;

      if not found
         or v_dep_obj.workspace_id is distinct from p_workspace_id
         or v_dep_obj.status <> 'ready'
         or v_dep_obj.purpose not in ('workspace_file', 'library') then
        raise exception 'Private object in student publication';
      end if;

      insert into public.storage_object_dependencies(parent_key, child_key)
      values (p_student_manifest_key, v_dep_key)
      on conflict (parent_key, child_key) do nothing;
    end loop;
  end if;

  if p_student_dependency_request_ids is not null then
    foreach v_dep_req_id in array p_student_dependency_request_ids loop
      select * into v_dep_obj
      from public.storage_objects o
      where o.request_id = v_dep_req_id;

      if not found
         or v_dep_obj.workspace_id is distinct from p_workspace_id
         or v_dep_obj.status <> 'ready'
         or v_dep_obj.purpose not in ('workspace_file', 'library') then
        raise exception 'Private object in student publication';
      end if;

      insert into public.storage_object_dependencies(parent_key, child_key)
      values (p_student_manifest_key, v_dep_obj.object_key)
      on conflict (parent_key, child_key) do nothing;
    end loop;
  end if;

  select coalesce(max(s.version_number), 0) + 1 into v_next_version
  from public.publication_snapshots s
  where s.workspace_id = p_workspace_id;

  insert into public.publication_snapshots(
    id,
    workspace_id,
    version_number,
    source_draft_revision,
    created_by,
    student_manifest_key,
    student_manifest_sha256,
    private_manifest_key,
    private_manifest_sha256
  ) values (
    v_snapshot_id,
    p_workspace_id,
    v_next_version,
    p_expected_draft_revision,
    p_actor_id,
    p_student_manifest_key,
    p_student_manifest_sha256,
    p_private_manifest_key,
    p_private_manifest_sha256
  );

  for v_prob in select value from jsonb_array_elements(p_problems) loop
    v_prob_id := (v_prob->>'problemId')::uuid;
    v_grading_ver := (v_prob->>'gradingVersion')::bigint;
    insert into public.publication_snapshot_problems(workspace_id, snapshot_id, problem_id, grading_version)
    values (p_workspace_id, v_snapshot_id, v_prob_id, v_grading_ver);
  end loop;

  update public.publication_snapshots s
  set sealed_at = now()
  where s.id = v_snapshot_id
  returning * into v_sealed;

  return query select
    v_sealed.id,
    v_sealed.workspace_id,
    v_sealed.version_number,
    v_sealed.source_draft_revision,
    v_sealed.created_by,
    v_sealed.created_at,
    v_sealed.sealed_at;
end $$;

create or replace function api.list_publication_snapshots(
  p_actor_id uuid,
  p_workspace_id uuid,
  p_limit integer default 50,
  p_cursor_version bigint default null
) returns table(
  id uuid,
  workspace_id uuid,
  version_number bigint,
  source_draft_revision bigint,
  created_by uuid,
  created_at timestamptz,
  sealed_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_actor_id is null or p_workspace_id is null or not private.can_read_workspace(p_workspace_id, p_actor_id) then
    raise exception 'Active workspace required';
  end if;

  return query
  select
    s.id,
    s.workspace_id,
    s.version_number,
    s.source_draft_revision,
    s.created_by,
    s.created_at,
    s.sealed_at
  from public.publication_snapshots s
  where s.workspace_id = p_workspace_id
    and s.sealed_at is not null
    and (p_cursor_version is null or s.version_number < p_cursor_version)
  order by s.version_number desc
  limit greatest(1, least(coalesce(p_limit, 50), 200)) + 1;
end $$;

create or replace function api.get_publication_detail(
  p_actor_id uuid,
  p_workspace_id uuid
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
stable
security definer
set search_path = ''
as $$
declare
  v_ws public.workspaces%rowtype;
  v_pub public.publications%rowtype;
  v_ps public.publication_status%rowtype;
  v_snap_draft_rev bigint;
  v_jc public.join_codes%rowtype;
  v_student_limit integer;
begin
  if p_actor_id is null or p_workspace_id is null or not private.can_read_workspace(p_workspace_id, p_actor_id) then
    raise exception 'Active workspace required';
  end if;

  select * into v_ws
  from public.workspaces w
  where w.id = p_workspace_id
    and w.deleted_at is null;
  if not found then
    raise exception 'Active workspace required';
  end if;

  select * into v_pub
  from public.publications p
  where p.workspace_id = p_workspace_id;

  if not found then
    select e.max_students_per_workspace into v_student_limit
    from public.billing_entitlements e
    where e.billing_account_id = v_ws.billing_account_id;

    return query select
      v_ws.id,
      null::uuid,
      null::uuid,
      null::bigint,
      v_ws.draft_revision,
      1::bigint,
      'offline'::text,
      false,
      false,
      false,
      true,
      null::timestamptz,
      null::timestamptz,
      null::timestamptz,
      v_ws.updated_at,
      0::bigint,
      0::bigint,
      v_student_limit,
      null::uuid,
      null::timestamptz,
      null::timestamptz;
    return;
  end if;

  select * into v_ps
  from public.publication_status ps
  where ps.publication_id = v_pub.id;

  if v_pub.snapshot_id is not null then
    select s.source_draft_revision into v_snap_draft_rev
    from public.publication_snapshots s
    where s.id = v_pub.snapshot_id;
  end if;

  select * into v_jc
  from public.join_codes jc
  where jc.publication_id = v_pub.id
    and jc.revoked_at is null
    and (jc.expires_at is null or jc.expires_at > now())
  order by jc.created_at desc
  limit 1;

  return query select
    v_pub.workspace_id,
    v_pub.id,
    v_pub.snapshot_id,
    v_snap_draft_rev,
    v_ws.draft_revision,
    v_pub.settings_revision,
    v_pub.status,
    coalesce(v_ps.is_live, false),
    coalesce(v_ps.can_join, false),
    v_pub.approval_required,
    v_pub.join_enabled,
    v_pub.scheduled_start_at,
    v_pub.scheduled_end_at,
    v_pub.published_at,
    v_pub.updated_at,
    coalesce(v_ps.active_students, 0::bigint),
    coalesce(v_ps.pending_students, 0::bigint),
    v_ps.max_students_per_workspace,
    v_jc.id,
    v_jc.created_at,
    v_jc.expires_at;
end $$;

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
    -- patch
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

create or replace function api.issue_join_code(
  p_actor_id uuid,
  p_workspace_id uuid,
  p_code_digest text,
  p_expires_at timestamptz default null,
  p_revoke_existing boolean default true
) returns table(
  id uuid,
  created_at timestamptz,
  expires_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_pub public.publications%rowtype;
  v_inserted public.join_codes%rowtype;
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

  select * into v_pub
  from public.publications p
  where p.workspace_id = p_workspace_id
  for update;

  if not found or v_pub.status not in ('scheduled', 'published') then
    raise exception 'Publication required for join code';
  end if;

  if p_revoke_existing then
    update public.join_codes jc
    set revoked_at = now()
    where jc.publication_id = v_pub.id
      and jc.revoked_at is null;
  end if;

  insert into public.join_codes(publication_id, code_digest, issued_by, expires_at)
  values (v_pub.id, p_code_digest, p_actor_id, p_expires_at)
  returning * into v_inserted;

  return query select v_inserted.id, v_inserted.created_at, v_inserted.expires_at;
end $$;

create or replace function api.revoke_join_code(
  p_actor_id uuid,
  p_workspace_id uuid,
  p_join_code_id uuid
) returns table(
  id uuid,
  revoked_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_jc public.join_codes%rowtype;
begin
  if p_actor_id is null or p_workspace_id is null or p_join_code_id is null then
    raise exception 'Join code missing';
  end if;

  if not private.can_edit_workspace(p_workspace_id, p_actor_id) then
    if not exists(select 1 from public.user_roles r where r.user_id = p_actor_id and r.role = 'teacher') then
      raise exception 'Teacher role required';
    end if;
    raise exception 'Authorized workspace editor required';
  end if;

  select jc.* into v_jc
  from public.join_codes jc
  join public.publications p on p.id = jc.publication_id
  where jc.id = p_join_code_id
    and p.workspace_id = p_workspace_id
  for update;

  if not found then
    raise exception 'Join code missing';
  end if;

  if v_jc.revoked_at is null then
    update public.join_codes jc
    set revoked_at = now()
    where jc.id = v_jc.id
    returning * into v_jc;
  end if;

  return query select v_jc.id, v_jc.revoked_at;
end $$;

create or replace function api.list_workspace_enrollments(
  p_actor_id uuid,
  p_workspace_id uuid,
  p_status text default null,
  p_limit integer default 50,
  p_cursor_requested_at timestamptz default null,
  p_cursor_id uuid default null
) returns table(
  id uuid,
  display_name text,
  status text,
  requested_at timestamptz,
  approved_at timestamptz,
  status_changed_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_actor_id is null or p_workspace_id is null or not private.can_view_workspace_enrollments(p_workspace_id, p_actor_id) then
    raise exception 'Authorized workspace grader required';
  end if;

  return query
  select
    e.id,
    pr.display_name,
    e.status,
    e.requested_at,
    e.approved_at,
    e.status_changed_at
  from public.enrollments e
  join public.profiles pr on pr.id = e.student_id
  where e.workspace_id = p_workspace_id
    and (p_status is null or e.status = p_status)
    and (
      p_cursor_requested_at is null
      or (e.requested_at, e.id) < (p_cursor_requested_at, p_cursor_id)
    )
  order by e.requested_at desc, e.id desc
  limit greatest(1, least(coalesce(p_limit, 50), 200)) + 1;
end $$;

create or replace function api.update_enrollment_status(
  p_actor_id uuid,
  p_workspace_id uuid,
  p_enrollment_id uuid,
  p_status text
) returns table(
  id uuid,
  display_name text,
  status text,
  requested_at timestamptz,
  approved_at timestamptz,
  status_changed_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_updated public.enrollments%rowtype;
  v_name text;
begin
  if p_actor_id is null or p_workspace_id is null or p_enrollment_id is null then
    raise exception 'Enrollment missing';
  end if;

  if not private.can_edit_workspace(p_workspace_id, p_actor_id) then
    if not exists(select 1 from public.user_roles r where r.user_id = p_actor_id and r.role = 'teacher') then
      raise exception 'Teacher role required';
    end if;
    raise exception 'Authorized workspace editor required';
  end if;

  if p_status not in ('active', 'rejected', 'blocked') then
    raise exception 'Invalid enrollment status';
  end if;

  update public.enrollments e
  set status = p_status
  where e.id = p_enrollment_id
    and e.workspace_id = p_workspace_id
  returning * into v_updated;

  if not found then
    raise exception 'Enrollment missing';
  end if;

  select pr.display_name into v_name
  from public.profiles pr
  where pr.id = v_updated.student_id;

  return query select
    v_updated.id,
    v_name,
    v_updated.status,
    v_updated.requested_at,
    v_updated.approved_at,
    v_updated.status_changed_at;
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

create or replace function api.list_my_enrollments(
  p_actor_id uuid,
  p_limit integer default 50,
  p_cursor_requested_at timestamptz default null,
  p_cursor_id uuid default null
) returns table(
  id uuid,
  workspace_id uuid,
  lesson_title text,
  status text,
  is_live boolean,
  approval_required boolean,
  snapshot_id uuid,
  version_number bigint,
  requested_at timestamptz,
  approved_at timestamptz,
  status_changed_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_actor_id is null or not exists(
    select 1 from public.user_roles r where r.user_id = p_actor_id and r.role = 'student'
  ) then
    raise exception 'Student role required';
  end if;

  return query
  select
    e.id,
    e.workspace_id,
    w.title as lesson_title,
    e.status,
    coalesce(ps.is_live, false) as is_live,
    p.approval_required,
    p.snapshot_id,
    snap.version_number,
    e.requested_at,
    e.approved_at,
    e.status_changed_at
  from public.enrollments e
  join public.publications p on p.id = e.publication_id
  join public.workspaces w on w.id = e.workspace_id
  left join public.publication_status ps on ps.publication_id = p.id
  left join public.publication_snapshots snap on snap.id = p.snapshot_id
  where e.student_id = p_actor_id
    and (
      p_cursor_requested_at is null
      or (e.requested_at, e.id) < (p_cursor_requested_at, p_cursor_id)
    )
  order by e.requested_at desc, e.id desc
  limit greatest(1, least(coalesce(p_limit, 50), 200)) + 1;
end $$;

create or replace function api.withdraw_enrollment(
  p_actor_id uuid,
  p_enrollment_id uuid
) returns table(
  id uuid,
  workspace_id uuid,
  lesson_title text,
  status text,
  is_live boolean,
  approval_required boolean,
  snapshot_id uuid,
  version_number bigint,
  requested_at timestamptz,
  approved_at timestamptz,
  status_changed_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_en public.enrollments%rowtype;
  v_pub public.publications%rowtype;
  v_ps public.publication_status%rowtype;
  v_title text;
  v_ver bigint;
begin
  if p_actor_id is null or not exists(
    select 1 from public.user_roles r where r.user_id = p_actor_id and r.role = 'student'
  ) then
    raise exception 'Student role required';
  end if;

  select * into v_en
  from public.enrollments e
  where e.id = p_enrollment_id
    and e.student_id = p_actor_id
  for update;

  if not found then
    raise exception 'Enrollment missing';
  end if;

  if v_en.status = 'blocked' then
    raise exception 'Enrollment blocked';
  end if;

  if v_en.status <> 'withdrawn' then
    update public.enrollments e
    set status = 'withdrawn'
    where e.id = v_en.id
    returning * into v_en;
  end if;

  select * into v_pub from public.publications p where p.id = v_en.publication_id;
  select * into v_ps from public.publication_status ps where ps.publication_id = v_en.publication_id;
  select w.title into v_title from public.workspaces w where w.id = v_en.workspace_id;
  if v_pub.snapshot_id is not null then
    select s.version_number into v_ver from public.publication_snapshots s where s.id = v_pub.snapshot_id;
  end if;

  return query select
    v_en.id,
    v_en.workspace_id,
    v_title,
    v_en.status,
    coalesce(v_ps.is_live, false),
    v_pub.approval_required,
    v_pub.snapshot_id,
    v_ver,
    v_en.requested_at,
    v_en.approved_at,
    v_en.status_changed_at;
end $$;

create or replace function api.get_student_lesson(
  p_actor_id uuid,
  p_enrollment_id uuid
) returns table(
  enrollment_id uuid,
  workspace_id uuid,
  snapshot_id uuid,
  version_number bigint,
  manifest_request_id uuid,
  manifest_sha256 text,
  problems jsonb
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_en public.enrollments%rowtype;
  v_ps public.publication_status%rowtype;
  v_snap public.publication_snapshots%rowtype;
  v_manifest_req_id uuid;
  v_problems jsonb;
begin
  if p_actor_id is null or not exists(
    select 1 from public.user_roles r where r.user_id = p_actor_id and r.role = 'student'
  ) then
    raise exception 'Student role required';
  end if;

  select * into v_en
  from public.enrollments e
  where e.id = p_enrollment_id
    and e.student_id = p_actor_id;

  if not found then
    raise exception 'Enrollment missing';
  end if;

  if v_en.status <> 'active' then
    raise exception 'Enrollment not active';
  end if;

  select * into v_ps
  from public.publication_status ps
  where ps.publication_id = v_en.publication_id;

  if not found or v_ps.is_live is not true or v_ps.snapshot_id is null then
    raise exception 'Publication not live';
  end if;

  select * into v_snap
  from public.publication_snapshots s
  where s.id = v_ps.snapshot_id
    and s.sealed_at is not null;

  if not found then
    raise exception 'Publication not live';
  end if;

  select o.request_id into v_manifest_req_id
  from public.storage_objects o
  where o.object_key = v_snap.student_manifest_key
    and o.status = 'ready';

  if v_manifest_req_id is null then
    raise exception 'Publication not live';
  end if;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'problemId', sp.problem_id,
        'visible', coalesce(vis.visible, true),
        'dueAt', dl.due_at,
        'attemptLimit', sp.attempt_limit,
        'exhaustionAction', sp.exhaustion_action
      )
      order by sp.problem_id
    ),
    '[]'::jsonb
  ) into v_problems
  from public.publication_snapshot_problems sp
  left join public.enrollment_problem_visibility vis
    on vis.enrollment_id = v_en.id
   and vis.problem_id = sp.problem_id
  left join public.problem_deadlines dl
    on dl.publication_id = v_en.publication_id
   and dl.problem_id = sp.problem_id
  where sp.snapshot_id = v_snap.id;

  return query select
    v_en.id,
    v_en.workspace_id,
    v_snap.id,
    v_snap.version_number,
    v_manifest_req_id,
    v_snap.student_manifest_sha256,
    v_problems;
end $$;

-- Extend existing storage lookup RPC to allow active enrolled students to read
-- `publication_student` manifests and `workspace_file`/`library` dependencies of live publications,
-- while unconditionally blocking `private_material`, `test`, and `publication_private`.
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
  elsif not p_require_write
        and v_row.status = 'ready'
        and v_row.purpose not in ('private_material', 'test', 'publication_private') then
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
  api.create_publication_snapshot(uuid, uuid, bigint, text, text, text, text, jsonb, text[], uuid[]),
  api.list_publication_snapshots(uuid, uuid, integer, bigint),
  api.get_publication_detail(uuid, uuid),
  api.set_publication_state(uuid, uuid, text, uuid, boolean, boolean, timestamptz, timestamptz, bigint),
  api.issue_join_code(uuid, uuid, text, timestamptz, boolean),
  api.revoke_join_code(uuid, uuid, uuid),
  api.list_workspace_enrollments(uuid, uuid, text, integer, timestamptz, uuid),
  api.update_enrollment_status(uuid, uuid, uuid, text),
  api.set_enrollment_visibility(uuid, uuid, uuid, uuid, boolean),
  api.set_problem_deadline(uuid, uuid, uuid, uuid, timestamptz),
  api.list_my_enrollments(uuid, integer, timestamptz, uuid),
  api.withdraw_enrollment(uuid, uuid),
  api.get_student_lesson(uuid, uuid),
  api.get_storage_object_for_actor(uuid, uuid, boolean)
from public, anon, authenticated, service_role;

grant execute on function
  api.create_publication_snapshot(uuid, uuid, bigint, text, text, text, text, jsonb, text[], uuid[]),
  api.list_publication_snapshots(uuid, uuid, integer, bigint),
  api.get_publication_detail(uuid, uuid),
  api.set_publication_state(uuid, uuid, text, uuid, boolean, boolean, timestamptz, timestamptz, bigint),
  api.issue_join_code(uuid, uuid, text, timestamptz, boolean),
  api.revoke_join_code(uuid, uuid, uuid),
  api.list_workspace_enrollments(uuid, uuid, text, integer, timestamptz, uuid),
  api.update_enrollment_status(uuid, uuid, uuid, text),
  api.set_enrollment_visibility(uuid, uuid, uuid, uuid, boolean),
  api.set_problem_deadline(uuid, uuid, uuid, uuid, timestamptz),
  api.list_my_enrollments(uuid, integer, timestamptz, uuid),
  api.withdraw_enrollment(uuid, uuid),
  api.get_student_lesson(uuid, uuid),
  api.get_storage_object_for_actor(uuid, uuid, boolean)
to service_role;
