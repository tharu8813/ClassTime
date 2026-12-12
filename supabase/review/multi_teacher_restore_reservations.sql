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
  -- Some existing callers may already hold billing or entity row locks.
  -- Never wait for the namespace lock here: a restore can own it while
  -- waiting for those rows. Fail closed rather than invert the lock order.
  -- Ordinary registry inserts only need a shared namespace lock: they
  -- may proceed concurrently, but exclude restore allocation/finalization.
  -- The exclusive restore owner can also acquire its own shared lock.
  -- A transaction-wide snapshot can predate a committed hold even after locking.
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'Idempotency parameter mismatch';
  end if;
  if not pg_try_advisory_xact_lock_shared(260601::bigint) then
    raise exception 'Idempotency parameter mismatch';
  end if;
  perform 1 from public.billing_accounts where id = new.billing_account_id for update;
  -- Identity protection is global; quota remains account scoped.
  -- Released holds are excluded, including the atomic registry transfer.
  -- This is a DB registry fence, not a physical R2 writer fence.
  if exists(select 1 from private.review_archive_restore_holds h
    where h.released_at is null
      and (new.request_id = any(h.target_ids) or new.object_key = any(h.object_keys)
        or new.workspace_id = h.target_workspace_id))
  then raise exception 'Idempotency parameter mismatch'; end if;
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

-- Review-only first draft entity fence. Lessons/problems are inserted after
-- the restore's own hold is released inside the exclusive transaction.
-- Do not apply to workspaces here: that insert precedes registry transfer.
-- No caller-controlled bypass and no wait behind an exclusive restore.
create function private.review_guard_restore_draft_identity() returns trigger
language plpgsql security definer set search_path='' as $draft_identity_guard$
declare
  candidate_request uuid;
begin
  -- Only learning/grade relations with their own replay key opt in.
  if tg_nargs=1 then
    candidate_request:=new.request_id;
    if tg_op='UPDATE' and new.id is not distinct from old.id
      and candidate_request is not distinct from old.request_id then return new; end if;
  elsif tg_op='UPDATE' and new.id is not distinct from old.id then
    return new;
  end if;
  -- A transaction-wide snapshot can predate a committed hold even after locking.
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'Idempotency parameter mismatch';
  end if;
  if not pg_try_advisory_xact_lock_shared(260601::bigint) then
    raise exception 'Idempotency parameter mismatch';
  end if;
  if exists(select 1 from private.review_archive_restore_holds h
    where h.released_at is null and (new.id=any(h.target_ids) or candidate_request=any(h.target_ids)))
  then raise exception 'Idempotency parameter mismatch'; end if;
  return new;
end;
$draft_identity_guard$;
revoke all on function private.review_guard_restore_draft_identity() from public,anon,authenticated,service_role;
create trigger aa_review_restore_lesson_identity before insert or update of id on public.lessons
  for each row execute function private.review_guard_restore_draft_identity();
create trigger aa_review_restore_problem_identity before insert or update of id on public.problems
  for each row execute function private.review_guard_restore_draft_identity();

create trigger aa_review_restore_problem_project_nodes_identity before insert or update of id on public.problem_project_nodes
  for each row execute function private.review_guard_restore_draft_identity();
create trigger aa_review_restore_problem_tests_identity before insert or update of id on public.problem_tests
  for each row execute function private.review_guard_restore_draft_identity();
create trigger aa_review_restore_workspace_libraries_identity before insert or update of id on public.workspace_libraries
  for each row execute function private.review_guard_restore_draft_identity();

create trigger aa_review_restore_publication_snapshots_identity before insert or update of id on public.publication_snapshots
  for each row execute function private.review_guard_restore_draft_identity();
create trigger aa_review_restore_publications_identity before insert or update of id on public.publications
  for each row execute function private.review_guard_restore_draft_identity();
create trigger aa_review_restore_enrollments_identity before insert or update of id on public.enrollments
  for each row execute function private.review_guard_restore_draft_identity();

create trigger aa_review_restore_student_code_versions_identity before insert or update of id on public.student_code_versions
  for each row execute function private.review_guard_restore_draft_identity();
create trigger aa_review_restore_problem_attempts_identity before insert or update of id,request_id on public.problem_attempts
  for each row execute function private.review_guard_restore_draft_identity('request_id');
create trigger aa_review_restore_submissions_identity before insert or update of id,request_id on public.submissions
  for each row execute function private.review_guard_restore_draft_identity('request_id');

create trigger aa_review_restore_grading_runs_identity before insert or update of id,request_id on public.grading_runs
  for each row execute function private.review_guard_restore_draft_identity('request_id');
create trigger aa_review_restore_student_feedback_identity before insert or update of id on public.student_feedback
  for each row execute function private.review_guard_restore_draft_identity();
create trigger aa_review_restore_resubmission_requests_identity before insert or update of id on public.resubmission_requests
  for each row execute function private.review_guard_restore_draft_identity();

create trigger aa_review_restore_classroom_announcements_identity before insert or update of id on public.classroom_announcements
  for each row execute function private.review_guard_restore_draft_identity();
create trigger aa_review_restore_workspace_versions_identity before insert or update of id on public.workspace_versions
  for each row execute function private.review_guard_restore_draft_identity();

-- Workspace creation must precede registry transfer. Authorize only the
-- exact validated workspace row in the same transaction, once, without
-- caller-set GUCs or role-based bypasses. All normal owner guards still run.
create table private.review_restore_workspace_insert_permits(
  transaction_id xid8 not null,
  job_id uuid not null references private.review_archive_restore_holds(id) on delete restrict,
  expected_row jsonb not null,
  primary key(transaction_id,job_id)
);
alter table private.review_restore_workspace_insert_permits enable row level security;
revoke all on private.review_restore_workspace_insert_permits from public,anon,authenticated,service_role;

create function private.review_guard_restore_workspace_identity() returns trigger
language plpgsql security definer set search_path='' as $workspace_identity$
declare allowed_job uuid;
begin
  if tg_op='UPDATE' then
    if new.id is not distinct from old.id then return new; end if;
  end if;
  -- A transaction-wide snapshot can predate a committed hold even after locking.
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'Idempotency parameter mismatch';
  end if;
  if not pg_try_advisory_xact_lock_shared(260601::bigint) then
    raise exception 'Idempotency parameter mismatch';
  end if;
  if not exists(select 1 from private.review_archive_restore_holds h
    where h.released_at is null and new.id=any(h.target_ids)) then return new; end if;
  if tg_op<>'INSERT' then raise exception 'Idempotency parameter mismatch'; end if;
  delete from private.review_restore_workspace_insert_permits p
    using private.review_archive_restore_holds h
    where p.transaction_id=pg_current_xact_id_if_assigned() and p.job_id=h.id
      and p.expected_row=to_jsonb(new)
      and h.target_workspace_id=new.id and h.actor_id=new.created_by
      and h.billing_account_id=new.billing_account_id
      and new.organization_id is null and new.deleted_at is null
      and h.released_at is null and h.write_token is not null
      and h.commit_prepared_at is not null and h.writes_frozen_at is not null
      and h.cleanup_token is null and h.expires_at>clock_timestamp()
      and not exists(select 1 from private.review_archive_restore_holds other
        where other.id<>h.id and other.released_at is null and new.id=any(other.target_ids))
    returning p.job_id into allowed_job;
  if allowed_job is null then raise exception 'Idempotency parameter mismatch'; end if;
  return new;
end;
$workspace_identity$;
revoke all on function private.review_guard_restore_workspace_identity() from public,anon,authenticated,service_role;
create trigger aa_review_restore_workspace_identity before insert or update of id on public.workspaces
  for each row execute function private.review_guard_restore_workspace_identity();

create trigger aa_review_restore_profiles_identity before insert or update of id on public.profiles
  for each row execute function private.review_guard_restore_draft_identity();
create trigger aa_review_restore_billing_accounts_identity before insert or update of id on public.billing_accounts
  for each row execute function private.review_guard_restore_draft_identity();
create trigger aa_review_restore_organizations_identity before insert or update of id on public.organizations
  for each row execute function private.review_guard_restore_draft_identity();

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
    if current_setting('transaction_isolation') <> 'read committed' then
    return jsonb_build_object('status','conflict');
  end if;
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
  if current_setting('transaction_isolation') <> 'read committed' then
    return jsonb_build_object('status','conflict');
  end if;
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
  if current_setting('transaction_isolation') <> 'read committed' then
    return jsonb_build_object('status','conflict');
  end if;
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
  if current_setting('transaction_isolation') <> 'read committed' then
    return jsonb_build_object('status','conflict');
  end if;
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
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'Restore registry transfer conflict';
  end if;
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

-- PRIVATE review building block. The exact UTF-8 relation plan bytes must
-- match the original server-held digest (not a newly serialized jsonb).
-- A future finalizer must recheck current authorization/account/catalog
-- evidence and complete EVERY historical relation in the same transaction.
-- Never commit this draft-only building block by itself.
create function private.review_insert_restore_draft(p_job_id uuid,p_write_token uuid,p_plan_text text)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  v_hold private.review_archive_restore_holds%rowtype;
  v_plan jsonb;
  v_rows jsonb;
  v_ws public.workspaces%rowtype;
  v_counts jsonb:='{}'::jsonb;
  v_count integer;
  v_insert_revision bigint;
  v_child_count bigint;
