-- REVIEW ONLY. Called only after server-side verification of provider signature.
-- Do not activate alongside the legacy webhook handler. Admin OTP provider
-- correlation and replay of events arriving before completion are separate work.
create function private.review_apply_outbox_webhook(e text,k text,m text,h text)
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
create function api.review_apply_outbox_webhook(p_event_id text,p_event_type text,p_provider_message_id text,p_payload_sha256 text)
returns table(duplicate boolean,applied boolean,delivery_status text)
language sql volatile security invoker set search_path='' as $webhook$
 select * from private.review_apply_outbox_webhook(p_event_id,p_event_type,p_provider_message_id,p_payload_sha256)
$webhook$;
revoke all on function private.review_apply_outbox_webhook(text,text,text,text),api.review_apply_outbox_webhook(text,text,text,text)
 from public,anon,authenticated,service_role;
grant execute on function private.review_apply_outbox_webhook(text,text,text,text),api.review_apply_outbox_webhook(text,text,text,text) to service_role;
