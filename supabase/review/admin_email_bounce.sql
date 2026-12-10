-- REVIEW ONLY. Apply after the shared budget and webhook candidates.
-- Only verified server-side webhook metadata and provider IDs are persisted.
alter table private.review_admin_email_proofs add column source_challenge_id uuid
 references private.review_admin_email_challenges(id) on delete cascade;
create table private.review_admin_provider_messages (
 challenge_id uuid primary key references private.review_admin_email_challenges(id) on delete restrict,
 provider_message_id text not null unique check(length(provider_message_id) between 1 and 255 and btrim(provider_message_id)<>'')
);
alter table private.review_admin_provider_messages enable row level security;
revoke all on private.review_admin_provider_messages from public,anon,authenticated,service_role;

create or replace function private.review_consume_admin_challenge(p_actor uuid,p_session uuid,p_id uuid,p_expected_digest bytea,p_match boolean)
returns text language plpgsql security invoker set search_path='' as $$
declare c private.review_admin_email_challenges%rowtype; t timestamptz; next_attempt integer;
begin
  perform 1 from auth.users where id=p_actor for update;
  if private.is_service_admin(p_actor) is distinct from true or private.review_confirmed_identity(p_actor,p_session) is distinct from true
    then raise exception 'Verified administrator required'; end if;
  select * into c from private.review_admin_email_challenges where id=p_id and user_id=p_actor and session_id=p_session for update;
  if not found or c.status<>'delivered' or not exists(select 1 from private.review_admin_email_identities i
      where i.user_id=p_actor and i.revision=c.email_revision) then return 'unavailable'; end if;
  t:=clock_timestamp();
  if floor(extract(epoch from t)*1000)::bigint>=c.expires_at_ms then
    update private.review_admin_email_challenges set status='expired',digest=null where id=p_id;
    return 'expired';
  end if;
  if p_expected_digest is distinct from c.digest then return 'unavailable'; end if;
  next_attempt:=c.attempts+1;
  if p_match is distinct from true then
    update private.review_admin_email_challenges set attempts=next_attempt,
      status=case when next_attempt>=5 then 'locked' else 'delivered' end,
      digest=case when next_attempt>=5 then null else c.digest end where id=p_id;
    return case when next_attempt>=5 then 'locked' else 'incorrect' end;
  end if;
  update private.review_admin_email_challenges set status='consumed',attempts=next_attempt,digest=null where id=p_id;
  insert into private.review_admin_email_proofs(session_id,user_id,email_sha256,verified_at,expires_at,email_revision,source_challenge_id)
    select p_session,p_actor,sha256(convert_to(u.email,'UTF8')),t,t+interval '30 minutes',c.email_revision,c.id
    from auth.users u where u.id=p_actor
    on conflict (session_id) do update set user_id=excluded.user_id,email_sha256=excluded.email_sha256,
      verified_at=excluded.verified_at,expires_at=excluded.expires_at,email_revision=excluded.email_revision,source_challenge_id=excluded.source_challenge_id;
  insert into public.audit_logs(actor_user_id,actor_kind,action,target_type,target_id,result)
    values(p_actor,'admin','admin.email.challenge.verified','admin_email_challenge',p_id::text,'success');
  return 'verified';
end $$;

-- Only invalidate this challenge and proof, never a newer unrelated proof.
-- Use the account row lock also used by consume, finish and identity changes.
create function private.review_invalidate_admin_delivery(m text,k text)
returns boolean language plpgsql security invoker set search_path='' as $bounce$
declare c private.review_admin_email_challenges%rowtype; actor uuid;
begin
 if k is null or k not in ('email.bounced','email.complained') then return false; end if;
 select x.user_id into actor from private.review_admin_provider_messages a
 join private.review_admin_email_challenges x on x.id=a.challenge_id where a.provider_message_id=m;
 if not found then return false; end if;
 perform 1 from auth.users where id=actor for update;
 select x.* into strict c from private.review_admin_provider_messages a
 join private.review_admin_email_challenges x on x.id=a.challenge_id where a.provider_message_id=m for update of x;
 update private.review_admin_email_challenges set status='invalidated',digest=null
 where id=c.id and status in ('reserved','delivered');
 delete from private.review_admin_email_proofs p where p.source_challenge_id=c.id and p.user_id=c.user_id;
 -- A stale email revision must not suppress a changed address. Keep manual
 -- opt-outs and complaint priority. No recipient address is stored.
 if exists(select 1 from private.review_admin_email_identities i where i.user_id=c.user_id and i.revision=c.email_revision) then
   insert into public.email_suppressions as target(user_id,reason,source_delivery_id)
   values(c.user_id,case when k='email.complained' then 'complained' else 'bounced' end,null)
   on conflict(user_id) do update set reason=excluded.reason,source_delivery_id=null,updated_at=clock_timestamp()
   where target.reason<>'manual' and (target.reason<>'complained' or excluded.reason='complained');
 end if;
 return true;