begin
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'Restore draft insert conflict';
  end if;
  perform pg_advisory_xact_lock(260601::bigint);
  select * into v_hold from private.review_archive_restore_holds where id=p_job_id;
  if not found then raise exception 'Restore draft insert conflict'; end if;
  perform 1 from public.billing_accounts where id=v_hold.billing_account_id for update;
  select * into v_hold from private.review_archive_restore_holds where id=p_job_id for update;
  if not found or p_write_token is null or v_hold.write_token is distinct from p_write_token
    or v_hold.commit_prepared_at is null or v_hold.writes_frozen_at is null
    or v_hold.released_at is not null or v_hold.cleanup_token is not null or v_hold.expires_at<=clock_timestamp()
    or p_plan_text is null or octet_length(p_plan_text)>12000000
    or encode(sha256(convert_to(p_plan_text,'UTF8')),'hex') is distinct from v_hold.relation_sha256
    then raise exception 'Restore draft insert conflict'; end if;
  v_plan:=p_plan_text::jsonb;
  v_rows:=v_plan->'rows';
  if v_plan->>'format' is distinct from 'classtime.review.restore-relations.v1'
    or v_plan->'canRestore' is distinct from 'false'::jsonb
    or jsonb_typeof(v_rows) is distinct from 'object'
    or v_rows->'storage_objects' is distinct from v_hold.object_evidence
    or jsonb_typeof(v_rows->'workspaces') is distinct from 'array'
    then raise exception 'Restore draft insert conflict'; end if;
  if jsonb_array_length(v_rows->'workspaces')<>1
    or jsonb_typeof(v_rows->'workspaces'->0) is distinct from 'object'
    then raise exception 'Restore draft insert conflict'; end if;
  if not (v_rows->'workspaces'->0 ?& array['id','billing_account_id','organization_id','created_by','title','description','settings','source_schema_version','legacy_id','draft_revision','created_at','updated_at','deleted_at'])
    or (select count(*) from jsonb_object_keys(v_rows->'workspaces'->0))<>13
    then raise exception 'Restore draft row shape mismatch'; end if;
  v_ws:=jsonb_populate_record(null::public.workspaces,v_rows->'workspaces'->0);
  if v_ws.id is distinct from v_hold.target_workspace_id
    or v_ws.created_by is distinct from v_hold.actor_id
    or v_ws.billing_account_id is distinct from v_hold.billing_account_id
    or v_ws.organization_id is not null or v_ws.deleted_at is not null
    then raise exception 'Restore draft insert conflict'; end if;
  if jsonb_typeof(v_rows->'lessons') is distinct from 'array' then raise exception 'Restore draft row shape mismatch'; end if;
  if jsonb_array_length(v_rows->'lessons')>10000 or exists(
    select 1 from jsonb_array_elements(v_rows->'lessons') r
    where jsonb_typeof(r) is distinct from 'object'
      or not (r ?& array['id','workspace_id','legacy_id','title','settings','position','created_at','updated_at','deleted_at'])
      or (select count(*) from jsonb_object_keys(case when jsonb_typeof(r)='object' then r else '{}'::jsonb end))<>9
      or r->>'workspace_id' is distinct from v_hold.target_workspace_id::text
      or not coalesce((r->>'id')::uuid=any(v_hold.target_ids),false)
    ) then raise exception 'Restore draft row shape mismatch'; end if;
  if jsonb_typeof(v_rows->'problems') is distinct from 'array' then raise exception 'Restore draft row shape mismatch'; end if;
  if jsonb_array_length(v_rows->'problems')>10000 or exists(
    select 1 from jsonb_array_elements(v_rows->'problems') r
    where jsonb_typeof(r) is distinct from 'object'
      or not (r ?& array['id','workspace_id','lesson_id','legacy_id','title','description','problem_type','language','points','position','difficulty','learning_objectives','hint','examples','settings','quiz_prompt','project_settings','assessment_mode','require_identity_confirmation','ai_help','ai_tutor_guidance','deferred_grading','grading_version','allow_student_create_file','allow_student_create_folder','created_at','updated_at','deleted_at'])
      or (select count(*) from jsonb_object_keys(case when jsonb_typeof(r)='object' then r else '{}'::jsonb end))<>28
      or r->>'workspace_id' is distinct from v_hold.target_workspace_id::text
      or not coalesce((r->>'id')::uuid=any(v_hold.target_ids),false)
    ) then raise exception 'Restore draft row shape mismatch'; end if;
  if jsonb_typeof(v_rows->'workspace_libraries') is distinct from 'array' then raise exception 'Restore draft row shape mismatch'; end if;
  if jsonb_array_length(v_rows->'workspace_libraries')>10000 or exists(
    select 1 from jsonb_array_elements(v_rows->'workspace_libraries') r
    where jsonb_typeof(r) is distinct from 'object'
      or not (r ?& array['id','workspace_id','legacy_id','name','purpose','object_key','sha256','size_bytes'])
      or (select count(*) from jsonb_object_keys(case when jsonb_typeof(r)='object' then r else '{}'::jsonb end))<>8
      or r->>'workspace_id' is distinct from v_hold.target_workspace_id::text
      or not coalesce((r->>'id')::uuid=any(v_hold.target_ids),false)
    ) then raise exception 'Restore draft row shape mismatch'; end if;
  if jsonb_typeof(v_rows->'problem_private_materials') is distinct from 'array' then raise exception 'Restore draft row shape mismatch'; end if;
  if jsonb_array_length(v_rows->'problem_private_materials')>10000 or exists(
    select 1 from jsonb_array_elements(v_rows->'problem_private_materials') r
    where jsonb_typeof(r) is distinct from 'object'
      or not (r ?& array['problem_id','workspace_id','teacher_notes','answer_object_key','answer_sha256','grading_settings'])
      or (select count(*) from jsonb_object_keys(case when jsonb_typeof(r)='object' then r else '{}'::jsonb end))<>6
      or r->>'workspace_id' is distinct from v_hold.target_workspace_id::text
      
    ) then raise exception 'Restore draft row shape mismatch'; end if;
  if jsonb_typeof(v_rows->'problem_project_nodes') is distinct from 'array' then raise exception 'Restore draft row shape mismatch'; end if;
  if jsonb_array_length(v_rows->'problem_project_nodes')>10000 or exists(
    select 1 from jsonb_array_elements(v_rows->'problem_project_nodes') r
    where jsonb_typeof(r) is distinct from 'object'
      or not (r ?& array['id','workspace_id','problem_id','legacy_id','path','node_type','object_key','sha256','size_bytes','read_only','allow_student_delete','allow_student_rename','required_gui_form'])
      or (select count(*) from jsonb_object_keys(case when jsonb_typeof(r)='object' then r else '{}'::jsonb end))<>13
      or r->>'workspace_id' is distinct from v_hold.target_workspace_id::text
      or not coalesce((r->>'id')::uuid=any(v_hold.target_ids),false)
    ) then raise exception 'Restore draft row shape mismatch'; end if;
  if jsonb_typeof(v_rows->'problem_tests') is distinct from 'array' then raise exception 'Restore draft row shape mismatch'; end if;
  if jsonb_array_length(v_rows->'problem_tests')>10000 or exists(
    select 1 from jsonb_array_elements(v_rows->'problem_tests') r
    where jsonb_typeof(r) is distinct from 'object'
      or not (r ?& array['id','workspace_id','problem_id','legacy_id','test_type','visibility','official_only','weight','required','position','payload_object_key','sha256','size_bytes'])
      or (select count(*) from jsonb_object_keys(case when jsonb_typeof(r)='object' then r else '{}'::jsonb end))<>13
      or r->>'workspace_id' is distinct from v_hold.target_workspace_id::text
      or not coalesce((r->>'id')::uuid=any(v_hold.target_ids),false)
    ) then raise exception 'Restore draft row shape mismatch'; end if;
  if jsonb_typeof(v_rows->'problem_libraries') is distinct from 'array' then raise exception 'Restore draft row shape mismatch'; end if;
  if jsonb_array_length(v_rows->'problem_libraries')>10000 or exists(
    select 1 from jsonb_array_elements(v_rows->'problem_libraries') r
    where jsonb_typeof(r) is distinct from 'object'
      or not (r ?& array['workspace_id','problem_id','library_id'])
      or (select count(*) from jsonb_object_keys(case when jsonb_typeof(r)='object' then r else '{}'::jsonb end))<>3
      or r->>'workspace_id' is distinct from v_hold.target_workspace_id::text
      
    ) then raise exception 'Restore draft row shape mismatch'; end if;
  -- Every normal draft child INSERT increments draft_revision. Seed the
  -- new workspace at the pre-insertion value so its final revision is exact.
  -- Never disable triggers or decrease an existing revision.
  select sum(jsonb_array_length(v_rows->k)) into v_child_count from unnest(array[
    'lessons','problems','workspace_libraries','problem_private_materials',
    'problem_project_nodes','problem_tests','problem_libraries']) k;
  if v_ws.draft_revision is null or v_ws.draft_revision<=v_child_count
    then raise exception 'Restore draft revision cannot be preserved'; end if;
  v_insert_revision:=v_ws.draft_revision-v_child_count;
  insert into private.review_restore_workspace_insert_permits(transaction_id,job_id,expected_row)
    values(pg_current_xact_id(),p_job_id,to_jsonb(v_ws)||jsonb_build_object('draft_revision',v_insert_revision));
  insert into public.workspaces(id,billing_account_id,organization_id,created_by,title,description,settings,source_schema_version,legacy_id,draft_revision,created_at,updated_at,deleted_at)
    values(v_ws.id,v_ws.billing_account_id,v_ws.organization_id,v_ws.created_by,v_ws.title,v_ws.description,v_ws.settings,v_ws.source_schema_version,v_ws.legacy_id,v_insert_revision,v_ws.created_at,v_ws.updated_at,v_ws.deleted_at);
  if exists(select 1 from private.review_restore_workspace_insert_permits
    where transaction_id=pg_current_xact_id() and job_id=p_job_id)
    then raise exception 'Restore workspace insert permit not consumed'; end if;
  v_counts:=jsonb_build_object('workspaces',1,'storage_objects',private.review_transfer_restore_registry(p_job_id,p_write_token));
  insert into public.lessons(id,workspace_id,legacy_id,title,settings,position,created_at,updated_at,deleted_at)
    select r.id,r.workspace_id,r.legacy_id,r.title,r.settings,r.position,r.created_at,r.updated_at,r.deleted_at from jsonb_populate_recordset(null::public.lessons,v_rows->'lessons') r;
  get diagnostics v_count=row_count;
  if v_count<>jsonb_array_length(v_rows->'lessons') then raise exception 'Restore draft row count mismatch'; end if;
  v_counts:=v_counts||jsonb_build_object('lessons',v_count);
  insert into public.problems(id,workspace_id,lesson_id,legacy_id,title,description,problem_type,language,points,position,difficulty,learning_objectives,hint,examples,settings,quiz_prompt,project_settings,assessment_mode,require_identity_confirmation,ai_help,ai_tutor_guidance,deferred_grading,grading_version,allow_student_create_file,allow_student_create_folder,created_at,updated_at,deleted_at)
    select r.id,r.workspace_id,r.lesson_id,r.legacy_id,r.title,r.description,r.problem_type,r.language,r.points,r.position,r.difficulty,r.learning_objectives,r.hint,r.examples,r.settings,r.quiz_prompt,r.project_settings,r.assessment_mode,r.require_identity_confirmation,r.ai_help,r.ai_tutor_guidance,r.deferred_grading,r.grading_version,r.allow_student_create_file,r.allow_student_create_folder,r.created_at,r.updated_at,r.deleted_at from jsonb_populate_recordset(null::public.problems,v_rows->'problems') r;
  get diagnostics v_count=row_count;
  if v_count<>jsonb_array_length(v_rows->'problems') then raise exception 'Restore draft row count mismatch'; end if;
  v_counts:=v_counts||jsonb_build_object('problems',v_count);
  insert into public.workspace_libraries(id,workspace_id,legacy_id,name,purpose,object_key,sha256,size_bytes)
    select r.id,r.workspace_id,r.legacy_id,r.name,r.purpose,r.object_key,r.sha256,r.size_bytes from jsonb_populate_recordset(null::public.workspace_libraries,v_rows->'workspace_libraries') r;
  get diagnostics v_count=row_count;
  if v_count<>jsonb_array_length(v_rows->'workspace_libraries') then raise exception 'Restore draft row count mismatch'; end if;
  v_counts:=v_counts||jsonb_build_object('workspace_libraries',v_count);
  insert into public.problem_private_materials(problem_id,workspace_id,teacher_notes,answer_object_key,answer_sha256,grading_settings)
    select r.problem_id,r.workspace_id,r.teacher_notes,r.answer_object_key,r.answer_sha256,r.grading_settings from jsonb_populate_recordset(null::public.problem_private_materials,v_rows->'problem_private_materials') r;
  get diagnostics v_count=row_count;
  if v_count<>jsonb_array_length(v_rows->'problem_private_materials') then raise exception 'Restore draft row count mismatch'; end if;
  v_counts:=v_counts||jsonb_build_object('problem_private_materials',v_count);
  insert into public.problem_project_nodes(id,workspace_id,problem_id,legacy_id,path,node_type,object_key,sha256,size_bytes,read_only,allow_student_delete,allow_student_rename,required_gui_form)
    select r.id,r.workspace_id,r.problem_id,r.legacy_id,r.path,r.node_type,r.object_key,r.sha256,r.size_bytes,r.read_only,r.allow_student_delete,r.allow_student_rename,r.required_gui_form from jsonb_populate_recordset(null::public.problem_project_nodes,v_rows->'problem_project_nodes') r;
  get diagnostics v_count=row_count;
  if v_count<>jsonb_array_length(v_rows->'problem_project_nodes') then raise exception 'Restore draft row count mismatch'; end if;
  v_counts:=v_counts||jsonb_build_object('problem_project_nodes',v_count);
  insert into public.problem_tests(id,workspace_id,problem_id,legacy_id,test_type,visibility,official_only,weight,required,position,payload_object_key,sha256,size_bytes)
    select r.id,r.workspace_id,r.problem_id,r.legacy_id,r.test_type,r.visibility,r.official_only,r.weight,r.required,r.position,r.payload_object_key,r.sha256,r.size_bytes from jsonb_populate_recordset(null::public.problem_tests,v_rows->'problem_tests') r;
  get diagnostics v_count=row_count;
  if v_count<>jsonb_array_length(v_rows->'problem_tests') then raise exception 'Restore draft row count mismatch'; end if;
  v_counts:=v_counts||jsonb_build_object('problem_tests',v_count);
  insert into public.problem_libraries(workspace_id,problem_id,library_id)
    select r.workspace_id,r.problem_id,r.library_id from jsonb_populate_recordset(null::public.problem_libraries,v_rows->'problem_libraries') r;
  get diagnostics v_count=row_count;
  if v_count<>jsonb_array_length(v_rows->'problem_libraries') then raise exception 'Restore draft row count mismatch'; end if;
  v_counts:=v_counts||jsonb_build_object('problem_libraries',v_count);
  if (select draft_revision from public.workspaces where id=v_ws.id) is distinct from v_ws.draft_revision
    then raise exception 'Restore draft revision mismatch'; end if;
  update public.workspaces set updated_at=v_ws.updated_at where id=v_ws.id;
  return v_counts;
end;
$$;
revoke all on function private.review_insert_restore_draft(uuid,uuid,text) from public,anon,authenticated,service_role;


-- Private transaction-local exact-row evidence. No client or service role can
-- insert, update or delete permits. A session GUC is NOT a restore authority.
create table private.review_restore_historical_rows(
  transaction_id xid8 not null,
  job_id uuid not null references private.review_archive_restore_holds(id) on delete restrict,
  relation_name text not null check(relation_name in ('publication_snapshots','publication_snapshot_problems','enrollments','student_progress','student_code_versions','problem_attempts','submissions','grading_runs','grades','student_feedback','resubmission_requests','problem_deadlines','enrollment_problem_visibility','classroom_announcements','workspace_versions')),
  operation text not null check(operation in ('INSERT','UPDATE')),
  row_key text not null,
  expected_row jsonb not null,
  primary key(transaction_id,relation_name,operation,row_key)
);
alter table private.review_restore_historical_rows enable row level security;
revoke all on private.review_restore_historical_rows from public,anon,authenticated,service_role;

-- Read-only exact match for the trigger. It cannot issue a permit or accept
-- a row from another transaction, workspace or released-by-cleanup hold.
create function private.review_matches_historical_row(p_relation text,p_operation text,p_key text,p_row jsonb)
returns boolean language sql security definer set search_path='' as $$
  select exists(select 1 from private.review_restore_historical_rows e
    join private.review_archive_restore_holds h on h.id=e.job_id
    where e.transaction_id=pg_current_xact_id_if_assigned()
      and e.relation_name=p_relation and e.operation=p_operation and e.row_key=p_key
      and e.expected_row=p_row and h.target_workspace_id::text=p_row->>'workspace_id'
      and h.commit_prepared_at is not null and h.writes_frozen_at is not null
      and h.released_at is not null and h.cleanup_token is null
      and h.expires_at>clock_timestamp())
$$;
revoke all on function private.review_matches_historical_row(text,text,text,jsonb) from public,anon,authenticated,service_role;
grant execute on function private.review_matches_historical_row(text,text,text,jsonb) to service_role;

create or replace function private.guard_publication_snapshot() returns trigger language plpgsql security invoker set search_path='' as $$
declare revision bigint;
begin
 if TG_OP='DELETE' then
  if old.sealed_at is not null then raise exception 'Sealed snapshot is immutable'; end if;
  return old;
 end if;
 if TG_OP='INSERT' then
  if new.sealed_at is not null then raise exception 'Create unsealed snapshot first'; end if;
 else
  if old.sealed_at is not null or (to_jsonb(new)-'sealed_at') is distinct from (to_jsonb(old)-'sealed_at') or new.sealed_at is null then raise exception 'Snapshot is immutable except initial sealing'; end if;
 end if;
 -- Only the held exact historical row may use its original revision/time.
 if private.review_matches_historical_row('publication_snapshots',TG_OP,new.id::text,to_jsonb(new)) then
  select draft_revision into revision from public.workspaces where id=new.workspace_id and deleted_at is null for update;
  if not found or new.source_draft_revision>revision then raise exception 'Restore snapshot revision invalid'; end if;
  if TG_OP='UPDATE' and not exists(select 1 from public.publication_snapshot_problems where snapshot_id=new.id)
    then raise exception 'Snapshot requires at least one problem'; end if;
  return new;
 end if;
 select draft_revision into revision from public.workspaces where id=new.workspace_id and deleted_at is null for update;
 if not found or revision<>new.source_draft_revision then raise exception 'Stale or missing draft revision'; end if;
 if not private.can_edit_workspace(new.workspace_id,new.created_by) then raise exception 'Authorized workspace editor required'; end if;
 if TG_OP='UPDATE' then
  if not exists(select 1 from public.publication_snapshot_problems where snapshot_id=new.id) then raise exception 'Snapshot requires at least one problem'; end if;
  if exists(select 1 from public.publication_snapshot_problems sp join public.problems p on p.id=sp.problem_id join public.lessons l on l.id=p.lesson_id where sp.snapshot_id=new.id and (p.deleted_at is not null or l.deleted_at is not null or p.grading_version<>sp.grading_version or p.points<>sp.max_points)) then raise exception 'Snapshot problem changed'; end if;
  new.sealed_at:=now();
 end if;
 return new;
end $$;

create or replace function private.capture_snapshot_learning_settings() returns trigger language plpgsql security invoker set search_path='' as $$
declare n numeric; lim text; action text;
begin
 if private.review_matches_historical_row('publication_snapshot_problems',TG_OP,
   new.snapshot_id::text||'/'||new.problem_id::text,to_jsonb(new)) then return new; end if;
 select p.points,coalesce(p.settings->>'attemptLimit',l.settings->>'attemptLimit',w.settings->>'attemptLimit','10'),
 coalesce(p.settings->>'exhaustionAction',l.settings->>'exhaustionAction',w.settings->>'exhaustionAction','practice')
 into n,lim,action from public.problems p join public.lessons l on l.id=p.lesson_id join public.workspaces w on w.id=p.workspace_id
 where p.id=new.problem_id and p.workspace_id=new.workspace_id;
 if not found then raise exception 'Problem missing'; end if;
 new.max_points:=n; new.attempt_limit:=lim::integer; new.exhaustion_action:=action;
 return new;
end $$;

create or replace function private.guard_publication_snapshot_problem() returns trigger language plpgsql security invoker set search_path='' as $$
declare s public.publication_snapshots%rowtype; current_version bigint;
begin
 if TG_OP='UPDATE' then raise exception 'Snapshot problem cannot be updated'; end if;
 if TG_OP='DELETE' then
  select * into s from public.publication_snapshots where id=old.snapshot_id for update;
  if s.sealed_at is not null then raise exception 'Sealed snapshot is immutable'; end if;
  return old;
 end if;
 select * into s from public.publication_snapshots where id=new.snapshot_id and workspace_id=new.workspace_id for update;
 if not found or s.sealed_at is not null then raise exception 'Unsealed snapshot required'; end if;
 if private.review_matches_historical_row('publication_snapshot_problems',TG_OP,
   new.snapshot_id::text||'/'||new.problem_id::text,to_jsonb(new)) then
  if not exists(select 1 from public.problems p where p.id=new.problem_id and p.workspace_id=new.workspace_id
      and p.grading_version>=new.grading_version) then raise exception 'Restore snapshot problem version invalid'; end if;
  return new;
 end if;
 select p.grading_version into current_version from public.problems p join public.lessons l on l.id=p.lesson_id where p.id=new.problem_id and p.workspace_id=new.workspace_id and p.deleted_at is null and l.deleted_at is null;
 if not found or current_version<>new.grading_version then raise exception 'Stale or missing problem version'; end if;
 return new;
end $$;

create or replace function private.guard_enrollment() returns trigger language plpgsql security invoker set search_path='' as $$
declare p public.publications%rowtype; w public.workspaces%rowtype; e record; n bigint; acquiring boolean; requesting boolean;
begin
 if TG_OP='UPDATE' then
  if (new.id,new.workspace_id,new.publication_id,new.student_id,new.requested_at) is distinct from (old.id,old.workspace_id,old.publication_id,old.student_id,old.requested_at) then raise exception 'Enrollment identity is immutable'; end if;
  if old.status=new.status then return new; end if;
 end if;
 if TG_OP='INSERT' and private.review_matches_historical_row('enrollments',TG_OP,new.id::text,to_jsonb(new)) then
  if new.status not in ('pending','blocked','withdrawn','rejected') or new.approved_at is not null
    or not exists(select 1 from public.user_roles where user_id=new.student_id and role='student')
    or not exists(select 1 from public.publications where id=new.publication_id and workspace_id=new.workspace_id
      and status='offline' and not join_enabled and approval_required)
    then raise exception 'Restore enrollment policy mismatch'; end if;
  return new;
 end if;
 acquiring:=new.status='active';
 requesting:=new.status='pending';
 if TG_OP='UPDATE' then acquiring:=acquiring and old.status<>'active'; requesting:=requesting and old.status<>'pending'; end if;
 if not acquiring and not requesting then new.status_changed_at:=now(); return new; end if;
 if not exists(select 1 from public.user_roles where user_id=new.student_id and role='student') then raise exception 'Student role required'; end if;
 update public.publications set enrollment_revision=enrollment_revision+1 where id=new.publication_id and workspace_id=new.workspace_id returning * into p;
 if not found then raise exception 'Publication missing'; end if;
 select * into w from public.workspaces where id=p.workspace_id;
 if not found or w.deleted_at is not null then raise exception 'Workspace unavailable'; end if;
 update public.billing_accounts set publication_revision=publication_revision+1 where id=w.billing_account_id;
 select * into e from public.billing_entitlements where billing_account_id=w.billing_account_id;
 if not found or e.can_write is not true or p.status<>'published' or p.published_at>now() or (p.scheduled_end_at is not null and p.scheduled_end_at<=now()) then raise exception 'Publication not live'; end if;
 if TG_OP='INSERT' or requesting then
  if not p.join_enabled then raise exception 'Joining disabled'; end if;
 end if;
 if acquiring and TG_OP='INSERT' and p.approval_required then raise exception 'Teacher approval required'; end if;
 if acquiring then
  select count(*) into n from public.enrollments where publication_id=p.id and status='active' and id<>new.id;
  if e.max_students_per_workspace is not null and n>=e.max_students_per_workspace then raise exception 'Student limit exceeded'; end if;
  new.approved_at:=now();
 end if;
 new.status_changed_at:=now();
 return new;
