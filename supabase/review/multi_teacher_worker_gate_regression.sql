-- Exercise real existing RPCs with candidate predicates as service_role.
create temporary table cutover_fixture(a uuid,b uuid,c uuid,d uuid,sa uuid,sb uuid,sc uuid,sd uuid) on commit drop;
do $$
declare a uuid:=gen_random_uuid(); b uuid:=gen_random_uuid(); c uuid:=gen_random_uuid(); d uuid:=gen_random_uuid();
 sa uuid:=gen_random_uuid(); sb uuid:=gen_random_uuid(); sc uuid:=gen_random_uuid(); sd uuid:=gen_random_uuid();
 req uuid; outcome text;
begin
 insert into auth.users(id,email,email_confirmed_at) values(a,'admin@example.invalid',now()),(b,'owner@example.invalid',now()),
 (c,'collaborator@example.invalid',now()),(d,'legacy@example.invalid',now());
 insert into auth.sessions(id,user_id,created_at,updated_at) values(sa,a,now(),now()),(sb,b,now(),now()),(sc,c,now(),now()),(sd,d,now(),now());
 insert into public.user_roles(user_id,role) values(a,'admin'),(a,'teacher'),(d,'teacher');
 insert into private.classroom_owner(owner_id) values(a);
 insert into private.review_admin_email_proofs values(sa,a,sha256(convert_to('admin@example.invalid','UTF8')),now(),now()+interval '15 minutes');
 req:=private.review_request_teacher(b,sb);
 outcome:=private.review_decide_teacher(a,sa,req,'approved');
 if outcome is distinct from 'approved' then raise exception 'Owner approval failed'; end if;
 req:=private.review_request_teacher(c,sc);
 outcome:=private.review_decide_teacher(a,sa,req,'approved');
 if outcome is distinct from 'approved' then raise exception 'Collaborator approval failed'; end if;
 insert into cutover_fixture values(a,b,c,d,sa,sb,sc,sd);
 if has_function_privilege('anon','private.review_staff_scope(uuid,uuid,text)','execute')
 or has_function_privilege('authenticated','private.review_staff_scope(uuid,uuid,text)','execute')
 or has_function_privilege('authenticated','private.review_staff_active(uuid)','execute')
 or has_function_privilege('anon','api.create_workspace(uuid,text,text,text,uuid,jsonb,integer)','execute')
 or has_function_privilege('authenticated','api.list_workspaces(uuid,uuid,text,timestamptz,uuid,integer)','execute')
 then raise exception 'Candidate function exposed'; end if;
end $$;
grant select on cutover_fixture to service_role;

set local role service_role;
do $$
declare f cutover_fixture%rowtype; w uuid; w2 uuid; inv uuid; j jsonb; p text;
begin
 select * into strict f from cutover_fixture;
 if has_function_privilege('anon','api.review_worker_staff_access(uuid,uuid,uuid,text)','execute')
 or has_function_privilege('authenticated','api.review_worker_staff_access(uuid,uuid,uuid,text)','execute')
 or has_function_privilege('authenticated','private.review_worker_staff_access(uuid,uuid,uuid,text)','execute')
 then raise exception 'Worker permission RPC exposed'; end if;
 select x.id into strict w from api.create_workspace(f.b,'Owner') x;
 select x.id into strict w2 from api.create_workspace(f.c,'Separate') x;
 if api.review_worker_staff_access(f.b,f.sb,null,'staff') is distinct from true
 or api.review_worker_staff_access(f.a,f.sa,null,'staff') is distinct from false
 or api.review_worker_staff_access(f.d,f.sd,null,'staff') is distinct from false
 or api.review_worker_staff_access(f.b,f.sc,w,'read') is distinct from false
 or api.review_worker_staff_access(f.b,f.sb,w,'unknown') is distinct from false
 or api.review_worker_staff_access(f.b,f.sb,w,'staff') is distinct from false
 or api.review_worker_staff_access(f.b,f.sb,null,'read') is distinct from false
 or api.review_worker_staff_access(f.c,f.sc,w,'read') is distinct from false
 then raise exception 'Initial Worker gate mismatch'; end if;
 j:=api.review_teacher_bridge(f.b,f.sb,'invite',w,f.c,null);
 inv:=(j->>'id')::uuid;
 if j->>'status' is distinct from 'ok' or inv is null then raise exception 'Invite failed'; end if;
 if api.review_worker_staff_access(f.c,f.sc,w,'read') is distinct from false then raise exception 'Pending access'; end if;
 j:=api.review_teacher_bridge(f.c,f.sc,'respond',inv,null,'accepted');
 if j->>'status' is distinct from 'accepted' then raise exception 'Accept failed'; end if;
 foreach p in array array['read','edit','grade','enrollments'] loop
   if api.review_worker_staff_access(f.c,f.sc,w,p) is distinct from true then raise exception 'Missing scope %',p; end if;
 end loop;
 if api.review_worker_staff_access(f.c,f.sc,w,'owner') is distinct from false
 or api.review_worker_staff_access(f.b,f.sb,w2,'read') is distinct from false
 then raise exception 'Owner or course scope leaked'; end if;
 j:=api.review_teacher_bridge(f.b,f.sb,'end',inv,null,null);
 if j->>'status' is distinct from 'revoked' then raise exception 'Revoke failed'; end if;
 if api.review_worker_staff_access(f.c,f.sc,w,'edit') is distinct from false
 or api.review_worker_staff_access(f.c,f.sc,w2,'owner') is distinct from true
 then raise exception 'Revocation scope mismatch'; end if;
end $$;
reset role;
do $$
declare f cutover_fixture%rowtype; w uuid;
begin
 select * into strict f from cutover_fixture;
 select id into strict w from public.workspaces where created_by=f.b;
 delete from auth.sessions where id=f.sb;
 if api.review_worker_staff_access(f.b,f.sb,w,'owner') is distinct from false then raise exception 'Revoked session retained owner permission'; end if;
end $$;
select 'PASS: review-only live-session Worker staff authorization bridge' as result;
