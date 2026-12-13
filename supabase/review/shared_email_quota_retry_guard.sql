-- REVIEW ONLY, after shared_email_budget and outbox lifecycle.
-- Separate promotion gate: trusted account-usage collector not yet provisioned.
-- Owner-only aggregate sample; no address, API key, or recipient data.
create table private.review_email_account_usage (
 singleton boolean primary key default true check(singleton),
 observed_from timestamptz not null,
 observed_at timestamptz not null,
 daily_used integer not null check(daily_used>=0),
 monthly_used integer not null check(monthly_used>=0),
 daily_reset_at timestamptz not null,
 monthly_reset_at timestamptz not null,
 check(observed_from<=observed_at and observed_at<=observed_from+interval '30 seconds'),
 check(observed_at<daily_reset_at and observed_at<monthly_reset_at),
 -- Billing may reset midday; daily usage can exceed the new monthly count.
 check(daily_reset_at<=observed_at+interval '25 hours' and monthly_reset_at<=observed_at+interval '32 days')
);
alter table private.review_email_account_usage enable row level security;
revoke all on private.review_email_account_usage from public,anon,authenticated,service_role;

-- Account sample includes SMTP, API and other traffic. Conservatively add
-- permits from before the sample began (in-flight/provider lag buffer).
-- Do not infer the provider billing period from the UTC calendar.
create function private.review_email_account_budget(t timestamptz)
returns text language plpgsql volatile security invoker set search_path='' as $quota$
declare q private.review_email_account_usage%rowtype; pending bigint;
begin
 select * into q from private.review_email_account_usage where singleton for share;
 if not found or q.observed_at>t or q.observed_from<=t-interval '5 minutes'
    or t+interval '15 seconds'>=q.daily_reset_at or t+interval '15 seconds'>=q.monthly_reset_at
 then return 'disabled'; end if;
 select count(*) into pending from private.review_email_send_permits
   where reserved_at>=q.observed_from-interval '15 minutes';
 -- Reserve 15 daily and 500 monthly for Auth and other account traffic.
 if q.daily_used::bigint+pending>=85 or q.monthly_used::bigint+pending>=2500
 then return 'budget_exhausted'; end if;
 return 'allowed';
end $quota$;
revoke all on function private.review_email_account_budget(timestamptz) from public,anon,authenticated,service_role;

-- The provider key lasts 24h. Use first durable permit, not the most
-- recent retry or queue timestamp; retain a five-minute safety margin.
-- Unknown legacy attempts and gaps in the permit history fail closed.
create function private.review_email_retry_safe(e uuid,n integer,t timestamptz)
returns boolean language sql stable security invoker set search_path='' as $retry$
 select case when n=1 then not exists(select 1 from private.review_email_send_permits where kind='outbox' and entity_id=e)
 else coalesce((select count(*)=n-1 and min(attempt)=1 and max(attempt)=n-1
   and max(reserved_at)<=t and t<min(reserved_at)+interval '23 hours 55 minutes'
   from private.review_email_send_permits where kind='outbox' and entity_id=e),false) end
$retry$;
revoke all on function private.review_email_retry_safe(uuid,integer,timestamptz) from public,anon,authenticated,service_role;

create or replace function private.review_email_send_permit(k text,e uuid,n integer,a uuid,s uuid,h text,cap integer)
returns text language plpgsql security definer set search_path='' as $permit$
declare t timestamptz; d timestamptz; m timestamptz; daily_count bigint; monthly_count bigint;
 recipient uuid; template text; critical boolean; actual_hash text; account_budget text;
begin
 if k is null or k not in ('admin','outbox') or e is null or n is null or n not between 1 and 10
 or cap is null or cap not between 1 and 85 or h is null or h !~ '^[0-9a-f]{64}$' then return 'denied'; end if;
 -- Shared transaction lock: both channels and all Worker instances serialize.
 perform pg_advisory_xact_lock(27495,11902);
 t:=clock_timestamp();
 d:=date_trunc('day',t at time zone 'UTC') at time zone 'UTC';
 m:=date_trunc('month',t at time zone 'UTC') at time zone 'UTC';
 if not exists(select 1 from public.service_feature_flags where code='email_dispatch' and enabled is true)
 then return 'disabled'; end if;
 if k='admin' then
   if n<>1 or private.is_service_admin(a) is distinct from true
   or private.review_confirmed_identity(a,s) is distinct from true then return 'denied'; end if;
   select c.user_id,encode(sha256(convert_to(u.email,'UTF8')),'hex') into recipient,actual_hash
   from private.review_admin_email_challenges c
   join private.review_admin_email_identities i on i.user_id=c.user_id and i.revision=c.email_revision
   join auth.users u on u.id=c.user_id
   where c.id=e and c.user_id=a and c.session_id=s and c.status='reserved'
     and c.expires_at_ms>floor(extract(epoch from t+interval '10 seconds')*1000);
   critical:=true;
 else
   if a is not null or s is not null then return 'denied'; end if;
   select x.recipient_user_id,x.template_code,encode(sha256(convert_to(u.email,'UTF8')),'hex')
     into recipient,template,actual_hash
   from public.email_deliveries x join auth.users u on u.id=x.recipient_user_id
   where x.id=e and x.status='sending' and x.attempt_count=n and x.provider_message_id is null
     and x.lease_until>t+interval '10 seconds' and u.email_confirmed_at is not null and u.deleted_at is null
     and (u.banned_until is null or u.banned_until<=t)
     and x.template_code in ('security_alert','service_notice','account_deletion_received','lesson_published','feedback_posted','resubmission_requested');
   critical:=template in ('security_alert','account_deletion_received');
 end if;
 if recipient is null or actual_hash is distinct from h then return 'denied'; end if;
 if exists(select 1 from public.email_suppressions where user_id=recipient) then return 'suppressed'; end if;
 if exists(select 1 from private.review_email_send_permits p where p.kind=k and p.entity_id=e and p.attempt=n)
 then return 'duplicate'; end if;
 if k='outbox' and private.review_email_retry_safe(e,n,t) is distinct from true then return 'denied'; end if;
 account_budget:=private.review_email_account_budget(t);
 if account_budget<>'allowed' then return account_budget; end if;
 -- Guard near UTC day rollover; a timeout or delayed send still cannot be
 -- guaranteed to match the provider's accounting window.
 if t>=d+interval '1 day'-interval '15 seconds' then return 'budget_exhausted'; end if;
 select count(*) into daily_count from private.review_email_send_permits where reserved_at>=d and reserved_at<d+interval '1 day';
 select count(*) into monthly_count from private.review_email_send_permits where reserved_at>=m and reserved_at<m+interval '1 month';
 -- Legacy successful outbox deliveries before activation: count conservatively.
 -- Double-count across the activation/day boundary rather than undercount.
 daily_count:=daily_count+(select count(*) from public.email_deliveries x where x.sent_at>=d and x.sent_at<d+interval '1 day'
 and not exists(select 1 from private.review_email_send_permits p where p.kind='outbox' and p.entity_id=x.id and p.reserved_at>=d));
 monthly_count:=monthly_count+(select count(*) from public.email_deliveries x where x.sent_at>=m and x.sent_at<m+interval '1 month'
 and not exists(select 1 from private.review_email_send_permits p where p.kind='outbox' and p.entity_id=x.id and p.reserved_at>=m));
 if daily_count>=cap or monthly_count>=2500 or (critical is not true and daily_count>=ceil(cap*0.9))
 then return 'budget_exhausted'; end if;
 insert into private.review_email_send_permits(kind,entity_id,attempt,reserved_at) values(k,e,n,t);
 return 'allowed';