end $$;

-- Review-only historical composition. Exact transaction-scoped evidence is
-- available only while inserting the held rows. Ordinary live guards stay
-- unchanged for all operations without a matching private permit.
-- Never commit this partial transaction independently.
create function private.review_insert_restore_publications(p_job_id uuid,p_write_token uuid,p_plan_text text)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  v_hold private.review_archive_restore_holds%rowtype;
  v_rows jsonb;
  v_counts jsonb;
  v_count integer;
begin
  v_counts:=private.review_insert_restore_draft(p_job_id,p_write_token,p_plan_text);
  select * into strict v_hold from private.review_archive_restore_holds where id=p_job_id for update;
  v_rows:=p_plan_text::jsonb->'rows';
  if jsonb_typeof(v_rows->'storage_object_dependencies') is distinct from 'array' then raise exception 'Restore publication row shape mismatch'; end if;
  if jsonb_array_length(v_rows->'storage_object_dependencies')>20000 or exists(
    select 1 from jsonb_array_elements(v_rows->'storage_object_dependencies') r where
      jsonb_typeof(r) is distinct from 'object'
      or not (r ?& array['parent_key','child_key'])
      or (select count(*) from jsonb_object_keys(case when jsonb_typeof(r)='object' then r else '{}'::jsonb end))<>2
      or not coalesce((r->>'parent_key')=any(v_hold.object_keys),false)
      or not coalesce((r->>'child_key')=any(v_hold.object_keys),false)
      
  ) then raise exception 'Restore publication row shape mismatch'; end if;
  if jsonb_typeof(v_rows->'publication_snapshots') is distinct from 'array' then raise exception 'Restore publication row shape mismatch'; end if;
  if jsonb_array_length(v_rows->'publication_snapshots')>10000 or exists(
    select 1 from jsonb_array_elements(v_rows->'publication_snapshots') r where
      jsonb_typeof(r) is distinct from 'object'
      or not (r ?& array['id','workspace_id','version_number','source_draft_revision','created_by','student_manifest_key','student_manifest_sha256','private_manifest_key','private_manifest_sha256','created_at','sealed_at'])
      or (select count(*) from jsonb_object_keys(case when jsonb_typeof(r)='object' then r else '{}'::jsonb end))<>11
      or r->>'workspace_id' is distinct from v_hold.target_workspace_id::text
      or not coalesce((r->>'id')::uuid=any(v_hold.target_ids),false)
  ) then raise exception 'Restore publication row shape mismatch'; end if;
  if jsonb_typeof(v_rows->'publication_snapshot_problems') is distinct from 'array' then raise exception 'Restore publication row shape mismatch'; end if;
  if jsonb_array_length(v_rows->'publication_snapshot_problems')>10000 or exists(
    select 1 from jsonb_array_elements(v_rows->'publication_snapshot_problems') r where
      jsonb_typeof(r) is distinct from 'object'
      or not (r ?& array['workspace_id','snapshot_id','problem_id','grading_version','max_points','attempt_limit','exhaustion_action'])
      or (select count(*) from jsonb_object_keys(case when jsonb_typeof(r)='object' then r else '{}'::jsonb end))<>7
      or r->>'workspace_id' is distinct from v_hold.target_workspace_id::text
      
  ) then raise exception 'Restore publication row shape mismatch'; end if;
  if jsonb_typeof(v_rows->'publications') is distinct from 'array' then raise exception 'Restore publication row shape mismatch'; end if;
  if jsonb_array_length(v_rows->'publications')>10000 or exists(
    select 1 from jsonb_array_elements(v_rows->'publications') r where
      jsonb_typeof(r) is distinct from 'object'
      or not (r ?& array['id','workspace_id','snapshot_id','status','approval_required','join_enabled','scheduled_start_at','scheduled_end_at','published_at','updated_at','enrollment_revision'])
      or (select count(*) from jsonb_object_keys(case when jsonb_typeof(r)='object' then r else '{}'::jsonb end))<>11
      or r->>'workspace_id' is distinct from v_hold.target_workspace_id::text
      or not coalesce((r->>'id')::uuid=any(v_hold.target_ids),false)
  ) then raise exception 'Restore publication row shape mismatch'; end if;
  if exists(select 1 from jsonb_populate_recordset(null::public.publications,v_rows->'publications') r
    where r.status is distinct from 'offline' or r.join_enabled is distinct from false or r.approval_required is distinct from true)
    then raise exception 'Restore publication must be offline'; end if;
  if exists(select 1 from jsonb_populate_recordset(null::public.publication_snapshots,v_rows->'publication_snapshots') r
    where r.sealed_at is null or not coalesce(r.created_by=any(v_hold.account_ids),false)
      or not coalesce(r.student_manifest_key=any(v_hold.object_keys),false)
      or not coalesce(r.private_manifest_key=any(v_hold.object_keys),false))
    then raise exception 'Restore publication snapshot evidence mismatch'; end if;

  if jsonb_typeof(v_rows->'enrollments') is distinct from 'array'
    then raise exception 'Restore enrollment row shape mismatch'; end if;
  if jsonb_array_length(v_rows->'enrollments')>10000 or exists(
    select 1 from jsonb_array_elements(v_rows->'enrollments') r where
      jsonb_typeof(r) is distinct from 'object'
      or not (r ?& array['id','publication_id','workspace_id','student_id','status','requested_at','approved_at','status_changed_at'])
      or (select count(*) from jsonb_object_keys(case when jsonb_typeof(r)='object' then r else '{}'::jsonb end))<>8
      or r->>'workspace_id' is distinct from v_hold.target_workspace_id::text
      or not coalesce((r->>'id')::uuid=any(v_hold.target_ids),false)
      or not coalesce((r->>'student_id')::uuid=any(v_hold.account_ids),false)
      or not coalesce((r->>'status') in ('pending','blocked','withdrawn','rejected'),false)
      or r->'approved_at' is distinct from 'null'::jsonb)
    then raise exception 'Restore enrollment row shape mismatch'; end if;
  -- Register typed, exact expected rows from the already hash-checked plan.
  -- These records cannot be created by ordinary service-role writers.
  insert into private.review_restore_historical_rows(transaction_id,job_id,relation_name,operation,row_key,expected_row)
    select pg_current_xact_id(),p_job_id,'publication_snapshots','INSERT',r.id::text,
      to_jsonb(r)||jsonb_build_object('sealed_at',null)
    from jsonb_populate_recordset(null::public.publication_snapshots,v_rows->'publication_snapshots') r
    union all
    select pg_current_xact_id(),p_job_id,'publication_snapshots','UPDATE',r.id::text,to_jsonb(r)
    from jsonb_populate_recordset(null::public.publication_snapshots,v_rows->'publication_snapshots') r
    union all
    select pg_current_xact_id(),p_job_id,'publication_snapshot_problems','INSERT',r.snapshot_id::text||'/'||r.problem_id::text,to_jsonb(r)
    from jsonb_populate_recordset(null::public.publication_snapshot_problems,v_rows->'publication_snapshot_problems') r
    union all
    select pg_current_xact_id(),p_job_id,'enrollments','INSERT',r.id::text,to_jsonb(r)
    from jsonb_populate_recordset(null::public.enrollments,v_rows->'enrollments') r;

  -- Edges must precede all references that seal their manifests.
  insert into public.storage_object_dependencies(parent_key,child_key)
    select r.parent_key,r.child_key from jsonb_populate_recordset(null::public.storage_object_dependencies,v_rows->'storage_object_dependencies') r;
  get diagnostics v_count=row_count;
  if v_count<>jsonb_array_length(v_rows->'storage_object_dependencies') then raise exception 'Restore publication row count mismatch'; end if;
  v_counts:=v_counts||jsonb_build_object('storage_object_dependencies',v_count);

  insert into public.publication_snapshots(id,workspace_id,version_number,source_draft_revision,created_by,student_manifest_key,
    student_manifest_sha256,private_manifest_key,private_manifest_sha256,created_at,sealed_at)
    select r.id,r.workspace_id,r.version_number,r.source_draft_revision,r.created_by,r.student_manifest_key,
      r.student_manifest_sha256,r.private_manifest_key,r.private_manifest_sha256,r.created_at,null
    from jsonb_populate_recordset(null::public.publication_snapshots,v_rows->'publication_snapshots') r
    order by r.version_number;
  get diagnostics v_count=row_count;
  if v_count<>jsonb_array_length(v_rows->'publication_snapshots') then raise exception 'Restore publication row count mismatch'; end if;
  v_counts:=v_counts||jsonb_build_object('publication_snapshots',v_count);

  insert into public.publication_snapshot_problems(workspace_id,snapshot_id,problem_id,grading_version,max_points,attempt_limit,exhaustion_action)
    select r.workspace_id,r.snapshot_id,r.problem_id,r.grading_version,r.max_points,r.attempt_limit,r.exhaustion_action
    from jsonb_populate_recordset(null::public.publication_snapshot_problems,v_rows->'publication_snapshot_problems') r;
  get diagnostics v_count=row_count;
  if v_count<>jsonb_array_length(v_rows->'publication_snapshot_problems') then raise exception 'Restore publication row count mismatch'; end if;
  -- Compare all captured settings even on the historical path.
  if exists(select 1 from jsonb_populate_recordset(null::public.publication_snapshot_problems,v_rows->'publication_snapshot_problems') r
    left join public.publication_snapshot_problems p on p.snapshot_id=r.snapshot_id and p.problem_id=r.problem_id
    where (p.workspace_id,p.grading_version,p.max_points,p.attempt_limit,p.exhaustion_action)
      is distinct from (r.workspace_id,r.grading_version,r.max_points,r.attempt_limit,r.exhaustion_action))
    then raise exception 'Restore snapshot learning settings mismatch'; end if;
  v_counts:=v_counts||jsonb_build_object('publication_snapshot_problems',v_count);

  -- The exact historical permit preserves the original sealing timestamp.
  update public.publication_snapshots p set sealed_at=r.sealed_at
    from jsonb_populate_recordset(null::public.publication_snapshots,v_rows->'publication_snapshots') r
    where p.id=r.id and p.workspace_id=v_hold.target_workspace_id;
  get diagnostics v_count=row_count;
  if v_count<>jsonb_array_length(v_rows->'publication_snapshots') then raise exception 'Restore publication row count mismatch'; end if;
  if exists(select 1 from jsonb_populate_recordset(null::public.publication_snapshots,v_rows->'publication_snapshots') r
    left join public.publication_snapshots p on p.id=r.id
    where to_jsonb(p) is distinct from to_jsonb(r))
    then raise exception 'Restore snapshot metadata mismatch'; end if;
  insert into public.publications(id,workspace_id,snapshot_id,status,approval_required,join_enabled,scheduled_start_at,scheduled_end_at,
    published_at,updated_at,enrollment_revision)
    select r.id,r.workspace_id,r.snapshot_id,r.status,r.approval_required,r.join_enabled,r.scheduled_start_at,r.scheduled_end_at,
      r.published_at,r.updated_at,r.enrollment_revision from jsonb_populate_recordset(null::public.publications,v_rows->'publications') r;
  get diagnostics v_count=row_count;
  if v_count<>jsonb_array_length(v_rows->'publications') then raise exception 'Restore publication row count mismatch'; end if;
  v_counts:=v_counts||jsonb_build_object('publications',v_count);
  insert into public.enrollments(id,publication_id,workspace_id,student_id,status,requested_at,approved_at,status_changed_at)
    select r.id,r.publication_id,r.workspace_id,r.student_id,r.status,r.requested_at,r.approved_at,r.status_changed_at
    from jsonb_populate_recordset(null::public.enrollments,v_rows->'enrollments') r;
  get diagnostics v_count=row_count;
  if v_count<>jsonb_array_length(v_rows->'enrollments') then raise exception 'Restore enrollment row count mismatch'; end if;
  if exists(select 1 from jsonb_populate_recordset(null::public.enrollments,v_rows->'enrollments') r
    left join public.enrollments e on e.id=r.id where to_jsonb(e) is distinct from to_jsonb(r))
    then raise exception 'Restore enrollment metadata mismatch'; end if;
  v_counts:=v_counts||jsonb_build_object('enrollments',v_count);
  delete from private.review_restore_historical_rows where transaction_id=pg_current_xact_id() and job_id=p_job_id;
  if exists(select 1 from public.publications where workspace_id=v_hold.target_workspace_id
     and (status<>'offline' or join_enabled or not approval_required))
    or exists(select 1 from public.join_codes c join public.publications p on p.id=c.publication_id
      where p.workspace_id=v_hold.target_workspace_id)
    or exists(select 1 from public.enrollments where workspace_id=v_hold.target_workspace_id and (status='active' or approved_at is not null))
    then raise exception 'Restore publication unexpectedly activated'; end if;
  return v_counts;
end;
$$;
revoke all on function private.review_insert_restore_publications(uuid,uuid,text) from public,anon,authenticated,service_role;

-- Historical learning INSERT only. All ordinary branches stay unchanged.
create or replace function private.guard_student_progress() returns trigger language plpgsql security invoker set search_path='' as $$
begin
 if TG_OP='UPDATE' then
  if (new.workspace_id,new.enrollment_id,new.problem_id,new.started_at) is distinct from (old.workspace_id,old.enrollment_id,old.problem_id,old.started_at) then raise exception 'Progress identity is immutable'; end if;
  if new.draft_revision<>old.draft_revision+1 then raise exception 'Draft revision conflict'; end if;
  if new.active_seconds<old.active_seconds then raise exception 'Active time cannot decrease'; end if;
 end if;
 if TG_OP='INSERT' and private.review_matches_historical_row('student_progress',TG_OP,
    new.enrollment_id::text||'/'||new.problem_id::text,to_jsonb(new)) then
  if not exists(select 1 from public.enrollments e join public.publications p on p.id=e.publication_id
    join public.publication_snapshots sn on sn.workspace_id=e.workspace_id and sn.id=new.snapshot_id
    join public.publication_snapshot_problems sp on sp.snapshot_id=sn.id and sp.problem_id=new.problem_id
    where e.id=new.enrollment_id and e.workspace_id=new.workspace_id and e.status<>'active'
      and p.status='offline' and not p.join_enabled and p.approval_required and sn.sealed_at is not null)
    or new.updated_at<new.started_at then raise exception 'Restore progress context mismatch'; end if;
  return new;
 end if;
 if not private.learning_context_ok(new.workspace_id,new.enrollment_id,new.problem_id,new.snapshot_id) then raise exception 'Current visible live problem required'; end if;
 new.updated_at:=now();
 return new;
end $$;

