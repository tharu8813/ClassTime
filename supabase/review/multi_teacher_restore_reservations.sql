-- REVIEW ONLY. Hold capacity and identifiers before the target workspace
-- exists. This candidate does not authorize target object writes.
create table private.review_archive_restore_holds (
  id uuid primary key,
  environment_id uuid not null,
  backup_id uuid not null,
  source_workspace_id uuid not null references public.workspaces(id) on delete restrict,
  actor_id uuid not null references public.profiles(id) on delete restrict,
  billing_account_id uuid not null references public.billing_accounts(id) on delete restrict,
  target_workspace_id uuid not null,
  -- Preserve the deterministic allocation sequence for replay.
  target_ids uuid[] not null,
  account_ids uuid[] not null,
  account_evidence jsonb not null,
  archive_sha256 text not null check(archive_sha256 ~ '^[a-f0-9]{64}$'),
  object_keys text[] not null,
  object_evidence jsonb not null,
  relation_sha256 text not null check(relation_sha256 ~ '^[a-f0-9]{64}$'),
  reserved_bytes bigint not null check (reserved_bytes >= 0),
  expires_at timestamptz not null,
  released_at timestamptz,
  write_token uuid unique,
  write_claimed_at timestamptz,
  writes_frozen_at timestamptz,
  commit_prepared_at timestamptz,
  check(commit_prepared_at is null or writes_frozen_at is not null),
  cleanup_token uuid unique,
  cleanup_claimed_at timestamptz,
  cleanup_completed_at timestamptz,
  check((cleanup_token is null) = (cleanup_claimed_at is null)),
  check(cleanup_token is null or writes_frozen_at is not null),
  check(cleanup_completed_at is null or (cleanup_token is not null and released_at is not null)),
  check(writes_frozen_at is null or write_token is not null),
  check((write_token is null) = (write_claimed_at is null)),
  check(source_workspace_id <> target_workspace_id),
  check(cardinality(target_ids) between 1 and 20000),
  check(cardinality(account_ids) between 1 and 10001),
  check(cardinality(object_keys) between 1 and 10)
);
create index review_archive_restore_active_account_holds on private.review_archive_restore_holds(billing_account_id)
  where released_at is null;
alter table private.review_archive_restore_holds enable row level security;
revoke all on private.review_archive_restore_holds from public, anon, authenticated, service_role;

-- Share the billing lock used by the existing registry trigger so a normal
-- reservation and a restore hold cannot both spend the same available bytes.
create function private.review_guard_restore_held_capacity() returns trigger
language plpgsql security definer set search_path = '' as $$
declare held bigint; available bigint;
begin
  perform 1 from public.billing_accounts where id = new.billing_account_id for update;
  select coalesce(sum(reserved_bytes),0) into held
    from private.review_archive_restore_holds where billing_account_id = new.billing_account_id and released_at is null;
  if held > 0 then
    select available_bytes into available from public.storage_usage where billing_account_id = new.billing_account_id;
    if available is null or new.reserved_bytes > greatest(available - held,0) then
      raise exception 'Storage quota exceeded';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function private.review_guard_restore_held_capacity() from public, anon, authenticated, service_role;
create trigger aa_review_restore_held_capacity before insert on public.storage_objects
  for each row execute function private.review_guard_restore_held_capacity();

