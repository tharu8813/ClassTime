-- M-08 (docs/backend/DATABASE_ACCESS.md 6, STORAGE_ARCHITECTURE.md):
-- Storage object reservation, completion, authorized lookup, deletion request, and usage RPCs,
-- plus lookup/pagination indexes for Phase 4A.

create unique index if not exists storage_objects_request_id_uidx
  on public.storage_objects(request_id);

create index if not exists storage_objects_dedup_idx
  on public.storage_objects(billing_account_id, workspace_id, purpose, sha256)
  where status = 'ready';

create index if not exists workspaces_active_updated_idx
  on public.workspaces(updated_at desc, id)
  where deleted_at is null;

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

revoke all on function private.can_access_storage_scope(uuid, text, uuid, uuid, uuid, boolean) from public, anon, authenticated;
grant execute on function private.can_access_storage_scope(uuid, text, uuid, uuid, uuid, boolean) to service_role;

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
security invoker
set search_path = ''
as $$
declare
  v_billing_id uuid;
  v_existing public.storage_objects%rowtype;
  v_dedup public.storage_objects%rowtype;
  v_inserted public.storage_objects%rowtype;
  v_can_write boolean;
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

  if not private.can_access_storage_scope(p_actor_id, p_purpose, p_workspace_id, p_organization_id, v_billing_id, true) then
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

  -- Deduplicate already-ready objects in the exact same billing/workspace/purpose scope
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
security invoker
set search_path = ''
as $$
declare
  v_row public.storage_objects%rowtype;
  v_updated public.storage_objects%rowtype;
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

  if not private.can_access_storage_scope(p_actor_id, v_row.purpose, v_row.workspace_id, null, v_row.billing_account_id, true) then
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
security invoker
set search_path = ''
as $$
declare
  v_row public.storage_objects%rowtype;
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

  if not private.can_access_storage_scope(
    p_actor_id,
    v_row.purpose,
    v_row.workspace_id,
    null,
    v_row.billing_account_id,
    p_require_write
  ) then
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

create or replace function api.request_delete_storage_object(
  p_actor_id uuid,
  p_request_id uuid
) returns table(
  request_id uuid,
  status text,
  sha256 text,
  size_bytes bigint
)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_row public.storage_objects%rowtype;
  v_updated public.storage_objects%rowtype;
  v_can_write boolean;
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

  if not private.can_access_storage_scope(p_actor_id, v_row.purpose, v_row.workspace_id, null, v_row.billing_account_id, true) then
    raise exception 'Storage object missing';
  end if;

  select e.can_write into v_can_write
  from public.billing_entitlements e
  where e.billing_account_id = v_row.billing_account_id;
  if v_can_write is not true then
    raise exception 'Billing account is read-only';
  end if;

  if v_row.status = 'delete_pending' then
    return query select v_row.request_id, v_row.status, v_row.sha256, v_row.size_bytes;
    return;
  end if;

  update public.storage_objects o
  set status = 'delete_pending'
  where o.object_key = v_row.object_key
  returning * into v_updated;

  return query select v_updated.request_id, v_updated.status, v_updated.sha256, v_updated.size_bytes;
end $$;

create or replace function api.get_storage_usage(
  p_actor_id uuid,
  p_organization_id uuid default null
) returns table(
  billing_account_id uuid,
  plan_code text,
  access_state text,
  can_write boolean,
  limit_bytes bigint,
  used_bytes bigint,
  reserved_bytes bigint,
  pending_delete_bytes bigint,
  available_bytes bigint,
  over_bytes bigint
)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_billing_id uuid;
begin
  if p_actor_id is null then
    raise exception 'Teacher role required';
  end if;

  if p_organization_id is not null then
    select o.billing_account_id into v_billing_id
    from public.organizations o
    join public.organization_members m
      on m.organization_id = o.id
     and m.user_id = p_actor_id
     and m.role in ('owner', 'admin', 'teacher')
     and m.revoked_at is null
    where o.id = p_organization_id
      and o.archived_at is null;
    if v_billing_id is null then
      raise exception 'Active organization required';
    end if;
  else
    if not exists(select 1 from public.user_roles r where r.user_id = p_actor_id and r.role = 'teacher') then
      raise exception 'Teacher role required';
    end if;
    insert into public.billing_accounts(scope, owner_user_id)
    values ('individual', p_actor_id)
    on conflict do nothing;

    select a.id into v_billing_id
    from public.billing_accounts a
    where a.scope = 'individual'
      and a.owner_user_id = p_actor_id;
  end if;

  return query
  select
    u.billing_account_id,
    u.effective_plan_code,
    u.access_state,
    e.can_write,
    u.limit_bytes::bigint,
    u.used_bytes::bigint,
    u.reserved_bytes::bigint,
    u.cleanup_pending_bytes::bigint,
    u.available_bytes::bigint,
    u.over_limit_bytes::bigint
  from public.storage_usage u
  join public.billing_entitlements e on e.billing_account_id = u.billing_account_id
  where u.billing_account_id = v_billing_id;
end $$;

revoke all on function
  api.reserve_storage_object(uuid, uuid, text, bigint, text, uuid, uuid, text),
  api.complete_storage_object(uuid, uuid, bigint, text),
  api.get_storage_object_for_actor(uuid, uuid, boolean),
  api.request_delete_storage_object(uuid, uuid),
  api.get_storage_usage(uuid, uuid)
from public, anon, authenticated, service_role;

grant execute on function
  api.reserve_storage_object(uuid, uuid, text, bigint, text, uuid, uuid, text),
  api.complete_storage_object(uuid, uuid, bigint, text),
  api.get_storage_object_for_actor(uuid, uuid, boolean),
  api.request_delete_storage_object(uuid, uuid),
  api.get_storage_usage(uuid, uuid)
to service_role;
