-- Disposable review only. Empty scope denies even an otherwise verified admin.
create table private.review_restore_operator_scope (
  operator_id uuid primary key references public.profiles(id),
  environment_id uuid not null
);
alter table private.review_restore_operator_scope enable row level security;
revoke all on private.review_restore_operator_scope from public,anon,authenticated,service_role;

-- This SQL is applied after the holds table and before any fixture writes.
-- Do not manufacture historical creation dates on a populated database.
alter table private.review_archive_restore_holds add column created_at timestamptz;
alter table private.review_archive_restore_holds alter column created_at set default clock_timestamp();

create function api.review_admin_restore_operations(
  p_actor_id uuid,p_session_id uuid,p_job_id uuid,p_cursor uuid,p_phase text
) returns jsonb language plpgsql security definer set search_path='' as $operations$
declare scope_id uuid; result jsonb;
begin
  -- Reuse the same serialized live identity / email revision check as the roster.
  if (private.review_teacher_bridge(p_actor_id,p_session_id,'admin_proof',null,null,null)->>'status')
      is distinct from 'ok' then return jsonb_build_object('status','denied'); end if;
  -- Pin the approved environment for the entire read transaction. A scope
  -- change already in progress must not disclose the old environment.
  begin
    select environment_id into scope_id from private.review_restore_operator_scope
      where operator_id=p_actor_id for share nowait;
  exception when lock_not_available then
    return jsonb_build_object('status','denied');
  end;
  if scope_id is null then return jsonb_build_object('status','denied'); end if;
  with page as materialized (
    select o.job_id,o.phase,o.pending_puts,h.source_workspace_id,h.target_workspace_id,
      h.created_at,h.expires_at,h.reserved_bytes,h.released_at,cardinality(h.object_keys) as total,
      greatest(h.created_at,h.write_claimed_at,h.writes_frozen_at,h.commit_prepared_at,
        h.cleanup_claimed_at,h.cleanup_completed_at,h.released_at) as changed
    from private.review_restore_operations o
    join private.review_archive_restore_holds h on h.id=o.job_id
    where o.environment_id=scope_id and (p_job_id is null or o.job_id=p_job_id)
      and (p_cursor is null or o.job_id>p_cursor) and (p_phase is null or o.phase=p_phase)
    order by o.job_id limit 21
  ), rows as (
    select p.job_id,jsonb_build_object(
      'jobId',p.job_id,'sourceId',p.source_workspace_id,'targetId',p.target_workspace_id,
      'phase',p.phase,'createdAt',p.created_at,'expiresAt',p.expires_at,
      'expired',p.expires_at<=statement_timestamp(),'reservedBytes',p.reserved_bytes::text,
      'heldBytes',case when p.released_at is null then p.reserved_bytes::text else '0' end,
      'objectCount',p.total,'createdCount',a.created,'pendingPuts',p.pending_puts,
      'conditionFailures',a.conflicts,'lastEventAt',greatest(p.changed,a.last_event)
    ) as item
    from (select * from page order by job_id limit 20) p
    cross join lateral (
      select count(distinct object_key) filter(where outcome='created') as created,
        count(*) filter(where outcome='condition_failed') as conflicts,
        max(coalesce(settled_at,started_at)) as last_event
      from private.review_archive_restore_put_attempts where job_id=p.job_id
    ) a
  )
  select jsonb_build_object('status','ok','items',coalesce(jsonb_agg(item order by job_id),'[]'::jsonb),
    'nextCursor',case when (select count(*) from page)>20 then
      (select job_id from rows order by job_id desc limit 1) end) into result from rows;
  if private.review_admin_verified(p_actor_id,p_session_id) is distinct from true then
    return jsonb_build_object('status','denied');
  end if;
  return result;
end $operations$;
revoke all on function api.review_admin_restore_operations(uuid,uuid,uuid,uuid,text) from public,anon,authenticated,service_role;
grant execute on function api.review_admin_restore_operations(uuid,uuid,uuid,uuid,text) to service_role;

-- Owner-only rehearsal of an acknowledgement, never a delete/release permit.
-- No client-supplied target/action on consumption. The receipt is the audit log.
create table private.review_inspection_requests(
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null references private.review_archive_restore_holds(id),
  requester uuid not null, requester_session uuid not null,
  reason text not null check(reason in ('uncertain_put','uncertain_cleanup','expired_hold')),
  requested_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null default clock_timestamp()+interval '5 minutes',
  check(expires_at>requested_at and expires_at<=requested_at+interval '6 minutes')
);
create table private.review_inspection_receipts(
  request_id uuid primary key references private.review_inspection_requests(id),
  approver uuid not null,
  acknowledged_at timestamptz not null default clock_timestamp(),
  result text not null default 'inspection_only' check(result='inspection_only')
);
alter table private.review_inspection_requests enable row level security;
alter table private.review_inspection_receipts enable row level security;
revoke all on private.review_inspection_requests,private.review_inspection_receipts
  from public,anon,authenticated,service_role;