create function api.review_reserve_archive_restore(
  p_actor_id uuid, p_session_id uuid, p_environment_id uuid, p_job_id uuid, p_backup_id uuid,
  p_source_workspace_id uuid, p_billing_account_id uuid, p_plan jsonb
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_hold private.review_archive_restore_holds%rowtype;
  v_seal jsonb;
  v_evidence jsonb;
  v_target uuid;
  v_ids uuid[];
  v_accounts uuid[];
  v_keys text[];
  v_objects jsonb;
  v_total bigint;
  v_largest bigint;
  v_held bigint;
  v_quota jsonb;
begin
  if p_job_id is null or p_environment_id is null or
     private.review_worker_staff_access(p_actor_id,p_session_id,p_source_workspace_id,'owner') is distinct from true
     or private.review_worker_staff_access(p_actor_id,p_session_id,p_source_workspace_id,'edit') is distinct from true
  then return jsonb_build_object('status','denied'); end if;
  if p_plan is not null then
    -- Serialize target namespace allocation across billing accounts. Standard
    -- upload reservations serialize via the same billing row lock below.
    perform pg_advisory_xact_lock(260601::bigint);
    perform 1 from auth.users where id = p_actor_id for share;
    perform 1 from auth.sessions where id = p_session_id for share;
    perform 1 from private.approved_teachers where user_id = p_actor_id for share;
    perform 1 from public.workspaces where id = p_source_workspace_id for share;
    perform 1 from public.billing_accounts where id = p_billing_account_id for update;
  end if;
  v_seal := api.review_read_backup_archive_seal(p_actor_id,p_session_id,p_source_workspace_id,p_backup_id,p_environment_id);
  if v_seal->>'status' = 'denied' or not exists (
    select 1 from public.billing_accounts b join public.billing_entitlements e on e.billing_account_id = b.id
    where b.id = p_billing_account_id and b.scope = 'individual' and b.owner_user_id = p_actor_id and e.can_write
  ) then return jsonb_build_object('status','denied'); end if;

  select * into v_hold from private.review_archive_restore_holds where id = p_job_id;
  if found then
    if (v_hold.environment_id,v_hold.backup_id,v_hold.source_workspace_id,v_hold.actor_id,v_hold.billing_account_id)
      is distinct from (p_environment_id,p_backup_id,p_source_workspace_id,p_actor_id,p_billing_account_id)
      then return jsonb_build_object('status','denied'); end if;
    if v_hold.released_at is not null or v_hold.writes_frozen_at is not null or v_hold.expires_at <= clock_timestamp()
      or v_seal->'evidence'->>'archiveSha256' is distinct from v_hold.archive_sha256 then
      return jsonb_build_object('status','conflict');
    end if;
    if p_plan is not null and (
      p_plan->>'workspaceId' is distinct from v_hold.target_workspace_id::text
      or p_plan->>'archiveSha256' is distinct from v_hold.archive_sha256
      or p_plan->>'relationSha256' is distinct from v_hold.relation_sha256
      or p_plan->'targetIds' is distinct from to_jsonb(v_hold.target_ids)
      or p_plan->'accountIds' is distinct from to_jsonb(v_hold.account_ids)
      or p_plan->'objects' is distinct from v_hold.object_evidence)
      then return jsonb_build_object('status','conflict'); end if;
  elsif p_plan is null then
    return jsonb_build_object('status','missing');
  else
    if jsonb_typeof(p_plan) is distinct from 'object' or jsonb_typeof(p_plan->'targetIds') is distinct from 'array'
      or jsonb_typeof(p_plan->'accountIds') is distinct from 'array' or jsonb_typeof(p_plan->'objects') is distinct from 'array'
      or coalesce(p_plan->>'relationSha256','') !~ '^[a-f0-9]{64}$'
      or v_seal->'evidence'->>'archiveSha256' is distinct from p_plan->>'archiveSha256'
      then return jsonb_build_object('status','invalid'); end if;
    v_target := (p_plan->>'workspaceId')::uuid;
    v_objects := p_plan->'objects';
    if v_target is null or v_target in (p_source_workspace_id,p_job_id,p_backup_id)
      or jsonb_array_length(v_objects) not between 1 and 10
      or jsonb_array_length(p_plan->'targetIds') not between 1 and 20000
      or jsonb_array_length(p_plan->'accountIds') not between 1 and 10001
      then return jsonb_build_object('status','invalid'); end if;
    select array_agg(id::uuid order by ord) into v_ids from jsonb_array_elements_text(p_plan->'targetIds') with ordinality as t(id,ord);
    select array_agg(id::uuid order by ord) into v_accounts from jsonb_array_elements_text(p_plan->'accountIds') with ordinality as t(id,ord);
    if v_ids[1] is distinct from v_target or p_job_id=any(v_ids) or p_backup_id=any(v_ids) then
      return jsonb_build_object('status','invalid');
    end if;
    if exists(select 1 from jsonb_to_recordset(v_objects) o(object_key text,request_id uuid,sha256 text,size_bytes bigint,purpose text)
      where o.object_key is null or o.request_id is null or not(o.request_id=any(v_ids))
      or right(o.object_key,37) <> '/'||o.request_id::text
      or not (case o.purpose
        when 'workspace_file' then starts_with(o.object_key,'workspaces/'||v_target::text||'/student/files/')
        when 'private_material' then starts_with(o.object_key,'workspaces/'||v_target::text||'/private/materials/')
        when 'test' then starts_with(o.object_key,'workspaces/'||v_target::text||'/private/tests/')
        when 'library' then starts_with(o.object_key,'workspaces/'||v_target::text||'/private/libraries/')
        when 'workspace_version' then starts_with(o.object_key,'workspaces/'||v_target::text||'/versions/')
        when 'publication_student' then starts_with(o.object_key,'published/'||v_target::text||'/')
        when 'publication_private' then starts_with(o.object_key,'published/'||v_target::text||'/')
        when 'student_draft' then starts_with(o.object_key,'student-progress/'||v_target::text||'/')
        when 'submission' then starts_with(o.object_key,'submissions/'||v_target::text||'/')
        when 'grading' then split_part(o.object_key,'/',1) = 'grading' and split_part(o.object_key,'/',4) = 'private'
          and exists(select 1 from unnest(v_ids) as id where id::text = split_part(o.object_key,'/',2))
          and exists(select 1 from unnest(v_ids) as id where id::text = split_part(o.object_key,'/',3))
        else false end)
      or o.sha256 is null or o.sha256 !~ '^[a-f0-9]{64}$'
      or o.size_bytes is null or o.size_bytes not between 0 and 10000000) then
      return jsonb_build_object('status','invalid');
    end if;
    if (select count(distinct request_id) from jsonb_to_recordset(v_objects) o(request_id uuid)) <> jsonb_array_length(v_objects)
      then return jsonb_build_object('status','invalid'); end if;
    select array_agg(object_key order by object_key),sum(size_bytes),max(size_bytes)
      into v_keys,v_total,v_largest from jsonb_to_recordset(v_objects) o(object_key text,size_bytes bigint);
    if exists(select 1 from private.review_archive_restore_holds h where h.released_at is null
      and (h.target_ids && v_ids or h.object_keys && v_keys))
    then return jsonb_build_object('status','conflict'); end if;
    v_evidence := api.review_restore_target_evidence(p_actor_id,p_session_id,p_source_workspace_id,v_target,
      p_billing_account_id,v_accounts,v_ids,v_keys);
    if v_evidence->>'format' is distinct from 'classtime.review.restore-target-evidence.v1'
      or exists(select 1 from jsonb_array_elements(v_evidence->'targetIds') r where r->>'available' is distinct from 'true')
      or exists(select 1 from jsonb_array_elements(v_evidence->'targetKeys') r where r->>'registryAvailable' is distinct from 'true')
      or exists(select 1 from jsonb_array_elements(v_evidence->'accounts') r where r->>'active' is distinct from 'true')
      then return jsonb_build_object('status','conflict'); end if;
    select coalesce(sum(reserved_bytes),0) into v_held from private.review_archive_restore_holds
      where billing_account_id = p_billing_account_id and released_at is null;
    v_quota := v_evidence->'quota';
    if (v_quota->>'accountUsedBytes')::bigint + v_held + v_total > (v_quota->>'accountLimitBytes')::bigint
      or (v_quota->>'workspaceUsedBytes')::bigint + v_total > (v_quota->>'workspaceLimitBytes')::bigint
      or v_largest > (v_quota->>'fileLimitBytes')::bigint then
      return jsonb_build_object('status','quota');
    end if;
    insert into private.review_archive_restore_holds(id,environment_id,backup_id,source_workspace_id,actor_id,
      billing_account_id,target_workspace_id,target_ids,account_ids,account_evidence,archive_sha256,object_keys,object_evidence,relation_sha256,reserved_bytes,expires_at)
      values(p_job_id,p_environment_id,p_backup_id,p_source_workspace_id,p_actor_id,p_billing_account_id,
        v_target,v_ids,v_accounts,v_evidence->'accounts',p_plan->>'archiveSha256',v_keys,v_objects,p_plan->>'relationSha256',v_total,now()+interval '30 minutes')
      returning * into v_hold;
  end if;
  return jsonb_build_object('status','held','targetWorkspaceId',v_hold.target_workspace_id,'reservedBytes',v_hold.reserved_bytes::text,
    'targetIds',v_hold.target_ids,'accountIds',v_hold.account_ids,'archiveSha256',v_hold.archive_sha256,
    'relationSha256',v_hold.relation_sha256,'objects',v_hold.object_evidence,'writeToken',v_hold.write_token);
end;
$$;
revoke all on function api.review_reserve_archive_restore(uuid,uuid,uuid,uuid,uuid,uuid,uuid,jsonb)
  from public, anon, authenticated, service_role;
grant execute on function api.review_reserve_archive_restore(uuid,uuid,uuid,uuid,uuid,uuid,uuid,jsonb) to service_role;

-- Only never-claimed holds may expire automatically. A claimed job may
-- have written objects in a future stage; require dedicated compensation.
create function api.review_release_expired_archive_restore_holds(p_environment_id uuid,p_limit integer)
returns integer language sql security definer set search_path = '' as $$
  with candidates as (
    select id from private.review_archive_restore_holds
    where environment_id = p_environment_id and released_at is null and write_token is null and expires_at <= now()
    order by expires_at,id limit greatest(1,least(coalesce(p_limit,25),100)) for update skip locked
  ), released as (
    update private.review_archive_restore_holds h set released_at = now()
    from candidates c where h.id = c.id returning h.id
  )
  select count(*)::integer from released;
$$;
revoke all on function api.review_release_expired_archive_restore_holds(uuid,integer) from public, anon, authenticated, service_role;
grant execute on function api.review_release_expired_archive_restore_holds(uuid,integer) to service_role;

-- Review-only write intent. A token binds future object ownership to this
-- immutable hold. It is not yet a PUT lease or a completed restore.
create function api.review_claim_archive_restore_write(
  p_actor_id uuid,p_session_id uuid,p_environment_id uuid,p_job_id uuid,p_backup_id uuid,
  p_source_workspace_id uuid,p_billing_account_id uuid,p_relation_sha256 text,p_archive_sha256 text
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_hold private.review_archive_restore_holds%rowtype;
  v_seal jsonb;
  v_evidence jsonb;
  v_quota jsonb;
  v_held numeric;
  v_largest bigint;
begin
  if p_job_id is null or p_environment_id is null then
    return jsonb_build_object('status','denied');
  end if;
  -- Match the namespace and billing lock order of reservation creation.
  perform pg_advisory_xact_lock(260601::bigint);
  perform 1 from auth.users where id=p_actor_id for share;
  perform 1 from auth.sessions where id=p_session_id for share;
  perform 1 from private.approved_teachers where user_id=p_actor_id for share;
  perform 1 from public.workspaces where id=p_source_workspace_id for share;
  perform 1 from public.billing_accounts where id=p_billing_account_id for update;
  if private.review_worker_staff_access(p_actor_id,p_session_id,p_source_workspace_id,'owner') is distinct from true
     or private.review_worker_staff_access(p_actor_id,p_session_id,p_source_workspace_id,'edit') is distinct from true
  then return jsonb_build_object('status','denied'); end if;
  select * into v_hold from private.review_archive_restore_holds where id=p_job_id for update;
  if not found or (v_hold.environment_id,v_hold.backup_id,v_hold.source_workspace_id,v_hold.actor_id,v_hold.billing_account_id)
     is distinct from (p_environment_id,p_backup_id,p_source_workspace_id,p_actor_id,p_billing_account_id)
  then return jsonb_build_object('status','denied'); end if;
  if v_hold.released_at is not null or v_hold.writes_frozen_at is not null or v_hold.expires_at<=clock_timestamp()
    or v_hold.relation_sha256 is distinct from p_relation_sha256
    or v_hold.archive_sha256 is distinct from p_archive_sha256
  then return jsonb_build_object('status','conflict'); end if;
  v_seal:=api.review_read_backup_archive_seal(p_actor_id,p_session_id,p_source_workspace_id,p_backup_id,p_environment_id);
  if v_seal->'evidence'->>'archiveSha256' is distinct from v_hold.archive_sha256
  then return jsonb_build_object('status','denied'); end if;
  v_evidence:=api.review_restore_target_evidence(p_actor_id,p_session_id,p_source_workspace_id,v_hold.target_workspace_id,
    p_billing_account_id,v_hold.account_ids,v_hold.target_ids,v_hold.object_keys);
  if v_evidence->>'format' is distinct from 'classtime.review.restore-target-evidence.v1'
    or v_evidence->'accounts' is distinct from v_hold.account_evidence
    or exists(select 1 from jsonb_array_elements(v_evidence->'accounts') r where r->>'active' is distinct from 'true')
    or exists(select 1 from jsonb_array_elements(v_evidence->'targetIds') r where r->>'available' is distinct from 'true')
    or exists(select 1 from jsonb_array_elements(v_evidence->'targetKeys') r where r->>'registryAvailable' is distinct from 'true')
  then return jsonb_build_object('status','conflict'); end if;
  select coalesce(sum(reserved_bytes),0) into v_held from private.review_archive_restore_holds
    where billing_account_id=p_billing_account_id and released_at is null;
  select max(size_bytes) into v_largest from jsonb_to_recordset(v_hold.object_evidence) o(size_bytes bigint);
  v_quota:=v_evidence->'quota';
  -- The account sum already includes this hold. Do not charge it twice.
  if (v_quota->>'accountUsedBytes')::numeric+v_held>(v_quota->>'accountLimitBytes')::numeric
    or (v_quota->>'workspaceUsedBytes')::numeric+v_hold.reserved_bytes>(v_quota->>'workspaceLimitBytes')::numeric
    or v_largest>(v_quota->>'fileLimitBytes')::numeric
  then return jsonb_build_object('status','quota'); end if;
  if v_hold.write_token is null then
    update private.review_archive_restore_holds
      set write_token=gen_random_uuid(),write_claimed_at=clock_timestamp()
      where id=p_job_id returning * into v_hold;
  end if;
  return jsonb_build_object('status','claimed','jobId',v_hold.id,'targetWorkspaceId',v_hold.target_workspace_id,
    'writeToken',v_hold.write_token,'relationSha256',v_hold.relation_sha256,'archiveSha256',v_hold.archive_sha256);
end;
$$;
revoke all on function api.review_claim_archive_restore_write(uuid,uuid,uuid,uuid,uuid,uuid,uuid,text,text)
  from public,anon,authenticated,service_role;
grant execute on function api.review_claim_archive_restore_write(uuid,uuid,uuid,uuid,uuid,uuid,uuid,text,text) to service_role;

-- Record each possibly outstanding physical PUT BEFORE invoking R2. Never
-- infer settlement from elapsed time, object existence, or a later retry.
create table private.review_archive_restore_put_attempts (
  id uuid primary key,
  job_id uuid not null references private.review_archive_restore_holds(id) on delete restrict,
  session_id uuid not null,
  object_key text not null,
  started_at timestamptz not null default clock_timestamp(),
  settled_at timestamptz,
  outcome text check(outcome in ('created','condition_failed')),
  check((settled_at is null) = (outcome is null))
);
create index review_restore_put_attempts_job on private.review_archive_restore_put_attempts(job_id);
alter table private.review_archive_restore_put_attempts enable row level security;
revoke all on private.review_archive_restore_put_attempts from public,anon,authenticated,service_role;

create function api.review_begin_archive_restore_put(
  p_actor_id uuid,p_session_id uuid,p_environment_id uuid,p_job_id uuid,p_backup_id uuid,
  p_source_workspace_id uuid,p_billing_account_id uuid,p_relation_sha256 text,p_archive_sha256 text,
  p_write_token uuid,p_attempt_id uuid,p_object_key text
) returns jsonb language plpgsql security definer set search_path='' as $$
declare v_claim jsonb; v_hold private.review_archive_restore_holds%rowtype;
begin
  if p_write_token is null or p_attempt_id is null or p_object_key is null or
     not exists(select 1 from private.review_archive_restore_holds h where h.id=p_job_id
       and h.environment_id=p_environment_id and h.actor_id=p_actor_id and h.write_token=p_write_token)
  then return jsonb_build_object('status','denied'); end if;
  -- Existing claim routine holds the namespace, billing and job locks until
  -- this transaction ends. Freeze and begin therefore serialize on the job.
  v_claim:=api.review_claim_archive_restore_write(p_actor_id,p_session_id,p_environment_id,p_job_id,
    p_backup_id,p_source_workspace_id,p_billing_account_id,p_relation_sha256,p_archive_sha256);
  if v_claim->>'status' is distinct from 'claimed' then return v_claim; end if;
  select * into v_hold from private.review_archive_restore_holds where id=p_job_id for update;
  if v_hold.write_token is distinct from p_write_token or v_hold.writes_frozen_at is not null
    or not coalesce(p_object_key=any(v_hold.object_keys),false)
    or (select count(*) from private.review_archive_restore_put_attempts where job_id=p_job_id)>=100
  then return jsonb_build_object('status','conflict'); end if;
  insert into private.review_archive_restore_put_attempts(id,job_id,session_id,object_key)
    values(p_attempt_id,p_job_id,p_session_id,p_object_key) on conflict(id) do nothing;
  -- A duplicate ID never issues a second permission to invoke the same PUT.
  if not found then return jsonb_build_object('status','conflict'); end if;
  return jsonb_build_object('status','begun','attemptId',p_attempt_id);
end;
$$;
revoke all on function api.review_begin_archive_restore_put(uuid,uuid,uuid,uuid,uuid,uuid,uuid,text,text,uuid,uuid,text)
  from public,anon,authenticated,service_role;
grant execute on function api.review_begin_archive_restore_put(uuid,uuid,uuid,uuid,uuid,uuid,uuid,text,text,uuid,uuid,text) to service_role;

-- Acknowledge only a definitive returned PUT result. Settlement is allowed
-- after expiry/revocation/freeze; it cannot authorize any new storage write.
-- A trusted internal Worker must call this only after its own PUT resolves.
create function api.review_settle_archive_restore_put(
  p_actor_id uuid,p_session_id uuid,p_environment_id uuid,p_job_id uuid,p_write_token uuid,
  p_attempt_id uuid,p_outcome text
) returns jsonb language plpgsql security definer set search_path='' as $$
declare v_hold private.review_archive_restore_holds%rowtype; v_attempt private.review_archive_restore_put_attempts%rowtype;
begin
  if p_outcome is null or p_outcome not in ('created','condition_failed') or p_write_token is null
    then return jsonb_build_object('status','conflict'); end if;
  select * into v_hold from private.review_archive_restore_holds where id=p_job_id for update;
  if not found or v_hold.released_at is not null or
    (v_hold.environment_id,v_hold.actor_id,v_hold.write_token) is distinct from (p_environment_id,p_actor_id,p_write_token)
    then return jsonb_build_object('status','denied'); end if;
  select * into v_attempt from private.review_archive_restore_put_attempts
    where id=p_attempt_id and job_id=p_job_id and session_id=p_session_id for update;
  if not found then return jsonb_build_object('status','denied'); end if;
  if v_attempt.settled_at is not null and v_attempt.outcome is distinct from p_outcome
    then return jsonb_build_object('status','conflict'); end if;
  if v_attempt.settled_at is null then
    update private.review_archive_restore_put_attempts set settled_at=clock_timestamp(),outcome=p_outcome where id=p_attempt_id;
  end if;
  return jsonb_build_object('status','settled','attemptId',p_attempt_id);
end;
$$;
revoke all on function api.review_settle_archive_restore_put(uuid,uuid,uuid,uuid,uuid,uuid,text)
  from public,anon,authenticated,service_role;
grant execute on function api.review_settle_archive_restore_put(uuid,uuid,uuid,uuid,uuid,uuid,text) to service_role;

-- Freeze expired claimed jobs before any future compensator may inspect
-- objects. Outstanding or uncertain attempts keep the hold quarantined.
-- Neither result permits deletion/release in this review stage.
create function api.review_freeze_archive_restore_writes(p_environment_id uuid,p_job_id uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare v_hold private.review_archive_restore_holds%rowtype; v_pending integer;
begin
  select * into v_hold from private.review_archive_restore_holds
    where id=p_job_id and environment_id=p_environment_id for update;
  if not found or v_hold.released_at is not null or v_hold.write_token is null
    or v_hold.expires_at>clock_timestamp()
    then return jsonb_build_object('status','ineligible'); end if;
  if v_hold.writes_frozen_at is null then
    update private.review_archive_restore_holds set writes_frozen_at=clock_timestamp() where id=p_job_id;
  end if;
  select count(*)::integer into v_pending from private.review_archive_restore_put_attempts
    where job_id=p_job_id and settled_at is null;
  return jsonb_build_object('status',case when v_pending=0 then 'drained' else 'blocked' end,
    'pendingAttemptCount',v_pending);
end;
$$;
revoke all on function api.review_freeze_archive_restore_writes(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function api.review_freeze_archive_restore_writes(uuid,uuid) to service_role;

-- A single maintenance invocation may inspect/delete a drained job's
-- isolated target objects. Do not reissue this permit after an uncertain
-- response: a delayed DELETE must never outlive the held namespace.
create function api.review_claim_archive_restore_cleanup(p_environment_id uuid,p_job_id uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare v_hold private.review_archive_restore_holds%rowtype; v_pending integer;
begin
  -- Same namespace lock as allocation; then lock billing before hold.
  perform pg_advisory_xact_lock(260601::bigint);
  select * into v_hold from private.review_archive_restore_holds
    where id=p_job_id and environment_id=p_environment_id;
  if not found then return jsonb_build_object('status','ineligible'); end if;
  perform 1 from public.billing_accounts where id=v_hold.billing_account_id for update;
  select * into v_hold from private.review_archive_restore_holds
    where id=p_job_id and environment_id=p_environment_id for update;
  if not found then return jsonb_build_object('status','ineligible'); end if;
  if v_hold.cleanup_completed_at is not null then return jsonb_build_object('status','complete'); end if;
  if v_hold.released_at is not null or v_hold.write_token is null or v_hold.expires_at>clock_timestamp()
    then return jsonb_build_object('status','ineligible'); end if;
  if v_hold.writes_frozen_at is null then
    update private.review_archive_restore_holds set writes_frozen_at=clock_timestamp() where id=p_job_id;
  end if;
  select count(*)::integer into v_pending from private.review_archive_restore_put_attempts
    where job_id=p_job_id and settled_at is null;
  if v_pending>0 then return jsonb_build_object('status','blocked_writes'); end if;
  if v_hold.cleanup_token is not null then return jsonb_build_object('status','blocked_cleanup'); end if;
  -- Never clean a target that has already become a registered workspace or
  -- storage object (including retained/deleted registry entries).
  if exists(select 1 from public.workspaces where id=v_hold.target_workspace_id)
    or exists(select 1 from public.storage_objects where workspace_id=v_hold.target_workspace_id
      or object_key=any(v_hold.object_keys) or request_id=any(v_hold.target_ids))
    then return jsonb_build_object('status','blocked_collision'); end if;
  update private.review_archive_restore_holds set cleanup_token=gen_random_uuid(),cleanup_claimed_at=clock_timestamp()
    where id=p_job_id returning * into v_hold;
  return jsonb_build_object('status','claimed','jobId',v_hold.id,'writeToken',v_hold.write_token,
    'cleanupToken',v_hold.cleanup_token,'targetWorkspaceId',v_hold.target_workspace_id,'objects',v_hold.object_evidence);
end;
$$;
revoke all on function api.review_claim_archive_restore_cleanup(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function api.review_claim_archive_restore_cleanup(uuid,uuid) to service_role;

-- Trusted internal caller supplies the exact keys it has verified absent
-- after all its own DELETE responses have returned definitively.
create function api.review_finish_archive_restore_cleanup(
  p_environment_id uuid,p_job_id uuid,p_cleanup_token uuid,p_absent_keys text[]
) returns jsonb language plpgsql security definer set search_path='' as $$
declare v_hold private.review_archive_restore_holds%rowtype;
begin
  perform pg_advisory_xact_lock(260601::bigint);
  select * into v_hold from private.review_archive_restore_holds
    where id=p_job_id and environment_id=p_environment_id;
  if not found then return jsonb_build_object('status','conflict'); end if;
  perform 1 from public.billing_accounts where id=v_hold.billing_account_id for update;
  select * into v_hold from private.review_archive_restore_holds
    where id=p_job_id and environment_id=p_environment_id for update;
  if not found or p_cleanup_token is null or v_hold.cleanup_token is distinct from p_cleanup_token
    or p_absent_keys is null or cardinality(p_absent_keys)<>cardinality(v_hold.object_keys)
    or (select count(distinct k) from unnest(p_absent_keys) k)<>cardinality(p_absent_keys)
    or not (p_absent_keys @> v_hold.object_keys and v_hold.object_keys @> p_absent_keys)
    then return jsonb_build_object('status','conflict'); end if;
  if v_hold.cleanup_completed_at is not null then return jsonb_build_object('status','complete'); end if;
  if v_hold.released_at is not null or v_hold.writes_frozen_at is null or v_hold.expires_at>clock_timestamp()
    or exists(select 1 from private.review_archive_restore_put_attempts where job_id=p_job_id and settled_at is null)
    or exists(select 1 from public.workspaces where id=v_hold.target_workspace_id)
    or exists(select 1 from public.storage_objects where workspace_id=v_hold.target_workspace_id
      or object_key=any(v_hold.object_keys) or request_id=any(v_hold.target_ids))
    then return jsonb_build_object('status','conflict'); end if;
  update private.review_archive_restore_holds set released_at=clock_timestamp(),cleanup_completed_at=clock_timestamp()
    where id=p_job_id;
  return jsonb_build_object('status','complete');
end;
$$;
revoke all on function api.review_finish_archive_restore_cleanup(uuid,uuid,uuid,text[]) from public,anon,authenticated,service_role;
grant execute on function api.review_finish_archive_restore_cleanup(uuid,uuid,uuid,text[]) to service_role;

-- Prepare only a live, completely read-back verified and drained hold for
-- a later atomic restore. No target workspace or registry row is inserted.
create function api.review_prepare_archive_restore_commit(
  p_actor_id uuid,p_session_id uuid,p_environment_id uuid,p_job_id uuid,p_backup_id uuid,
  p_source_workspace_id uuid,p_billing_account_id uuid,p_relation_sha256 text,p_archive_sha256 text,
  p_write_token uuid,p_verified_objects jsonb
) returns jsonb language plpgsql security definer set search_path='' as $$
declare v_claim jsonb; v_hold private.review_archive_restore_holds%rowtype;
begin
  if p_write_token is null or not exists(select 1 from private.review_archive_restore_holds h
    where h.id=p_job_id and h.actor_id=p_actor_id and h.environment_id=p_environment_id and h.write_token=p_write_token)
    then return jsonb_build_object('status','denied'); end if;
  v_claim:=api.review_claim_archive_restore_write(p_actor_id,p_session_id,p_environment_id,p_job_id,p_backup_id,
    p_source_workspace_id,p_billing_account_id,p_relation_sha256,p_archive_sha256);
  if v_claim->>'status' is distinct from 'claimed' then return v_claim; end if;
  select * into v_hold from private.review_archive_restore_holds where id=p_job_id for update;
  if v_hold.write_token is distinct from p_write_token
    or v_hold.cleanup_token is not null or v_hold.writes_frozen_at is not null
    or p_verified_objects is distinct from v_hold.object_evidence
    or exists(select 1 from private.review_archive_restore_put_attempts where job_id=p_job_id and settled_at is null)
    or exists(select 1 from unnest(v_hold.object_keys) k where not exists(
      select 1 from private.review_archive_restore_put_attempts a
      where a.job_id=p_job_id and a.object_key=k and a.outcome='created' and a.settled_at is not null))
    then return jsonb_build_object('status','conflict'); end if;
  update private.review_archive_restore_holds set writes_frozen_at=clock_timestamp(),commit_prepared_at=clock_timestamp()
    where id=p_job_id;
  return jsonb_build_object('status','prepared','jobId',p_job_id,'targetWorkspaceId',v_hold.target_workspace_id);
end;
$$;
revoke all on function api.review_prepare_archive_restore_commit(uuid,uuid,uuid,uuid,uuid,uuid,uuid,text,text,uuid,jsonb)
  from public,anon,authenticated,service_role;
grant execute on function api.review_prepare_archive_restore_commit(uuid,uuid,uuid,uuid,uuid,uuid,uuid,text,text,uuid,jsonb) to service_role;

-- PRIVATE transaction building block only. Must be invoked by a future
-- atomic finalizer after its fresh actor/plan/quota validation and insertion
-- of the exact new workspace, before any related rows are inserted. No RPC
-- exposes this helper; isolated tests exercise it inside a rolled-back tx.
-- Never commit a transaction containing only this registry transfer.
create function private.review_transfer_restore_registry(p_job_id uuid,p_write_token uuid)
returns integer language plpgsql security invoker set search_path='' as $$
declare v_hold private.review_archive_restore_holds%rowtype; v_count integer;
begin
  perform pg_advisory_xact_lock(260601::bigint);
  select * into v_hold from private.review_archive_restore_holds where id=p_job_id;
  if not found then raise exception 'Restore registry transfer conflict'; end if;
  perform 1 from public.billing_accounts where id=v_hold.billing_account_id for update;
  select * into v_hold from private.review_archive_restore_holds where id=p_job_id for update;
  if not found or p_write_token is null or v_hold.write_token is distinct from p_write_token
    or v_hold.commit_prepared_at is null or v_hold.writes_frozen_at is null
    or v_hold.released_at is not null or v_hold.cleanup_token is not null
    or v_hold.expires_at<=clock_timestamp()
    or exists(select 1 from private.review_archive_restore_put_attempts where job_id=p_job_id and settled_at is null)
    or not exists(select 1 from public.workspaces w where w.id=v_hold.target_workspace_id
      and w.billing_account_id=v_hold.billing_account_id and w.created_by=v_hold.actor_id
      and w.organization_id is null and w.deleted_at is null)
    or exists(select 1 from public.storage_objects where workspace_id=v_hold.target_workspace_id
      or object_key=any(v_hold.object_keys) or request_id=any(v_hold.target_ids))
    then raise exception 'Restore registry transfer conflict'; end if;
  -- Release the private hold inside the same billing-locked transaction
  -- BEFORE normal inserts. Other writers cannot spend these bytes. Any
  -- failed guard or subsequent relation insert rolls back both changes.
  update private.review_archive_restore_holds set released_at=clock_timestamp() where id=p_job_id;
  insert into public.storage_objects(object_key,billing_account_id,workspace_id,request_id,purpose,reserved_bytes,reservation_expires_at)
    select o.object_key,v_hold.billing_account_id,v_hold.target_workspace_id,o.request_id,o.purpose,o.size_bytes,now()+interval '5 minutes'
    from jsonb_to_recordset(v_hold.object_evidence) o(object_key text,request_id uuid,purpose text,size_bytes bigint);
  get diagnostics v_count=row_count;
  if v_count<>cardinality(v_hold.object_keys) then raise exception 'Restore registry count mismatch'; end if;
  update public.storage_objects s set status='ready',size_bytes=o.size_bytes,sha256=o.sha256
    from jsonb_to_recordset(v_hold.object_evidence) o(object_key text,size_bytes bigint,sha256 text)
    where s.object_key=o.object_key and s.workspace_id=v_hold.target_workspace_id and s.status='reserved';
  get diagnostics v_count=row_count;
  if v_count<>cardinality(v_hold.object_keys) then raise exception 'Restore registry count mismatch'; end if;
  return v_count;
end;
$$;
revoke all on function private.review_transfer_restore_registry(uuid,uuid) from public,anon,authenticated,service_role;