create or replace function private.guard_learning_record() returns trigger language plpgsql security invoker set search_path='' as $$
declare due timestamptz; req uuid; max_score numeric;
begin
 if TG_TABLE_NAME='problem_attempts' and TG_OP='INSERT' and
    private.review_matches_historical_row('problem_attempts',TG_OP,new.id::text,to_jsonb(new)) then
  if not exists(select 1 from public.student_progress st join public.enrollments e on e.id=st.enrollment_id
    join public.publications p on p.id=e.publication_id
    join public.publication_snapshots sn on sn.workspace_id=st.workspace_id and sn.id=new.snapshot_id
    join public.publication_snapshot_problems sp on sp.snapshot_id=sn.id and sp.problem_id=new.problem_id
    where st.workspace_id=new.workspace_id and st.enrollment_id=new.enrollment_id and st.problem_id=new.problem_id
      and e.status<>'active' and p.status='offline' and not p.join_enabled and p.approval_required
      and sn.sealed_at is not null and (new.reported_score is null or new.reported_score<=sp.max_points))
    then raise exception 'Restore attempt context mismatch'; end if;
  return new;
 end if;
 if TG_TABLE_NAME='submissions' and TG_OP='INSERT' and
    private.review_matches_historical_row('submissions',TG_OP,new.id::text,to_jsonb(new)-'submission_order') then
  if not exists(select 1 from public.student_progress st join public.enrollments e on e.id=st.enrollment_id
    join public.publications p on p.id=e.publication_id
    join public.publication_snapshots sn on sn.workspace_id=st.workspace_id and sn.id=new.snapshot_id
    join public.publication_snapshot_problems sp on sp.snapshot_id=sn.id and sp.problem_id=new.problem_id
    where st.workspace_id=new.workspace_id and st.enrollment_id=new.enrollment_id and st.problem_id=new.problem_id
      and e.status<>'active' and p.status='offline' and not p.join_enabled and p.approval_required and sn.sealed_at is not null)
    then raise exception 'Restore submission context mismatch'; end if;
  return new;
 end if;
 perform 1 from public.student_progress where enrollment_id=new.enrollment_id and problem_id=new.problem_id and snapshot_id=new.snapshot_id for update;
 if not found or not private.learning_context_ok(new.workspace_id,new.enrollment_id,new.problem_id,new.snapshot_id) then raise exception 'Current visible live problem required'; end if;
 if TG_TABLE_NAME='problem_attempts' then
  select max_points into max_score from public.publication_snapshot_problems where snapshot_id=new.snapshot_id and problem_id=new.problem_id;
  if new.reported_score>max_score then raise exception 'Reported score exceeds maximum'; end if;
  new.recorded_at:=now();
 else
  new.submitted_at:=now();
  select d.due_at into due from public.problem_deadlines d join public.enrollments e on e.publication_id=d.publication_id where e.id=new.enrollment_id and d.problem_id=new.problem_id;
  if due is not null and due<now() and not exists(select 1 from public.resubmission_requests r join public.submissions s on s.id=r.submission_id where s.enrollment_id=new.enrollment_id and s.problem_id=new.problem_id and r.closed_at is null and (r.expires_at is null or r.expires_at>now())) then raise exception 'Submission deadline passed'; end if;
 end if;
 return new;
end $$;

create or replace function private.guard_version_retention() returns trigger language plpgsql security invoker set search_path='' as $$
declare a uuid; e record; days integer; rev bigint; st record;
begin
 if TG_OP='DELETE' then
  if old.retain_until>now() then raise exception 'Retention period still active'; end if;
  return old;
 end if;
 select billing_account_id,draft_revision into a,rev from public.workspaces where id=new.workspace_id and deleted_at is null;
 if not found then raise exception 'Active workspace required'; end if;
 select * into e from public.billing_entitlements where billing_account_id=a;
 if not found or e.can_write is not true then raise exception 'Billing account is read-only'; end if;
 if TG_TABLE_NAME='student_code_versions' and TG_OP='INSERT' and
    private.review_matches_historical_row('student_code_versions',TG_OP,new.id::text,to_jsonb(new)) then
  select * into st from public.student_progress where workspace_id=new.workspace_id
    and enrollment_id=new.enrollment_id and problem_id=new.problem_id for update;
  if not found then raise exception 'Restore student version context mismatch'; end if;
  -- billing_entitlements exposes numeric days; use the same integer day
  -- conversion as the ordinary retention branch. Missing policy fails closed.
  days:=e.student_history_days;
  if new.draft_revision>st.draft_revision or new.retain_until<new.created_at
    or days is null or days<=0 or new.retain_until>now()+make_interval(days=>days)
    or not exists(select 1 from public.enrollments en join public.publications p on p.id=en.publication_id
      join public.publication_snapshots sn on sn.workspace_id=en.workspace_id and sn.id=new.snapshot_id
      join public.publication_snapshot_problems sp on sp.snapshot_id=sn.id and sp.problem_id=new.problem_id
      where en.id=new.enrollment_id and en.workspace_id=new.workspace_id and en.status<>'active'
        and p.status='offline' and not p.join_enabled and p.approval_required and sn.sealed_at is not null)
    then raise exception 'Restore student version context mismatch'; end if;
  perform private.require_ready_object(new.object_key,a,new.workspace_id,null,null,array['student_draft']);
  return new;
 end if;
 if TG_TABLE_NAME='workspace_versions' and TG_OP='INSERT' and
    private.review_matches_historical_row('workspace_versions',TG_OP,new.id::text,to_jsonb(new)) then
  days:=e.workspace_history_days;
  if days is null or days<=0 or new.draft_revision>rev or new.retain_until<new.created_at
     or new.retain_until>now()+make_interval(days=>days)
     or not exists(select 1 from public.user_roles where user_id=new.created_by and role='teacher')
     then raise exception 'Restore workspace version context mismatch'; end if;
  perform private.require_ready_object(new.object_key,a,new.workspace_id,null,null,array['workspace_version']);
  return new;
 end if;
 if TG_TABLE_NAME='workspace_versions' then
  days:=e.workspace_history_days;
  if new.draft_revision<>rev then raise exception 'Current workspace revision required'; end if;
  perform private.require_ready_object(new.object_key,a,new.workspace_id,null,null,array['workspace_version']);
 elsif TG_TABLE_NAME='workspace_backups' then
  days:=e.backup_retention_days;
  if new.draft_revision<>rev then raise exception 'Current workspace revision required'; end if;
  perform private.require_ready_object(new.object_key,a,new.workspace_id,null,null,array['backup','workspace_version']);
 else
  days:=e.student_history_days;
  select * into st from public.student_progress where workspace_id=new.workspace_id and enrollment_id=new.enrollment_id and problem_id=new.problem_id for update;
  if not found or st.draft_revision<>new.draft_revision or st.snapshot_id<>new.snapshot_id or st.draft_object_key is distinct from new.object_key then raise exception 'Current student draft required'; end if;
  perform private.require_ready_object(new.object_key,a,new.workspace_id,st.draft_sha256,st.draft_size_bytes,array['student_draft']);
 end if;
 if days<=0 then raise exception 'History not available for plan'; end if;
 new.created_at:=now();
 new.retain_until:=now()+make_interval(days=>days);
 return new;
end $$;

-- Private composition only. The complete finalizer must still revalidate
-- current authority and commit every remaining relation atomically.
create function private.review_insert_restore_learning(p_job_id uuid,p_write_token uuid,p_plan_text text)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare v_hold private.review_archive_restore_holds%rowtype; v_rows jsonb; v_counts jsonb; v_count integer;
begin
  v_counts:=private.review_insert_restore_publications(p_job_id,p_write_token,p_plan_text);
  select * into strict v_hold from private.review_archive_restore_holds where id=p_job_id for update;
  v_rows:=p_plan_text::jsonb->'rows';
  if jsonb_typeof(v_rows->'student_progress') is distinct from 'array' then raise exception 'Restore learning row shape mismatch'; end if;
  if jsonb_array_length(v_rows->'student_progress')>10000 or exists(
    select 1 from jsonb_array_elements(v_rows->'student_progress') r where
      jsonb_typeof(r) is distinct from 'object'
      or not (r ?& array['workspace_id','enrollment_id','problem_id','snapshot_id','state','draft_revision','draft_object_key','draft_sha256','draft_size_bytes','active_seconds','started_at','updated_at'])
      or (select count(*) from jsonb_object_keys(case when jsonb_typeof(r)='object' then r else '{}'::jsonb end))<>12
      or r->>'workspace_id' is distinct from v_hold.target_workspace_id::text
      or not coalesce((r->>'enrollment_id')::uuid=any(v_hold.target_ids),false)
      or not coalesce((r->>'problem_id')::uuid=any(v_hold.target_ids),false)
      or not coalesce((r->>'snapshot_id')::uuid=any(v_hold.target_ids),false)
      or (r->>'draft_object_key' is not null and not coalesce((r->>'draft_object_key')=any(v_hold.object_keys),false))
    ) then raise exception 'Restore learning row shape mismatch'; end if;
  if jsonb_typeof(v_rows->'student_code_versions') is distinct from 'array' then raise exception 'Restore learning row shape mismatch'; end if;
  if jsonb_array_length(v_rows->'student_code_versions')>10000 or exists(
    select 1 from jsonb_array_elements(v_rows->'student_code_versions') r where
      jsonb_typeof(r) is distinct from 'object'
      or not (r ?& array['id','workspace_id','enrollment_id','problem_id','snapshot_id','draft_revision','object_key','created_at','retain_until'])
      or (select count(*) from jsonb_object_keys(case when jsonb_typeof(r)='object' then r else '{}'::jsonb end))<>9
      or r->>'workspace_id' is distinct from v_hold.target_workspace_id::text
      or not coalesce((r->>'enrollment_id')::uuid=any(v_hold.target_ids),false)
      or not coalesce((r->>'problem_id')::uuid=any(v_hold.target_ids),false)
      or not coalesce((r->>'snapshot_id')::uuid=any(v_hold.target_ids),false)
      or not coalesce((r->>'id')::uuid=any(v_hold.target_ids),false)
      or not coalesce((r->>'object_key')=any(v_hold.object_keys),false)
    ) then raise exception 'Restore learning row shape mismatch'; end if;
  if jsonb_typeof(v_rows->'problem_attempts') is distinct from 'array' then raise exception 'Restore learning row shape mismatch'; end if;
  if jsonb_array_length(v_rows->'problem_attempts')>10000 or exists(
    select 1 from jsonb_array_elements(v_rows->'problem_attempts') r where
      jsonb_typeof(r) is distinct from 'object'
      or not (r ?& array['id','workspace_id','enrollment_id','problem_id','snapshot_id','outcome','counted','reported_score','duration_ms','recorded_at','practice'])
      or (select count(*) from jsonb_object_keys(case when jsonb_typeof(r)='object' then r else '{}'::jsonb end))<>11
      or r->>'workspace_id' is distinct from v_hold.target_workspace_id::text
      or not coalesce((r->>'enrollment_id')::uuid=any(v_hold.target_ids),false)
      or not coalesce((r->>'problem_id')::uuid=any(v_hold.target_ids),false)
      or not coalesce((r->>'snapshot_id')::uuid=any(v_hold.target_ids),false)
      or not coalesce((r->>'id')::uuid=any(v_hold.target_ids),false)
      
    ) then raise exception 'Restore learning row shape mismatch'; end if;

  insert into private.review_restore_historical_rows(transaction_id,job_id,relation_name,operation,row_key,expected_row)
    select pg_current_xact_id(),p_job_id,'student_progress','INSERT',r.enrollment_id::text||'/'||r.problem_id::text,to_jsonb(r)
    from jsonb_populate_recordset(null::public.student_progress,v_rows->'student_progress') r;
  -- Use only the held exact row and normal FK/storage checks.
  insert into public.student_progress(workspace_id,enrollment_id,problem_id,snapshot_id,state,draft_revision,draft_object_key,draft_sha256,draft_size_bytes,active_seconds,started_at,updated_at)
    select r.workspace_id,r.enrollment_id,r.problem_id,r.snapshot_id,r.state,r.draft_revision,r.draft_object_key,r.draft_sha256,r.draft_size_bytes,r.active_seconds,r.started_at,r.updated_at
    from jsonb_populate_recordset(null::public.student_progress,v_rows->'student_progress') r;
  get diagnostics v_count=row_count;
  if v_count<>jsonb_array_length(v_rows->'student_progress') then raise exception 'Restore learning row count mismatch'; end if;
  if exists(select 1 from private.review_restore_historical_rows e
    left join public.student_progress r on r.enrollment_id::text||'/'||r.problem_id::text=e.row_key
    where e.transaction_id=pg_current_xact_id() and e.job_id=p_job_id and e.relation_name='student_progress'
      and to_jsonb(r) is distinct from e.expected_row)
    then raise exception 'Restore learning row metadata mismatch'; end if;
  v_counts:=v_counts||jsonb_build_object('student_progress',v_count);
  delete from private.review_restore_historical_rows where transaction_id=pg_current_xact_id() and job_id=p_job_id and relation_name='student_progress';

  insert into private.review_restore_historical_rows(transaction_id,job_id,relation_name,operation,row_key,expected_row)
    select pg_current_xact_id(),p_job_id,'student_code_versions','INSERT',r.id::text,to_jsonb(r)
    from jsonb_populate_recordset(null::public.student_code_versions,v_rows->'student_code_versions') r;
  -- Use only the held exact row and normal FK/storage checks.
  insert into public.student_code_versions(id,workspace_id,enrollment_id,problem_id,snapshot_id,draft_revision,object_key,created_at,retain_until)
    select r.id,r.workspace_id,r.enrollment_id,r.problem_id,r.snapshot_id,r.draft_revision,r.object_key,r.created_at,r.retain_until
    from jsonb_populate_recordset(null::public.student_code_versions,v_rows->'student_code_versions') r;
  get diagnostics v_count=row_count;
  if v_count<>jsonb_array_length(v_rows->'student_code_versions') then raise exception 'Restore learning row count mismatch'; end if;
  if exists(select 1 from private.review_restore_historical_rows e
    left join public.student_code_versions r on r.id::text=e.row_key
    where e.transaction_id=pg_current_xact_id() and e.job_id=p_job_id and e.relation_name='student_code_versions'
      and to_jsonb(r) is distinct from e.expected_row)
    then raise exception 'Restore learning row metadata mismatch'; end if;
  v_counts:=v_counts||jsonb_build_object('student_code_versions',v_count);
  delete from private.review_restore_historical_rows where transaction_id=pg_current_xact_id() and job_id=p_job_id and relation_name='student_code_versions';

  insert into private.review_restore_historical_rows(transaction_id,job_id,relation_name,operation,row_key,expected_row)
    select pg_current_xact_id(),p_job_id,'problem_attempts','INSERT',r.id::text,to_jsonb(r)||jsonb_build_object('request_id',r.id)
    from jsonb_populate_recordset(null::public.problem_attempts,v_rows->'problem_attempts') r;
  -- New attempt UUID is also its new idempotency key; source request IDs were not captured.
  insert into public.problem_attempts(id,workspace_id,enrollment_id,problem_id,snapshot_id,outcome,counted,reported_score,duration_ms,recorded_at,practice,request_id)
    select r.id,r.workspace_id,r.enrollment_id,r.problem_id,r.snapshot_id,r.outcome,r.counted,r.reported_score,r.duration_ms,r.recorded_at,r.practice,r.id
    from jsonb_populate_recordset(null::public.problem_attempts,v_rows->'problem_attempts') r order by r.recorded_at,r.id;
  get diagnostics v_count=row_count;
  if v_count<>jsonb_array_length(v_rows->'problem_attempts') then raise exception 'Restore learning row count mismatch'; end if;
  if exists(select 1 from private.review_restore_historical_rows e
    left join public.problem_attempts r on r.id::text=e.row_key
    where e.transaction_id=pg_current_xact_id() and e.job_id=p_job_id and e.relation_name='problem_attempts'
      and to_jsonb(r) is distinct from e.expected_row)
    then raise exception 'Restore learning row metadata mismatch'; end if;
  v_counts:=v_counts||jsonb_build_object('problem_attempts',v_count);
  delete from private.review_restore_historical_rows where transaction_id=pg_current_xact_id() and job_id=p_job_id and relation_name='problem_attempts';
  return v_counts;
end;
$$;
revoke all on function private.review_insert_restore_learning(uuid,uuid,text) from public,anon,authenticated,service_role;

create or replace function private.guard_grading_record() returns trigger language plpgsql security invoker set search_path='' as $$
declare s public.submissions%rowtype; mx numeric; r public.grading_runs%rowtype;
begin
 select * into s from public.submissions where id=new.submission_id;
 if not found then raise exception 'Submission missing'; end if;
 select max_points into mx from public.publication_snapshot_problems where snapshot_id=s.snapshot_id and problem_id=s.problem_id;
 if new.score>mx then raise exception 'Score exceeds published maximum'; end if;
 if TG_TABLE_NAME='grading_runs' and TG_OP='INSERT' then
  if private.review_matches_historical_row('grading_runs',TG_OP,new.id::text,to_jsonb(new)||jsonb_build_object('workspace_id',s.workspace_id)) then
   if mx is null or (new.grader_user_id is not null and not exists(
     select 1 from public.user_roles where user_id=new.grader_user_id and role='teacher'))
     or not exists(select 1 from public.enrollments e join public.publications p on p.id=e.publication_id
        where e.id=s.enrollment_id and e.workspace_id=s.workspace_id and e.status<>'active'
          and p.status='offline' and not p.join_enabled and p.approval_required)
     then raise exception 'Restore grading context mismatch'; end if;
   return new;
  end if;
 end if;
 if TG_TABLE_NAME='grading_runs' then
  if new.grader_user_id is not null and not private.can_grade_workspace(s.workspace_id,new.grader_user_id) then raise exception 'Authorized grader required'; end if;
  new.graded_at:=now();
 else
  if private.review_matches_historical_row('grades',TG_OP,new.id::text,to_jsonb(new)||jsonb_build_object('workspace_id',s.workspace_id)) then
   if mx is null or not exists(select 1 from public.user_roles where user_id=new.recorded_by and role='teacher')
     or not exists(select 1 from public.enrollments e join public.publications p on p.id=e.publication_id
        where e.id=s.enrollment_id and e.workspace_id=s.workspace_id and e.status<>'active'
          and p.status='offline' and not p.join_enabled and p.approval_required)
     then raise exception 'Restore grade context mismatch'; end if;
  elsif not private.can_grade_workspace(s.workspace_id,new.recorded_by) then raise exception 'Authorized grader required'; end if;
  if new.source='verified_run' then
   select * into r from public.grading_runs where id=new.grading_run_id and submission_id=s.id;
   if not found or r.outcome<>'completed' or r.score is distinct from new.score or r.passed is distinct from new.passed then raise exception 'Grade must match completed grading run'; end if;
  end if;
  if not private.review_matches_historical_row('grades',TG_OP,new.id::text,to_jsonb(new)||jsonb_build_object('workspace_id',s.workspace_id))
    then new.recorded_at:=now(); end if;
 end if;
 return new;
