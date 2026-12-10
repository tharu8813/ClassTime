-- The disposable bridge harness connects as the local superuser only to
-- switch roles. Creation, fixture checks and SECURITY DEFINER ownership
-- must still use the same postgres role as the other migration reviews.
do $harness$
begin
 if current_user <> 'postgres' or session_user <> 'supabase_admin'
 then raise exception 'Unexpected review execution identity'; end if;
 if exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
   where n.nspname='private' and p.proname in ('review_invalidate_admin_identity','review_invalidate_admin_role','review_invalidate_admin_owner','review_admin_challenge_bridge')
   and pg_get_userbyid(p.proowner)<>'postgres')
 then raise exception 'Review function owner changed'; end if;
end $harness$;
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
set local role postgres;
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
-- Seed disposable state directly, independent of cooldown, to exercise each
-- invalidation event. This helper exists only within the rollback transaction.
create function pg_temp.seed_admin_invalidation_fixture() returns uuid
language plpgsql security invoker set search_path='' as $seed$
declare f pg_temp.bridge_fixture%rowtype; rev uuid; ch uuid;
  t bigint:=floor(extract(epoch from clock_timestamp())*1000)::bigint;
begin
 select * into strict f from pg_temp.bridge_fixture;
 select revision into strict rev from private.review_admin_email_identities where user_id=f.a;
 insert into private.review_admin_email_proofs(session_id,user_id,email_sha256,verified_at,expires_at,email_revision)
 values(f.s2,f.a,sha256(convert_to('admin@example.invalid','UTF8')),clock_timestamp(),clock_timestamp()+interval '29 minutes',rev);
 insert into private.review_admin_email_challenges(user_id,session_id,email_revision,issued_at_ms,expires_at_ms,status,digest)
 values(f.a,f.s2,rev,t,t+300000,'delivered',decode(repeat('ab',32),'hex')) returning id into ch;
 if private.review_admin_verified(f.a,f.s2) is distinct from true then raise exception 'Fixture proof missing'; end if;
 return ch;
end $seed$;
create function pg_temp.assert_admin_invalidation_fixture(ch uuid) returns void
language plpgsql security invoker set search_path='' as $verify$
declare f pg_temp.bridge_fixture%rowtype;
begin
 select * into strict f from pg_temp.bridge_fixture;
 if private.review_admin_verified(f.a,f.s2) is distinct from false
 or exists(select 1 from private.review_admin_email_proofs where user_id=f.a)
 or not exists(select 1 from private.review_admin_email_challenges c
    join private.review_admin_email_identities i on i.user_id=c.user_id
    where c.id=ch and c.status='invalidated' and c.digest is null and c.email_revision<>i.revision)
 then raise exception 'Admin credential was not permanently invalidated'; end if;
end $verify$;

-- Real local Auth DB role, not postgres impersonating its code path.
create temporary table invalidation_challenge(id uuid) on commit drop;
insert into invalidation_challenge select pg_temp.seed_admin_invalidation_fixture();
do $acl$
declare sig text; role_name text;
begin
 foreach sig in array array['private.review_invalidate_admin_state(uuid)',
   'private.review_invalidate_admin_identity()','private.review_invalidate_admin_role()','private.review_invalidate_admin_owner()'] loop
   foreach role_name in array array['anon','authenticated','service_role','supabase_auth_admin'] loop
     if has_function_privilege(role_name,sig,'execute') then raise exception 'Invalidation function exposed: % %',role_name,sig; end if;
   end loop;
 end loop;
 if has_table_privilege('supabase_auth_admin','private.review_admin_email_challenges','SELECT,INSERT,UPDATE,DELETE')
 or has_table_privilege('supabase_auth_admin','private.review_admin_email_proofs','SELECT,INSERT,UPDATE,DELETE')
 or has_table_privilege('supabase_auth_admin','private.review_admin_email_identities','SELECT,INSERT,UPDATE,DELETE')
 then raise exception 'Auth role received direct credential table access'; end if;
end $acl$;
set local role supabase_auth_admin;
do $auth$
declare changed bigint;
begin
 if current_user <> 'supabase_auth_admin' then raise exception 'Auth role not active'; end if;
 update auth.users set banned_until=now()+interval '1 hour' where email='admin@example.invalid';
 get diagnostics changed=row_count;
 if changed<>1 then raise exception 'Ban fixture update did not run'; end if;
 update auth.users set banned_until=null where email='admin@example.invalid';
 get diagnostics changed=row_count;
 if changed<>1 then raise exception 'Unban fixture update did not run'; end if;
end $auth$;
set local role postgres;
select pg_temp.assert_admin_invalidation_fixture(id) from invalidation_challenge;
truncate invalidation_challenge;
insert into invalidation_challenge select pg_temp.seed_admin_invalidation_fixture();
set local role supabase_auth_admin;
do $auth$
declare changed bigint;
begin
 if current_user <> 'supabase_auth_admin' then raise exception 'Auth role not active'; end if;
 update auth.users set encrypted_password='synthetic-managed-auth-change' where email='admin@example.invalid';
 get diagnostics changed=row_count;
 if changed<>1 then raise exception 'Admin password fixture update did not run'; end if;
 -- Non-admin change must also succeed without private-table grants.
 update auth.users set encrypted_password='synthetic-normal-account-change' where email='other@example.invalid';
 get diagnostics changed=row_count;
 if changed<>1 then raise exception 'Normal password fixture update did not run'; end if;
end $auth$;
set local role postgres;
select pg_temp.assert_admin_invalidation_fixture(id) from invalidation_challenge;

-- Role and singleton changes must not resurrect earlier proofs after restoration.
do $changes$
declare f pg_temp.bridge_fixture%rowtype; ch uuid; n bigint;
begin
 select * into strict f from pg_temp.bridge_fixture;
 ch:=pg_temp.seed_admin_invalidation_fixture();
 select count(*) into n from private.review_admin_email_challenges where user_id=f.a;
 delete from public.user_roles where user_id=f.a and role='admin';
 insert into public.user_roles(user_id,role) values(f.a,'admin');
 perform pg_temp.assert_admin_invalidation_fixture(ch);
 if (select count(*) from private.review_admin_email_challenges where user_id=f.a)<>n then raise exception 'Role change reset issuance history'; end if;
 ch:=pg_temp.seed_admin_invalidation_fixture();
 update private.classroom_owner set owner_id=f.b;
 update private.classroom_owner set owner_id=f.a;
 perform pg_temp.assert_admin_invalidation_fixture(ch);
 ch:=pg_temp.seed_admin_invalidation_fixture();
 -- Unrelated account or no-op update must not invalidate the current admin.
 update auth.users set banned_until=now()+interval '1 hour' where id=f.b;
 update auth.users set email=email where id=f.a;
 if private.review_admin_verified(f.a,f.s2) is distinct from true
 or not exists(select 1 from private.review_admin_email_challenges where id=ch and status='delivered' and digest is not null)
 then raise exception 'Unrelated or no-op update destroyed admin credentials'; end if;
end $changes$;
select 'PASS: review-only managed Auth role and permanent admin credential invalidation' as result;
select 'PASS: review-only admin challenge service-role RPC bridge' as result;
