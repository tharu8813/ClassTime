create temporary table teacher_bridge_fixture(a uuid,b uuid,c uuid,sa uuid,sb uuid,sc uuid) on commit drop;
do $$
declare a uuid:=gen_random_uuid(); b uuid:=gen_random_uuid(); c uuid:=gen_random_uuid();
 sa uuid:=gen_random_uuid(); sb uuid:=gen_random_uuid(); sc uuid:=gen_random_uuid();
begin
 insert into auth.users(id,email,email_confirmed_at) values(a,'admin@example.invalid',now()),(b,'teacher@example.invalid',now()),(c,'other@example.invalid',now());
 insert into auth.sessions(id,user_id,created_at,updated_at) values(sa,a,now(),now()),(sb,b,now(),now()),(sc,c,now(),now());
 insert into public.user_roles(user_id,role) values(a,'admin');
 insert into private.classroom_owner(owner_id) values(a);
 insert into teacher_bridge_fixture values(a,b,c,sa,sb,sc);
 if has_function_privilege('anon','api.review_teacher_bridge(uuid,uuid,text,uuid,uuid,text)','EXECUTE')
 or has_function_privilege('authenticated','api.review_teacher_bridge(uuid,uuid,text,uuid,uuid,text)','EXECUTE')
 or has_function_privilege('anon','private.review_teacher_bridge(uuid,uuid,text,uuid,uuid,text)','EXECUTE')
 or has_function_privilege('authenticated','private.review_teacher_bridge(uuid,uuid,text,uuid,uuid,text)','EXECUTE')
 or has_table_privilege('service_role','private.teacher_applications','INSERT,UPDATE,DELETE')
 then raise exception 'Teacher bridge ACL mismatch'; end if;
end $$;
grant select on teacher_bridge_fixture to service_role;
set local role service_role;
do $$
declare f teacher_bridge_fixture%rowtype; j jsonb; req uuid; ch uuid; mac text:=repeat('ab',32);
begin
 select * into strict f from teacher_bridge_fixture;
 j:=api.review_teacher_bridge(f.b,f.sb,'request',null,null,null);
 req:=(j->>'id')::uuid;
 if j->>'status' is distinct from 'pending' or req is null then raise exception 'Request bridge failed'; end if;
 j:=api.review_teacher_bridge(f.c,f.sc,'my_status',null,null,null);
 if j is distinct from '{"status":"none"}'::jsonb then raise exception 'Other application leaked'; end if;
 j:=api.review_teacher_bridge(f.b,f.sc,'my_status',null,null,null);
 if j->>'status' is distinct from 'denied' then raise exception 'Wrong session allowed'; end if;
 j:=api.review_teacher_bridge(f.a,f.sa,'decide',req,null,'approved');
 if j->>'status' is distinct from 'denied' then raise exception 'Password-only approval allowed'; end if;
 j:=api.review_admin_challenge_bridge(f.a,f.sa,'reserve',null,null,null);
 ch:=(j->>'challengeId')::uuid;
 j:=api.review_admin_challenge_bridge(f.a,f.sa,'finish',ch,mac,true);
 j:=api.review_admin_challenge_bridge(f.a,f.sa,'consume',ch,mac,true);
 if j->>'status' is distinct from 'verified' then raise exception 'Synthetic admin proof failed'; end if;
 j:=api.review_teacher_bridge(f.a,f.sa,'applications',null,null,null);
 if j->>'status' is distinct from 'ok' or jsonb_array_length(j->'items')<>1
 or j->'items'->0->>'id' is distinct from req::text or j->'items'->0 ? 'email'
 then raise exception 'Admin pending list mismatch'; end if;
 j:=api.review_teacher_bridge(f.a,f.sa,'decide',req,null,'approved');
 if j->>'status' is distinct from 'approved' then raise exception 'Approval bridge failed'; end if;
 j:=api.review_teacher_bridge(f.b,f.sb,'my_status',null,null,null);
 if j->>'teacherStatus' is distinct from 'active' then raise exception 'Own approval missing'; end if;
 j:=api.review_teacher_bridge(f.b,f.sb,'invite',gen_random_uuid(),f.c,null);
 if j->>'status' is distinct from 'unavailable' then raise exception 'Unowned course invitation allowed'; end if;
 j:=api.review_teacher_bridge(f.a,f.sa,'teacher_status',null,f.b,'suspended');
 if j->>'status' is distinct from 'suspended' then raise exception 'Suspend bridge failed'; end if;
 j:=api.review_teacher_bridge(f.b,f.sb,'inbox',null,null,null);
 if j->>'status' is distinct from 'denied' then raise exception 'Suspended inbox allowed'; end if;
end $$;
reset role;
select 'PASS: review-only teacher approval and collaboration service-role bridge' as result;