end $$;

-- Private assessment composition. Preserve submission order using fresh
-- identity values; the original sequence is held in plan.history.
-- No official grade, receipt, or standalone commit at this stage.
create function private.review_insert_restore_assessment(p_job_id uuid,p_write_token uuid,p_plan_text text)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare v_hold private.review_archive_restore_holds%rowtype; v_plan jsonb; v_rows jsonb;
  v_counts jsonb; v_count integer; v_item record; v_previous bigint:=0; v_order bigint;
begin
  v_counts:=private.review_insert_restore_learning(p_job_id,p_write_token,p_plan_text);
  select * into strict v_hold from private.review_archive_restore_holds where id=p_job_id for update;
  v_plan:=p_plan_text::jsonb;
  v_rows:=v_plan->'rows';
  if jsonb_typeof(v_rows->'submissions') is distinct from 'array' then raise exception 'Restore assessment row shape mismatch'; end if;
  if jsonb_array_length(v_rows->'submissions')>10000 or exists(
    select 1 from jsonb_array_elements(v_rows->'submissions') r where
      jsonb_typeof(r) is distinct from 'object'
      or not (r ?& array['id','workspace_id','enrollment_id','problem_id','snapshot_id','manifest_object_key','manifest_sha256','size_bytes','submitted_at'])
      or (select count(*) from jsonb_object_keys(case when jsonb_typeof(r)='object' then r else '{}'::jsonb end))<>9
      or r->>'workspace_id' is distinct from v_hold.target_workspace_id::text
      or not coalesce((r->>'id')::uuid=any(v_hold.target_ids),false)
      or not coalesce((r->>'enrollment_id')::uuid=any(v_hold.target_ids),false)
      or not coalesce((r->>'problem_id')::uuid=any(v_hold.target_ids),false)
      or not coalesce((r->>'snapshot_id')::uuid=any(v_hold.target_ids),false)
      or not coalesce((r->>'manifest_object_key')=any(v_hold.object_keys),false)
    ) then raise exception 'Restore assessment row shape mismatch'; end if;
  if jsonb_typeof(v_rows->'grading_runs') is distinct from 'array' then raise exception 'Restore assessment row shape mismatch'; end if;
  if jsonb_array_length(v_rows->'grading_runs')>10000 or exists(
    select 1 from jsonb_array_elements(v_rows->'grading_runs') r where
      jsonb_typeof(r) is distinct from 'object'
      or not (r ?& array['id','submission_id','source','grader_user_id','outcome','score','passed','engine_version','details_object_key','details_sha256','graded_at'])
      or (select count(*) from jsonb_object_keys(case when jsonb_typeof(r)='object' then r else '{}'::jsonb end))<>11
      
      or not coalesce((r->>'id')::uuid=any(v_hold.target_ids),false)
      or not coalesce((r->>'submission_id')::uuid=any(v_hold.target_ids),false)
      or (r->>'details_object_key' is not null and not coalesce((r->>'details_object_key')=any(v_hold.object_keys),false))
      or (r->>'grader_user_id' is not null and not coalesce((r->>'grader_user_id')::uuid=any(v_hold.account_ids),false))
    ) then raise exception 'Restore assessment row shape mismatch'; end if;
  if jsonb_typeof(v_rows->'grading_test_results') is distinct from 'array' then raise exception 'Restore assessment row shape mismatch'; end if;
  if jsonb_array_length(v_rows->'grading_test_results')>10000 or exists(
    select 1 from jsonb_array_elements(v_rows->'grading_test_results') r where
      jsonb_typeof(r) is distinct from 'object'
      or not (r ?& array['grading_run_id','test_ref','visibility','outcome','earned_points','max_points','duration_ms'])
      or (select count(*) from jsonb_object_keys(case when jsonb_typeof(r)='object' then r else '{}'::jsonb end))<>7
      
      or not coalesce((r->>'grading_run_id')::uuid=any(v_hold.target_ids),false)
      
    ) then raise exception 'Restore assessment row shape mismatch'; end if;

  if jsonb_typeof(v_plan->'history'->'submissionSourceOrder') is distinct from 'array'
    then raise exception 'Restore submission order mismatch'; end if;
  if jsonb_array_length(v_plan->'history'->'submissionSourceOrder')<>jsonb_array_length(v_rows->'submissions')
    or exists(select 1 from jsonb_array_elements_text(v_plan->'history'->'submissionSourceOrder') with ordinality a(val,ord)
      left join jsonb_array_elements_text(v_plan->'history'->'submissionSourceOrder') with ordinality b(val,ord) on b.ord=a.ord-1
      where a.val is null or a.val::bigint<=0 or (b.val is not null and a.val::bigint<=b.val::bigint))
    then raise exception 'Restore submission order mismatch'; end if;
  insert into private.review_restore_historical_rows(transaction_id,job_id,relation_name,operation,row_key,expected_row)
    select pg_current_xact_id(),p_job_id,'submissions','INSERT',r.id::text,
      (to_jsonb(r)-'submission_order')||jsonb_build_object('request_id',r.id)
    from jsonb_populate_recordset(null::public.submissions,v_rows->'submissions') r;
  -- Insert individually in the held order to make sequence allocation
  -- explicit. Sequence gaps on rollback are normal and never rewound.
  for v_item in select value from jsonb_array_elements(v_rows->'submissions') with ordinality a(value,ord) order by ord loop
    insert into public.submissions(id,workspace_id,enrollment_id,problem_id,snapshot_id,request_id,manifest_object_key,manifest_sha256,size_bytes,submitted_at)
      select r.id,r.workspace_id,r.enrollment_id,r.problem_id,r.snapshot_id,r.id,r.manifest_object_key,r.manifest_sha256,r.size_bytes,r.submitted_at
      from jsonb_populate_record(null::public.submissions,v_item.value) r returning submission_order into v_order;
    if v_order<=v_previous then raise exception 'Restore submission order mismatch'; end if;
    v_previous:=v_order;
  end loop;
  if exists(select 1 from private.review_restore_historical_rows e
    left join public.submissions r on r.id::text=e.row_key
    where e.transaction_id=pg_current_xact_id() and e.job_id=p_job_id and e.relation_name='submissions'
      and (to_jsonb(r)-'submission_order') is distinct from e.expected_row)
    then raise exception 'Restore submission metadata mismatch'; end if;
  v_counts:=v_counts||jsonb_build_object('submissions',jsonb_array_length(v_rows->'submissions'));
  delete from private.review_restore_historical_rows where transaction_id=pg_current_xact_id() and job_id=p_job_id and relation_name='submissions';

  if exists(select 1 from jsonb_populate_recordset(null::public.grading_runs,v_rows->'grading_runs') r
    where not exists(select 1 from public.submissions x where x.id=r.submission_id and x.workspace_id=v_hold.target_workspace_id))
    then raise exception 'Restore grading submission scope mismatch'; end if;
  insert into private.review_restore_historical_rows(transaction_id,job_id,relation_name,operation,row_key,expected_row)
    select pg_current_xact_id(),p_job_id,'grading_runs','INSERT',r.id::text,
      to_jsonb(r)||jsonb_build_object('request_id',r.id,'workspace_id',v_hold.target_workspace_id)
    from jsonb_populate_recordset(null::public.grading_runs,v_rows->'grading_runs') r;
  insert into public.grading_runs(id,submission_id,request_id,source,grader_user_id,outcome,score,passed,engine_version,details_object_key,details_sha256,graded_at)
    select r.id,r.submission_id,r.id,r.source,r.grader_user_id,r.outcome,r.score,r.passed,r.engine_version,r.details_object_key,r.details_sha256,r.graded_at
    from jsonb_populate_recordset(null::public.grading_runs,v_rows->'grading_runs') r;
  get diagnostics v_count=row_count;
  if v_count<>jsonb_array_length(v_rows->'grading_runs') then raise exception 'Restore grading count mismatch'; end if;
  if exists(select 1 from private.review_restore_historical_rows e
    left join public.grading_runs r on r.id::text=e.row_key
    where e.transaction_id=pg_current_xact_id() and e.job_id=p_job_id and e.relation_name='grading_runs'
      and (to_jsonb(r)||jsonb_build_object('workspace_id',v_hold.target_workspace_id)) is distinct from e.expected_row)
    then raise exception 'Restore grading metadata mismatch'; end if;
  v_counts:=v_counts||jsonb_build_object('grading_runs',v_count);
  delete from private.review_restore_historical_rows where transaction_id=pg_current_xact_id() and job_id=p_job_id and relation_name='grading_runs';
  if exists(select 1 from jsonb_populate_recordset(null::public.grading_test_results,v_rows->'grading_test_results') r
    where not exists(select 1 from public.grading_runs g join public.submissions x on x.id=g.submission_id
      where g.id=r.grading_run_id and x.workspace_id=v_hold.target_workspace_id))
    then raise exception 'Restore test run scope mismatch'; end if;
  insert into public.grading_test_results(grading_run_id,test_ref,visibility,outcome,earned_points,max_points,duration_ms)
    select r.grading_run_id,r.test_ref,r.visibility,r.outcome,r.earned_points,r.max_points,r.duration_ms
    from jsonb_populate_recordset(null::public.grading_test_results,v_rows->'grading_test_results') r;
  get diagnostics v_count=row_count;
  if v_count<>jsonb_array_length(v_rows->'grading_test_results') then raise exception 'Restore test count mismatch'; end if;
  if exists(select 1 from jsonb_populate_recordset(null::public.grading_test_results,v_rows->'grading_test_results') e
    left join public.grading_test_results r on r.grading_run_id=e.grading_run_id and r.test_ref=e.test_ref
    where to_jsonb(r) is distinct from to_jsonb(e))
    then raise exception 'Restore test metadata mismatch'; end if;
  return v_counts||jsonb_build_object('grading_test_results',v_count);
end;
$$;
revoke all on function private.review_insert_restore_assessment(uuid,uuid,text) from public,anon,authenticated,service_role;

create or replace function private.guard_feedback_request() returns trigger language plpgsql security invoker set search_path='' as $$
declare s public.submissions%rowtype; f public.submissions%rowtype; historical boolean:=false; actor uuid;
begin
 select * into s from public.submissions where id=new.submission_id;
 if not found then raise exception 'Submission missing'; end if;
 if TG_OP='INSERT' then
  historical:=private.review_matches_historical_row(TG_TABLE_NAME,TG_OP,new.id::text,to_jsonb(new)||jsonb_build_object('workspace_id',s.workspace_id));
  if historical then
   if TG_TABLE_NAME='student_feedback' then actor:=new.author_id; else actor:=new.requested_by; end if;
   if not exists(select 1 from public.user_roles where user_id=actor and role='teacher')
     or not exists(select 1 from public.enrollments e join public.publications p on p.id=e.publication_id
       where e.id=s.enrollment_id and e.workspace_id=s.workspace_id and e.status<>'active'
         and p.status='offline' and not p.join_enabled and p.approval_required)
     then raise exception 'Restore feedback context mismatch'; end if;
  end if;
 end if;
 if TG_TABLE_NAME='student_feedback' then
  if not historical and not private.can_grade_workspace(s.workspace_id,new.author_id) then raise exception 'Authorized grader required'; end if;
 else
  if TG_OP='UPDATE' and (new.id,new.submission_id,new.requested_by,new.requested_at) is distinct from (old.id,old.submission_id,old.requested_by,old.requested_at) then raise exception 'Resubmission request identity is immutable'; end if;
  if TG_OP='INSERT' and not historical and not private.can_grade_workspace(s.workspace_id,new.requested_by) then raise exception 'Authorized grader required'; end if;
  if new.fulfilled_by is not null then
   select * into f from public.submissions where id=new.fulfilled_by;
   if not found or (f.workspace_id,f.enrollment_id,f.problem_id) is distinct from (s.workspace_id,s.enrollment_id,s.problem_id) or f.id=s.id or f.submitted_at<new.requested_at then raise exception 'Invalid replacement submission'; end if;
  end if;
 end if;
 return new;
end $$;

-- Private historical grade/feedback composition, never a standalone commit.
-- New sequence IDs preserve the original order without rewriting old IDs.
-- Original request/verification receipts are not replayed as new actions.
create function private.review_insert_restore_grade_history(p_job_id uuid,p_write_token uuid,p_plan_text text)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare v_hold private.review_archive_restore_holds%rowtype; v_plan jsonb; v_rows jsonb;
  v_counts jsonb; v_count integer; v_item record; v_grade public.grades%rowtype;
  v_previous bigint:=0; v_id bigint; v_expected jsonb;
