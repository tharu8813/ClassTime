-- CI disposable restored database ONLY, not a migration.
-- Use fixed synthetic IDs for independent connections. The entire target DB
-- is dropped by the enclosing recovery rehearsal cleanup.
do $fixture$
declare a uuid; s uuid:='c3000000-0000-4000-8000-000000000001';
 u uuid:='c3000000-0000-4000-8000-000000000002'; ch uuid;
begin
 if current_database()<>'classtime_recovery_fixture' then raise exception 'Wrong concurrency fixture database'; end if;
 if exists(select 1 from private.review_email_send_permits) or exists(select 1 from public.email_deliveries)
 then raise exception 'Nonempty email fixture'; end if;
 select owner_id into strict a from private.classroom_owner;
 update auth.users set email='concurrent-admin@example.invalid',email_confirmed_at=now() where id=a;
 insert into auth.sessions(id,user_id,created_at,updated_at) values(s,a,now(),now());
 insert into auth.users(id,email,email_confirmed_at) values(u,'concurrent-student@example.invalid',now());
 update public.service_feature_flags set enabled=true,updated_by=a where code='email_dispatch';
 if not found then raise exception 'Missing email dispatch flag'; end if;
 ch:=private.review_reserve_admin_challenge(a,s);
 if ch is null then raise exception 'Missing admin challenge'; end if;
 perform * from api.enqueue_email_delivery(u,'security_alert','c3000000-0000-4000-8000-000000000003',null,null);
 perform * from api.enqueue_email_delivery(u,'security_alert','c3000000-0000-4000-8000-000000000004',null,null);
 perform * from api.review_lease_outbox(2,600,5,true);
 if (select count(*) from public.email_deliveries where status='sending')<>2 then raise exception 'Fixture leasing failed'; end if;
end $fixture$;
