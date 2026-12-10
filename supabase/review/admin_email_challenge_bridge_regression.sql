-- Test actual service role privileges and response contract in isolated DB.
create temporary table bridge_fixture(a uuid,b uuid,s uuid,s2 uuid,t uuid) on commit drop;
do $$
declare a uuid:=gen_random_uuid(); b uuid:=gen_random_uuid(); s uuid:=gen_random_uuid(); s2 uuid:=gen_random_uuid(); t uuid:=gen_random_uuid();
begin
 insert into auth.users(id,email,email_confirmed_at) values(a,'admin@example.invalid',now()),(b,'other@example.invalid',now());
 insert into auth.sessions(id,user_id,created_at,updated_at) values(s,a,now(),now()),(s2,a,now(),now()),(t,b,now(),now());
 insert into public.user_roles(user_id,role) values(a,'admin'),(b,'admin');
 insert into private.classroom_owner(owner_id) values(a);
 insert into bridge_fixture values(a,b,s,s2,t);
 if has_function_privilege('anon','api.review_admin_challenge_bridge(uuid,uuid,text,uuid,text,boolean)','execute')
 or has_function_privilege('authenticated','api.review_admin_challenge_bridge(uuid,uuid,text,uuid,text,boolean)','execute')
 or has_function_privilege('authenticated','private.review_admin_challenge_bridge(uuid,uuid,text,uuid,text,boolean)','execute')
 or has_function_privilege('anon','private.review_admin_challenge_bridge(uuid,uuid,text,uuid,text,boolean)','execute')
 or has_table_privilege('service_role','private.review_admin_email_challenges','SELECT,INSERT,UPDATE,DELETE')
 then raise exception 'Bridge ACL mismatch'; end if;
end $$;
grant select on bridge_fixture to service_role;
set local role service_role;
do $$
declare f bridge_fixture%rowtype; j jsonb; ch uuid; mac text:=repeat('ab',32);
begin
 select * into strict f from bridge_fixture;
 j:=api.review_admin_challenge_bridge(f.b,f.t,'reserve',null,null,null);
 if j is distinct from '{"status":"denied"}'::jsonb then raise exception 'Other admin reserved'; end if;
 j:=api.review_admin_challenge_bridge(f.a,f.t,'authorize',null,null,null);
 if j is distinct from '{"status":"denied"}'::jsonb then raise exception 'Wrong session authorized'; end if;
 j:=api.review_admin_challenge_bridge(f.a,f.s,'reserve',null,null,null);
 ch:=(j->>'challengeId')::uuid;
 if j->>'status' is distinct from 'reserved' or j->>'recipient' is distinct from 'admin@example.invalid'
 or j->>'actorId' is distinct from f.a::text or j->>'sessionId' is distinct from f.s::text
 or ch is null or j ? 'digest' then raise exception 'Reservation shape mismatch'; end if;
 j:=api.review_admin_challenge_bridge(f.a,f.s2,'reserve',null,null,null);
 if j->>'status' is distinct from 'cooldown' then raise exception 'Cooldown mapping failed'; end if;
 j:=api.review_admin_challenge_bridge(f.a,f.s,'finish',ch,mac,true);
 if j->>'status' is distinct from 'delivered' then raise exception 'Delivery bridge failed'; end if;
 j:=api.review_admin_challenge_bridge(f.a,f.s2,'read',ch,null,null);
 if j is distinct from '{"status":"unavailable"}'::jsonb then raise exception 'Cross-session read'; end if;
 j:=api.review_admin_challenge_bridge(f.a,f.s,'read',ch,null,null);
 if j->>'digest' is distinct from mac or j ? 'recipient' then raise exception 'Read shape mismatch'; end if;
 j:=api.review_admin_challenge_bridge(f.a,f.s,'consume',ch,mac,false);
 if j->>'status' is distinct from 'incorrect' then raise exception 'Wrong code bridge failed'; end if;
 j:=api.review_admin_challenge_bridge(f.a,f.s,'consume',ch,mac,true);
 if j->>'status' is distinct from 'verified' then raise exception 'Consume bridge failed'; end if;
 j:=api.review_admin_challenge_bridge(f.a,f.s,'proof',null,null,null);
 if j->>'status' is distinct from 'verified' then raise exception 'Proof bridge failed'; end if;
 if api.review_admin_challenge_bridge(f.a,f.s2,'proof',null,null,null) is distinct from '{"status":"unavailable"}'::jsonb
 or api.review_admin_challenge_bridge(f.b,f.t,'proof',null,null,null) is distinct from '{"status":"denied"}'::jsonb
 or api.review_admin_challenge_bridge(f.a,f.t,'proof',null,null,null) is distinct from '{"status":"denied"}'::jsonb
 or api.review_admin_challenge_bridge(null,null,'proof',null,null,null) is distinct from '{"status":"denied"}'::jsonb
 then raise exception 'Proof escaped identity/session scope'; end if;
 j:=api.review_admin_challenge_bridge(f.a,f.s,'consume',ch,mac,true);
 if j->>'status' is distinct from 'unavailable' then raise exception 'Replay accepted'; end if;
end $$;
reset role;
-- Exercise durable proof invalidation independent of the HTTP gate.
do $expiry$
declare f bridge_fixture%rowtype;
begin
 select * into strict f from bridge_fixture;
 update private.review_admin_email_proofs set verified_at=now()-interval '31 minutes',expires_at=now()-interval '1 minute' where session_id=f.s;
 if api.review_admin_challenge_bridge(f.a,f.s,'proof',null,null,null) is distinct from '{"status":"unavailable"}'::jsonb
 then raise exception 'Expired proof accepted'; end if;
 update private.review_admin_email_proofs set verified_at=now(),expires_at=now()+interval '15 minutes' where session_id=f.s;
 update auth.users set encrypted_password='synthetic-changed' where id=f.a;
 if api.review_admin_challenge_bridge(f.a,f.s,'proof',null,null,null) is distinct from '{"status":"unavailable"}'::jsonb
 then raise exception 'Password change retained proof'; end if;
 delete from auth.sessions where id=f.s;
 if api.review_admin_challenge_bridge(f.a,f.s,'proof',null,null,null) is distinct from '{"status":"denied"}'::jsonb
 then raise exception 'Revoked session retained proof'; end if;
end $expiry$;
select 'PASS: review-only admin challenge service-role RPC bridge' as result;
