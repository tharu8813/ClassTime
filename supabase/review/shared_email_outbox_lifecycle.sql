-- REVIEW ONLY. Preserve legacy transitions; allow a narrowly scoped
-- pre-provider deferral to undo the lease increment, never a send permit.
create or replace function private.guard_email_delivery() returns trigger language plpgsql security invoker set search_path='' as $$
begin
 if TG_OP='INSERT' then
  if new.status<>'queued' or new.attempt_count<>0 or new.provider_message_id is not null or new.sent_at is not null then raise exception 'New email must be queued'; end if;
  return new;
 end if;
 if (new.id,new.recipient_user_id,new.template_code,new.request_id,new.related_entity_id,new.provider,new.created_at) is distinct from (old.id,old.recipient_user_id,old.template_code,old.request_id,old.related_entity_id,old.provider,old.created_at) or (old.provider_message_id is not null and new.provider_message_id is distinct from old.provider_message_id) then raise exception 'Email identity immutable'; end if;
 if new.status='sending' then
  if old.status not in ('queued','failed') or old.provider_message_id is not null or (old.next_attempt_at is not null and old.next_attempt_at>now()) then raise exception 'Email not eligible for sending'; end if;
  if not exists(select 1 from public.service_feature_flags where code='email_dispatch' and enabled) then raise exception 'Email dispatch disabled'; end if;
  if new.lease_until is null or new.lease_until<=now() then raise exception 'Active send lease required'; end if;
  new.attempt_count:=old.attempt_count+1;
 elsif old.status='sending' and new.status='failed' and new.attempt_count=old.attempt_count-1 then
  -- Only the private deferral RPC may reach this branch: ordinary service_role
  -- lacks ledger SELECT. A granted permit can NEVER be refunded.
  if old.attempt_count<1 or old.provider_message_id is not null
    or new.provider_message_id is not null or new.sent_at is distinct from old.sent_at
    or new.next_attempt_at is null or new.next_attempt_at<=now()
    or new.last_error_code is null or new.last_error_code not in ('review_budget_deferred','review_dispatch_deferred')
    or exists(select 1 from private.review_email_send_permits p
      where p.kind='outbox' and p.entity_id=old.id and p.attempt=old.attempt_count)
  then raise exception 'Invalid email deferral'; end if;
  new.lease_until:=null;
 elsif old.status='sending' and new.status in ('sent','failed') then
  new.lease_until:=null; new.attempt_count:=old.attempt_count;
  if new.status='sent' then new.sent_at:=now(); end if;
 elsif old.status='sent' and new.status in ('delivered','bounced') then
  new.attempt_count:=old.attempt_count; new.sent_at:=old.sent_at;
 elsif old.status in ('queued','failed') and new.status='cancelled' then
  new.attempt_count:=old.attempt_count;
 else raise exception 'Invalid email transition';
 end if;
 new.updated_at:=now(); return new;
end $$;

create function private.review_outbox_permit(e uuid,n integer,l timestamptz,h text,cap integer)
returns text language plpgsql security definer set search_path='' as $lease$
begin
 perform pg_advisory_xact_lock(27495,11902);
 perform 1 from public.email_deliveries x where x.id=e and x.status='sending'
   and x.attempt_count=n and x.lease_until=l and x.lease_until>clock_timestamp() for update;
 if not found then return 'stale'; end if;
 return private.review_email_send_permit('outbox',e,n,null,null,h,cap);
end $lease$;
create function api.review_outbox_permit(p_delivery_id uuid,p_attempt integer,p_lease_until timestamptz,p_recipient_hash text,p_cap integer)
returns text language sql volatile security invoker set search_path='' as $lease$
 select private.review_outbox_permit(p_delivery_id,p_attempt,p_lease_until,p_recipient_hash,p_cap)
$lease$;

