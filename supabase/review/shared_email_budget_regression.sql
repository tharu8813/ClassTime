-- Rollback-only fixtures. No provider calls.
-- Keep state-changing RPC assertions and subsequent reads in separate SQL
-- statements: boolean expression evaluation order and snapshots are not a
-- reliable sequence for checking writes performed by volatile functions.
do $fixture$
declare sig text; a uuid:=gen_random_uuid(); u uuid:=gen_random_uuid(); s uuid:=gen_random_uuid(); ch uuid; rid uuid; rec record;
 h text:=encode(sha256(convert_to('admin@example.invalid','UTF8')),'hex');
 h2 text:=encode(sha256(convert_to('student@example.invalid','UTF8')),'hex');
 t timestamptz:=clock_timestamp();
begin
 insert into auth.users(id,email,email_confirmed_at) values(a,'admin@example.invalid',now()),(u,'student@example.invalid',now());
 insert into auth.sessions(id,user_id,created_at,updated_at) values(s,a,now(),now());
 insert into public.user_roles(user_id,role) values(a,'admin');
 insert into private.classroom_owner(owner_id) values(a);
 ch:=private.review_reserve_admin_challenge(a,s);
 -- Existing administrator trigger requires the recorded updater, not just
 -- the database owner. Prove the non-admin path is still denied.
 begin
   update public.service_feature_flags set enabled=true,updated_by=u where code='email_dispatch';
   raise exception 'Non-admin flag change accepted';
 exception when raise_exception then
   if sqlerrm<>'Administrator required' then raise; end if;
 end;
 update public.service_feature_flags set enabled=false,updated_by=a where code='email_dispatch';
 if not found then raise exception 'Dispatch flag missing'; end if;
 if api.review_email_send_permit('admin',ch,1,a,s,h,2) is distinct from 'disabled' then raise exception 'Flag bypass'; end if;
 update public.service_feature_flags set enabled=true,updated_by=a where code='email_dispatch';
 if not found then raise exception 'Dispatch flag missing'; end if;
 if api.review_email_send_permit('admin',ch,1,a,gen_random_uuid(),h,2) is distinct from 'denied'
 then raise exception 'Admin session binding bypass'; end if;
 if api.review_email_send_permit('admin',ch,1,a,s,h2,2) is distinct from 'denied'
 then raise exception 'Admin recipient binding bypass'; end if;
 insert into public.email_suppressions(user_id,reason) values(a,'manual');
 if api.review_email_send_permit('admin',ch,1,a,s,h,2) is distinct from 'suppressed' then raise exception 'Admin suppression bypass'; end if;
 delete from public.email_suppressions where user_id=a;
 -- Avoid a nondeterministic fixture at UTC midnight while keeping the guard.
 if t>=date_trunc('day',t at time zone 'UTC') at time zone 'UTC'+interval '1 day'-interval '15 seconds'
 then raise exception 'Fixture too close to UTC rollover; rerun isolated CI'; end if;
 if api.review_email_send_permit('admin',ch,1,a,s,h,2) is distinct from 'allowed'
 then raise exception 'Admin permit allocation failed'; end if;
 if api.review_email_send_permit('admin',ch,1,a,s,h,2) is distinct from 'duplicate'
 then raise exception 'Admin duplicate permit accepted'; end if;
 select delivery_id into strict rid from api.enqueue_email_delivery(u,'security_alert',gen_random_uuid(),null,null);
 select * into strict rec from api.lease_email_deliveries(10,120,5,true) x where x.id=rid;
 if api.review_outbox_permit(rid,rec.attempt_count,rec.lease_until,h2,2) is distinct from 'allowed'
 then raise exception 'Outbox permit allocation failed'; end if;
 if api.review_outbox_permit(rid,rec.attempt_count,rec.lease_until,h2,2) is distinct from 'duplicate'
 then raise exception 'Outbox duplicate permit accepted'; end if;
 if api.review_defer_outbox(rid,rec.attempt_count,rec.lease_until,'budget_exhausted') is distinct from 'already_reserved'
 then raise exception 'Reserved permit deferral accepted'; end if;
 if api.review_complete_outbox(rid,rec.attempt_count,rec.lease_until+interval '1 second','sent','synthetic-id',null,null) is distinct from false
 then raise exception 'Stale lease completion accepted'; end if;
 if api.review_complete_outbox(rid,rec.attempt_count,rec.lease_until,'sent','synthetic-id',null,null) is distinct from true
 then raise exception 'Reserved lease completion failed'; end if;
 select delivery_id into strict rid from api.enqueue_email_delivery(u,'security_alert',gen_random_uuid(),null,null);
 select * into strict rec from api.lease_email_deliveries(10,120,5,true) x where x.id=rid;
 if api.review_outbox_permit(rid,rec.attempt_count,rec.lease_until,h2,2) is distinct from 'budget_exhausted'
 then raise exception 'Shared cap bypass'; end if;
 if api.review_email_send_permit('outbox',rid,rec.attempt_count,null,null,h2,85) is distinct from 'denied'
 then raise exception 'Legacy unbound permit accepted'; end if;
 if api.review_outbox_permit(rid,rec.attempt_count,rec.lease_until+interval '1 second',h2,85) is distinct from 'stale'
 then raise exception 'Stale lease permit accepted'; end if;
 if api.review_defer_outbox(rid,rec.attempt_count,rec.lease_until+interval '1 second','budget_exhausted') is distinct from 'stale'
 then raise exception 'Stale lease deferral accepted'; end if;
 if api.review_complete_outbox(rid,rec.attempt_count,rec.lease_until,'sent','unreserved-id',null,null) is distinct from false
 then raise exception 'Unreserved send completion accepted'; end if;
 if api.review_defer_outbox(rid,rec.attempt_count,rec.lease_until,'budget_exhausted') is distinct from 'deferred'
 then raise exception 'Pre-provider deferral RPC failed'; end if;
 if not exists(select 1 from public.email_deliveries x where x.id=rid and x.status='failed' and x.attempt_count=rec.attempt_count-1
   and x.lease_until is null and x.next_attempt_at>clock_timestamp())
 then raise exception 'Pre-provider deferral persisted state mismatch'; end if;
 if api.review_defer_outbox(rid,rec.attempt_count,rec.lease_until,'budget_exhausted') is distinct from 'stale'
 then raise exception 'Duplicate deferral accepted'; end if;
 if api.review_outbox_permit(rid,rec.attempt_count,rec.lease_until,h2,85) is distinct from 'stale'
 then raise exception 'Deferred lease permit accepted'; end if;
 -- A separate queued delivery is deferred when the dispatch flag is disabled.
 select delivery_id into strict rid from api.enqueue_email_delivery(u,'security_alert',gen_random_uuid(),null,null);
 select * into strict rec from api.lease_email_deliveries(10,120,5,true) x where x.id=rid;
 update public.service_feature_flags set enabled=false,updated_by=a where code='email_dispatch';
 if api.review_outbox_permit(rid,rec.attempt_count,rec.lease_until,h2,85) is distinct from 'disabled'
 then raise exception 'Disabled dispatch permit accepted'; end if;
 if api.review_defer_outbox(rid,rec.attempt_count,rec.lease_until,'disabled') is distinct from 'deferred'
 then raise exception 'Disabled dispatch deferral RPC failed'; end if;
 if not exists(select 1 from public.email_deliveries x where x.id=rid and x.attempt_count=0 and x.status='failed' and x.lease_until is null and x.next_attempt_at>clock_timestamp())
 then raise exception 'Disabled dispatch persisted state mismatch'; end if;
 -- Restore the synthetic dispatch flag before the actual service_role
 -- authorization checks. Otherwise the earlier disabled guard masks scope.
 update public.service_feature_flags set enabled=true,updated_by=a where code='email_dispatch';
 if not found then raise exception 'Dispatch flag missing during fixture reset'; end if;
 if not exists(select 1 from public.service_feature_flags where code='email_dispatch' and enabled is true)
 then raise exception 'Dispatch flag fixture reset failed'; end if;
 if (select count(*) from private.review_email_send_permits)<>2 then raise exception 'Denied permit consumed budget'; end if;
 if has_table_privilege('service_role','private.review_email_send_permits','SELECT,INSERT,UPDATE,DELETE')
 or has_function_privilege('anon','api.review_email_send_permit(text,uuid,integer,uuid,uuid,text,integer)','execute')
 or has_function_privilege('authenticated','api.review_email_send_permit(text,uuid,integer,uuid,uuid,text,integer)','execute')
 or has_function_privilege('anon','private.review_email_send_permit(text,uuid,integer,uuid,uuid,text,integer)','execute')
 or has_function_privilege('authenticated','private.review_email_send_permit(text,uuid,integer,uuid,uuid,text,integer)','execute')
 or not has_function_privilege('service_role','api.review_email_send_permit(text,uuid,integer,uuid,uuid,text,integer)','execute')
 or not has_function_privilege('service_role','private.review_email_send_permit(text,uuid,integer,uuid,uuid,text,integer)','execute')
 then raise exception 'Permit ACL mismatch'; end if;
 foreach sig in array array[
 'private.review_outbox_permit(uuid,integer,timestamptz,text,integer)','api.review_outbox_permit(uuid,integer,timestamptz,text,integer)',
 'private.review_defer_outbox(uuid,integer,timestamptz,text)','api.review_defer_outbox(uuid,integer,timestamptz,text)',
 'private.review_complete_outbox(uuid,integer,timestamptz,text,text,text,timestamptz)','api.review_complete_outbox(uuid,integer,timestamptz,text,text,text,timestamptz)'] loop
 if has_function_privilege('anon',sig,'execute') or has_function_privilege('authenticated',sig,'execute')
 or not has_function_privilege('service_role',sig,'execute') then raise exception 'Outbox lifecycle ACL mismatch: %',sig; end if;
 end loop;
