-- Rollback-only fixtures after shared email and recovery regressions.
do $webhook$
declare u uuid; rid uuid; r record; h text:=repeat('a',64); ev text:=gen_random_uuid()::text;
begin
 select id into strict u from auth.users where email='student@example.invalid';
 select id into strict rid from public.email_deliveries where provider_message_id='synthetic-id';
 select * into strict r from api.review_apply_outbox_webhook(ev,'email.bounced','synthetic-id',h);
 if r.duplicate or not r.applied or r.delivery_status is distinct from 'bounced'
 then raise exception 'Known bounce not applied'; end if;
 if not exists(select 1 from public.email_suppressions where user_id=u and reason='bounced' and source_delivery_id=rid)
 then raise exception 'Bounce suppression missing'; end if;
 select * into strict r from api.review_apply_outbox_webhook(ev,'email.bounced','synthetic-id',h);
 if not r.duplicate or r.applied then raise exception 'Duplicate bounce applied'; end if;
 begin
   perform * from api.review_apply_outbox_webhook(ev,'email.complained','synthetic-id',h);
   raise exception 'Conflicting event accepted';
 exception when raise_exception then
   if sqlerrm<>'Review webhook event identity mismatch' then raise; end if;
 end;
 select * into strict r from api.review_apply_outbox_webhook(gen_random_uuid()::text,'email.complained','synthetic-id',h);
 if not r.applied then raise exception 'Complaint not applied'; end if;
 perform * from api.review_apply_outbox_webhook(gen_random_uuid()::text,'email.bounced','synthetic-id',h);
 if not exists(select 1 from public.email_suppressions where user_id=u and reason='complained')
 then raise exception 'Complaint suppression downgraded'; end if;
 update public.email_suppressions set reason='manual' where user_id=u;
 perform * from api.review_apply_outbox_webhook(gen_random_uuid()::text,'email.complained','synthetic-id',h);
 if not exists(select 1 from public.email_suppressions where user_id=u and reason='manual')
 then raise exception 'Manual suppression overwritten'; end if;
 select * into strict r from api.review_apply_outbox_webhook(gen_random_uuid()::text,'email.delivered','synthetic-id',h);
 if r.applied or r.delivery_status is distinct from 'bounced' then raise exception 'Late delivery reversed bounce'; end if;
 ev:=gen_random_uuid()::text;
 select * into strict r from api.review_apply_outbox_webhook(ev,'email.bounced','unknown-message',h);
 if r.duplicate or r.applied or r.delivery_status is not null then raise exception 'Unknown provider ID applied'; end if;
 if not exists(select 1 from public.email_webhook_events where event_id=ev and status='ignored')
 then raise exception 'Unknown event not recorded'; end if;
 if has_function_privilege('anon','api.review_apply_outbox_webhook(text,text,text,text)','execute')
 or has_function_privilege('authenticated','api.review_apply_outbox_webhook(text,text,text,text)','execute')
 or has_function_privilege('anon','private.review_apply_outbox_webhook(text,text,text,text)','execute')
 or has_function_privilege('authenticated','private.review_apply_outbox_webhook(text,text,text,text)','execute')
 or not has_function_privilege('service_role','api.review_apply_outbox_webhook(text,text,text,text)','execute')
 or not has_function_privilege('service_role','private.review_apply_outbox_webhook(text,text,text,text)','execute')
 then raise exception 'Review webhook ACL mismatch'; end if;
end $webhook$;
select 'PASS: review webhook deduplication, identity collision, suppression precedence and late delivery' as result;
