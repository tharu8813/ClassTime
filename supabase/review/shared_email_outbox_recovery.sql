-- REVIEW ONLY. Requires the shared budget and lease-bound lifecycle candidates.
-- Do not run the legacy lease RPC alongside this candidate in production.
-- A missing permit proves nothing for a legacy lease: only marked review
-- leases can be refunded. Unknown or reserved expired leases are quarantined.
create table private.review_outbox_leases (
 delivery_id uuid primary key references public.email_deliveries(id) on delete cascade,
 attempt integer not null check(attempt between 1 and 10),
 lease_until timestamptz not null
);
alter table private.review_outbox_leases enable row level security;
revoke all on private.review_outbox_leases from public,anon,authenticated,service_role;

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
    or new.last_error_code is null or new.last_error_code not in ('review_budget_deferred','review_dispatch_deferred','review_expired_before_permit')
    or (new.last_error_code='review_expired_before_permit' and
      (old.lease_until is null or old.lease_until>clock_timestamp() or not exists(
        select 1 from private.review_outbox_leases l where l.delivery_id=old.id
        and l.attempt=old.attempt_count and l.lease_until=old.lease_until)))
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


create function private.review_lease_outbox(p_limit integer,p_lease_seconds integer,p_max_attempts integer,p_allow_non_critical boolean)
returns table(id uuid,recipient_user_id uuid,template_code text,request_id uuid,related_entity_id uuid,
 attempt_count integer,lease_until timestamptz,created_at timestamptz)
language plpgsql security definer set search_path='' as $lease$
declare t timestamptz; until_at timestamptz;
begin
 if p_limit is null or p_limit not between 1 and 100 or
 p_lease_seconds is null or p_lease_seconds not between 30 and 600 or
 p_max_attempts is null or p_max_attempts not between 1 and 10 or
 p_allow_non_critical is null then raise exception 'Invalid review lease options'; end if;
 perform pg_advisory_xact_lock(27495,11902);
 t:=clock_timestamp();
 if not exists(select 1 from public.service_feature_flags f where f.code='email_dispatch' and f.enabled)
 then return; end if;
 -- Restore only provably unreserved review leases. Never refund a permit.
 update public.email_deliveries d set status='failed',attempt_count=d.attempt_count-1,
   next_attempt_at=t+interval '5 seconds',last_error_code='review_expired_before_permit'
 where d.status='sending' and d.lease_until<=t and d.provider_message_id is null and d.attempt_count>0
 and exists(select 1 from private.review_outbox_leases l where l.delivery_id=d.id and l.attempt=d.attempt_count and l.lease_until=d.lease_until)
 and not exists(select 1 from private.review_email_send_permits p where p.kind='outbox' and p.entity_id=d.id and p.attempt=d.attempt_count);
 -- The remaining expired leases may have contacted the provider. Do not
 -- auto-resend or refund them, even after the provider idempotency window.
 update public.email_deliveries d set status='failed',next_attempt_at=null,last_error_code='review_delivery_unknown'
 where d.status='sending' and d.lease_until<=t and d.provider_message_id is null;
 update public.email_deliveries d set status='cancelled',last_error_code='recipient_suppressed',next_attempt_at=null
 where d.status in ('queued','failed') and d.provider_message_id is null
 and (d.status='queued' or d.next_attempt_at is not null)
 and exists(select 1 from public.email_suppressions s where s.user_id=d.recipient_user_id);
 delete from private.review_outbox_leases l where not exists(select 1 from public.email_deliveries d
   where d.id=l.delivery_id and d.status='sending' and d.attempt_count=l.attempt and d.lease_until=l.lease_until);
 until_at:=clock_timestamp()+make_interval(secs=>p_lease_seconds);
 return query
 with eligible as (
   select d.id from public.email_deliveries d
   where (d.status='queued' or (d.status='failed' and d.next_attempt_at is not null))
   and d.provider_message_id is null and d.attempt_count<p_max_attempts
   and (d.next_attempt_at is null or d.next_attempt_at<=now())
   and d.template_code in ('security_alert','service_notice','account_deletion_received','lesson_published','feedback_posted','resubmission_requested')
   and (p_allow_non_critical or d.template_code in ('security_alert','account_deletion_received'))
   order by case when d.template_code in ('security_alert','account_deletion_received') then 0 else 1 end,d.created_at,d.id
   limit p_limit for update skip locked
 ), leased as (
   update public.email_deliveries d set status='sending',lease_until=until_at
   from eligible e where d.id=e.id
   returning d.id,d.recipient_user_id,d.template_code,d.request_id,d.related_entity_id,d.attempt_count,d.lease_until,d.created_at
 ), marked as (
   insert into private.review_outbox_leases as target(delivery_id,attempt,lease_until)
   select x.id,x.attempt_count,x.lease_until from leased x
   on conflict (delivery_id) do update set attempt=excluded.attempt,lease_until=excluded.lease_until
   returning target.delivery_id
 )
 select x.id,x.recipient_user_id,x.template_code,x.request_id,x.related_entity_id,x.attempt_count,x.lease_until,x.created_at
 from leased x join marked m on m.delivery_id=x.id;
end $lease$;

create function api.review_lease_outbox(p_limit integer,p_lease_seconds integer,p_max_attempts integer,p_allow_non_critical boolean)
returns table(id uuid,recipient_user_id uuid,template_code text,request_id uuid,related_entity_id uuid,
 attempt_count integer,lease_until timestamptz,created_at timestamptz)
language sql volatile security invoker set search_path='' as $lease$
 select * from private.review_lease_outbox(p_limit,p_lease_seconds,p_max_attempts,p_allow_non_critical)
$lease$;
revoke all on function private.review_lease_outbox(integer,integer,integer,boolean) from public,anon,authenticated,service_role;
revoke all on function api.review_lease_outbox(integer,integer,integer,boolean) from public,anon,authenticated,service_role;
grant execute on function private.review_lease_outbox(integer,integer,integer,boolean) to service_role;
grant execute on function api.review_lease_outbox(integer,integer,integer,boolean) to service_role;
