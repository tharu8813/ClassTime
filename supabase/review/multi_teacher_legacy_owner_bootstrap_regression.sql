-- CI restored legacy snapshot only. Synthetic approval reference and proof.
do $test$
declare a uuid; other uuid; w uuid; student uuid; en uuid; req uuid; priv uuid;
 s uuid:=gen_random_uuid(); ref uuid:=gen_random_uuid(); ch uuid; r text;
begin
 if current_database()<>'classtime_recovery_fixture' then raise exception 'Wrong bootstrap fixture database'; end if;
 select owner_id into strict a from private.classroom_owner;
 select id,workspace_id,student_id into strict en,w,student from public.enrollments;
 select grantee_user_id into strict other from public.workspace_shares where workspace_id=w;
 select request_id into strict req from public.storage_objects where object_key like 'published/%/student/%';
 select request_id into strict priv from public.storage_objects where object_key like 'published/%/private/%';
 if private.review_bootstrap_legacy_owner(a,s,ref) is distinct from false then raise exception 'Unverified bootstrap accepted'; end if;
 update auth.users set email='legacy-bootstrap@example.invalid',email_confirmed_at=now() where id=a;
 insert into auth.sessions(id,user_id,created_at,updated_at) values(s,a,now(),now());
 if private.review_bootstrap_legacy_owner(a,s,ref) is distinct from false then raise exception 'Bootstrap without additional proof accepted'; end if;
 if api.review_teacher_bridge(a,s,'my_status',null,null,null) is distinct from '{"status":"legacy_owner","teacherStatus":"awaiting_review"}'::jsonb then raise exception 'Unapproved singleton status mismatch'; end if;
 -- Exercise the reviewed challenge lifecycle with synthetic provider metadata.
 update public.service_feature_flags set enabled=true,updated_by=a where code='email_dispatch';
 ch:=private.review_reserve_admin_challenge(a,s);
 r:=api.review_email_send_permit('admin',ch,1,a,s,encode(sha256(convert_to('legacy-bootstrap@example.invalid','UTF8')),'hex'),85);
 if r is distinct from 'allowed' then raise exception 'Bootstrap test permit denied'; end if;
 if api.review_bind_admin_provider(a,s,ch,'fixture-bootstrap-provider') is distinct from true then raise exception 'Bootstrap test provider binding failed'; end if;
 if private.review_finish_admin_delivery(a,s,ch,decode(repeat('ab',32),'hex'),true) is distinct from 'delivered' then raise exception 'Bootstrap fixture delivery failed'; end if;
 if private.review_consume_admin_challenge(a,s,ch,decode(repeat('ab',32),'hex'),true) is distinct from 'verified' then raise exception 'Bootstrap fixture proof failed'; end if;
 if private.review_bootstrap_legacy_owner(other,s,ref) is distinct from false or private.review_bootstrap_legacy_owner(a,s,null) is distinct from false then raise exception 'Invalid bootstrap identity or reference accepted'; end if;
 if api.review_teacher_bridge(a,s,'request',null,null,null)->>'status' is distinct from 'conflict' then raise exception 'Normal self-approval request opened'; end if;
 if private.review_bootstrap_legacy_owner(a,s,ref) is distinct from true then raise exception 'Explicit fixture bootstrap failed'; end if;
 if api.review_teacher_bridge(a,s,'my_status',null,null,null) is distinct from '{"status":"legacy_owner","teacherStatus":"active"}'::jsonb then raise exception 'Approved singleton status mismatch'; end if;
 if api.review_teacher_bridge(a,gen_random_uuid(),'my_status',null,null,null)->>'status' is distinct from 'denied' then raise exception 'Invalid session status leaked'; end if;
 if private.review_staff_active(a) is distinct from true or private.review_worker_staff_access(a,s,w,'owner') is distinct from true
 or private.review_staff_active(other) or private.review_staff_scope(w,other,'read') then raise exception 'Bootstrap scope mismatch'; end if;
 if private.review_bootstrap_legacy_owner(a,s,gen_random_uuid()) is distinct from false then raise exception 'Second bootstrap accepted'; end if;
 if exists(select 1 from private.approved_teachers) or exists(select 1 from private.teacher_applications)
 or exists(select 1 from private.classroom_teacher_invitations) then raise exception 'Bootstrap fabricated ordinary approval'; end if;
 if (select count(*) from public.audit_logs where action='teacher.legacy_owner.bootstrap' and request_id=ref and actor_kind='system' and actor_user_id is null)<>1 then raise exception 'Bootstrap audit mismatch'; end if;
 if (select count(*) from api.get_storage_object_for_actor(a,priv,false))<>1 then raise exception 'Legacy owner lost private manifest'; end if;
 perform * from api.update_enrollment_status(a,w,en,'active');
 if (select count(*) from api.get_student_lesson(student,en))<>1
 or (select count(*) from api.get_storage_object_for_actor(student,req,false))<>1
 or exists(select 1 from api.get_storage_object_for_actor(student,priv,false)) then raise exception 'Student access regression'; end if;
 -- Compare actual legacy student and teacher API responses after the owner
 -- transition. This fixture is populated before the candidate DDL.
 perform pg_temp.verify_migration_learning();
 -- Assignment removal and restoration must not revive retired approval.
 delete from private.classroom_owner where owner_id=a;
 insert into private.classroom_owner(owner_id) values(a);
 if private.review_staff_active(a) or private.review_staff_scope(w,a,'owner')
 or not exists(select 1 from private.review_legacy_owner_approval where user_id=a and revoked_at is not null) then raise exception 'Retired bootstrap revived'; end if;
 if has_function_privilege('service_role','private.review_bootstrap_legacy_owner(uuid,uuid,uuid)','execute')
 or has_function_privilege('authenticated','private.review_bootstrap_legacy_owner(uuid,uuid,uuid)','execute')
 or has_function_privilege('anon','private.review_bootstrap_legacy_owner(uuid,uuid,uuid)','execute')
 or has_table_privilege('service_role','private.review_legacy_owner_approval','SELECT,INSERT,UPDATE,DELETE')
 then raise exception 'Bootstrap ACL exposed'; end if;
 if api.review_teacher_bridge(a,s,'my_status',null,null,null) is distinct from '{"status":"legacy_owner","teacherStatus":"revoked"}'::jsonb then raise exception 'Retired singleton status mismatch'; end if;
end $test$;
set local role service_role;
do $acl$
begin
 begin
   perform private.review_bootstrap_legacy_owner(gen_random_uuid(),gen_random_uuid(),gen_random_uuid());
   raise exception 'Service role executed bootstrap';
 exception when insufficient_privilege then null; end;
end $acl$;
reset role;
select 'PASS: explicit legacy owner bootstrap, existing course/student access, retirement and denied service role' as result;