begin
  v_counts:=private.review_insert_restore_assessment(p_job_id,p_write_token,p_plan_text);
  select * into strict v_hold from private.review_archive_restore_holds where id=p_job_id for update;
  v_plan:=p_plan_text::jsonb;
  v_rows:=v_plan->'rows';
  if jsonb_typeof(v_rows->'grades') is distinct from 'array' then raise exception 'Restore grade history shape mismatch'; end if;
  if jsonb_array_length(v_rows->'grades')>10000 or exists(
    select 1 from jsonb_array_elements(v_rows->'grades') r where
      jsonb_typeof(r) is distinct from 'object'
      or not (r ?& array['submission_id','grading_run_id','source','recorded_by','score','passed','reason','recorded_at'])
      or (select count(*) from jsonb_object_keys(case when jsonb_typeof(r)='object' then r else '{}'::jsonb end))<>8
      or not coalesce((r->>'recorded_by')::uuid=any(v_hold.account_ids),false)
      
      or not exists(select 1 from public.submissions x where x.id=(r->>'submission_id')::uuid and x.workspace_id=v_hold.target_workspace_id)
      or (r->>'grading_run_id' is not null and not exists(select 1 from public.grading_runs g where g.id=(r->>'grading_run_id')::uuid and g.submission_id=(r->>'submission_id')::uuid))
    ) then raise exception 'Restore grade history shape mismatch'; end if;
  if jsonb_typeof(v_rows->'student_feedback') is distinct from 'array' then raise exception 'Restore grade history shape mismatch'; end if;
  if jsonb_array_length(v_rows->'student_feedback')>10000 or exists(
    select 1 from jsonb_array_elements(v_rows->'student_feedback') r where
      jsonb_typeof(r) is distinct from 'object'
      or not (r ?& array['id','submission_id','author_id','body','file_path','line_start','line_end','created_at'])
      or (select count(*) from jsonb_object_keys(case when jsonb_typeof(r)='object' then r else '{}'::jsonb end))<>8
      or not coalesce((r->>'author_id')::uuid=any(v_hold.account_ids),false)
      or not coalesce((r->>'id')::uuid=any(v_hold.target_ids),false)
      or not exists(select 1 from public.submissions x where x.id=(r->>'submission_id')::uuid and x.workspace_id=v_hold.target_workspace_id)
      
    ) then raise exception 'Restore grade history shape mismatch'; end if;
  if jsonb_typeof(v_rows->'resubmission_requests') is distinct from 'array' then raise exception 'Restore grade history shape mismatch'; end if;
  if jsonb_array_length(v_rows->'resubmission_requests')>10000 or exists(
    select 1 from jsonb_array_elements(v_rows->'resubmission_requests') r where
      jsonb_typeof(r) is distinct from 'object'
      or not (r ?& array['id','submission_id','requested_by','message','requested_at','expires_at','fulfilled_by','closed_at'])
      or (select count(*) from jsonb_object_keys(case when jsonb_typeof(r)='object' then r else '{}'::jsonb end))<>8
      or not coalesce((r->>'requested_by')::uuid=any(v_hold.account_ids),false)
      or not coalesce((r->>'id')::uuid=any(v_hold.target_ids),false)
      or not exists(select 1 from public.submissions x where x.id=(r->>'submission_id')::uuid and x.workspace_id=v_hold.target_workspace_id)
      or (r->>'fulfilled_by' is not null and not exists(select 1 from public.submissions x where x.id=(r->>'fulfilled_by')::uuid and x.workspace_id=v_hold.target_workspace_id))
    ) then raise exception 'Restore grade history shape mismatch'; end if;

  if jsonb_typeof(v_plan->'history'->'gradeSourceId') is distinct from 'array'
    then raise exception 'Restore grade order mismatch'; end if;
  if jsonb_array_length(v_plan->'history'->'gradeSourceId')<>jsonb_array_length(v_rows->'grades')
    or exists(select 1 from jsonb_array_elements_text(v_plan->'history'->'gradeSourceId') with ordinality a(val,ord)
      left join jsonb_array_elements_text(v_plan->'history'->'gradeSourceId') with ordinality b(val,ord) on b.ord=a.ord-1
      where a.val is null or a.val::bigint<=0 or (b.val is not null and a.val::bigint<=b.val::bigint))
    then raise exception 'Restore grade order mismatch'; end if;
  -- Preallocate from the ordinary identity sequence so the exact typed
  -- permit includes the actual new grade ID. Never use an original ID.
  for v_item in select value from jsonb_array_elements(v_rows->'grades') with ordinality a(value,ord) order by ord loop
    v_grade:=jsonb_populate_record(null::public.grades,v_item.value);
    v_id:=nextval('public.grades_id_seq'::regclass);
    if v_id<=v_previous then raise exception 'Restore grade order mismatch'; end if;
    v_grade.id:=v_id;
    v_expected:=to_jsonb(v_grade)||jsonb_build_object('workspace_id',v_hold.target_workspace_id);
    insert into private.review_restore_historical_rows(transaction_id,job_id,relation_name,operation,row_key,expected_row)
      values(pg_current_xact_id(),p_job_id,'grades','INSERT',v_id::text,v_expected);
    insert into public.grades(id,submission_id,grading_run_id,source,recorded_by,score,passed,reason,recorded_at)
      overriding system value values(v_id,v_grade.submission_id,v_grade.grading_run_id,v_grade.source,v_grade.recorded_by,
        v_grade.score,v_grade.passed,v_grade.reason,v_grade.recorded_at);
    if (select to_jsonb(g)||jsonb_build_object('workspace_id',v_hold.target_workspace_id) from public.grades g where g.id=v_id)
      is distinct from v_expected then raise exception 'Restore grade metadata mismatch'; end if;
    delete from private.review_restore_historical_rows where transaction_id=pg_current_xact_id() and job_id=p_job_id
      and relation_name='grades' and row_key=v_id::text;
    v_previous:=v_id;
  end loop;
  v_counts:=v_counts||jsonb_build_object('grades',jsonb_array_length(v_rows->'grades'));

  insert into private.review_restore_historical_rows(transaction_id,job_id,relation_name,operation,row_key,expected_row)
    select pg_current_xact_id(),p_job_id,'student_feedback','INSERT',r.id::text,
      to_jsonb(r)||jsonb_build_object('workspace_id',v_hold.target_workspace_id)
    from jsonb_populate_recordset(null::public.student_feedback,v_rows->'student_feedback') r;
  insert into public.student_feedback(id,submission_id,author_id,body,file_path,line_start,line_end,created_at)
    select r.id,r.submission_id,r.author_id,r.body,r.file_path,r.line_start,r.line_end,r.created_at from jsonb_populate_recordset(null::public.student_feedback,v_rows->'student_feedback') r;
  get diagnostics v_count=row_count;
  if v_count<>jsonb_array_length(v_rows->'student_feedback') then raise exception 'Restore grade history count mismatch'; end if;
  if exists(select 1 from private.review_restore_historical_rows e
    left join public.student_feedback r on r.id::text=e.row_key
    where e.transaction_id=pg_current_xact_id() and e.job_id=p_job_id and e.relation_name='student_feedback'
      and (to_jsonb(r)||jsonb_build_object('workspace_id',v_hold.target_workspace_id)) is distinct from e.expected_row)
    then raise exception 'Restore grade history metadata mismatch'; end if;
  v_counts:=v_counts||jsonb_build_object('student_feedback',v_count);
  delete from private.review_restore_historical_rows where transaction_id=pg_current_xact_id() and job_id=p_job_id and relation_name='student_feedback';

  insert into private.review_restore_historical_rows(transaction_id,job_id,relation_name,operation,row_key,expected_row)
    select pg_current_xact_id(),p_job_id,'resubmission_requests','INSERT',r.id::text,
      to_jsonb(r)||jsonb_build_object('workspace_id',v_hold.target_workspace_id)
    from jsonb_populate_recordset(null::public.resubmission_requests,v_rows->'resubmission_requests') r;
  insert into public.resubmission_requests(id,submission_id,requested_by,message,requested_at,expires_at,fulfilled_by,closed_at)
    select r.id,r.submission_id,r.requested_by,r.message,r.requested_at,r.expires_at,r.fulfilled_by,r.closed_at from jsonb_populate_recordset(null::public.resubmission_requests,v_rows->'resubmission_requests') r;
  get diagnostics v_count=row_count;
  if v_count<>jsonb_array_length(v_rows->'resubmission_requests') then raise exception 'Restore grade history count mismatch'; end if;
  if exists(select 1 from private.review_restore_historical_rows e
    left join public.resubmission_requests r on r.id::text=e.row_key
    where e.transaction_id=pg_current_xact_id() and e.job_id=p_job_id and e.relation_name='resubmission_requests'
      and (to_jsonb(r)||jsonb_build_object('workspace_id',v_hold.target_workspace_id)) is distinct from e.expected_row)
    then raise exception 'Restore grade history metadata mismatch'; end if;
  v_counts:=v_counts||jsonb_build_object('resubmission_requests',v_count);
  delete from private.review_restore_historical_rows where transaction_id=pg_current_xact_id() and job_id=p_job_id and relation_name='resubmission_requests';
  return v_counts;
end;
$$;
revoke all on function private.review_insert_restore_grade_history(uuid,uuid,text) from public,anon,authenticated,service_role;

create or replace function private.guard_classroom_teacher_record() returns trigger language plpgsql security invoker set search_path='' as $$
declare w uuid; u uuid; k text; evidence jsonb;
begin
 select workspace_id into w from public.publications where id=new.publication_id;
 if TG_TABLE_NAME='problem_deadlines' then u:=new.updated_by; if w is distinct from new.workspace_id then raise exception 'Workspace mismatch'; end if;
 else u:=new.author_id; end if;
 if TG_OP='INSERT' then
  if TG_TABLE_NAME='problem_deadlines' then k:=new.publication_id::text||'/'||new.problem_id::text; evidence:=to_jsonb(new);
  else k:=new.id::text; evidence:=to_jsonb(new)||jsonb_build_object('workspace_id',w); end if;
  if private.review_matches_historical_row(TG_TABLE_NAME,TG_OP,k,evidence) then
   if not exists(select 1 from public.user_roles where user_id=u and role='teacher')
     or not exists(select 1 from public.publications where id=new.publication_id and workspace_id=w
       and status='offline' and not join_enabled and approval_required)
     then raise exception 'Restore classroom record context mismatch'; end if;
   return new;
  end if;
 end if;
 if not private.can_grade_workspace(w,u) then raise exception 'Authorized teacher required'; end if;
 return new;
end $$;

create or replace function private.guard_problem_visibility() returns trigger language plpgsql security invoker set search_path='' as $$
begin
 if TG_OP='UPDATE' and (new.workspace_id,new.enrollment_id,new.problem_id) is distinct from (old.workspace_id,old.enrollment_id,old.problem_id) then raise exception 'Visibility identity immutable'; end if;
 if TG_OP='INSERT' and private.review_matches_historical_row('enrollment_problem_visibility',TG_OP,
   new.enrollment_id::text||'/'||new.problem_id::text,to_jsonb(new)) then
  if not exists(select 1 from public.user_roles where user_id=new.changed_by and role='teacher')
    or not exists(select 1 from public.enrollments e join public.publications p on p.id=e.publication_id
      where e.id=new.enrollment_id and e.workspace_id=new.workspace_id and e.status<>'active'
        and p.status='offline' and not p.join_enabled and p.approval_required)
    then raise exception 'Restore visibility context mismatch'; end if;
  return new;
 end if;
 if not private.can_edit_workspace(new.workspace_id,new.changed_by) then raise exception 'Authorized workspace editor required'; end if;
 new.updated_at:=now(); return new;
end $$;

-- Full relation insertion building block, still not a finalizer. Every
-- relation must have an exact count, and no temporary permits may survive.
create function private.review_insert_restore_classroom_history(p_job_id uuid,p_write_token uuid,p_plan_text text)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare v_hold private.review_archive_restore_holds%rowtype; v_rows jsonb; v_counts jsonb; v_count integer;
begin
  v_counts:=private.review_insert_restore_grade_history(p_job_id,p_write_token,p_plan_text);
  select * into strict v_hold from private.review_archive_restore_holds where id=p_job_id for update;
  v_rows:=p_plan_text::jsonb->'rows';
  if jsonb_typeof(v_rows->'problem_deadlines') is distinct from 'array' then raise exception 'Restore classroom history shape mismatch'; end if;
  if jsonb_array_length(v_rows->'problem_deadlines')>10000 or exists(
    select 1 from jsonb_array_elements(v_rows->'problem_deadlines') r where
      jsonb_typeof(r) is distinct from 'object'
      or not (r ?& array['workspace_id','publication_id','problem_id','due_at','updated_by','updated_at'])
      or (select count(*) from jsonb_object_keys(case when jsonb_typeof(r)='object' then r else '{}'::jsonb end))<>6
      or not coalesce((r->>'updated_by')::uuid=any(v_hold.account_ids),false)
      or r->>'workspace_id' is distinct from v_hold.target_workspace_id::text
      or not coalesce((r->>'publication_id')::uuid=any(v_hold.target_ids),false)
      or not coalesce((r->>'problem_id')::uuid=any(v_hold.target_ids),false)
      or not exists(select 1 from public.publications p where p.id=(r->>'publication_id')::uuid and p.workspace_id=v_hold.target_workspace_id and p.status='offline' and not p.join_enabled and p.approval_required)
      
    ) then raise exception 'Restore classroom history shape mismatch'; end if;
  if jsonb_typeof(v_rows->'enrollment_problem_visibility') is distinct from 'array' then raise exception 'Restore classroom history shape mismatch'; end if;
  if jsonb_array_length(v_rows->'enrollment_problem_visibility')>10000 or exists(
    select 1 from jsonb_array_elements(v_rows->'enrollment_problem_visibility') r where
      jsonb_typeof(r) is distinct from 'object'
      or not (r ?& array['workspace_id','enrollment_id','problem_id','visible','changed_by','updated_at'])
      or (select count(*) from jsonb_object_keys(case when jsonb_typeof(r)='object' then r else '{}'::jsonb end))<>6
      or not coalesce((r->>'changed_by')::uuid=any(v_hold.account_ids),false)
      or r->>'workspace_id' is distinct from v_hold.target_workspace_id::text
      or not coalesce((r->>'enrollment_id')::uuid=any(v_hold.target_ids),false)
      or not coalesce((r->>'problem_id')::uuid=any(v_hold.target_ids),false)
      
      
    ) then raise exception 'Restore classroom history shape mismatch'; end if;
  if jsonb_typeof(v_rows->'classroom_announcements') is distinct from 'array' then raise exception 'Restore classroom history shape mismatch'; end if;
  if jsonb_array_length(v_rows->'classroom_announcements')>10000 or exists(
    select 1 from jsonb_array_elements(v_rows->'classroom_announcements') r where
      jsonb_typeof(r) is distinct from 'object'
      or not (r ?& array['id','publication_id','author_id','title','body','created_at','withdrawn_at'])
      or (select count(*) from jsonb_object_keys(case when jsonb_typeof(r)='object' then r else '{}'::jsonb end))<>7
      or not coalesce((r->>'author_id')::uuid=any(v_hold.account_ids),false)
      
      or not coalesce((r->>'id')::uuid=any(v_hold.target_ids),false)
      or not coalesce((r->>'publication_id')::uuid=any(v_hold.target_ids),false)
      or not exists(select 1 from public.publications p where p.id=(r->>'publication_id')::uuid and p.workspace_id=v_hold.target_workspace_id and p.status='offline' and not p.join_enabled and p.approval_required)
      
    ) then raise exception 'Restore classroom history shape mismatch'; end if;
  if jsonb_typeof(v_rows->'workspace_versions') is distinct from 'array' then raise exception 'Restore classroom history shape mismatch'; end if;
  if jsonb_array_length(v_rows->'workspace_versions')>10000 or exists(
    select 1 from jsonb_array_elements(v_rows->'workspace_versions') r where
      jsonb_typeof(r) is distinct from 'object'
      or not (r ?& array['id','workspace_id','draft_revision','object_key','created_by','created_at','retain_until','label'])
      or (select count(*) from jsonb_object_keys(case when jsonb_typeof(r)='object' then r else '{}'::jsonb end))<>8
      or not coalesce((r->>'created_by')::uuid=any(v_hold.account_ids),false)
      or r->>'workspace_id' is distinct from v_hold.target_workspace_id::text
      or not coalesce((r->>'id')::uuid=any(v_hold.target_ids),false)
      
      or not coalesce((r->>'object_key')=any(v_hold.object_keys),false)
    ) then raise exception 'Restore classroom history shape mismatch'; end if;

  insert into private.review_restore_historical_rows(transaction_id,job_id,relation_name,operation,row_key,expected_row)
    select pg_current_xact_id(),p_job_id,'problem_deadlines','INSERT',r.publication_id::text||'/'||r.problem_id::text,to_jsonb(r)
    from jsonb_populate_recordset(null::public.problem_deadlines,v_rows->'problem_deadlines') r;
  insert into public.problem_deadlines(workspace_id,publication_id,problem_id,due_at,updated_by,updated_at)
    select r.workspace_id,r.publication_id,r.problem_id,r.due_at,r.updated_by,r.updated_at from jsonb_populate_recordset(null::public.problem_deadlines,v_rows->'problem_deadlines') r;
  get diagnostics v_count=row_count;
  if v_count<>jsonb_array_length(v_rows->'problem_deadlines') then raise exception 'Restore classroom history count mismatch'; end if;
  if exists(select 1 from private.review_restore_historical_rows e
    left join public.problem_deadlines r on r.publication_id::text||'/'||r.problem_id::text=e.row_key
    where e.transaction_id=pg_current_xact_id() and e.job_id=p_job_id and e.relation_name='problem_deadlines'
      and (to_jsonb(r)) is distinct from e.expected_row)
    then raise exception 'Restore classroom history metadata mismatch'; end if;
  v_counts:=v_counts||jsonb_build_object('problem_deadlines',v_count);
  delete from private.review_restore_historical_rows where transaction_id=pg_current_xact_id() and job_id=p_job_id and relation_name='problem_deadlines';

  insert into private.review_restore_historical_rows(transaction_id,job_id,relation_name,operation,row_key,expected_row)
    select pg_current_xact_id(),p_job_id,'enrollment_problem_visibility','INSERT',r.enrollment_id::text||'/'||r.problem_id::text,to_jsonb(r)
    from jsonb_populate_recordset(null::public.enrollment_problem_visibility,v_rows->'enrollment_problem_visibility') r;
  insert into public.enrollment_problem_visibility(workspace_id,enrollment_id,problem_id,visible,changed_by,updated_at)
    select r.workspace_id,r.enrollment_id,r.problem_id,r.visible,r.changed_by,r.updated_at from jsonb_populate_recordset(null::public.enrollment_problem_visibility,v_rows->'enrollment_problem_visibility') r;
  get diagnostics v_count=row_count;
  if v_count<>jsonb_array_length(v_rows->'enrollment_problem_visibility') then raise exception 'Restore classroom history count mismatch'; end if;
  if exists(select 1 from private.review_restore_historical_rows e
    left join public.enrollment_problem_visibility r on r.enrollment_id::text||'/'||r.problem_id::text=e.row_key
    where e.transaction_id=pg_current_xact_id() and e.job_id=p_job_id and e.relation_name='enrollment_problem_visibility'
      and (to_jsonb(r)) is distinct from e.expected_row)
    then raise exception 'Restore classroom history metadata mismatch'; end if;
  v_counts:=v_counts||jsonb_build_object('enrollment_problem_visibility',v_count);
  delete from private.review_restore_historical_rows where transaction_id=pg_current_xact_id() and job_id=p_job_id and relation_name='enrollment_problem_visibility';

  insert into private.review_restore_historical_rows(transaction_id,job_id,relation_name,operation,row_key,expected_row)
    select pg_current_xact_id(),p_job_id,'classroom_announcements','INSERT',r.id::text,to_jsonb(r)||jsonb_build_object('workspace_id',v_hold.target_workspace_id)
    from jsonb_populate_recordset(null::public.classroom_announcements,v_rows->'classroom_announcements') r;
  insert into public.classroom_announcements(id,publication_id,author_id,title,body,created_at,withdrawn_at)
    select r.id,r.publication_id,r.author_id,r.title,r.body,r.created_at,r.withdrawn_at from jsonb_populate_recordset(null::public.classroom_announcements,v_rows->'classroom_announcements') r;
  get diagnostics v_count=row_count;
  if v_count<>jsonb_array_length(v_rows->'classroom_announcements') then raise exception 'Restore classroom history count mismatch'; end if;
  if exists(select 1 from private.review_restore_historical_rows e
    left join public.classroom_announcements r on r.id::text=e.row_key
    where e.transaction_id=pg_current_xact_id() and e.job_id=p_job_id and e.relation_name='classroom_announcements'
      and (to_jsonb(r)||jsonb_build_object('workspace_id',v_hold.target_workspace_id)) is distinct from e.expected_row)
    then raise exception 'Restore classroom history metadata mismatch'; end if;
  v_counts:=v_counts||jsonb_build_object('classroom_announcements',v_count);
  delete from private.review_restore_historical_rows where transaction_id=pg_current_xact_id() and job_id=p_job_id and relation_name='classroom_announcements';

  insert into private.review_restore_historical_rows(transaction_id,job_id,relation_name,operation,row_key,expected_row)
    select pg_current_xact_id(),p_job_id,'workspace_versions','INSERT',r.id::text,to_jsonb(r)
    from jsonb_populate_recordset(null::public.workspace_versions,v_rows->'workspace_versions') r;
  insert into public.workspace_versions(id,workspace_id,draft_revision,object_key,created_by,created_at,retain_until,label)
    select r.id,r.workspace_id,r.draft_revision,r.object_key,r.created_by,r.created_at,r.retain_until,r.label from jsonb_populate_recordset(null::public.workspace_versions,v_rows->'workspace_versions') r;
  get diagnostics v_count=row_count;
  if v_count<>jsonb_array_length(v_rows->'workspace_versions') then raise exception 'Restore classroom history count mismatch'; end if;
  if exists(select 1 from private.review_restore_historical_rows e
    left join public.workspace_versions r on r.id::text=e.row_key
    where e.transaction_id=pg_current_xact_id() and e.job_id=p_job_id and e.relation_name='workspace_versions'
      and (to_jsonb(r)) is distinct from e.expected_row)
    then raise exception 'Restore classroom history metadata mismatch'; end if;
  v_counts:=v_counts||jsonb_build_object('workspace_versions',v_count);
  delete from private.review_restore_historical_rows where transaction_id=pg_current_xact_id() and job_id=p_job_id and relation_name='workspace_versions';
  if exists(select 1 from jsonb_each(v_rows) r where jsonb_typeof(r.value) is distinct from 'array'
    or (v_counts->>r.key)::integer is distinct from jsonb_array_length(r.value))
    or exists(select 1 from jsonb_object_keys(v_counts) k where not (v_rows ? k))
    or exists(select 1 from private.review_restore_historical_rows where transaction_id=pg_current_xact_id() and job_id=p_job_id)
    then raise exception 'Restore complete relation count mismatch'; end if;
  return v_counts;