end $bounce$;
revoke all on function private.review_invalidate_admin_delivery(text,text) from public,anon,authenticated,service_role;

-- Bind provider acceptance before the existing finish RPC may expose a code.
-- A bounce arriving before this binding is recorded by the webhook candidate;
-- replay only matching verified negative events under the same shared lock.
create function private.review_bind_admin_provider(a uuid,s uuid,ch uuid,m text)
returns boolean language plpgsql security definer set search_path='' as $bind$
declare c private.review_admin_email_challenges%rowtype; ev record;
begin
 if a is null or s is null or ch is null or m is null or length(m) not between 1 and 255 or btrim(m)='' then return false; end if;
 perform pg_advisory_xact_lock(27495,11902);
 perform 1 from auth.users where id=a for update;
 if private.is_service_admin(a) is distinct from true or private.review_confirmed_identity(a,s) is distinct from true then return false; end if;
 select * into c from private.review_admin_email_challenges x where x.id=ch and x.user_id=a and x.session_id=s for update;
 if not found or c.status<>'reserved' or c.expires_at_ms<=floor(extract(epoch from clock_timestamp())*1000)
 or not exists(select 1 from private.review_admin_email_identities i where i.user_id=a and i.revision=c.email_revision)
 or not exists(select 1 from private.review_email_send_permits p where p.kind='admin' and p.entity_id=ch and p.attempt=1)
 or exists(select 1 from public.email_deliveries d where d.provider='resend' and d.provider_message_id=m)
 then return false; end if;
 insert into private.review_admin_provider_messages(challenge_id,provider_message_id) values(ch,m) on conflict do nothing;
 if not exists(select 1 from private.review_admin_provider_messages x where x.challenge_id=ch and x.provider_message_id=m) then return false; end if;
 for ev in select x.event_id,x.event_type from public.email_webhook_events x where x.provider='resend' and x.provider_message_id=m
 and x.status='ignored' and x.event_type in ('email.bounced','email.complained') order by x.received_at,x.event_id loop
   if private.review_invalidate_admin_delivery(m,ev.event_type) then
     update public.email_webhook_events x set status='processed' where x.provider='resend' and x.event_id=ev.event_id;
   end if;
 end loop;
 return exists(select 1 from private.review_admin_email_challenges x where x.id=ch and x.status='reserved');
end $bind$;
create function api.review_bind_admin_provider(p_actor_id uuid,p_session_id uuid,p_challenge_id uuid,p_provider_message_id text)
returns boolean language sql volatile security invoker set search_path='' as $bind$
 select private.review_bind_admin_provider(p_actor_id,p_session_id,p_challenge_id,p_provider_message_id)
$bind$;
revoke all on function private.review_bind_admin_provider(uuid,uuid,uuid,text),api.review_bind_admin_provider(uuid,uuid,uuid,text) from public,anon,authenticated,service_role;
grant execute on function private.review_bind_admin_provider(uuid,uuid,uuid,text),api.review_bind_admin_provider(uuid,uuid,uuid,text) to service_role;

create or replace function private.review_apply_outbox_webhook(e text,k text,m text,h text)
returns table(duplicate boolean,applied boolean,delivery_status text)
language plpgsql security definer set search_path='' as $webhook$
declare prior public.email_webhook_events%rowtype; d public.email_deliveries%rowtype;
 effect boolean:=false; final_status text:=null; suppression_reason text;
