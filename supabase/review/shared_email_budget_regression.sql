-- Rollback-only fixtures. No provider calls.
do $fixture$
declare a uuid:=gen_random_uuid(); u uuid:=gen_random_uuid(); s uuid:=gen_random_uuid(); ch uuid; rid uuid; rec record;
 h text:=encode(sha256(convert_to('admin@example.invalid','UTF8')),'hex');
 h2 text:=encode(sha256(convert_to('student@example.invalid','UTF8')),'hex');
 t timestamptz:=clock_timestamp();
begin
 insert into auth.users(id,email,email_confirmed_at) values(a,'admin@example.invalid',now()),(u,'student@example.invalid',now());
 insert into auth.sessions(id,user_id,created_at,updated_at) values(s,a,now(),now());
 insert into public.user_roles(user_id,role) values(a,'admin');
 insert into private.classroom_owner(owner_id) values(a);
 ch:=private.review_reserve_admin_challenge(a,s);
 update public.service_feature_flags set enabled=false where code='email_dispatch';
 if api.review_email_send_permit('admin',ch,1,a,s,h,2) is distinct from 'disabled' then raise exception 'Flag bypass'; end if;
 update public.service_feature_flags set enabled=true where code='email_dispatch';
 if api.review_email_send_permit('admin',ch,1,a,gen_random_uuid(),h,2) is distinct from 'denied'
 or api.review_email_send_permit('admin',ch,1,a,s,h2,2) is distinct from 'denied'
 then raise exception 'Admin binding bypass'; end if;
 insert into public.email_suppressions(user_id,reason) values(a,'manual');
 if api.review_email_send_permit('admin',ch,1,a,s,h,2) is distinct from 'suppressed' then raise exception 'Admin suppression bypass'; end if;
 delete from public.email_suppressions where user_id=a;
 -- Avoid a nondeterministic fixture at UTC midnight while keeping the guard.
 if t>=date_trunc('day',t at time zone 'UTC') at time zone 'UTC'+interval '1 day'-interval '15 seconds'
 then raise exception 'Fixture too close to UTC rollover; rerun isolated CI'; end if;
 if api.review_email_send_permit('admin',ch,1,a,s,h,2) is distinct from 'allowed'
 or api.review_email_send_permit('admin',ch,1,a,s,h,2) is distinct from 'duplicate'
 then raise exception 'Admin permit or duplicate mismatch'; end if;
 select delivery_id into strict rid from api.enqueue_email_delivery(u,'security_alert',gen_random_uuid(),null,null);
 select * into strict rec from api.lease_email_deliveries(10,120,5,true) x where x.id=rid;
 if api.review_email_send_permit('outbox',rid,rec.attempt_count,null,null,h2,2) is distinct from 'allowed'
 or api.review_email_send_permit('outbox',rid,rec.attempt_count,null,null,h2,2) is distinct from 'duplicate'
 then raise exception 'Outbox permit mismatch'; end if;
 perform api.complete_email_delivery(rid,'sent','synthetic-id',null,null);
 select delivery_id into strict rid from api.enqueue_email_delivery(u,'security_alert',gen_random_uuid(),null,null);
 select * into strict rec from api.lease_email_deliveries(10,120,5,true) x where x.id=rid;
 if api.review_email_send_permit('outbox',rid,rec.attempt_count,null,null,h2,2) is distinct from 'budget_exhausted'
 then raise exception 'Shared cap bypass'; end if;
 if (select count(*) from private.review_email_send_permits)<>2 then raise exception 'Denied permit consumed budget'; end if;
 if has_table_privilege('service_role','private.review_email_send_permits','SELECT,INSERT,UPDATE,DELETE')
 or has_function_privilege('anon','api.review_email_send_permit(text,uuid,integer,uuid,uuid,text,integer)','execute')
 or has_function_privilege('authenticated','api.review_email_send_permit(text,uuid,integer,uuid,uuid,text,integer)','execute')
 then raise exception 'Permit ACL mismatch'; end if;
end $fixture$;
select 'PASS: review-only shared admin and outbox email attempt budget' as result;
