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
  archive_sha256 text not null check(archive_sha256 ~ '^[a-f0-9]{64}
  object_keys text[] not null,
  object_evidence jsonb not null,
  relation_sha256 text not null check(relation_sha256 ~ '^[a-f0-9]{64}$'),
  reserved_bytes bigint not null check (reserved_bytes >= 0),
  expires_at timestamptz not null,
  released_at timestamptz,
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
    if v_hold.released_at is not null or v_hold.expires_at <= clock_timestamp()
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
      billing_account_id,target_workspace_id,target_ids,account_ids,archive_sha256,object_keys,object_evidence,relation_sha256,reserved_bytes,expires_at)
      values(p_job_id,p_environment_id,p_backup_id,p_source_workspace_id,p_actor_id,p_billing_account_id,
        v_target,v_ids,v_accounts,p_plan->>'archiveSha256',v_keys,v_objects,p_plan->>'relationSha256',v_total,now()+interval '30 minutes')
      returning * into v_hold;
  end if;
  return jsonb_build_object('status','held','targetWorkspaceId',v_hold.target_workspace_id,'reservedBytes',v_hold.reserved_bytes::text,
    'targetIds',v_hold.target_ids,'accountIds',v_hold.account_ids,'archiveSha256',v_hold.archive_sha256,
    'relationSha256',v_hold.relation_sha256,'objects',v_hold.object_evidence);
end;
$$;
revoke all on function api.review_reserve_archive_restore(uuid,uuid,uuid,uuid,uuid,uuid,uuid,jsonb)
  from public, anon, authenticated, service_role;
grant execute on function api.review_reserve_archive_restore(uuid,uuid,uuid,uuid,uuid,uuid,uuid,jsonb) to service_role;

-- No object writers use these holds at this stage. Release only private
-- reservation rows; no storage objects or workspace rows are touched.
create function api.review_release_expired_archive_restore_holds(p_environment_id uuid,p_limit integer)
returns integer language sql security definer set search_path = '' as $$
  with candidates as (
    select id from private.review_archive_restore_holds
    where environment_id = p_environment_id and released_at is null and expires_at <= now()
    order by expires_at,id limit greatest(1,least(coalesce(p_limit,25),100)) for update skip locked
  ), released as (
    update private.review_archive_restore_holds h set released_at = now()
    from candidates c where h.id = c.id returning h.id
  )
  select count(*)::integer from released;
$$;
revoke all on function api.review_release_expired_archive_restore_holds(uuid,integer) from public, anon, authenticated, service_role;
grant execute on function api.review_release_expired_archive_restore_holds(uuid,integer) to service_role;
),
  object_keys text[] not null,
  object_evidence jsonb not null,
  relation_sha256 text not null check(relation_sha256 ~ '^[a-f0-9]{64}$'),
  reserved_bytes bigint not null check (reserved_bytes >= 0),
  expires_at timestamptz not null,
  released_at timestamptz,
  check(source_workspace_id <> target_workspace_id),
  check(cardinality(target_ids) between 1 and 20000),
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
    if v_hold.released_at is not null or v_hold.expires_at <= clock_timestamp() then
      return jsonb_build_object('status','conflict');
    end if;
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
    select array_agg(id::uuid) into v_ids from jsonb_array_elements_text(p_plan->'targetIds') as id;
    select array_agg(id::uuid) into v_accounts from jsonb_array_elements_text(p_plan->'accountIds') as id;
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
      billing_account_id,target_workspace_id,target_ids,object_keys,object_evidence,relation_sha256,reserved_bytes,expires_at)
      values(p_job_id,p_environment_id,p_backup_id,p_source_workspace_id,p_actor_id,p_billing_account_id,
        v_target,v_ids,v_keys,v_objects,p_plan->>'relationSha256',v_total,now()+interval '30 minutes')
      returning * into v_hold;
  end if;
  return jsonb_build_object('status','held','targetWorkspaceId',v_hold.target_workspace_id,'reservedBytes',v_hold.reserved_bytes::text);
end;
$$;
revoke all on function api.review_reserve_archive_restore(uuid,uuid,uuid,uuid,uuid,uuid,uuid,jsonb)
  from public, anon, authenticated, service_role;
grant execute on function api.review_reserve_archive_restore(uuid,uuid,uuid,uuid,uuid,uuid,uuid,jsonb) to service_role;

-- No object writers use these holds at this stage. Release only private
-- reservation rows; no storage objects or workspace rows are touched.
create function api.review_release_expired_archive_restore_holds(p_environment_id uuid,p_limit integer)
returns integer language sql security definer set search_path = '' as $$
  with candidates as (
    select id from private.review_archive_restore_holds
    where environment_id = p_environment_id and released_at is null and expires_at <= now()
    order by expires_at,id limit greatest(1,least(coalesce(p_limit,25),100)) for update skip locked
  ), released as (
    update private.review_archive_restore_holds h set released_at = now()
    from candidates c where h.id = c.id returning h.id
  )
  select count(*)::integer from released;
$$;
revoke all on function api.review_release_expired_archive_restore_holds(uuid,integer) from public, anon, authenticated, service_role;
grant execute on function api.review_release_expired_archive_restore_holds(uuid,integer) to service_role;
