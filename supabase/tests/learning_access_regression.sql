-- STEP 8-8 learning, account and access regression. No persistent fixtures.
do $$ declare u uuid; v uuid; x uuid; a uuid; w uuid; l uuid; pr uuid; other_l uuid; other_pr uuid; s uuid; old_s uuid; pub uuid; en uuid; en2 uuid; sub uuid; run uuid; rev bigint; k text; d text; d2 text; sm text; h text:=repeat('a',64); sid uuid; z record; n integer; begin begin
 insert into auth.users(id) values(gen_random_uuid()) returning id into u;
 insert into auth.users(id) values(gen_random_uuid()) returning id into v;
 insert into auth.users(id) values(gen_random_uuid()) returning id into x;
 insert into auth.sessions(id,user_id,not_after) values(gen_random_uuid(),v,now()+interval '1 day') returning id into sid;
 if not exists(select 1 from public.profiles where id=v) or not exists(select 1 from public.user_roles where user_id=v and role='student') then raise exception 'Auth trigger mismatch'; end if;
 execute 'set local role service_role';
 insert into public.user_roles(user_id,role) values(u,'teacher');
 insert into public.billing_accounts(scope,owner_user_id) values('individual',u) returning id into a;
 begin update public.billing_accounts set owner_user_id=x where id=a; raise exception 'Owner change allowed'; exception when raise_exception then if sqlerrm<>'Billing account identity is immutable' then raise; end if; end;
 insert into public.workspaces(billing_account_id,created_by,title,settings) values(a,u,'8-8 fixture','{"attemptLimit":1,"exhaustionAction":"practice"}') returning id into w;
 insert into public.lessons(workspace_id,title,position) values(w,'Lesson',0) returning id into l;
 insert into public.problems(workspace_id,lesson_id,title,problem_type,position,points) values(w,l,'Code','console',0,20) returning id into pr;
 insert into public.lessons(workspace_id,title,position) values(w,'Second lesson',1) returning id into other_l;
 insert into public.problems(workspace_id,lesson_id,title,problem_type,position,points) values(w,other_l,'Second code','console',0,10) returning id into other_pr;
 -- v2 publishes the first lesson; v3 replaces it with the second lesson; v4 returns both.
 for i in 1..4 loop
  s:=gen_random_uuid(); k:='published/'||w||'/'||s;
  insert into public.storage_objects(object_key,billing_account_id,workspace_id,request_id,purpose,reserved_bytes,reservation_expires_at) values(k||'/student/m',a,w,gen_random_uuid(),'publication_student',10,now()+interval '1 hour'),(k||'/private/m',a,w,gen_random_uuid(),'publication_private',10,now()+interval '1 hour');
  update public.storage_objects set status='ready',size_bytes=10,sha256=h where object_key in(k||'/student/m',k||'/private/m');
  select draft_revision into rev from public.workspaces where id=w;
  insert into public.publication_snapshots(id,workspace_id,version_number,source_draft_revision,created_by,student_manifest_key,student_manifest_sha256,private_manifest_key,private_manifest_sha256) values(s,w,i,rev,u,k||'/student/m',h,k||'/private/m',h);
  if i<>3 then
   insert into public.publication_snapshot_problems(workspace_id,snapshot_id,problem_id,grading_version) select w,s,pr,grading_version from public.problems where id=pr;
  end if;
  if i>=3 then
   insert into public.publication_snapshot_problems(workspace_id,snapshot_id,problem_id,grading_version) select w,s,other_pr,grading_version from public.problems where id=other_pr;
  end if;
  if i=1 then
   update public.problems set description='new revision' where id=pr;
   begin update public.publication_snapshots set sealed_at=now() where id=s; raise exception 'Stale snapshot sealed'; exception when raise_exception then if sqlerrm<>'Stale or missing draft revision' then raise; end if; end;
   continue;
  end if;
  update public.publication_snapshots set sealed_at=now() where id=s;
  if i=2 then
   old_s:=s;
   insert into public.publications(workspace_id,snapshot_id,status,published_at) values(w,s,'published',now()) returning id into pub;
   begin insert into public.join_codes(publication_id,code_digest,issued_by) values(pub,repeat('b',64),v); raise exception 'Student join code issuer'; exception when raise_exception then if sqlerrm<>'Authorized workspace editor required' then raise; end if; end;
   insert into public.join_codes(publication_id,code_digest,issued_by) values(pub,repeat('b',64),u);
   insert into public.enrollments(publication_id,workspace_id,student_id,status,approved_at) values(pub,w,v,'active',now()) returning id into en;
   insert into public.enrollments(publication_id,workspace_id,student_id,status,approved_at) values(pub,w,x,'active',now()) returning id into en2;
   d:='student-progress/'||w||'/'||en||'/'||pr||'/v1'; d2:='student-progress/'||w||'/'||en2||'/'||pr||'/v1';
   sub:=gen_random_uuid(); sm:='submissions/'||w||'/'||en||'/'||pr||'/'||sub||'/manifest';
   insert into public.storage_objects(object_key,billing_account_id,workspace_id,request_id,purpose,reserved_bytes,reservation_expires_at) values(d,a,w,gen_random_uuid(),'student_draft',10,now()+interval '1 hour'),(d2,a,w,gen_random_uuid(),'student_draft',10,now()+interval '1 hour'),(sm,a,w,gen_random_uuid(),'submission',10,now()+interval '1 hour');
   update public.storage_objects set status='ready',size_bytes=10,sha256=h where object_key in(d,d2,sm);
   begin insert into public.storage_object_dependencies values(sm,d2); raise exception 'Cross student dependency'; exception when raise_exception then if sqlerrm<>'Cross-student or cross-problem dependency denied' then raise; end if; end;
   insert into public.storage_object_dependencies values(sm,d);
   begin insert into public.student_progress(workspace_id,enrollment_id,problem_id,snapshot_id,draft_object_key,draft_sha256,draft_size_bytes) values(w,en,pr,s,d2,h,10); raise exception 'Cross student draft'; exception when raise_exception then if sqlerrm<>'Student file scope mismatch' then raise; end if; end;
   insert into public.student_progress(workspace_id,enrollment_id,problem_id,snapshot_id,draft_object_key,draft_sha256,draft_size_bytes) values(w,en,pr,s,d,h,10);
   insert into public.problem_attempts(workspace_id,enrollment_id,problem_id,snapshot_id,request_id,outcome,counted) values(w,en,pr,s,gen_random_uuid(),'failed',true);
   begin insert into public.problem_attempts(workspace_id,enrollment_id,problem_id,snapshot_id,request_id,outcome,counted) values(w,en,pr,s,gen_random_uuid(),'passed',true); raise exception 'Attempt cap bypass'; exception when raise_exception then if sqlerrm<>'Attempt limit exceeded' then raise; end if; end;
   insert into public.problem_attempts(workspace_id,enrollment_id,problem_id,snapshot_id,request_id,outcome,counted,practice) values(w,en,pr,s,gen_random_uuid(),'passed',false,true);
   if exists(select 1 from public.current_official_grades where enrollment_id=en) then raise exception 'Local attempt became official'; end if;
   begin insert into public.enrollment_problem_visibility(workspace_id,enrollment_id,problem_id,visible,changed_by) values(w,en,pr,false,v); raise exception 'Student visibility change'; exception when raise_exception then if sqlerrm<>'Authorized workspace editor required' then raise; end if; end;
   insert into public.enrollment_problem_visibility(workspace_id,enrollment_id,problem_id,visible,changed_by) values(w,en,pr,false,u);
   begin update public.student_progress set draft_revision=2 where enrollment_id=en and problem_id=pr; raise exception 'Hidden problem save'; exception when raise_exception then if sqlerrm<>'Current visible live problem required' then raise; end if; end;
   update public.enrollment_problem_visibility set visible=true where enrollment_id=en and problem_id=pr;
   insert into public.submissions(id,workspace_id,enrollment_id,problem_id,snapshot_id,request_id,manifest_object_key,manifest_sha256,size_bytes) values(sub,w,en,pr,s,gen_random_uuid(),sm,h,10);
   begin insert into public.storage_object_dependencies values(sm,k||'/student/m'); raise exception 'Final manifest mutable'; exception when raise_exception then if sqlerrm<>'Referenced manifest dependencies immutable' then raise; end if; end;
   insert into public.grading_runs(submission_id,request_id,source,grader_user_id,outcome,score,passed,engine_version) values(sub,gen_random_uuid(),'teacher_local',u,'completed',15,false,'test') returning id into run;
   insert into public.grades(submission_id,grading_run_id,source,recorded_by,score,passed) values(sub,run,'verified_run',u,15,false);
   update public.problems set points=30,grading_version=2 where id=pr;
  elsif i=3 then
   update public.publications set snapshot_id=s where id=pub;
   -- Hidden by selection, not deleted: the live membership changes but historical facts remain.
   if exists(select 1 from public.publication_snapshot_problems where snapshot_id=s and problem_id=pr)
      or not exists(select 1 from public.publication_snapshot_problems where snapshot_id=s and problem_id=other_pr) then
    raise exception 'Selected snapshot membership mismatch';
   end if;
   if not exists(select 1 from public.enrollments where id=en and publication_id=pub and status='active')
      or not exists(select 1 from public.join_codes where publication_id=pub and code_digest=repeat('b',64))
      or not exists(select 1 from public.student_progress where enrollment_id=en and problem_id=pr and snapshot_id=old_s and draft_object_key=d)
      or not exists(select 1 from public.submissions where id=sub and snapshot_id=old_s and manifest_object_key=sm)
      or not exists(select 1 from public.grades where submission_id=sub and score=15)
      or (select count(*) from public.problem_attempts where enrollment_id=en and problem_id=pr and counted)<>1 then
    raise exception 'Excluded lesson lost enrollment, code, progress, attempts, submission or grade';
   end if;
   if exists(select 1 from public.storage_cleanup_candidates where object_key in(d,sm)) then raise exception 'Excluded lesson referenced storage cleanup'; end if;
   begin
    update public.student_progress set snapshot_id=s,draft_revision=2 where enrollment_id=en and problem_id=pr;
    raise exception 'Excluded lesson accepted a new progress write';
   exception when raise_exception then if sqlerrm<>'Current visible live problem required' then raise; end if; end;
  else
   update public.publications set snapshot_id=s where id=pub;
   update public.student_progress set snapshot_id=s,draft_revision=2 where enrollment_id=en and problem_id=pr;
   select * into z from public.student_problem_summary where enrollment_id=en and problem_id=pr;
   if z.current_max_points<>30 or z.official_max_points<>20 or z.official_score<>15 or z.counted_attempts<>1 then raise exception 'Republication data loss'; end if;
   if not exists(select 1 from public.student_progress where enrollment_id=en and draft_object_key=d) or not exists(select 1 from public.submissions where id=sub and snapshot_id=old_s) or not exists(select 1 from public.enrollments where id=en and publication_id=pub and status='active') or not exists(select 1 from public.join_codes where publication_id=pub and code_digest=repeat('b',64)) then raise exception 'Student data loss'; end if;
   if exists(select 1 from public.storage_cleanup_candidates where object_key in(d,sm)) then raise exception 'Referenced storage cleanup'; end if;
  end if;
 end loop;
 delete from public.user_roles where user_id=v and role='student';
 if not exists(select 1 from public.enrollments where id=en and status='blocked') or not exists(select 1 from public.current_official_grades where enrollment_id=en and score=15) then raise exception 'Role revocation/data preservation mismatch'; end if;
 execute 'reset role';
 perform set_config('request.jwt.claim.sub',v::text,true);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',v,'role','authenticated','session_id',sid)::text,true);
 execute 'set local role authenticated';
 if (select count(*) from public.profiles where id in(u,v,x))<>1 then raise exception 'Profile RLS'; end if;
 begin perform 1 from public.problem_private_materials; raise exception 'Private data exposed'; exception when insufficient_privilege then null; end;
 begin perform 1 from public.grades; raise exception 'Grades exposed'; exception when insufficient_privilege then null; end;
 execute 'reset role';
 delete from auth.sessions where id=sid;
 execute 'set local role authenticated';
 if exists(select 1 from public.profiles where id=v) then raise exception 'Revoked session accepted'; end if;
 execute 'reset role';
 raise exception using errcode='ZX001',message='rollback fixture';
 exception when sqlstate 'ZX001' then null; end;
end $$;
select 'learning and access regression passed' as result;