create function private.review_defer_outbox(e uuid,n integer,l timestamptz,reason text)
returns text language plpgsql security definer set search_path='' as $defer$
declare t timestamptz; next_at timestamptz;
begin
 if reason is null or reason not in ('budget_exhausted','disabled') then return 'stale'; end if;
 perform pg_advisory_xact_lock(27495,11902);
 t:=clock_timestamp();
 perform 1 from public.email_deliveries x where x.id=e and x.status='sending'
   and x.attempt_count=n and x.lease_until=l and x.lease_until>t and x.provider_message_id is null for update;
 if not found then return 'stale'; end if;
 if exists(select 1 from private.review_email_send_permits p where p.kind='outbox' and p.entity_id=e and p.attempt=n)
 then return 'already_reserved'; end if;
 next_at:=case when reason='budget_exhausted' then
   (date_trunc('day',t at time zone 'UTC') at time zone 'UTC')+interval '1 day'
   else t+interval '5 minutes' end;
 update public.email_deliveries set status='failed',attempt_count=n-1,next_attempt_at=next_at,
   last_error_code=case when reason='budget_exhausted' then 'review_budget_deferred' else 'review_dispatch_deferred' end
 where id=e;
 return 'deferred';
end $defer$;
create function api.review_defer_outbox(p_delivery_id uuid,p_attempt integer,p_lease_until timestamptz,p_reason text)
returns text language sql volatile security invoker set search_path='' as $defer$
 select private.review_defer_outbox(p_delivery_id,p_attempt,p_lease_until,p_reason)
$defer$;

-- A delayed worker must not complete a newer lease. Provider completion is
-- allowed only for a reserved send; pre-send cancellation only without one.
create function private.review_complete_outbox(e uuid,n integer,l timestamptz,outcome text,provider_id text,error_code text,next_at timestamptz)
returns boolean language plpgsql security definer set search_path='' as $complete$
declare reserved boolean;
begin
 if outcome is null or outcome not in ('sent','retry','failed','cancelled') then return false; end if;
 perform pg_advisory_xact_lock(27495,11902);
 perform 1 from public.email_deliveries x where x.id=e and x.status='sending'
   and x.attempt_count=n and x.lease_until=l and x.lease_until>clock_timestamp() for update;
 if not found then return false; end if;
 select exists(select 1 from private.review_email_send_permits p where p.kind='outbox' and p.entity_id=e and p.attempt=n) into reserved;
 if (outcome='cancelled')=reserved then return false; end if;
 perform api.complete_email_delivery(e,outcome,provider_id,error_code,next_at);
 return true;
end $complete$;
create function api.review_complete_outbox(p_delivery_id uuid,p_attempt integer,p_lease_until timestamptz,p_outcome text,p_provider_message_id text,p_error_code text,p_next_attempt_at timestamptz)
returns boolean language sql volatile security invoker set search_path='' as $complete$
 select private.review_complete_outbox(p_delivery_id,p_attempt,p_lease_until,p_outcome,p_provider_message_id,p_error_code,p_next_attempt_at)
$complete$;

-- The old exposed permit accepts only admin requests. Outbox uses lease-bound RPC.
create or replace function api.review_email_send_permit(p_kind text,p_entity_id uuid,p_attempt integer,p_actor_id uuid,p_session_id uuid,p_recipient_hash text,p_cap integer)
returns text language sql volatile security invoker set search_path='' as $admin$
 select case when p_kind='admin' then private.review_email_send_permit(p_kind,p_entity_id,p_attempt,p_actor_id,p_session_id,p_recipient_hash,p_cap) else 'denied' end
$admin$;

do $acl$
declare sig text;
begin
 foreach sig in array array[
 'private.review_outbox_permit(uuid,integer,timestamptz,text,integer)','api.review_outbox_permit(uuid,integer,timestamptz,text,integer)',
 'private.review_defer_outbox(uuid,integer,timestamptz,text)','api.review_defer_outbox(uuid,integer,timestamptz,text)',
 'private.review_complete_outbox(uuid,integer,timestamptz,text,text,text,timestamptz)','api.review_complete_outbox(uuid,integer,timestamptz,text,text,text,timestamptz)'] loop
 execute 'revoke all on function '||sig||' from public,anon,authenticated,service_role';
 execute 'grant execute on function '||sig||' to service_role';
 end loop;
end $acl$;
