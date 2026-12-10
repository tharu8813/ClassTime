-- REVIEW ONLY: replace existing DB predicates and RPC gates inside a rollback transaction.
-- Worker routes still require live session. Existing two-argument predicates
-- have no session ID; do not expose these server-only routines to JWT clients.
-- No implicit singleton teacher or legacy shares, and no organization launch.
create function private.review_staff_active(u uuid)
returns boolean language sql stable security definer set search_path='' as $$
 select coalesce(private.review_teacher_active(u),false)
$$;
create function private.review_staff_scope(w uuid,u uuid,op text)
returns boolean language sql stable security definer set search_path='' as $$
 select coalesce(private.review_teacher_active(u) and exists(
   select 1 from public.workspaces x join public.billing_accounts b on b.id=x.billing_account_id
   where x.id=w and x.organization_id is null and b.scope='individual'
     and x.created_by=b.owner_user_id and private.review_teacher_active(b.owner_user_id)
     and (
       (op='owner' and b.owner_user_id=u)
       or (x.deleted_at is null and op in ('read','edit','grade','enrollments')
         and (op in ('read','enrollments') or exists(
           select 1 from public.billing_entitlements e where e.billing_account_id=b.id and e.can_write))
         and (b.owner_user_id=u or exists(
           select 1 from private.classroom_teacher_invitations i where i.workspace_id=x.id
             and i.inviter_id=b.owner_user_id and i.invitee_id=u and i.status='accepted')))
     )),false)
$$;
revoke all on function private.review_staff_active(uuid),private.review_staff_scope(uuid,uuid,text)
 from public,anon,authenticated,service_role;
grant execute on function private.review_staff_active(uuid),private.review_staff_scope(uuid,uuid,text) to service_role;

create or replace function private.can_read_workspace(w uuid,u uuid)
returns boolean language sql stable security invoker set search_path='' as $$
 select private.review_staff_scope(w,u,'read')
$$;
create or replace function private.can_edit_workspace(w uuid,u uuid)
returns boolean language sql security invoker set search_path='' as $$
 select private.review_staff_scope(w,u,'edit')
$$;
create or replace function private.can_grade_workspace(w uuid,u uuid)
returns boolean language sql security invoker set search_path='' as $$
 select private.review_staff_scope(w,u,'grade')
$$;
create or replace function private.can_view_workspace_enrollments(w uuid,u uuid)
returns boolean language sql stable security invoker set search_path='' as $$
 select private.review_staff_scope(w,u,'enrollments')
$$;
-- Deleted-workspace ownership is retained for owner-only restore/trash checks.
create or replace function private.is_workspace_owner(w uuid,u uuid)
returns boolean language sql stable security invoker set search_path='' as $$
 select private.review_staff_scope(w,u,'owner')
$$;
-- Prevent advertising clone to collaborators; separate actual clone/export
-- operations must be audited before activation.
create or replace function private.workspace_permissions(w uuid,u uuid)
returns text[] language sql stable security invoker set search_path='' as $$
 select array_remove(array[
  case when private.is_workspace_owner(w,u) then 'owner' end,
  case when private.can_edit_workspace(w,u) then 'edit' end,
  case when private.can_grade_workspace(w,u) then 'grade' end,
  case when private.is_workspace_owner(w,u) and private.can_read_workspace(w,u) then 'clone' end
 ],null)::text[]
$$;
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
  if not private.review_staff_active(p_actor_id) or p_organization_id is not null then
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
  if not private.review_staff_active(p_actor_id) or p_organization_id is not null then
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
revoke all on function private.can_read_workspace(uuid,uuid),private.can_edit_workspace(uuid,uuid),
 private.can_grade_workspace(uuid,uuid),private.can_view_workspace_enrollments(uuid,uuid),
 private.is_workspace_owner(uuid,uuid),private.workspace_permissions(uuid,uuid),
 api.create_workspace(uuid,text,text,text,uuid,jsonb,integer),api.list_workspaces(uuid,uuid,text,timestamptz,uuid,integer)
 from public,anon,authenticated,service_role;
grant execute on function private.can_read_workspace(uuid,uuid),private.can_edit_workspace(uuid,uuid),
 private.can_grade_workspace(uuid,uuid),private.can_view_workspace_enrollments(uuid,uuid),
 private.is_workspace_owner(uuid,uuid),private.workspace_permissions(uuid,uuid),
 api.create_workspace(uuid,text,text,text,uuid,jsonb,integer),api.list_workspaces(uuid,uuid,text,timestamptz,uuid,integer)
 to service_role;