begin
 if e is null or length(e) not between 1 and 255 or btrim(e)='' or
 k is null or length(k) not between 1 and 100 or btrim(k)='' or
 (m is not null and (length(m) not between 1 and 255 or btrim(m)='')) or
 h is null or h !~ '^[0-9a-f]{64}$' then raise exception 'Invalid review webhook metadata'; end if;
 -- Same order as permit/lease/completion. Claim event before any side effect.
 perform pg_advisory_xact_lock(27495,11902);
 insert into public.email_webhook_events(provider,event_id,event_type,provider_message_id,payload_sha256,status)
 values('resend',e,k,m,h,'ignored') on conflict(provider,event_id) do nothing;
 if not found then
   select * into strict prior from public.email_webhook_events x where x.provider='resend' and x.event_id=e;
   if (prior.event_type,prior.provider_message_id,prior.payload_sha256) is distinct from (k,m,h)
   then raise exception 'Review webhook event identity mismatch'; end if;
   return query select true,false,null::text;
   return;
 end if;
 if m is not null and k in ('email.delivered','email.bounced','email.complained') then
   if exists(select 1 from private.review_admin_provider_messages a where a.provider_message_id=m) then
     if not exists(select 1 from public.email_deliveries x where x.provider='resend' and x.provider_message_id=m) then
       if k in ('email.bounced','email.complained') then
         effect:=private.review_invalidate_admin_delivery(m,k);
         if effect then update public.email_webhook_events x set status='processed' where x.provider='resend' and x.event_id=e; end if;
       end if;
     end if;
     return query select false,effect,null::text;
     return;
   end if;
   -- A non-unique provider ID must never suppress an arbitrary account.
   begin
     select * into strict d from public.email_deliveries x where x.provider='resend' and x.provider_message_id=m for update;
   exception when no_data_found or too_many_rows then
     return query select false,false,null::text;
     return;
   end;
   final_status:=d.status;
   if k='email.delivered' and d.status='sent' then
     update public.email_deliveries x set status='delivered',last_error_code=null where x.id=d.id;
     final_status:='delivered'; effect:=true;
   elsif k in ('email.bounced','email.complained') and d.status in ('sent','delivered','bounced') then
     suppression_reason:=case when k='email.complained' then 'complained' else 'bounced' end;
     if d.status='sent' then
       update public.email_deliveries x set status='bounced',last_error_code=suppression_reason where x.id=d.id;
       final_status:='bounced';
     end if;
     -- Preserve manual opt-outs and never downgrade a complaint to a bounce.
     insert into public.email_suppressions as target(user_id,reason,source_delivery_id)
     values(d.recipient_user_id,suppression_reason,d.id)
     on conflict(user_id) do update set reason=excluded.reason,source_delivery_id=excluded.source_delivery_id,updated_at=clock_timestamp()
     where target.reason<>'manual' and (target.reason<>'complained' or excluded.reason='complained');
     effect:=true;
   end if;
 end if;
 if effect then update public.email_webhook_events x set status='processed' where x.provider='resend' and x.event_id=e; end if;
 return query select false,effect,final_status;
end $webhook$;


create or replace function private.review_finish_admin_delivery(p_actor uuid,p_session uuid,p_id uuid,p_digest bytea,p_delivered boolean)
returns text language plpgsql security invoker set search_path='' as $$
declare c private.review_admin_email_challenges%rowtype; t bigint;
begin
  perform 1 from auth.users where id=p_actor for update;
  if private.is_service_admin(p_actor) is distinct from true or private.review_confirmed_identity(p_actor,p_session) is distinct from true
    then raise exception 'Verified administrator required'; end if;
  select * into c from private.review_admin_email_challenges where id=p_id and user_id=p_actor and session_id=p_session for update;
  if not found or c.status<>'reserved' or not exists(select 1 from private.review_admin_email_identities i
      where i.user_id=p_actor and i.revision=c.email_revision) then return 'unavailable'; end if;
  t:=floor(extract(epoch from clock_timestamp())*1000)::bigint;
  if t>=c.expires_at_ms then
    update private.review_admin_email_challenges set status='expired' where id=p_id;
    return 'expired';
  end if;
  if p_delivered is distinct from true then
    update private.review_admin_email_challenges set status='failed' where id=p_id;
    return 'failed';
  end if;
  if not exists(select 1 from private.review_admin_provider_messages m where m.challenge_id=p_id) then return 'unavailable'; end if;
  if p_digest is null or octet_length(p_digest)<>32 then raise exception 'Invalid challenge digest'; end if;
  update private.review_admin_email_challenges set status='delivered',digest=p_digest where id=p_id;
  return 'delivered';
end $$;
