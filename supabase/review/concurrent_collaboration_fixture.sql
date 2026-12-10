-- CI disposable restored database only; previous email race fixture supplies admin.
do $fixture$
declare a uuid; s uuid; ch uuid; b uuid:='c3100000-0000-4000-8000-000000000001';
 c uuid:='c3100000-0000-4000-8000-000000000002'; sb uuid:='c3100000-0000-4000-8000-000000000003';
 sc uuid:='c3100000-0000-4000-8000-000000000004'; req uuid; bill uuid;
begin
 if current_database()<>'classtime_recovery_fixture' then raise exception 'Wrong collaboration fixture database'; end if;
 select user_id,session_id,id into strict a,s,ch from private.review_admin_email_challenges;
 if api.review_bind_admin_provider(a,s,ch,'race-admin-provider') is distinct from true then raise exception 'Admin binding failed'; end if;
 if private.review_finish_admin_delivery(a,s,ch,decode(repeat('ab',32),'hex'),true) is distinct from 'delivered' then raise exception 'Admin delivery failed'; end if;
 if private.review_consume_admin_challenge(a,s,ch,decode(repeat('ab',32),'hex'),true) is distinct from 'verified' then raise exception 'Admin proof failed'; end if;
 insert into auth.users(id,email,email_confirmed_at) values(b,'race-owner@example.invalid',now()),(c,'race-collaborator@example.invalid',now());
 insert into auth.sessions(id,user_id,created_at,updated_at) values(sb,b,now(),now()),(sc,c,now(),now());
 req:=private.review_request_teacher(b,sb);
 if private.review_decide_teacher(a,s,req,'approved') is distinct from 'approved' then raise exception 'Owner approval failed'; end if;
 insert into public.billing_accounts(scope,owner_user_id) values('individual',b) returning id into bill;
 insert into public.workspaces(billing_account_id,created_by,title) values(bill,b,'Concurrency-only course');
end $fixture$;
