-- Phase 5D: Cast billing_entitlements.max_students_per_workspace (numeric) to integer
-- in api.get_publication_detail to match RETURNS TABLE(student_limit integer) (42804).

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
    select e.max_students_per_workspace::integer into v_student_limit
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
    v_ps.max_students_per_workspace::integer,
    v_jc.id,
    v_jc.created_at,
    v_jc.expires_at;
end $$;
