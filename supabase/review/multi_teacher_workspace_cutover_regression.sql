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
 update public.profiles set display_name='Review Candidate' where id in (a,b,c,d);
 insert into cutover_fixture values(a,b,c,d,sa,sb,sc,sd);
 if has_function_privilege('anon','private.review_staff_scope(uuid,uuid,text)','execute')
 or has_function_privilege('authenticated','private.review_staff_scope(uuid,uuid,text)','execute')
 or has_function_privilege('authenticated','private.review_staff_active(uuid)','execute')
 or has_function_privilege('anon','api.create_workspace(uuid,text,text,text,uuid,jsonb,integer)','execute')
 or has_function_privilege('authenticated','api.list_workspaces(uuid,uuid,text,timestamptz,uuid,integer)','execute')
 then raise exception 'Candidate function exposed'; end if;
end $$;
grant select on cutover_fixture to service_role;
-- Bridge accepts verified actor/session. Its admin paths are not used here.
set local role service_role;
do $$
declare f cutover_fixture%rowtype; w uuid; w2 uuid; j jsonb; inv uuid; rev bigint; perms text[];
begin
 select * into strict f from cutover_fixture;
 if not private.is_service_admin(f.a) then raise exception 'Admin gate changed'; end if;
 begin perform api.create_workspace(f.a,'Admin not teacher approved'); raise exception 'Admin implicit teacher';
 exception when raise_exception then if sqlerrm<>'Teacher role required' then raise; end if; end;
 begin perform api.create_workspace(f.d,'Unapproved'); raise exception 'Legacy teacher created';
 exception when raise_exception then if sqlerrm<>'Teacher role required' then raise; end if; end;
 select x.id into strict w from api.create_workspace(f.b,'Owner course') x;
 select x.id into strict w2 from api.create_workspace(f.c,'Other course') x;
 if (select count(*) from api.list_workspaces(f.b))<>1
 or (select count(*) from api.list_workspaces(f.c))<>1
 or exists(select 1 from api.get_workspace(f.c,w))
 or exists(select 1 from api.get_workspace(f.b,w2)) then raise exception 'Initial listing isolation'; end if;
 -- Literal prefix discovery only returns eligible active teachers.
 j:=api.review_teacher_bridge(f.b,f.sb,'search_teachers',w,null,'review');
 if j is distinct from jsonb_build_object('status','ok','items',jsonb_build_array(jsonb_build_object('id',f.c,'display_name','Review Candidate'))) then raise exception 'Teacher discovery mismatch'; end if;
 if api.review_teacher_bridge(f.b,f.sb,'search_teachers',w,null,'%_')->'items' is distinct from '[]'::jsonb then raise exception 'Wildcard interpreted'; end if;
 if api.review_teacher_bridge(f.b,f.sb,'search_teachers',w,null,'R')->>'status' is distinct from 'invalid'
 or api.review_teacher_bridge(f.b,f.sb,'search_teachers',w,null,'a@b')->>'status' is distinct from 'invalid'
 or api.review_teacher_bridge(f.b,gen_random_uuid(),'search_teachers',w,null,'Review')->>'status' is distinct from 'denied'
 or api.review_teacher_bridge(f.c,f.sc,'search_teachers',w,null,'Review')->>'status' is distinct from 'denied'
 or api.review_teacher_bridge(f.d,f.sd,'search_teachers',w,null,'Review')->>'status' is distinct from 'denied' then raise exception 'Teacher discovery authorization mismatch'; end if;
 if api.review_teacher_bridge(f.b,f.sb,'course_roster',w,null,null) is distinct from '{"status":"ok","items":[],"nextCursor":null}'::jsonb
 or api.review_teacher_bridge(f.c,f.sc,'course_roster',w,null,null)->>'status' is distinct from 'denied'
 or api.review_teacher_bridge(f.b,gen_random_uuid(),'course_roster',w,null,null)->>'status' is distinct from 'denied'
 or api.review_teacher_bridge(f.b,f.sb,'course_roster',w,null,'bad')->>'status' is distinct from 'invalid'
 then raise exception 'Initial course roster mismatch'; end if;
 -- A pre-existing clone share is not an approved collaboration.
 insert into public.workspace_shares(workspace_id,grantee_user_id,granted_by,permission) values(w,f.c,f.b,'clone');
 if exists(select 1 from api.get_workspace(f.c,w)) then raise exception 'Legacy share auto-activated'; end if;
 j:=api.review_teacher_bridge(f.b,f.sb,'invite',w,f.c,null);
 inv:=(j->>'id')::uuid;
 if j->>'status' is distinct from 'ok' or inv is null then raise exception 'Invitation failed'; end if;
 if exists(select 1 from api.get_workspace(f.c,w)) then raise exception 'Pending invite granted access'; end if;
 j:=api.review_teacher_bridge(f.b,f.sb,'course_roster',w,null,null);
 if j->>'status' is distinct from 'ok' or jsonb_array_length(j->'items')<>1
 or j->'items'->0->>'id' is distinct from inv::text or j->'items'->0->>'invitee_id' is distinct from f.c::text
 or j->'items'->0->>'status' is distinct from 'pending' or j->'items'->0->>'eligible' is distinct from 'true'
 or j->'items'->0 ? 'email' or j->'nextCursor' is distinct from 'null'::jsonb
 then raise exception 'Pending roster mismatch'; end if;
 if api.review_teacher_bridge(f.b,f.sb,'course_roster',w,null,inv::text)->'items' is distinct from '[]'::jsonb then raise exception 'Roster cursor repeated row'; end if;
 if api.review_teacher_bridge(f.b,f.sb,'search_teachers',w,null,'Review')->'items' is distinct from '[]'::jsonb then raise exception 'Pending invite remained discoverable'; end if;
 j:=api.review_teacher_bridge(f.c,f.sc,'respond',inv,null,'accepted');
 if j->>'status' is distinct from 'accepted' then raise exception 'Acceptance failed'; end if;
 if api.review_teacher_bridge(f.b,f.sb,'course_roster',w,null,null)->'items'->0->>'status' is distinct from 'accepted'
 or api.review_teacher_bridge(f.c,f.sc,'course_roster',w,null,null)->>'status' is distinct from 'denied'
 then raise exception 'Accepted roster mismatch'; end if;
 if api.review_teacher_bridge(f.c,f.sc,'search_teachers',w,null,'Review')->>'status' is distinct from 'denied' or api.review_teacher_bridge(f.b,f.sb,'search_teachers',w,null,'Review')->'items' is distinct from '[]'::jsonb then raise exception 'Accepted collaboration discovery mismatch'; end if;
 select x.draft_revision,x.permissions into strict rev,perms from api.get_workspace(f.c,w) x;
 if perms is distinct from array['edit','grade']::text[]
 or (select count(*) from api.list_workspaces(f.c))<>2
 or not private.can_view_workspace_enrollments(w,f.c)
 or private.can_grade_workspace(w2,f.b) or private.is_workspace_owner(w,f.c)
 then raise exception 'Collaborator permission mismatch'; end if;
 perform api.update_workspace(f.c,w,rev,'{"title":"Collaborator edited"}'::jsonb);
 if not exists(select 1 from api.get_workspace(f.b,w) x where x.title='Collaborator edited')
 then raise exception 'Actual update RPC failed'; end if;
 begin perform api.trash_workspace(f.c,w); raise exception 'Collaborator trashed course';
 exception when raise_exception then if sqlerrm<>'Workspace unavailable' then raise; end if; end;
 j:=api.review_teacher_bridge(f.b,f.sb,'end',inv,null,null);
 if j->>'status' is distinct from 'revoked' then raise exception 'Revocation failed'; end if;
 if api.review_teacher_bridge(f.b,f.sb,'course_roster',w,null,null)->'items' is distinct from '[]'::jsonb then raise exception 'Revoked roster row persisted'; end if;
 if exists(select 1 from api.get_workspace(f.c,w)) or private.can_grade_workspace(w,f.c)
 or private.can_view_workspace_enrollments(w,f.c) then raise exception 'Revoked access survived'; end if;
 begin perform api.update_workspace(f.c,w,rev,'{"title":"Unauthorized"}'::jsonb); raise exception 'Revoked write accepted';
 exception when raise_exception then if sqlerrm<>'Workspace unavailable' then raise; end if; end;
end $$;
reset role;
do $$
declare f cutover_fixture%rowtype; outcome text; w uuid;
begin
 select * into strict f from cutover_fixture;
 select id into strict w from public.workspaces where created_by=f.b;
 outcome:=private.review_change_teacher_status(f.a,f.sa,f.b,'suspended');
 if outcome is distinct from 'suspended' then raise exception 'Suspension failed'; end if;
 if api.review_teacher_bridge(f.c,f.sc,'search_teachers',(select id from public.workspaces where created_by=f.c),null,'Review')->'items' is distinct from '[]'::jsonb then raise exception 'Suspended teacher remained discoverable'; end if;
 if private.can_read_workspace(w,f.b) or private.can_edit_workspace(w,f.b) or private.is_workspace_owner(w,f.b)
 then raise exception 'Suspended owner access survived'; end if;
end $$;
select 'PASS: review-only existing workspace RPC multi-teacher cutover' as result;
