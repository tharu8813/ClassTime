-- REVIEW ONLY. Both Worker send paths must use this permit before provider IO.
-- Count attempts, not success: never refund an ambiguous or failed provider call.
-- No recipient address, OTP, body, or token in the ledger.
create table private.review_email_send_permits (
 kind text not null check(kind in ('admin','outbox')),
 entity_id uuid not null,
 attempt integer not null check(attempt between 1 and 10),
 reserved_at timestamptz not null default clock_timestamp(),
 primary key(kind,entity_id,attempt)
);
create index review_email_send_permits_time on private.review_email_send_permits(reserved_at);
alter table private.review_email_send_permits enable row level security;
revoke all on private.review_email_send_permits from public,anon,authenticated,service_role;

create function private.review_email_send_permit(k text,e uuid,n integer,a uuid,s uuid,h text,cap integer)
returns text language plpgsql security definer set search_path='' as $permit$
declare t timestamptz; d timestamptz; m timestamptz; daily_count bigint; monthly_count bigint;
 recipient uuid; template text; critical boolean; actual_hash text;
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
create function api.review_email_send_permit(p_kind text,p_entity_id uuid,p_attempt integer,p_actor_id uuid,p_session_id uuid,p_recipient_hash text,p_cap integer)
returns text language sql volatile security invoker set search_path='' as $permit$
 select private.review_email_send_permit(p_kind,p_entity_id,p_attempt,p_actor_id,p_session_id,p_recipient_hash,p_cap)
$permit$;
revoke all on function api.review_email_send_permit(text,uuid,integer,uuid,uuid,text,integer) from public,anon,authenticated,service_role;
grant execute on function api.review_email_send_permit(text,uuid,integer,uuid,uuid,text,integer) to service_role;
