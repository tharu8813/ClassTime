-- REVIEW ONLY. Atomic execution for an empty, sealed personal workspace.
-- Object-bearing and historical replay need their own reservations and guards.
create table private.review_empty_archive_restores (
  id uuid primary key,
  environment_id uuid not null,
  backup_id uuid not null,
  source_workspace_id uuid not null references public.workspaces(id) on delete restrict,
  target_workspace_id uuid not null unique references public.workspaces(id) on delete restrict,
  actor_id uuid not null references public.profiles(id) on delete restrict,
  billing_account_id uuid not null references public.billing_accounts(id) on delete restrict,
  created_at timestamptz not null default now(),
  check (source_workspace_id <> target_workspace_id)
);
alter table private.review_empty_archive_restores enable row level security;
revoke all on private.review_empty_archive_restores from public, anon, authenticated, service_role;

create function api.review_restore_empty_archive(
  p_actor_id uuid, p_session_id uuid, p_environment_id uuid, p_job_id uuid,
  p_backup_id uuid, p_source_workspace_id uuid, p_billing_account_id uuid,
  p_archive_sha256 text, p_workspace jsonb
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_job private.review_empty_archive_restores%rowtype;
  v_backup public.workspace_backups%rowtype;
  v_target public.workspaces%rowtype;
  v_seal jsonb;
  v_authority jsonb;
begin
  if p_job_id is null or p_environment_id is null or (p_workspace is null) <> (p_archive_sha256 is null) then
    return jsonb_build_object('status','invalid');
  end if;
  if private.review_worker_staff_access(p_actor_id,p_session_id,p_source_workspace_id,'owner') is distinct from true
     or private.review_worker_staff_access(p_actor_id,p_session_id,p_source_workspace_id,'edit') is distinct from true then
    return jsonb_build_object('status','denied');
  end if;
  if p_workspace is not null then
    perform pg_advisory_xact_lock(hashtextextended(p_job_id::text, 209));
    perform 1 from auth.users where id = p_actor_id for share;
    perform 1 from auth.sessions where id = p_session_id for share;
    perform 1 from private.approved_teachers where user_id = p_actor_id for share;
    perform 1 from public.workspaces where id = p_source_workspace_id for share;
    perform 1 from public.billing_accounts where id = p_billing_account_id for update;
    select * into v_backup from public.workspace_backups where id = p_backup_id and workspace_id = p_source_workspace_id for share;
    if not found or v_backup.retain_until <= clock_timestamp() or not exists(
      select 1 from auth.sessions where id = p_session_id and user_id = p_actor_id
        and (not_after is null or not_after > clock_timestamp())
    ) then return jsonb_build_object('status','denied'); end if;
  end if;

  v_seal := api.review_read_backup_archive_seal(p_actor_id,p_session_id,p_source_workspace_id,p_backup_id,p_environment_id);
  if v_seal->>'status' = 'denied' or not exists (
    select 1 from public.billing_accounts b join public.billing_entitlements e on e.billing_account_id = b.id
    where b.id = p_billing_account_id and b.scope = 'individual' and b.owner_user_id = p_actor_id and e.can_write
  ) then return jsonb_build_object('status','denied'); end if;
  select * into v_job from private.review_empty_archive_restores where id = p_job_id;
  if found then
    if (v_job.environment_id,v_job.backup_id,v_job.source_workspace_id,v_job.actor_id,v_job.billing_account_id) is distinct from
      (p_environment_id,p_backup_id,p_source_workspace_id,p_actor_id,p_billing_account_id) or not exists(
        select 1 from public.workspaces where id = v_job.target_workspace_id and deleted_at is null
          and billing_account_id = p_billing_account_id and created_by = p_actor_id and organization_id is null
      ) then return jsonb_build_object('status','denied'); end if;
    return jsonb_build_object('status','complete','workspaceId',v_job.target_workspace_id);
  end if;
  if p_workspace is null then return jsonb_build_object('status','missing'); end if;
  if v_seal->'evidence'->>'archiveSha256' is distinct from p_archive_sha256
    or jsonb_typeof(p_workspace) is distinct from 'object' then return jsonb_build_object('status','invalid'); end if;
  if (select count(*) from jsonb_object_keys(p_workspace)) <> 13 or not p_workspace ?& array[
      'id','created_by','billing_account_id','organization_id','title','description','legacy_id',
      'source_schema_version','settings','draft_revision','created_at','updated_at','deleted_at'
    ] then return jsonb_build_object('status','invalid'); end if;
  v_target := jsonb_populate_record(null::public.workspaces,p_workspace);
  if v_target.id is null or v_target.id = p_source_workspace_id or v_target.id = p_job_id
    or v_target.id = p_backup_id or v_target.created_by is distinct from p_actor_id
    or v_target.billing_account_id is distinct from p_billing_account_id
    or v_target.organization_id is not null or v_target.deleted_at is not null
    or v_target.draft_revision::text is distinct from v_seal->'evidence'->>'draftRevision' then
    return jsonb_build_object('status','invalid');
  end if;
  v_authority := api.review_restore_target_evidence(p_actor_id,p_session_id,p_source_workspace_id,v_target.id,
    p_billing_account_id,array[p_actor_id],array[v_target.id],array[]::text[]);
  if v_authority->>'format' is distinct from 'classtime.review.restore-target-evidence.v1'
     or v_authority->'targetIds'->0->>'available' is distinct from 'true' then
    return jsonb_build_object('status','conflict');
  end if;

  -- Keep every existing workspace owner, quota and schema guard enabled. The
  -- row and the idempotency receipt become visible only at the same commit.
  insert into public.workspaces(id,billing_account_id,organization_id,created_by,title,description,settings,
    source_schema_version,legacy_id,draft_revision,created_at,updated_at,deleted_at)
    values(v_target.id,p_billing_account_id,null,p_actor_id,v_target.title,v_target.description,v_target.settings,
      v_target.source_schema_version,v_target.legacy_id,v_target.draft_revision,v_target.created_at,v_target.updated_at,null);
  insert into private.review_empty_archive_restores(id,environment_id,backup_id,source_workspace_id,target_workspace_id,
    actor_id,billing_account_id)
    values(p_job_id,p_environment_id,p_backup_id,p_source_workspace_id,v_target.id,p_actor_id,p_billing_account_id);
  return jsonb_build_object('status','complete','workspaceId',v_target.id);
end;
$$;
revoke all on function api.review_restore_empty_archive(uuid,uuid,uuid,uuid,uuid,uuid,uuid,text,jsonb)
  from public, anon, authenticated, service_role;
grant execute on function api.review_restore_empty_archive(uuid,uuid,uuid,uuid,uuid,uuid,uuid,text,jsonb) to service_role;