end;
$$;
revoke all on function private.review_insert_restore_classroom_history(uuid,uuid,text) from public,anon,authenticated,service_role;

-- REVIEW ONLY: preflight for the future atomic finalizer, never a standalone
-- authorization receipt. Call inside the same transaction as relation
-- insertion, under the same namespace and billing lock order.
create function private.review_validate_restore_final_authority(
  p_actor_id uuid,p_session_id uuid,p_environment_id uuid,p_job_id uuid,
  p_write_token uuid,p_plan_text text,p_verified_objects jsonb
) returns void language plpgsql security invoker set search_path='' as $$
declare
  h private.review_archive_restore_holds%rowtype;
  seal jsonb;
  evidence jsonb;
  quota jsonb;
  held numeric;
  largest bigint;
  total numeric;
begin
  if p_actor_id is null or p_session_id is null or p_environment_id is null
    or p_job_id is null or p_write_token is null then
    raise exception 'Restore final authority denied';
  end if;
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'Restore final authority conflict';
  end if;
  perform pg_advisory_xact_lock(260601::bigint);
  select * into h from private.review_archive_restore_holds where id=p_job_id;
  if not found or (h.actor_id,h.environment_id,h.write_token)
    is distinct from (p_actor_id,p_environment_id,p_write_token) then
    raise exception 'Restore final authority denied';
  end if;

  -- Lock the referenced account and authority rows before checking the
  -- evidence again. Absent rows still fail the evidence comparison.
  perform 1 from auth.users where id=any(h.account_ids) order by id for share;
  perform 1 from auth.sessions where id=p_session_id and user_id=p_actor_id for share;
  perform 1 from public.profiles where id=any(h.account_ids) order by id for share;
  perform 1 from private.approved_teachers where user_id=any(h.account_ids) order by user_id for share;
  perform 1 from public.user_roles where user_id=any(h.account_ids) order by user_id,role for share;
  perform 1 from public.workspaces where id=h.source_workspace_id for share;
  perform 1 from public.billing_accounts where id=h.billing_account_id
    or id=(select billing_account_id from public.workspaces where id=h.source_workspace_id)
    order by id for update;
  select * into strict h from private.review_archive_restore_holds where id=p_job_id for update;

  -- REVIEW ONLY: the effective free-launch quota and storage guards read
  -- these two seeded rows. Billing-account locks alone do not serialize
  -- direct policy updates. Pin both rows (even if currently disabled)
  -- until the final transaction ends; FOR SHARE conflicts with UPDATE
  -- and DELETE, including changes to non-key columns. Missing policy
  -- configuration is not a safe fallback for historical restore.
  -- This is the free-launch fence, not a proof of all paid-plan/add-on
  -- or external-writer lock orders; those remain promotion gates.
  perform 1 from public.service_feature_flags where code='free_launch_mode' for share;
  if not found then raise exception 'Restore final authority conflict'; end if;
  perform 1 from public.service_launch_policies where code='free_open_launch' for share;
  if not found then raise exception 'Restore final authority conflict'; end if;

  if (h.actor_id,h.environment_id,h.write_token)
    is distinct from (p_actor_id,p_environment_id,p_write_token)
    or private.review_worker_staff_access(p_actor_id,p_session_id,h.source_workspace_id,'owner') is distinct from true
    or private.review_worker_staff_access(p_actor_id,p_session_id,h.source_workspace_id,'edit') is distinct from true
    then raise exception 'Restore final authority denied'; end if;

  if h.released_at is not null or h.cleanup_token is not null
    or h.commit_prepared_at is null or h.writes_frozen_at is null
    or h.expires_at<=clock_timestamp()
    or p_plan_text is null or octet_length(p_plan_text)>12000000
    or encode(sha256(convert_to(p_plan_text,'UTF8')),'hex') is distinct from h.relation_sha256
    or p_verified_objects is distinct from h.object_evidence
    or exists(select 1 from private.review_archive_restore_put_attempts where job_id=h.id and settled_at is null)
    or exists(select 1 from unnest(h.object_keys) k where not exists(
      select 1 from private.review_archive_restore_put_attempts a where a.job_id=h.id
        and a.object_key=k and a.outcome='created' and a.settled_at is not null))
    then raise exception 'Restore final authority conflict'; end if;

  perform 1 from private.review_backup_archive_seals where backup_id=h.backup_id for share;
  perform 1 from public.workspace_backups where id=h.backup_id for share;
  perform 1 from public.storage_objects where object_key=(
    select object_key from public.workspace_backups where id=h.backup_id) for share;
  seal:=api.review_read_backup_archive_seal(p_actor_id,p_session_id,h.source_workspace_id,h.backup_id,p_environment_id);
  if seal->'evidence'->>'archiveSha256' is distinct from h.archive_sha256
    or (seal->>'retainUntil')::timestamptz is null
    or (seal->>'retainUntil')::timestamptz<=clock_timestamp()
    then raise exception 'Restore final authority denied'; end if;

  evidence:=api.review_restore_target_evidence(p_actor_id,p_session_id,h.source_workspace_id,
    h.target_workspace_id,h.billing_account_id,h.account_ids,h.target_ids,h.object_keys);
  if evidence->>'format' is distinct from 'classtime.review.restore-target-evidence.v1'
    or evidence->'accounts' is distinct from h.account_evidence
    or exists(select 1 from jsonb_array_elements(evidence->'accounts') r where r->>'active' is distinct from 'true')
    or exists(select 1 from jsonb_array_elements(evidence->'targetIds') r where r->>'available' is distinct from 'true')
    or exists(select 1 from jsonb_array_elements(evidence->'targetKeys') r where r->>'registryAvailable' is distinct from 'true')
    then raise exception 'Restore final authority conflict'; end if;
  select coalesce(sum(reserved_bytes),0) into held from private.review_archive_restore_holds
    where billing_account_id=h.billing_account_id and released_at is null;
  select sum(size_bytes),max(size_bytes) into total,largest from jsonb_to_recordset(h.object_evidence) o(size_bytes bigint);
  quota:=evidence->'quota';
  if total is distinct from h.reserved_bytes::numeric
    or largest is null or held<h.reserved_bytes
    or (quota->>'accountLimitBytes') is null or (quota->>'accountUsedBytes') is null
    or (quota->>'workspaceLimitBytes') is null or (quota->>'workspaceUsedBytes') is null
    or (quota->>'fileLimitBytes') is null
    or (quota->>'accountUsedBytes')::numeric+held>(quota->>'accountLimitBytes')::numeric
    or (quota->>'workspaceUsedBytes')::numeric+h.reserved_bytes>(quota->>'workspaceLimitBytes')::numeric
    or largest>(quota->>'fileLimitBytes')::numeric
    then raise exception 'Restore final authority quota'; end if;
  -- Recheck wall-clock expiry after waiting for all locks.
  if h.expires_at<=clock_timestamp() or (seal->>'retainUntil')::timestamptz<=clock_timestamp()
    then raise exception 'Restore final authority conflict'; end if;
end;
$$;
revoke all on function private.review_validate_restore_final_authority(uuid,uuid,uuid,uuid,uuid,text,jsonb)
  from public,anon,authenticated,service_role;

-- REVIEW ONLY: durable database receipt for the historical restore candidate.
-- Historical metadata is evidence, not live authority. No public or service
-- role entry point; only the disposable privileged SQL fixture may invoke it.
create table private.review_archive_restore_receipts (
  job_id uuid primary key references private.review_archive_restore_holds(id) on delete restrict,
  target_workspace_id uuid not null unique,
  environment_id uuid not null,
  actor_id uuid not null,
  backup_id uuid not null,
  source_workspace_id uuid not null,
  billing_account_id uuid not null,
  archive_sha256 text not null check(archive_sha256 ~ '^[a-f0-9]{64}$'),
  relation_sha256 text not null check(relation_sha256 ~ '^[a-f0-9]{64}$'),
  relation_counts jsonb not null check(jsonb_typeof(relation_counts)='object'),
  history jsonb not null check(jsonb_typeof(history)='object'),
  completed_at timestamptz not null,
  check(source_workspace_id<>target_workspace_id)
);
alter table private.review_archive_restore_receipts enable row level security;
revoke all on private.review_archive_restore_receipts from public,anon,authenticated,service_role;

create function private.review_finalize_archive_restore(
  p_actor_id uuid,p_session_id uuid,p_environment_id uuid,p_job_id uuid,
  p_write_token uuid,p_plan_text text,p_verified_objects jsonb
) returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  h private.review_archive_restore_holds%rowtype;
  receipt private.review_archive_restore_receipts%rowtype;
  plan jsonb;
  counts jsonb;
  history jsonb;
  publication_times jsonb;
  submission_ids jsonb;
  grade_ids jsonb;
  seal jsonb;
begin
  if p_actor_id is null or p_session_id is null or p_environment_id is null
    or p_job_id is null or p_write_token is null then
    raise exception 'Restore final authority denied';
  end if;
  -- Serialize with reservation, registry transfer and cleanup. The helper
  -- takes the remaining locks in the established order before any writes.
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'Restore final authority conflict';
  end if;
  perform pg_advisory_xact_lock(260601::bigint);
  select * into h from private.review_archive_restore_holds where id=p_job_id;
  if not found or (h.actor_id,h.environment_id,h.write_token)
    is distinct from (p_actor_id,p_environment_id,p_write_token)
    then raise exception 'Restore final authority denied'; end if;
  if p_plan_text is null or octet_length(p_plan_text)>12000000
    or encode(sha256(convert_to(p_plan_text,'UTF8')),'hex') is distinct from h.relation_sha256
    or p_verified_objects is distinct from h.object_evidence
    then raise exception 'Restore final authority conflict'; end if;

  select * into receipt from private.review_archive_restore_receipts where job_id=p_job_id;
  if found then
    -- Receipt replay is not a new restore. It cannot re-create missing rows
    -- or rely on stale authorization, and does not require the old archive
    -- to remain retained. Both current course scopes must still be valid.
    if (receipt.target_workspace_id,receipt.environment_id,receipt.actor_id,receipt.backup_id,
        receipt.source_workspace_id,receipt.billing_account_id,receipt.archive_sha256,receipt.relation_sha256)
      is distinct from (h.target_workspace_id,h.environment_id,h.actor_id,h.backup_id,
        h.source_workspace_id,h.billing_account_id,h.archive_sha256,h.relation_sha256)
      or h.released_at is null or h.cleanup_token is not null
      then raise exception 'Restore final authority conflict'; end if;
    if private.review_worker_staff_access(p_actor_id,p_session_id,h.source_workspace_id,'owner') is distinct from true
      or private.review_worker_staff_access(p_actor_id,p_session_id,h.source_workspace_id,'edit') is distinct from true
      or not exists(select 1 from auth.sessions where id=p_session_id and user_id=p_actor_id
        and (not_after is null or not_after>clock_timestamp()))
      or private.review_worker_staff_access(p_actor_id,p_session_id,h.target_workspace_id,'owner') is distinct from true
      or private.review_worker_staff_access(p_actor_id,p_session_id,h.target_workspace_id,'edit') is distinct from true
      or not exists(select 1 from public.workspaces w where w.id=h.target_workspace_id
        and w.billing_account_id=h.billing_account_id and w.created_by=p_actor_id
        and w.deleted_at is null and w.organization_id is null)
      then raise exception 'Restore final authority denied'; end if;
    return jsonb_build_object('status','complete','jobId',receipt.job_id,'workspaceId',receipt.target_workspace_id,
      'completedAt',receipt.completed_at,'relationCounts',receipt.relation_counts,'canRestore',false);
  end if;

  perform private.review_validate_restore_final_authority(p_actor_id,p_session_id,p_environment_id,p_job_id,
    p_write_token,p_plan_text,p_verified_objects);
  plan:=p_plan_text::jsonb;
  if jsonb_typeof(plan->'history') is distinct from 'object'
    or jsonb_typeof(plan->'history'->'publications') is distinct from 'array'
    or jsonb_typeof(plan->'history'->'enrollments') is distinct from 'array'
    then raise exception 'Restore receipt history mismatch'; end if;
  counts:=private.review_insert_restore_classroom_history(p_job_id,p_write_token,p_plan_text);
  select * into strict h from private.review_archive_restore_holds where id=p_job_id for update;
  if h.released_at is null or h.cleanup_token is not null
    or exists(select 1 from private.review_restore_historical_rows where job_id=h.id)
    or exists(select 1 from public.publications where workspace_id=h.target_workspace_id
      and (status<>'offline' or join_enabled or not approval_required))
    or exists(select 1 from public.enrollments where workspace_id=h.target_workspace_id
      and (status='active' or approved_at is not null))
    or exists(select 1 from public.join_codes c join public.publications p on p.id=c.publication_id
      where p.workspace_id=h.target_workspace_id)
    then raise exception 'Restore receipt state mismatch'; end if;

  -- Record original publication timestamps separately from the live guard's
  -- generated updated_at. Original activation state is never re-applied.
  select coalesce(jsonb_agg(jsonb_build_object('id',r.id,'sourceUpdatedAt',r.updated_at,
    'restoredUpdatedAt',p.updated_at) order by r.id),'[]'::jsonb)
    into publication_times
    from jsonb_populate_recordset(null::public.publications,plan->'rows'->'publications') r
    join public.publications p on p.id=r.id and p.workspace_id=h.target_workspace_id;
  select coalesce(jsonb_agg(jsonb_build_object('id',s.id,'sourceOrder',o.value,
    'restoredOrder',s.submission_order::text) order by r.ord),'[]'::jsonb)
    into submission_ids
    from jsonb_array_elements(plan->'rows'->'submissions') with ordinality r(value,ord)
    join jsonb_array_elements_text(plan->'history'->'submissionSourceOrder') with ordinality o(value,ord) on o.ord=r.ord
    join public.submissions s on s.id=(r.value->>'id')::uuid and s.workspace_id=h.target_workspace_id;
  -- The grade helper inserts in ascending new identity order. The target
  -- workspace is new, so no pre-existing grade can enter this mapping.
  select coalesce(jsonb_agg(jsonb_build_object('sourceId',o.value,'restoredId',g.id::text)
    order by o.ord),'[]'::jsonb) into grade_ids
    from jsonb_array_elements_text(plan->'history'->'gradeSourceId') with ordinality o(value,ord)
    join (select g.id,row_number() over(order by g.id) as ord from public.grades g
      join public.submissions s on s.id=g.submission_id where s.workspace_id=h.target_workspace_id) g on g.ord=o.ord;
  if jsonb_array_length(publication_times) is distinct from (counts->>'publications')::integer
    or jsonb_array_length(submission_ids) is distinct from (counts->>'submissions')::integer
    or jsonb_array_length(grade_ids) is distinct from (counts->>'grades')::integer
    or jsonb_array_length(plan->'history'->'publications') is distinct from (counts->>'publications')::integer
    or jsonb_array_length(plan->'history'->'enrollments') is distinct from (counts->>'enrollments')::integer
    then raise exception 'Restore receipt history mismatch'; end if;
  history:=jsonb_build_object('publications',plan->'history'->'publications',
    'enrollments',plan->'history'->'enrollments','publicationTimes',publication_times,
    'submissionOrderMap',submission_ids,'gradeIdMap',grade_ids);

  -- Time may have elapsed during insertion. Never issue a receipt after
  -- hold, session or source archive expiry, even within a long transaction.
  seal:=api.review_read_backup_archive_seal(p_actor_id,p_session_id,h.source_workspace_id,h.backup_id,p_environment_id);
  if h.expires_at<=clock_timestamp()
    or seal->'evidence'->>'archiveSha256' is distinct from h.archive_sha256
    or (seal->>'retainUntil')::timestamptz is null
    or (seal->>'retainUntil')::timestamptz<=clock_timestamp()
    or not exists(select 1 from auth.sessions where id=p_session_id and user_id=p_actor_id
      and (not_after is null or not_after>clock_timestamp()))
    or private.review_worker_staff_access(p_actor_id,p_session_id,h.source_workspace_id,'owner') is distinct from true
    or private.review_worker_staff_access(p_actor_id,p_session_id,h.source_workspace_id,'edit') is distinct from true
    then raise exception 'Restore final authority denied'; end if;
  insert into private.review_archive_restore_receipts(job_id,target_workspace_id,environment_id,actor_id,
    backup_id,source_workspace_id,billing_account_id,archive_sha256,relation_sha256,relation_counts,history,completed_at)
    values(h.id,h.target_workspace_id,h.environment_id,h.actor_id,h.backup_id,h.source_workspace_id,
      h.billing_account_id,h.archive_sha256,h.relation_sha256,counts,history,clock_timestamp())
    returning * into receipt;
  return jsonb_build_object('status','complete','jobId',receipt.job_id,'workspaceId',receipt.target_workspace_id,
    'completedAt',receipt.completed_at,'relationCounts',receipt.relation_counts,'canRestore',false);
