-- REVIEW ONLY. Install after the archive catalog in the disposable stack.
create table private.review_backup_archive_jobs (
  id uuid primary key,
  environment_id uuid not null,
  workspace_id uuid not null references public.workspaces(id) on delete restrict,
  actor_id uuid not null references public.profiles(id) on delete restrict,
  billing_account_id uuid not null,
  request_id uuid not null unique,
  object_key text not null unique references public.storage_objects(object_key) on delete restrict,
  write_token uuid not null default gen_random_uuid(),
  state text not null default 'reserved' check (state in ('reserved','sealed','cleanup_pending','cleaned')),
  cleanup_result text check (cleanup_result in ('absent','removed','foreign')),
  check ((state = 'cleaned') = (cleanup_result is not null)),
  evidence jsonb not null,
  foreign key (billing_account_id, request_id)
    references public.storage_objects(billing_account_id, request_id) on delete restrict
);
alter table private.review_backup_archive_jobs enable row level security;
revoke all on private.review_backup_archive_jobs from public, anon, authenticated, service_role;

-- Unsealed keys may contain a foreign object after a conditional PUT conflict.
-- Hold the reservation for the job-specific compensator; generic cleanup
-- must never infer physical ownership from the DB reservation alone.
create function private.review_hold_unsealed_backup() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists(select 1 from private.review_backup_archive_jobs j where j.object_key = old.object_key
    and ((new.status = 'delete_pending' and j.state = 'reserved')
      or (new.status = 'deleted' and j.state = 'cleanup_pending'))) then
    return null;
  end if;
  return new;
end;
$$;
revoke all on function private.review_hold_unsealed_backup() from public, anon, authenticated, service_role;
create trigger aa_review_hold_unsealed_backup before update of status on public.storage_objects
  for each row when (old.purpose = 'backup' and new.status in ('delete_pending','deleted'))
  execute function private.review_hold_unsealed_backup();

