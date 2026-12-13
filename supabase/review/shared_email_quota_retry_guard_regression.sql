-- Run only in a rollback transaction after the original shared budget regression.
do $test$
declare t timestamptz:=clock_timestamp(); u uuid; rid uuid; rec record; h text;
 first_id uuid:=gen_random_uuid(); missing_id uuid:=gen_random_uuid();
begin
 select id into strict u from auth.users where email='student@example.invalid';
 h:=encode(sha256(convert_to('student@example.invalid','UTF8')),'hex');
 select delivery_id into strict rid from api.enqueue_email_delivery(u,'security_alert',gen_random_uuid(),null,null);
 select * into strict rec from api.lease_email_deliveries(10,120,5,true) x where x.id=rid;
 if api.review_outbox_permit(rid,rec.attempt_count,rec.lease_until,h,85) is distinct from 'disabled'
 then raise exception 'Missing account usage allowed'; end if;
 insert into private.review_email_account_usage(observed_from,observed_at,daily_used,monthly_used,daily_reset_at,monthly_reset_at)
 values(t,t,0,2500,t+interval '12 hours',t+interval '10 days');
 if api.review_outbox_permit(rid,rec.attempt_count,rec.lease_until,h,85) is distinct from 'budget_exhausted'
 then raise exception 'Provider monthly cap bypass'; end if;
 update private.review_email_account_usage set daily_used=85,monthly_used=85;
 if api.review_outbox_permit(rid,rec.attempt_count,rec.lease_until,h,85) is distinct from 'budget_exhausted'
 then raise exception 'Provider daily cap bypass'; end if;
 update private.review_email_account_usage set daily_used=0,monthly_used=0,observed_from=t-interval '6 minutes',observed_at=t-interval '6 minutes';
 if api.review_outbox_permit(rid,rec.attempt_count,rec.lease_until,h,85) is distinct from 'disabled'
 then raise exception 'Stale account usage allowed'; end if;
 update private.review_email_account_usage set observed_from=t-interval '30 seconds',observed_at=t-interval '30 seconds',monthly_reset_at=t-interval '1 second';
 if api.review_outbox_permit(rid,rec.attempt_count,rec.lease_until,h,85) is distinct from 'disabled'
 then raise exception 'Expired provider period allowed'; end if;
 update private.review_email_account_usage set observed_from=t,observed_at=t,monthly_reset_at=t+interval '10 days',monthly_used=2499;
 -- Original regression has two recent permits, counted even if provider
 -- usage is already including them. This deliberately double-counts.
 if api.review_outbox_permit(rid,rec.attempt_count,rec.lease_until,h,85) is distinct from 'budget_exhausted'
 then raise exception 'In-flight permits ignored'; end if;
 -- A provider billing reset can occur within the UTC day.
 update private.review_email_account_usage set monthly_used=0,daily_used=10;
 if private.review_email_account_budget(t) is distinct from 'allowed'
 then raise exception 'Independent billing/day usage rejected'; end if;
 update private.review_email_account_usage set monthly_used=10,daily_used=1;
 if api.review_bound_outbox_permit(rid,rec.attempt_count,rec.lease_until,h,85,repeat('a',64))->>'status' is distinct from 'allowed'
 then raise exception 'Fresh provider snapshot denied'; end if;
 if api.review_outbox_permit(rid,rec.attempt_count,rec.lease_until,h,85) is distinct from 'duplicate'
 then raise exception 'Duplicate permit allowed'; end if;
 insert into private.review_email_send_permits(kind,entity_id,attempt,reserved_at)
 values('outbox',first_id,1,t-interval '23 hours'),('outbox',missing_id,2,t-interval '1 hour');
 if private.review_email_retry_safe(first_id,2,t) is distinct from true
 or private.review_email_retry_safe(first_id,2,t+interval '55 minutes') is distinct from false
 or private.review_email_retry_safe(first_id,2,t+interval '1 hour') is distinct from false
 or private.review_email_retry_safe(first_id,3,t) is distinct from false
 or private.review_email_retry_safe(missing_id,3,t) is distinct from false
 or private.review_email_retry_safe(gen_random_uuid(),2,t) is distinct from false
 then raise exception 'Retry provenance/deadline failure'; end if;
 if api.review_bound_outbox_permit(rid,2,rec.lease_until,h,85,repeat('b',64)) is distinct from to_jsonb('denied'::text)
 or api.review_bound_outbox_permit(first_id,2,rec.lease_until,h,85,repeat('a',64)) is distinct from to_jsonb('denied'::text)
 or api.review_bound_outbox_permit(rid,2,rec.lease_until,h,85,repeat('a',64)) is distinct from to_jsonb('stale'::text)
 or has_function_privilege('service_role','api.review_outbox_permit(uuid,integer,timestamptz,text,integer)','execute')
 or has_function_privilege('authenticated','api.review_bound_outbox_permit(uuid,integer,timestamptz,text,integer,text)','execute')
 then raise exception 'Payload proof or permit boundary failure'; end if;
 if has_table_privilege('service_role','private.review_email_account_usage','SELECT,INSERT,UPDATE,DELETE')
 or has_table_privilege('authenticated','private.review_email_account_usage','SELECT,INSERT,UPDATE,DELETE')
 or has_function_privilege('service_role','private.review_email_account_budget(timestamptz)','execute')
 or has_function_privilege('anon','private.review_email_retry_safe(uuid,integer,timestamptz)','execute')
 then raise exception 'Account quota evidence ACL exposed'; end if;
end $test$;
select 'PASS: provider account quota, rollover, freshness, pending permits and first-attempt retry deadline' as result;