end $permit$;
revoke all on function private.review_email_send_permit(text,uuid,integer,uuid,uuid,text,integer) from public,anon,authenticated,service_role;
grant execute on function private.review_email_send_permit(text,uuid,integer,uuid,uuid,text,integer) to service_role;

-- Only the bound RPC can reserve outbox sends under this candidate.
alter table private.review_email_send_permits add column payload_mac text
  check(payload_mac ~ '^[0-9a-f]{64}$');
revoke execute on function api.review_outbox_permit(uuid,integer,timestamptz,text,integer),
 private.review_outbox_permit(uuid,integer,timestamptz,text,integer),
 private.review_email_send_permit(text,uuid,integer,uuid,uuid,text,integer) from service_role;

create function private.review_admin_permit(e uuid,a uuid,s uuid,h text,cap integer)
returns text language sql volatile security definer set search_path='' as $admin$
 select private.review_email_send_permit('admin',e,1,a,s,h,cap)
$admin$;
revoke all on function private.review_admin_permit(uuid,uuid,uuid,text,integer) from public,anon,authenticated;
grant execute on function private.review_admin_permit(uuid,uuid,uuid,text,integer) to service_role;
create or replace function api.review_email_send_permit(p_kind text,p_entity_id uuid,p_attempt integer,p_actor_id uuid,p_session_id uuid,p_recipient_hash text,p_cap integer)
returns text language sql volatile security invoker set search_path='' as $admin$
 select case when p_kind='admin' and p_attempt=1 then private.review_admin_permit(p_entity_id,p_actor_id,p_session_id,p_recipient_hash,p_cap) else 'denied' end
$admin$;

create function private.review_bound_outbox_permit(e uuid,n integer,l timestamptz,h text,cap integer,mac text)
returns jsonb language plpgsql security definer set search_path='' as $bound$
declare verdict text; first_at timestamptz;
begin
 if mac is null or mac !~ '^[0-9a-f]{64}$' then return to_jsonb('denied'::text); end if;
 perform pg_advisory_xact_lock(27495,11902);
 if n>1 and not exists(select 1 from private.review_email_send_permits
    where kind='outbox' and entity_id=e and attempt=1 and payload_mac=mac)
 then return to_jsonb('denied'::text); end if;
 verdict:=private.review_outbox_permit(e,n,l,h,cap);
 if verdict is distinct from 'allowed' then return to_jsonb(verdict); end if;
 update private.review_email_send_permits set payload_mac=mac
 where kind='outbox' and entity_id=e and attempt=n;
 select reserved_at into strict first_at from private.review_email_send_permits
 where kind='outbox' and entity_id=e and attempt=1;
 return jsonb_build_object('status','allowed','firstAt',first_at);
end $bound$;
create function api.review_bound_outbox_permit(p_delivery_id uuid,p_attempt integer,p_lease_until timestamptz,p_recipient_hash text,p_cap integer,p_fingerprint text)
returns jsonb language sql volatile security invoker set search_path='' as $bound$
 select private.review_bound_outbox_permit(p_delivery_id,p_attempt,p_lease_until,p_recipient_hash,p_cap,p_fingerprint)
$bound$;
revoke all on function api.review_bound_outbox_permit(uuid,integer,timestamptz,text,integer,text),
 private.review_bound_outbox_permit(uuid,integer,timestamptz,text,integer,text) from public,anon,authenticated;
grant execute on function api.review_bound_outbox_permit(uuid,integer,timestamptz,text,integer,text),
 private.review_bound_outbox_permit(uuid,integer,timestamptz,text,integer,text) to service_role;