end;
$$;
revoke all on function private.review_finalize_archive_restore(uuid,uuid,uuid,uuid,uuid,text,jsonb)
  from public,anon,authenticated,service_role;

-- REVIEW ONLY: read a durable completion receipt without reading the archive,
-- rebuilding a plan, requiring a write token, or granting new write authority.
-- Trusted Worker supplies the verified actor and session; no public client ACL.
create function api.review_read_archive_restore_receipt(
  p_actor_id uuid,p_session_id uuid,p_environment_id uuid,p_job_id uuid,
  p_backup_id uuid,p_source_workspace_id uuid,p_billing_account_id uuid
) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  h private.review_archive_restore_holds%rowtype;
  r private.review_archive_restore_receipts%rowtype;
begin
  if p_actor_id is null or p_session_id is null or p_environment_id is null
    or p_job_id is null or p_backup_id is null or p_source_workspace_id is null
    or p_billing_account_id is null
    or private.review_worker_staff_access(p_actor_id,p_session_id,p_source_workspace_id,'owner') is distinct from true
    or private.review_worker_staff_access(p_actor_id,p_session_id,p_source_workspace_id,'edit') is distinct from true
    or not exists(select 1 from auth.sessions where id=p_session_id and user_id=p_actor_id
      and (not_after is null or not_after>statement_timestamp()))
    or not exists(select 1 from public.billing_accounts b join public.billing_entitlements e on e.billing_account_id=b.id
      where b.id=p_billing_account_id and b.scope='individual' and b.owner_user_id=p_actor_id and e.can_write)
    then return jsonb_build_object('status','denied'); end if;
  select * into h from private.review_archive_restore_holds where id=p_job_id;
  if not found then return jsonb_build_object('status','missing'); end if;
  if (h.actor_id,h.environment_id,h.backup_id,h.source_workspace_id,h.billing_account_id)
    is distinct from (p_actor_id,p_environment_id,p_backup_id,p_source_workspace_id,p_billing_account_id)
    then return jsonb_build_object('status','denied'); end if;
  select * into r from private.review_archive_restore_receipts where job_id=p_job_id;
  if not found then
    -- A pending/failed/cleaned hold is never a completed restore. Do not
    -- expose its write token or internal maintenance state.
    return jsonb_build_object('status','missing');
  end if;
  if (r.target_workspace_id,r.environment_id,r.actor_id,r.backup_id,r.source_workspace_id,
      r.billing_account_id,r.archive_sha256,r.relation_sha256)
    is distinct from (h.target_workspace_id,h.environment_id,h.actor_id,h.backup_id,h.source_workspace_id,
      h.billing_account_id,h.archive_sha256,h.relation_sha256)
    or h.released_at is null or h.cleanup_token is not null
    then return jsonb_build_object('status','conflict'); end if;
  if private.review_worker_staff_access(p_actor_id,p_session_id,h.target_workspace_id,'owner') is distinct from true
    or private.review_worker_staff_access(p_actor_id,p_session_id,h.target_workspace_id,'edit') is distinct from true
    or not exists(select 1 from public.workspaces w where w.id=h.target_workspace_id
      and w.billing_account_id=p_billing_account_id and w.created_by=p_actor_id
      and w.deleted_at is null and w.organization_id is null)
    then return jsonb_build_object('status','denied'); end if;
  -- Historical identities, hashes, raw object keys and hold evidence remain
  -- private. Counts describe the original commit, not current course contents.
  return jsonb_build_object('status','complete','jobId',r.job_id,'workspaceId',r.target_workspace_id,
    'completedAt',r.completed_at,'relationCounts',r.relation_counts,'canRestore',false);
end;
$$;
revoke all on function api.review_read_archive_restore_receipt(uuid,uuid,uuid,uuid,uuid,uuid,uuid)
  from public,anon,authenticated,service_role;
grant execute on function api.review_read_archive_restore_receipt(uuid,uuid,uuid,uuid,uuid,uuid,uuid) to service_role;

-- REVIEW ONLY. Narrow trusted Worker bridge; not a public restore route.
-- This call assumes fresh physical verification by the trusted caller.
-- A JSON object list is not itself proof of R2 bytes or a verified JWT.
create function api.review_execute_archive_restore(
  p_actor_id uuid,p_session_id uuid,p_environment_id uuid,p_job_id uuid,
  p_backup_id uuid,p_source_workspace_id uuid,p_billing_account_id uuid,
  p_target_workspace_id uuid,p_archive_sha256 text,p_relation_sha256 text,
  p_write_token uuid,p_plan_text text,p_verified_objects jsonb
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  h private.review_archive_restore_holds%rowtype;
begin
  if p_actor_id is null or p_session_id is null or p_environment_id is null
    or p_job_id is null or p_backup_id is null or p_source_workspace_id is null
    or p_billing_account_id is null or p_target_workspace_id is null
    or p_write_token is null or p_archive_sha256 is null or p_relation_sha256 is null
    or p_plan_text is null or p_verified_objects is null
    then return jsonb_build_object('status','invalid'); end if;
  if octet_length(p_plan_text)>12000000
    or p_archive_sha256 !~ '^[a-f0-9]{64}$' or p_relation_sha256 !~ '^[a-f0-9]{64}$'
    or jsonb_typeof(p_verified_objects) is distinct from 'array'
    then return jsonb_build_object('status','invalid'); end if;
  if current_setting('transaction_isolation') <> 'read committed' then
    return jsonb_build_object('status','conflict');
  end if;
  perform pg_advisory_xact_lock(260601::bigint);
  if private.review_worker_staff_access(p_actor_id,p_session_id,p_source_workspace_id,'owner') is distinct from true
    or private.review_worker_staff_access(p_actor_id,p_session_id,p_source_workspace_id,'edit') is distinct from true
    or not exists(select 1 from auth.sessions where id=p_session_id and user_id=p_actor_id
      and (not_after is null or not_after>clock_timestamp()))
    or not exists(select 1 from public.billing_accounts b join public.billing_entitlements e on e.billing_account_id=b.id
      where b.id=p_billing_account_id and b.scope='individual' and b.owner_user_id=p_actor_id and e.can_write)
    then return jsonb_build_object('status','denied'); end if;
  select * into h from private.review_archive_restore_holds where id=p_job_id;
  if not found or (h.actor_id,h.environment_id,h.backup_id,h.source_workspace_id,h.billing_account_id)
    is distinct from (p_actor_id,p_environment_id,p_backup_id,p_source_workspace_id,p_billing_account_id)
    then return jsonb_build_object('status','denied'); end if;
  if (h.target_workspace_id,h.archive_sha256,h.relation_sha256,h.write_token)
    is distinct from (p_target_workspace_id,p_archive_sha256,p_relation_sha256,p_write_token)
    or encode(sha256(convert_to(p_plan_text,'UTF8')),'hex') is distinct from h.relation_sha256
    or p_verified_objects is distinct from h.object_evidence
    then return jsonb_build_object('status','conflict'); end if;
  -- Only known authority failures become protocol statuses. The exception
  -- block rolls back every write of the nested finalizer before returning.
  -- Unexpected errors must propagate; never report a guessed outcome.
  begin
    return private.review_finalize_archive_restore(p_actor_id,p_session_id,p_environment_id,p_job_id,
      p_write_token,p_plan_text,p_verified_objects);
  exception when raise_exception then
    case sqlerrm
      when 'Restore final authority denied' then return jsonb_build_object('status','denied');
      when 'Restore final authority conflict' then return jsonb_build_object('status','conflict');
      when 'Restore final authority quota' then return jsonb_build_object('status','quota');
      else raise;
    end case;
  end;
end;
$$;
revoke all on function api.review_execute_archive_restore(uuid,uuid,uuid,uuid,uuid,uuid,uuid,uuid,text,text,uuid,text,jsonb)
  from public,anon,authenticated,service_role;
grant execute on function api.review_execute_archive_restore(uuid,uuid,uuid,uuid,uuid,uuid,uuid,uuid,text,text,uuid,text,jsonb) to service_role;

-- REVIEW ONLY: recover immutable allocation evidence for a fully prepared,
-- live job. No new claim, PUT permit, expiry extension, release or write.
-- This snapshot is not a finalization lease: final authority rechecks all
-- rows, quota and exact plan under the existing transaction locks.
create function api.review_read_prepared_archive_restore(
  p_actor_id uuid,p_session_id uuid,p_environment_id uuid,p_job_id uuid,
  p_backup_id uuid,p_source_workspace_id uuid,p_billing_account_id uuid
) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  h private.review_archive_restore_holds%rowtype;
  seal jsonb;
begin
  if p_actor_id is null or p_session_id is null or p_environment_id is null
    or p_job_id is null or p_backup_id is null or p_source_workspace_id is null
    or p_billing_account_id is null
    or private.review_worker_staff_access(p_actor_id,p_session_id,p_source_workspace_id,'owner') is distinct from true
    or private.review_worker_staff_access(p_actor_id,p_session_id,p_source_workspace_id,'edit') is distinct from true
    or not exists(select 1 from auth.sessions where id=p_session_id and user_id=p_actor_id
      and (not_after is null or not_after>statement_timestamp()))
    or not exists(select 1 from public.billing_accounts b join public.billing_entitlements e on e.billing_account_id=b.id
      where b.id=p_billing_account_id and b.scope='individual' and b.owner_user_id=p_actor_id and e.can_write)
    then return jsonb_build_object('status','denied'); end if;
  select * into h from private.review_archive_restore_holds where id=p_job_id;
  if not found or (h.actor_id,h.environment_id,h.backup_id,h.source_workspace_id,h.billing_account_id)
    is distinct from (p_actor_id,p_environment_id,p_backup_id,p_source_workspace_id,p_billing_account_id)
    then return jsonb_build_object('status','denied'); end if;
  if h.released_at is not null or h.cleanup_token is not null
    or h.write_token is null or h.writes_frozen_at is null or h.commit_prepared_at is null
    or h.expires_at<=statement_timestamp()
    or exists(select 1 from private.review_archive_restore_receipts where job_id=h.id)
    or exists(select 1 from private.review_archive_restore_put_attempts where job_id=h.id and settled_at is null)
    or exists(select 1 from unnest(h.object_keys) k where not exists(
      select 1 from private.review_archive_restore_put_attempts a where a.job_id=h.id
        and a.object_key=k and a.outcome='created' and a.settled_at is not null))
    then return jsonb_build_object('status','conflict'); end if;
  seal:=api.review_read_backup_archive_seal(p_actor_id,p_session_id,h.source_workspace_id,h.backup_id,p_environment_id);
  if seal->'evidence'->>'archiveSha256' is distinct from h.archive_sha256
    or (seal->>'retainUntil')::timestamptz is null
    or (seal->>'retainUntil')::timestamptz<=statement_timestamp()
    then return jsonb_build_object('status','denied'); end if;
  return jsonb_build_object('status','held','targetWorkspaceId',h.target_workspace_id,
    'reservedBytes',h.reserved_bytes::text,'targetIds',h.target_ids,'accountIds',h.account_ids,
    'archiveSha256',h.archive_sha256,'relationSha256',h.relation_sha256,
    'objects',h.object_evidence,'writeToken',h.write_token);
end;
$$;
revoke all on function api.review_read_prepared_archive_restore(uuid,uuid,uuid,uuid,uuid,uuid,uuid)
  from public,anon,authenticated,service_role;
grant execute on function api.review_read_prepared_archive_restore(uuid,uuid,uuid,uuid,uuid,uuid,uuid) to service_role;

-- Isolated operator diagnostics only. No API grant, object keys, actor IDs or
-- credentials. A claim proves neither deletion nor failure. Never infer a
-- completed restore from hold release or elapsed time.
create view private.review_restore_operations with (security_invoker=true) as
select h.environment_id,h.id as job_id,h.expires_at,h.released_at,
  (select count(*) from private.review_archive_restore_put_attempts a
    where a.job_id=h.id and a.settled_at is null) as pending_puts,
  case
    when r.job_id is not null then 'restored'
    when h.cleanup_completed_at is not null then 'cleaned'
    when h.cleanup_claimed_at is not null then 'inspect_cleanup'
    when h.released_at is not null then 'inspect_release'
    when exists(select 1 from private.review_archive_restore_put_attempts a
      where a.job_id=h.id and a.settled_at is null) then 'inspect_put'
    when h.expires_at<=statement_timestamp() then 'expired_held'
    when h.commit_prepared_at is not null then 'prepared'
    when h.writes_frozen_at is not null then 'frozen'
    when h.write_claimed_at is not null then 'staging'
    else 'reserved'
  end as phase
from private.review_archive_restore_holds h
left join private.review_archive_restore_receipts r on r.job_id=h.id;
revoke all on private.review_restore_operations from public,anon,authenticated,service_role;
