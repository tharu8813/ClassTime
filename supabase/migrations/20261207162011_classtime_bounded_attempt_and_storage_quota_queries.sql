
create or replace function private.guard_counted_attempt() returns trigger language plpgsql security invoker set search_path='' as $$
declare lim integer; action text; exhausted boolean;
begin
 perform 1 from public.student_progress where enrollment_id=new.enrollment_id and problem_id=new.problem_id for update;
 select attempt_limit,exhaustion_action into lim,action from public.publication_snapshot_problems where snapshot_id=new.snapshot_id and problem_id=new.problem_id;
 if not found then raise exception 'Published attempt policy required'; end if;
 if new.practice and (action<>'practice' or lim=0) then raise exception 'Practice mode not available'; end if;
 if lim>0 and (new.practice or new.counted) then
  select exists(select 1 from public.problem_attempts where enrollment_id=new.enrollment_id and problem_id=new.problem_id and counted offset (lim-1) limit 1) into exhausted;
  if new.practice then
   if not exhausted then raise exception 'Practice mode not available'; end if;
  elsif exhausted then raise exception 'Attempt limit exceeded'; end if;
 end if;
 if new.practice and new.reported_score is not null then raise exception 'Practice cannot record a score'; end if;
 return new;
end $$;
CREATE OR REPLACE FUNCTION private.guard_storage_object()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare e record; u record;
begin
 if TG_OP='INSERT' then
  if new.status<>'reserved' or new.reservation_expires_at<=now() or new.verified_at is not null then raise exception 'New object requires active reservation'; end if;
  update public.billing_accounts set storage_revision=storage_revision+1 where id=new.billing_account_id;
  if not found then raise exception 'Billing account missing'; end if;
  select * into e from public.billing_entitlements where billing_account_id=new.billing_account_id;
  select greatest(e.storage_bytes-coalesce(sum(case when o.status='ready' then o.size_bytes when o.status='reserved' then o.reserved_bytes when o.status='delete_pending' then coalesce(o.size_bytes,o.reserved_bytes) else 0 end),0),0) as available_bytes into u from public.storage_objects o where o.billing_account_id=new.billing_account_id and o.status<>'deleted';
  if e.can_write is not true then raise exception 'Billing account is read-only'; end if;
  if new.reserved_bytes>0 and new.reserved_bytes>u.available_bytes then raise exception 'Storage quota exceeded'; end if;
  if new.purpose='organization_logo' and not exists(select 1 from public.organizations where billing_account_id=new.billing_account_id and archived_at is null) then raise exception 'Active organization required'; end if;
  if new.workspace_id is not null and not exists(select 1 from public.workspaces where id=new.workspace_id and billing_account_id=new.billing_account_id and deleted_at is null) then raise exception 'Active workspace required'; end if;
  return new;
 end if;
 if (new.object_key,new.billing_account_id,new.workspace_id,new.request_id,new.purpose,new.reserved_bytes,new.created_at,new.reservation_expires_at) is distinct from (old.object_key,old.billing_account_id,old.workspace_id,old.request_id,old.purpose,old.reserved_bytes,old.created_at,old.reservation_expires_at) then raise exception 'Storage object identity is immutable'; end if;
 if old.status='reserved' and new.status='ready' then
  if old.reservation_expires_at<=now() then raise exception 'Upload reservation expired'; end if;
  if new.size_bytes is null or new.sha256 is null then raise exception 'Verified size and hash required'; end if;
  new.verified_at:=now();
  return new;
 end if;
 if (new.size_bytes,new.sha256,new.verified_at) is distinct from (old.size_bytes,old.sha256,old.verified_at) then raise exception 'Verified object metadata is immutable'; end if;
 if old.status in ('reserved','ready') and new.status='delete_pending' then
  if old.status='reserved' and old.reservation_expires_at>now() then raise exception 'Reservation still active'; end if;
  if old.status='ready' and old.verified_at>now()-interval '24 hours' then raise exception 'Object cleanup grace period active'; end if;
  if exists(select 1 from public.storage_live_references where object_key=old.object_key) then raise exception 'Object is still referenced'; end if;
  new.delete_requested_at:=now();
  return new;
 end if;
 if old.status='delete_pending' and new.status='deleted' then
  if new.delete_requested_at is distinct from old.delete_requested_at then raise exception 'Deletion request is immutable'; end if;
  if exists(select 1 from public.storage_live_references where object_key=old.object_key) then raise exception 'Object is still referenced'; end if;
  new.deleted_at:=now();
  return new;
 end if;
 raise exception 'Invalid storage state transition';
end $function$

