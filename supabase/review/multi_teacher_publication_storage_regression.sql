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

-- Use the existing publication, enrollment, gradebook and storage RPCs as the server role.
set local role service_role;
do $$
declare f cutover_fixture%rowtype; w uuid; w2 uuid; bill uuid; bill2 uuid; inv uuid; j jsonb; r record;
  rev bigint; pub_rev bigint; grading_rev bigint; prob uuid; en uuid; snap uuid:=gen_random_uuid();
  file_req uuid:=gen_random_uuid(); private_req uuid:=gen_random_uuid(); student_req uuid:=gen_random_uuid();
  notice uuid; later_req uuid:=gen_random_uuid(); file_key text; private_key text; student_key text;
  h text:=repeat('a',64); hp text:=repeat('b',64); hs text:=repeat('c',64); code_hash text:=repeat('d',64);
begin
 select * into strict f from cutover_fixture;
 select x.id,x.draft_revision into strict w,rev from api.create_workspace(f.b,'Owner course') x;
 select x.id into strict w2 from api.create_workspace(f.c,'Separate course') x;
 select billing_account_id into strict bill from public.workspaces where id=w;
 select billing_account_id into strict bill2 from public.workspaces where id=w2;
 file_key:='workspaces/'||w||'/student/files/'||file_req;
 private_key:='published/'||w||'/'||snap||'/private/'||private_req;
 student_key:='published/'||w||'/'||snap||'/student/'||student_req;
 begin
   perform api.reserve_storage_object(f.c,file_req,'workspace_file',128,h,w,null,file_key);
   raise exception 'Uninvited storage reservation allowed';
 exception when raise_exception then if sqlerrm<>'Authorized workspace editor required' then raise; end if; end;
 begin
   perform api.get_workspace_gradebook(f.c,w); raise exception 'Uninvited gradebook allowed';
 exception when raise_exception then if sqlerrm<>'Authorized grader required' then raise; end if; end;
 j:=api.review_teacher_bridge(f.b,f.sb,'invite',w,f.c,null);
 inv:=(j->>'id')::uuid;
 if j->>'status' is distinct from 'ok' or inv is null then raise exception 'Invite failed'; end if;
 if private.can_access_storage_scope(f.c,'workspace_file',w,null,bill,true) then raise exception 'Pending storage access'; end if;
 j:=api.review_teacher_bridge(f.c,f.sc,'respond',inv,null,'accepted');
 if j->>'status' is distinct from 'accepted' then raise exception 'Accept failed'; end if;
 if not private.can_access_storage_scope(f.c,'grading',w,null,bill,true)
   or not private.can_access_storage_scope(f.c,'submission',w,null,bill,false)
   or private.can_access_storage_scope(f.c,'submission',w,null,bill,true)
   or private.can_access_storage_scope(f.c,'student_draft',w,null,bill,true)
   or private.can_access_storage_scope(f.c,'student_version',w,null,bill,true)
   or private.can_access_storage_scope(f.c,'workspace_file',w,null,bill2,true)
   or private.can_access_storage_scope(f.c,'unknown',w,null,bill,false)
   or private.can_access_storage_scope(f.c,'organization_logo',w,null,bill,true)
   or private.can_access_storage_scope(f.b,'workspace_file',w2,null,bill2,false)
   or private.can_access_storage_scope(f.a,'private_material',w,null,bill,false)
   or private.can_access_storage_scope(f.d,'private_material',w,null,bill,false)
 then raise exception 'Staff storage scope mismatch'; end if;
 select * into r from api.reserve_storage_object(f.c,file_req,'workspace_file',128,h,w,null,file_key);
 if r.status is distinct from 'reserved' then raise exception 'Collaborator reserve failed'; end if;
 select * into r from api.complete_storage_object(f.c,file_req,128,h);
 if r.status is distinct from 'ready' then raise exception 'Collaborator complete failed'; end if;
 select * into r from api.apply_draft_changes(f.c,w,rev,jsonb_build_array(
   jsonb_build_object('op','upsert','entity','lesson','legacyId','l1',
     'fields',jsonb_build_object('title','Lesson','position',1)),
   jsonb_build_object('op','upsert','entity','problem','legacyId','p1',
     'fields',jsonb_build_object('lessonLegacyId','l1','title','Problem','language','python','problemType','console','assessmentMode','learning','points',10,'position',1)),
   jsonb_build_object('op','upsert','entity','project_node','legacyId','n1',
     'fields',jsonb_build_object('problemLegacyId','p1','path','main.py','nodeType','file','objectRequestId',file_req))
 ));
 rev:=r.draft_revision; prob:=(r.id_map->>'problem:p1')::uuid;
 if prob is null or r.id_map->>'lesson:l1' is null or r.id_map->>'project_node:n1' is null
   or not exists(select 1 from public.problems p where p.id=prob and p.workspace_id=w and p.deleted_at is null)
   or not exists(select 1 from public.problem_project_nodes n where n.problem_id=prob and n.workspace_id=w
     and n.path='main.py' and n.object_key=file_key and n.sha256=h and n.size_bytes=128)
 then raise exception 'Collaborator draft sync failed to create expected entities'; end if;
 select p.grading_version into strict grading_rev from public.problems p where p.id=prob and p.workspace_id=w;
 perform api.reserve_storage_object(f.c,student_req,'publication_student',256,hs,w,null,student_key);
 perform api.complete_storage_object(f.c,student_req,256,hs);
 perform api.reserve_storage_object(f.c,private_req,'publication_private',256,hp,w,null,private_key);
 perform api.complete_storage_object(f.c,private_req,256,hp);
 select * into r from api.create_publication_snapshot(f.c,w,rev,student_key,hs,private_key,hp,
   jsonb_build_array(jsonb_build_object('problemId',prob,'gradingVersion',grading_rev)),array[file_key]);
 if r.id is distinct from snap or r.sealed_at is null then raise exception 'Collaborator snapshot failed'; end if;
 select * into r from api.set_publication_state(f.c,w,'publish',snap,false,true,null,null,null);
 if r.status is distinct from 'published' or r.approval_required is distinct from true or r.is_live is distinct from true
 then raise exception 'Collaborator publish or mandatory approval failed'; end if;
 pub_rev:=r.settings_revision;
 begin
   perform api.set_publication_state(f.b,w,'patch',null,false,false,null,null,pub_rev-1);
   raise exception 'Stale publication revision accepted';
 exception when raise_exception then if sqlerrm<>'Current workspace revision required' then raise; end if; end;
 perform api.issue_join_code(f.c,w,code_hash,null,true);
 -- Unapproved legacy teacher remains a student, not an authorized staff member.
 j:=api.join_publication(f.d,code_hash);
 en:=(j->'enrollment'->>'id')::uuid;
 if j->'enrollment'->>'status' is distinct from 'pending' or en is null then raise exception 'Student approval bypass'; end if;
 if exists(select 1 from api.get_storage_object_for_actor(f.d,student_req,false)) then raise exception 'Pending student read manifest'; end if;
 perform api.update_enrollment_status(f.c,w,en,'active');
 if not exists(select 1 from api.get_storage_object_for_actor(f.d,student_req,false))
 or not exists(select 1 from api.get_storage_object_for_actor(f.d,file_req,false))
 or exists(select 1 from api.get_storage_object_for_actor(f.d,private_req,false))
 or exists(select 1 from api.get_storage_object_for_actor(f.d,file_req,true))
 then raise exception 'Student fallback isolation mismatch'; end if;
 j:=api.get_workspace_gradebook(f.c,w);
 if j->>'workspaceId' is distinct from w::text then raise exception 'Collaborator gradebook failed'; end if;
 select x.id into strict notice from api.create_announcement(f.c,w,'Notice','Synthetic collaboration notice') x;
 if not exists(select 1 from api.review_storage_lookup(f.c,f.sc,private_req,false))
 or exists(select 1 from api.review_storage_lookup(f.c,f.sd,private_req,false))
 or exists(select 1 from api.review_storage_lookup(f.d,f.sd,private_req,false))
 or not exists(select 1 from api.review_storage_lookup(f.d,f.sd,student_req,false))
 or not exists(select 1 from api.review_current_student_manifest(f.b,f.sb,w,snap) x where x.student_manifest_key=student_key and x.student_manifest_sha256=hs)
 or not exists(select 1 from api.review_current_student_manifest(f.c,f.sc,w,snap))
 or exists(select 1 from api.review_current_student_manifest(f.d,f.sd,w,snap))
 or exists(select 1 from api.review_current_student_manifest(f.c,f.sc,w,gen_random_uuid()))
 then raise exception 'Review mixed storage or current manifest boundary failed'; end if;
 perform api.withdraw_announcement(f.c,w,notice);
 if not exists(select 1 from api.review_list_announcements(f.c,f.sc,w,50,null,null) x where x.id=notice and x.withdrawn_at is not null)
 or exists(select 1 from api.review_list_announcements(f.d,f.sd,w,50,null,null) x where x.id=notice)
 then raise exception 'Withdrawn notice scope failed'; end if;
 if not exists(select 1 from api.get_storage_object_for_actor(f.c,private_req,false)) then raise exception 'Collaborator private manifest denied'; end if;
 -- Reserve a separate object before revocation; completion must check new rights.
 perform api.reserve_storage_object(f.c,later_req,'workspace_file',32,repeat('e',64),w,null,
   'workspaces/'||w||'/student/files/'||later_req);
 j:=api.review_teacher_bridge(f.b,f.sb,'end',inv,null,null);
 if j->>'status' is distinct from 'revoked' then raise exception 'Revoke failed'; end if;
 if exists(select 1 from api.review_storage_lookup(f.c,f.sc,private_req,false))
 or exists(select 1 from api.review_current_student_manifest(f.c,f.sc,w,snap))
 or exists(select 1 from api.get_storage_object_for_actor(f.c,private_req,false))
 or exists(select 1 from api.get_storage_object_for_actor(f.c,later_req,true))
 then raise exception 'Revoked storage access survived'; end if;
 begin
   perform api.complete_storage_object(f.c,later_req,32,repeat('e',64)); raise exception 'Revoked completion accepted';
 exception when raise_exception then if sqlerrm<>'Authorized workspace editor required' then raise; end if; end;
 begin
   perform api.set_publication_state(f.c,w,'unpublish'); raise exception 'Revoked unpublish accepted';
 exception when raise_exception then if sqlerrm<>'Authorized workspace editor required' then raise; end if; end;
 begin
   perform api.get_workspace_gradebook(f.c,w); raise exception 'Revoked gradebook accepted';
 exception when raise_exception then if sqlerrm<>'Authorized grader required' then raise; end if; end;
 if not exists(select 1 from api.get_storage_object_for_actor(f.d,student_req,false))
 or exists(select 1 from api.get_storage_object_for_actor(f.d,private_req,false))
 or not exists(select 1 from api.get_storage_object_for_actor(f.b,private_req,false))
 then raise exception 'Revocation damaged student or owner access'; end if;
end $$;
reset role;
-- Verify every new mixed-access entry point for both untrusted client roles.
do $acl$
declare signature text;
begin
 foreach signature in array array['api.review_storage_lookup(uuid,uuid,uuid,boolean)',
   'api.review_current_student_manifest(uuid,uuid,uuid,uuid)',
   'private.review_current_student_manifest(uuid,uuid,uuid,uuid)',
   'api.review_list_announcements(uuid,uuid,uuid,integer,timestamptz,uuid)'] loop
   if has_function_privilege('anon',signature,'execute')
      or has_function_privilege('authenticated',signature,'execute')
      or not has_function_privilege('service_role',signature,'execute')
   then raise exception 'Mixed RPC ACL mismatch: %',signature; end if;
 end loop;
end $acl$;
select 'PASS: review-only publication enrollment gradebook storage and mixed access cutover' as result;