end $fixture$;
-- Confirm actual service_role can call the wrapper without direct table access.
-- No extra permit may be allocated for an invalid scope.
set local role service_role;
do $acl$
begin
 if api.review_email_send_permit('admin',gen_random_uuid(),1,null,null,repeat('a',64),2) is distinct from 'denied'
 then raise exception 'Invalid service-role permit scope accepted'; end if;
 if api.review_outbox_permit(gen_random_uuid(),1,clock_timestamp()+interval '120 seconds',repeat('a',64),2) is distinct from 'stale'
 then raise exception 'Invalid service-role outbox lease accepted'; end if;
 if api.review_defer_outbox(gen_random_uuid(),1,clock_timestamp()+interval '120 seconds','disabled') is distinct from 'stale'
 then raise exception 'Invalid service-role outbox deferral accepted'; end if;
 if api.review_complete_outbox(gen_random_uuid(),1,clock_timestamp()+interval '120 seconds','sent','invalid-id',null,null) is distinct from false
 then raise exception 'Invalid service-role outbox completion accepted'; end if;
end $acl$;
reset role;
do $ledger$
begin
 if (select count(*) from private.review_email_send_permits)<>2
 then raise exception 'Invalid service-role requests consumed permits'; end if;
end $ledger$;
select 'PASS: review-only shared admin and outbox email attempt budget' as result;

select 'PASS: review-only lease-bound outbox permit completion and pre-provider deferral' as result;