create function api.review_backup_archive_job(
  p_actor_id uuid, p_session_id uuid, p_workspace_id uuid, p_environment_id uuid,
  p_job_id uuid, p_action text, p_evidence jsonb
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_job private.review_backup_archive_jobs%rowtype;
  v_workspace public.workspaces%rowtype;
  v_object public.storage_objects%rowtype;
  v_entitlement public.billing_entitlements%rowtype;
  v_policy public.service_launch_policies%rowtype;
  v_request uuid;
  v_key text;
  v_retained_bytes numeric;
  v_file_bytes integer;
  v_archive_bytes integer;
  v_revision bigint;
begin
  if p_action is null or p_action not in ('read','reserve','seal') or p_job_id is null or p_environment_id is null then
    return jsonb_build_object('status','invalid');
  end if;
  if private.review_worker_staff_access(p_actor_id,p_session_id,p_workspace_id,'owner') is distinct from true
    or private.review_worker_staff_access(p_actor_id,p_session_id,p_workspace_id,'edit') is distinct from true then
    return jsonb_build_object('status','denied');
  end if;

  if p_action <> 'read' then
    perform pg_advisory_xact_lock(hashtextextended(p_job_id::text, 187));
    -- Coordinate ownership, authorization and usage with the rows updated by
    -- the existing workspace, approval, session and storage workflows.
    perform 1 from auth.users where id = p_actor_id for share;
    perform 1 from auth.sessions where id = p_session_id for share;
    perform 1 from private.approved_teachers where user_id = p_actor_id for share;
    perform 1 from public.workspaces where id = p_workspace_id for update;
    perform 1 from public.billing_accounts a join public.workspaces w on w.billing_account_id = a.id
      where w.id = p_workspace_id for update of a;
  end if;
  select w.* into v_workspace
    from public.workspaces w join public.billing_accounts a on a.id = w.billing_account_id
    where w.id = p_workspace_id and w.deleted_at is null and w.organization_id is null
      and w.created_by = p_actor_id and a.owner_user_id = p_actor_id and a.scope = 'individual';
  if not found or private.review_worker_staff_access(p_actor_id,p_session_id,p_workspace_id,'owner') is distinct from true
    or private.review_worker_staff_access(p_actor_id,p_session_id,p_workspace_id,'edit') is distinct from true then
    return jsonb_build_object('status','denied');
  end if;
  select * into v_job from private.review_backup_archive_jobs where id = p_job_id;
  if found and (v_job.environment_id,v_job.workspace_id,v_job.actor_id,v_job.billing_account_id) is distinct from
      (p_environment_id,p_workspace_id,p_actor_id,v_workspace.billing_account_id) then
    return jsonb_build_object('status','denied');
  end if;
  if v_job.state in ('cleanup_pending','cleaned') then
    return jsonb_build_object('status','conflict');
  end if;
  if v_job.state = 'sealed' then
    -- Re-check retention and object state and never recycle a finished ID.
    if api.review_read_backup_archive_seal(p_actor_id,p_session_id,p_workspace_id,p_job_id,p_environment_id)
        ->>'status' = 'denied' then return jsonb_build_object('status','denied'); end if;
  elsif p_action = 'reserve' and v_job.id is null then
    if jsonb_typeof(p_evidence) is distinct from 'object'
      or (select count(*) from jsonb_object_keys(p_evidence)) <> 8
      or coalesce(p_evidence->>'archiveBytes','') !~ '^[1-9][0-9]{0,7}$'
      or coalesce(p_evidence->>'storedBytes','') !~ '^[1-9][0-9]{0,7}$'
      or coalesce(p_evidence->>'keyVersion','') !~ '^[1-9][0-9]{0,9}$'
      or coalesce(p_evidence->>'draftRevision','') !~ '^[1-9][0-9]{0,18}$'
      or coalesce(p_evidence->>'createdAt','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z$'
      or coalesce(p_evidence->>'metadataSha256','') !~ '^[a-f0-9]{64}$'
      or coalesce(p_evidence->>'archiveSha256','') !~ '^[a-f0-9]{64}$'
      or coalesce(p_evidence->>'storedSha256','') !~ '^[a-f0-9]{64}$' then
      return jsonb_build_object('status','invalid');
    end if;
    v_file_bytes := (p_evidence->>'storedBytes')::integer;
    v_archive_bytes := (p_evidence->>'archiveBytes')::integer;
    if v_archive_bytes not between 100 and 24000100 or v_file_bytes <> v_archive_bytes + 40
      or (p_evidence->>'keyVersion')::bigint > 2147483647
      or v_workspace.draft_revision::text <> p_evidence->>'draftRevision' then
      return jsonb_build_object('status','conflict');
    end if;
    select * into v_entitlement from public.billing_entitlements where billing_account_id = v_workspace.billing_account_id;
    if not found or v_entitlement.can_write is distinct from true or v_entitlement.backup_retention_days <= 0 then
      return jsonb_build_object('status','denied');
    end if;
    if exists(select 1 from public.workspace_backups where id = p_job_id) then
      return jsonb_build_object('status','conflict');
    end if;
    v_request := gen_random_uuid();
    v_key := 'workspaces/' || p_workspace_id::text || '/backups/' || v_request::text;
    -- Reuse the registry and its quota/immutability guards. Generic upload RPCs
    -- intentionally reject 'backup' in this review environment.
    insert into public.storage_objects(object_key,billing_account_id,workspace_id,request_id,purpose,
      reserved_bytes,reservation_expires_at)
      values(v_key,v_workspace.billing_account_id,p_workspace_id,v_request,'backup',v_file_bytes,now()+interval '1 hour');
    insert into private.review_backup_archive_jobs(id,environment_id,workspace_id,actor_id,billing_account_id,
      request_id,object_key,evidence)
      values(p_job_id,p_environment_id,p_workspace_id,p_actor_id,v_workspace.billing_account_id,v_request,v_key,p_evidence)
      returning * into v_job;
  elsif p_action = 'seal' and v_job.id is not null then
    if v_job.evidence is distinct from p_evidence or v_workspace.draft_revision::text <> p_evidence->>'draftRevision' then
      return jsonb_build_object('status','conflict');
    end if;
    select * into v_object from public.storage_objects where object_key = v_job.object_key and purpose = 'backup'
      and request_id = v_job.request_id and workspace_id = p_workspace_id and billing_account_id = v_job.billing_account_id
      for update;
    if not found or v_object.status <> 'reserved' or v_object.reservation_expires_at <= clock_timestamp()
      or v_object.reserved_bytes <> (p_evidence->>'storedBytes')::integer then
      return jsonb_build_object('status','conflict');
    end if;
    select * into v_entitlement from public.billing_entitlements where billing_account_id = v_job.billing_account_id;
    if not found or v_entitlement.can_write is distinct from true or v_entitlement.backup_retention_days <= 0
      or not exists(select 1 from public.storage_usage u where u.billing_account_id = v_job.billing_account_id and u.over_limit_bytes = 0) then
      return jsonb_build_object('status','quota');
    end if;
    if private.is_free_launch_mode() and v_entitlement.scope = 'individual' and v_entitlement.access_state = 'free' then
      select * into v_policy from public.service_launch_policies where code = 'free_open_launch' and active;
      select coalesce(sum(coalesce(size_bytes,reserved_bytes)),0) into v_retained_bytes
        from public.storage_objects where workspace_id = p_workspace_id
        and billing_account_id = v_job.billing_account_id and status <> 'deleted';
      if v_object.reserved_bytes > v_policy.max_file_bytes or v_retained_bytes > v_policy.max_workspace_storage_bytes then
        return jsonb_build_object('status','quota');
      end if;
    end if;
    update public.storage_objects set status='ready',size_bytes=v_object.reserved_bytes,sha256=p_evidence->>'storedSha256'
      where object_key = v_job.object_key;
    v_revision := (p_evidence->>'draftRevision')::bigint;
    insert into public.workspace_backups(id,workspace_id,draft_revision,object_key,kind,retain_until)
      values(p_job_id,p_workspace_id,v_revision,v_job.object_key,'manual',now());
    insert into private.review_backup_archive_seals(backup_id,capture_id,environment_id,creator_id,owner_id,
      billing_account_id,storage_request_id,archive_format,archive_created_at,archive_bytes,metadata_sha256,
      archive_internal_sha256,stored_bytes,stored_sha256,encryption_format,key_version)
      values(p_job_id,p_job_id,p_environment_id,p_actor_id,p_actor_id,v_job.billing_account_id,v_job.request_id,
        'CTBK0001',(p_evidence->>'createdAt')::timestamptz,(p_evidence->>'archiveBytes')::integer,
        p_evidence->>'metadataSha256',p_evidence->>'archiveSha256',(p_evidence->>'storedBytes')::integer,
        p_evidence->>'storedSha256','CTBE0001',(p_evidence->>'keyVersion')::integer);
    update private.review_backup_archive_jobs set state = 'sealed' where id = p_job_id returning * into v_job;
  end if;

  if v_job.id is null then return jsonb_build_object('status','missing','billingAccountId',v_workspace.billing_account_id); end if;
  if v_job.state = 'reserved' and not exists(select 1 from public.storage_objects o where o.object_key = v_job.object_key
      and o.status = 'reserved' and o.reservation_expires_at > clock_timestamp()) then
    return jsonb_build_object('status','conflict');
  end if;
  return jsonb_build_object('status','ok','state',v_job.state,'billingAccountId',v_job.billing_account_id,
    'requestId',v_job.request_id,'objectKey',v_job.object_key,'writeToken',v_job.write_token,'evidence',v_job.evidence);
end;
$$;
revoke all on function api.review_backup_archive_job(uuid,uuid,uuid,uuid,uuid,text,jsonb)
  from public, anon, authenticated, service_role;
grant execute on function api.review_backup_archive_job(uuid,uuid,uuid,uuid,uuid,text,jsonb) to service_role;