create function private.review_acknowledge_inspection(p_id uuid,p_actor uuid,p_session uuid)
returns boolean language plpgsql security invoker set search_path='' as $ack$
declare req private.review_inspection_requests%rowtype; h private.review_archive_restore_holds%rowtype;
begin
  select * into req from private.review_inspection_requests where id=p_id for update;
  if not found or req.requester=p_actor then return false; end if;
  select * into h from private.review_archive_restore_holds where id=req.job_id for update;
  if not found or h.released_at is not null or h.actor_id<>req.requester
    or not exists(select 1 from private.review_restore_operations where job_id=h.id
      and phase=case req.reason when 'uncertain_put' then 'inspect_put'
        when 'uncertain_cleanup' then 'inspect_cleanup' else 'expired_held' end)
    or private.review_worker_staff_access(req.requester,req.requester_session,h.source_workspace_id,'owner') is distinct from true
    or private.review_admin_verified(p_actor,p_session) is distinct from true
    or req.requested_at>clock_timestamp() or req.expires_at<=clock_timestamp()
    then return false; end if;
  -- Acknowledgement is inspection-only, but still cannot outlive a scope
  -- revocation. Do not wait with the request and hold rows already locked.
  begin
    perform 1 from private.review_restore_operator_scope
      where operator_id=p_actor and environment_id=h.environment_id for share nowait;
    if not found then return false; end if;
  exception when lock_not_available then
    return false;
  end;
  insert into private.review_inspection_receipts(request_id,approver) values(p_id,p_actor)
    on conflict(request_id) do nothing;
  return found;
end $ack$;
revoke all on function private.review_acknowledge_inspection(uuid,uuid,uuid)
  from public,anon,authenticated,service_role;

create function private.review_reject_inspection_edit() returns trigger
language plpgsql set search_path='' as $immutable$
begin
  raise exception 'Inspection history is append only' using errcode='23514';
end $immutable$;
revoke all on function private.review_reject_inspection_edit() from public,anon,authenticated,service_role;
create trigger immutable_request before update or delete or truncate on private.review_inspection_requests
  for each statement execute function private.review_reject_inspection_edit();
create trigger immutable_receipt before update or delete or truncate on private.review_inspection_receipts
  for each statement execute function private.review_reject_inspection_edit();


-- Database-owner-only, whole-database diagnostic. Ordinary registry rows
-- have no environment_id: never expose these totals through scoped admin API.
-- Registry states are disjoint; backup cleanup and expired holds are subsets.
-- These are ledger bytes, not observed R2 bytes or a deletion authorization.
create view private.review_storage_capacity_accounting with (security_invoker=true) as
with registry as (
  select coalesce(sum(size_bytes) filter(where status='ready'),0) as ready_bytes,
    coalesce(sum(reserved_bytes) filter(where status='reserved'),0) as reserved_bytes,
    coalesce(sum(coalesce(size_bytes,reserved_bytes)) filter(where status='delete_pending'),0) as delete_pending_bytes
  from public.storage_objects
), holds as (
  select coalesce(sum(reserved_bytes),0) as restore_held_bytes,
    coalesce(sum(reserved_bytes) filter(where expires_at<=statement_timestamp()),0) as expired_restore_held_bytes
  from private.review_archive_restore_holds where released_at is null
), backup_cleanup as (
  select coalesce(sum(coalesce(o.size_bytes,o.reserved_bytes)),0) as backup_cleanup_pending_bytes
  from private.review_backup_archive_jobs j
  join public.storage_objects o on o.object_key=j.object_key
  where j.state='cleanup_pending' and o.status='delete_pending'
)
select r.ready_bytes,r.reserved_bytes,r.delete_pending_bytes,h.restore_held_bytes,
  h.expired_restore_held_bytes,b.backup_cleanup_pending_bytes,
  r.ready_bytes+r.reserved_bytes+r.delete_pending_bytes as registry_charged_bytes,
  r.ready_bytes+r.reserved_bytes+r.delete_pending_bytes+h.restore_held_bytes as accounted_bytes
from registry r cross join holds h cross join backup_cleanup b;
revoke all on private.review_storage_capacity_accounting from public,anon,authenticated,service_role;
