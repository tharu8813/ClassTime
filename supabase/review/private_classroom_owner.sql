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
