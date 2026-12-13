-- Phase 6D integrity and security regression for online learning, submission and grading (rolled back completely).
-- Synthetic users only (no personal data). Run only on a disposable local stack (CI cloud-database-replay), never on a
-- shared or remote database: identity sequences advance even though every row is rolled back.
-- Checks guarantees that hold before and after Phase 6A adds api.* learning RPCs:
--  A. student-reported scores never become official grades
--  B. deadlines use the server clock (client-supplied submitted_at is overwritten)
--  C. submissions/grades/grading_runs/test results/attempts/feedback are append-only, even for service_role
--  D. editing after submission never changes the sealed submission manifest
--  E. only authorised graders record runs/grades, within the published maximum, verified grades match their run
--  F. authenticated clients read none of the learning/grading tables (hidden test results included)
--  G. students cannot read other students' drafts/submissions or private/test/grading objects
--  H. SHA-256 dedup never hands one student another student's draft or submission object
do $$
declare
  u uuid; v uuid; x uuid; y uuid; sid uuid;
  a uuid; w uuid; l uuid; pr uuid; s uuid := gen_random_uuid(); pub uuid; en uuid; en2 uuid; rev bigint;
  k text;
  sub uuid := gen_random_uuid(); sub2 uuid := gen_random_uuid(); sub3 uuid := gen_random_uuid();
  run uuid; failed_run uuid; rr uuid;
  d text; d_new text; d2 text; sm text; sm2 text; sm3 text; gk text; pm text; tk text;
  rq_d uuid := gen_random_uuid(); rq_d_new uuid := gen_random_uuid(); rq_d2 uuid := gen_random_uuid();
  rq_sm uuid := gen_random_uuid(); rq_sm2 uuid := gen_random_uuid(); rq_sm3 uuid := gen_random_uuid();
  rq_gk uuid := gen_random_uuid(); rq_pm uuid := gen_random_uuid(); rq_tk uuid := gen_random_uuid(); rq_pp uuid;
  h text := repeat('a', 64);
  h_d text := repeat('d', 64); h_d_new text := repeat('c', 64); h_d2 text := repeat('e', 64);
  h_sm text := repeat('f', 64); h_sm2 text := repeat('0', 64); h_sm3 text := repeat('1', 64);
  t text; z record; r record; n integer; ts timestamptz; leak text := 'Dedup leaked another student object';
begin
 begin
  insert into auth.users(id) values(gen_random_uuid()) returning id into u;   -- teacher (owner)
  insert into auth.users(id) values(gen_random_uuid()) returning id into v;   -- student A
  insert into auth.users(id) values(gen_random_uuid()) returning id into x;   -- student B
  insert into auth.users(id) values(gen_random_uuid()) returning id into y;   -- unrelated teacher
  insert into auth.sessions(id,user_id,not_after) values(gen_random_uuid(),v,now()+interval '1 day') returning id into sid;
  -- 비공개 운영 정책(20261210) 이후에는 강의를 편집·채점하는 교사가 지정 교사여야 한다. 표가 없는 이전 단계 재생에서는 건너뛴다.
  -- 무관한 교사 y는 지정 교사가 아니므로 아래의 권한 거부 검증은 그대로 유지된다.
  if to_regclass('private.classroom_owner') is not null then
   execute 'insert into private.classroom_owner(owner_id) values($1) on conflict (singleton) do update set owner_id=excluded.owner_id' using u;
  end if;
  execute 'set local role service_role';
  insert into public.user_roles(user_id,role) values(u,'teacher'),(y,'teacher');
  insert into public.billing_accounts(scope,owner_user_id) values('individual',u) returning id into a;
  insert into public.workspaces(billing_account_id,created_by,title,settings) values(a,u,'6D fixture','{"attemptLimit":2,"exhaustionAction":"practice"}') returning id into w;
  insert into public.lessons(workspace_id,title,position) values(w,'Lesson',0) returning id into l;
  insert into public.problems(workspace_id,lesson_id,title,problem_type,position,points) values(w,l,'Code','console',0,20) returning id into pr;

  -- Sealed, live publication with two active students.
  k := 'published/'||w||'/'||s;
  rq_pp := gen_random_uuid();
  insert into public.storage_objects(object_key,billing_account_id,workspace_id,request_id,purpose,reserved_bytes,reservation_expires_at) values
   (k||'/student/m',a,w,gen_random_uuid(),'publication_student',10,now()+interval '1 hour'),
   (k||'/private/m',a,w,rq_pp,'publication_private',10,now()+interval '1 hour');
  update public.storage_objects set status='ready',size_bytes=10,sha256=h where object_key in(k||'/student/m',k||'/private/m');
  select draft_revision into rev from public.workspaces where id=w;
  insert into public.publication_snapshots(id,workspace_id,version_number,source_draft_revision,created_by,student_manifest_key,student_manifest_sha256,private_manifest_key,private_manifest_sha256)
   values(s,w,1,rev,u,k||'/student/m',h,k||'/private/m',h);
  insert into public.publication_snapshot_problems(workspace_id,snapshot_id,problem_id,grading_version) select w,s,pr,grading_version from public.problems where id=pr;
  update public.publication_snapshots set sealed_at=now() where id=s;
  insert into public.publications(workspace_id,snapshot_id,status,published_at) values(w,s,'published',now()) returning id into pub;
  -- 교사 승인 정책: 수강은 대기로 만든 뒤 승인한다(직접 active 삽입은 guard_enrollment가 거부).
  insert into public.enrollments(publication_id,workspace_id,student_id,status) values(pub,w,v,'pending') returning id into en;
  insert into public.enrollments(publication_id,workspace_id,student_id,status) values(pub,w,x,'pending') returning id into en2;
  update public.enrollments set status='active',approved_at=now() where id in (en,en2);

  -- Storage objects: drafts, submission manifests, and teacher-only objects.
  d := 'student-progress/'||w||'/'||en||'/'||pr||'/'||rq_d;
  d_new := 'student-progress/'||w||'/'||en||'/'||pr||'/'||rq_d_new;
  d2 := 'student-progress/'||w||'/'||en2||'/'||pr||'/'||rq_d2;
  sm := 'submissions/'||w||'/'||en||'/'||pr||'/'||sub||'/'||rq_sm;
  sm2 := 'submissions/'||w||'/'||en||'/'||pr||'/'||sub2||'/'||rq_sm2;
  sm3 := 'submissions/'||w||'/'||en2||'/'||pr||'/'||sub3||'/'||rq_sm3;
  pm := 'workspaces/'||w||'/private/materials/'||rq_pm;
  tk := 'workspaces/'||w||'/private/tests/'||rq_tk;
  insert into public.storage_objects(object_key,billing_account_id,workspace_id,request_id,purpose,reserved_bytes,reservation_expires_at) values
   (d,a,w,rq_d,'student_draft',10,now()+interval '1 hour'),
   (d_new,a,w,rq_d_new,'student_draft',10,now()+interval '1 hour'),
   (d2,a,w,rq_d2,'student_draft',10,now()+interval '1 hour'),
   (sm,a,w,rq_sm,'submission',10,now()+interval '1 hour'),
   (sm2,a,w,rq_sm2,'submission',10,now()+interval '1 hour'),
   (sm3,a,w,rq_sm3,'submission',10,now()+interval '1 hour'),
   (pm,a,w,rq_pm,'private_material',10,now()+interval '1 hour'),
   (tk,a,w,rq_tk,'test',10,now()+interval '1 hour');
  update public.storage_objects set status='ready',size_bytes=10,sha256=case object_key
   when d then h_d when d_new then h_d_new when d2 then h_d2 when sm then h_sm when sm2 then h_sm2 when sm3 then h_sm3 else h end
   where object_key in(d,d_new,d2,sm,sm2,sm3,pm,tk);
  insert into public.storage_object_dependencies values(sm,d),(sm2,d),(sm3,d2);
  insert into public.student_progress(workspace_id,enrollment_id,problem_id,snapshot_id,draft_object_key,draft_sha256,draft_size_bytes) values
   (w,en,pr,s,d,h_d,10),(w,en2,pr,s,d2,h_d2,10);

  -- A. Student-reported scores are learning data only.
  begin
   insert into public.problem_attempts(workspace_id,enrollment_id,problem_id,snapshot_id,request_id,outcome,counted,reported_score) values(w,en,pr,s,gen_random_uuid(),'passed',true,21);
   raise exception 'Reported score above maximum accepted';
  exception when raise_exception then if sqlerrm<>'Reported score exceeds maximum' then raise; end if; end;
  insert into public.problem_attempts(workspace_id,enrollment_id,problem_id,snapshot_id,request_id,outcome,counted,reported_score) values
   (w,en,pr,s,gen_random_uuid(),'passed',true,20),(w,en,pr,s,gen_random_uuid(),'passed',true,20);
  begin
   insert into public.problem_attempts(workspace_id,enrollment_id,problem_id,snapshot_id,request_id,outcome,counted,reported_score) values(w,en,pr,s,gen_random_uuid(),'passed',true,20);
   raise exception 'Attempt cap bypass';
  exception when raise_exception then if sqlerrm<>'Attempt limit exceeded' then raise; end if; end;
  begin
   insert into public.problem_attempts(workspace_id,enrollment_id,problem_id,snapshot_id,request_id,outcome,counted,practice,reported_score) values(w,en,pr,s,gen_random_uuid(),'passed',false,true,20);
   raise exception 'Practice score accepted';
  exception when raise_exception then if sqlerrm<>'Practice cannot record a score' then raise; end if; end;
  if exists(select 1 from public.grades g join public.submissions x2 on x2.id=g.submission_id where x2.enrollment_id=en)
     or exists(select 1 from public.current_official_grades where enrollment_id=en)
     or exists(select 1 from public.student_problem_summary where enrollment_id=en and official_score is not null) then
   raise exception 'Reported score became official';
  end if;

  -- B. Server clock decides deadlines; the client-supplied submitted_at is ignored.
  begin
   insert into public.problem_deadlines(workspace_id,publication_id,problem_id,due_at,updated_by) values(w,pub,pr,now()+interval '1 day',v);
   raise exception 'Student set deadline';
  exception when raise_exception then if sqlerrm<>'Authorized teacher required' then raise; end if; end;
  insert into public.problem_deadlines(workspace_id,publication_id,problem_id,due_at,updated_by) values(w,pub,pr,now()+interval '1 day',u);
  insert into public.submissions(id,workspace_id,enrollment_id,problem_id,snapshot_id,request_id,manifest_object_key,manifest_sha256,size_bytes,submitted_at)
   values(sub,w,en,pr,s,gen_random_uuid(),sm,h_sm,10,now()-interval '30 days');
  select submitted_at into ts from public.submissions where id=sub;
  if ts<>now() then raise exception 'Client submitted_at trusted'; end if;
  -- A submission manifest outside the student's own scope is rejected (deadline still open here).
  begin
   insert into public.submissions(workspace_id,enrollment_id,problem_id,snapshot_id,request_id,manifest_object_key,manifest_sha256,size_bytes)
    values(w,en,pr,s,gen_random_uuid(),sm3,h_sm3,10);
   raise exception 'Foreign manifest accepted';
  exception when raise_exception then if sqlerrm<>'Student file scope mismatch' then raise; end if;
   when check_violation then null; end;
  update public.problem_deadlines set due_at=now()-interval '1 minute',updated_by=u where publication_id=pub and problem_id=pr;
  begin
   insert into public.submissions(id,workspace_id,enrollment_id,problem_id,snapshot_id,request_id,manifest_object_key,manifest_sha256,size_bytes,submitted_at)
    values(sub3,w,en2,pr,s,gen_random_uuid(),sm3,h_sm3,10,now()-interval '2 days');
   raise exception 'Late submission accepted with forged clock';
  exception when raise_exception then if sqlerrm<>'Submission deadline passed' then raise; end if; end;
  begin
   insert into public.submissions(id,workspace_id,enrollment_id,problem_id,snapshot_id,request_id,manifest_object_key,manifest_sha256,size_bytes)
    values(sub2,w,en,pr,s,gen_random_uuid(),sm2,h_sm2,10);
   raise exception 'Late submission accepted';
  exception when raise_exception then if sqlerrm<>'Submission deadline passed' then raise; end if; end;
  begin
   insert into public.resubmission_requests(submission_id,requested_by,message) values(sub,v,'self-granted');
   raise exception 'Student opened own resubmission request';
  exception when raise_exception then if sqlerrm<>'Authorized grader required' then raise; end if; end;
  insert into public.resubmission_requests(submission_id,requested_by,message) values(sub,u,'please fix') returning id into rr;
  insert into public.submissions(id,workspace_id,enrollment_id,problem_id,snapshot_id,request_id,manifest_object_key,manifest_sha256,size_bytes)
   values(sub2,w,en,pr,s,gen_random_uuid(),sm2,h_sm2,10);
  if not exists(select 1 from public.resubmission_requests where id=rr and fulfilled_by=sub2 and closed_at is not null) then raise exception 'Resubmission request not closed'; end if;
  -- Another student's open request never exempts student B.
  begin
   insert into public.submissions(id,workspace_id,enrollment_id,problem_id,snapshot_id,request_id,manifest_object_key,manifest_sha256,size_bytes)
    values(sub3,w,en2,pr,s,gen_random_uuid(),sm3,h_sm3,10);
   raise exception 'Cross-student deadline exemption';
  exception when raise_exception then if sqlerrm<>'Submission deadline passed' then raise; end if; end;

  -- D. Editing after submission moves only the draft pointer; the sealed manifest is untouched.
  update public.student_progress set draft_object_key=d_new,draft_sha256=h_d_new,draft_revision=draft_revision+1 where enrollment_id=en and problem_id=pr;
  if not exists(select 1 from public.submissions where id=sub and manifest_object_key=sm and manifest_sha256=h_sm and size_bytes=10)
     or (select count(*) from public.storage_object_dependencies where parent_key=sm)<>1
     or not exists(select 1 from public.storage_object_dependencies where parent_key=sm and child_key=d) then
   raise exception 'Submitted manifest changed after edit';
  end if;
  begin
   insert into public.storage_object_dependencies values(sm,d_new);
   raise exception 'Sealed manifest accepted new file';
  exception when raise_exception then if sqlerrm<>'Referenced manifest dependencies immutable' then raise; end if; end;
  begin
   update public.student_progress set draft_object_key=d2,draft_sha256=h_d2,draft_revision=draft_revision+1 where enrollment_id=en and problem_id=pr;
   raise exception 'Draft pointed at another student';
  exception when raise_exception then if sqlerrm<>'Student file scope mismatch' then raise; end if;
   when check_violation then null; end;
  begin
   update public.student_progress set draft_revision=draft_revision+5 where enrollment_id=en and problem_id=pr;
   raise exception 'Draft revision skipped';
  exception when raise_exception then if sqlerrm<>'Draft revision conflict' then raise; end if; end;

  -- E. Only authorised graders, within the published maximum; verified grades must equal their run.
  foreach t in array array['student','other_teacher'] loop
   begin
    insert into public.grading_runs(submission_id,request_id,source,grader_user_id,outcome,score,passed,engine_version)
     values(sub,gen_random_uuid(),'teacher_local',case t when 'student' then v else y end,'completed',20,true,'6d');
    raise exception 'Unauthorised grader accepted (%)',t;
   exception when raise_exception then if sqlerrm<>'Authorized grader required' then raise; end if; end;
  end loop;
  begin
   insert into public.grading_runs(submission_id,request_id,source,grader_user_id,outcome,score,passed,engine_version) values(sub,gen_random_uuid(),'teacher_local',u,'completed',25,true,'6d');
   raise exception 'Score above maximum accepted';
  exception when raise_exception then if sqlerrm<>'Score exceeds published maximum' then raise; end if; end;
  insert into public.grading_runs(submission_id,request_id,source,grader_user_id,outcome,score,passed,engine_version) values(sub,gen_random_uuid(),'teacher_local',u,'completed',15,false,'6d') returning id into run;
  insert into public.grading_runs(submission_id,request_id,source,grader_user_id,outcome,engine_version) values(sub,gen_random_uuid(),'teacher_local',u,'failed','6d') returning id into failed_run;
  insert into public.grading_test_results(grading_run_id,test_ref,visibility,outcome,earned_points,max_points) values
   (run,'tc-public','public','passed',5,5),(run,'tc-hidden','hidden','failed',0,15);
  gk := 'grading/'||sub||'/'||run||'/private/'||rq_gk;
  insert into public.storage_objects(object_key,billing_account_id,workspace_id,request_id,purpose,reserved_bytes,reservation_expires_at) values(gk,a,w,rq_gk,'grading',10,now()+interval '1 hour');
  update public.storage_objects set status='ready',size_bytes=10,sha256=h where object_key=gk;
  foreach t in array array['mismatch','failed'] loop
   begin
    insert into public.grades(submission_id,grading_run_id,source,recorded_by,score,passed)
     values(sub,case t when 'failed' then failed_run else run end,'verified_run',u,case t when 'failed' then 15 else 20 end,case t when 'failed' then false else true end);
    raise exception 'Unverified grade accepted (%)',t;
   exception when raise_exception then if sqlerrm<>'Grade must match completed grading run' then raise; end if; end;
  end loop;
  begin
   insert into public.grades(submission_id,source,recorded_by,score,passed,reason) values(sub,'manual',v,20,true,'self grade');
   raise exception 'Student recorded own grade';
  exception when raise_exception then if sqlerrm<>'Authorized grader required' then raise; end if; end;
  insert into public.grades(submission_id,grading_run_id,source,recorded_by,score,passed) values(sub,run,'verified_run',u,15,false);
  select * into z from public.current_official_grades where enrollment_id=en and problem_id=pr;
  if not found or z.submission_id<>sub or z.score<>15 or z.max_points<>20 or z.source<>'verified_run' then raise exception 'Official grade mismatch'; end if;

  -- C. Append-only records, even for the server role.
  foreach t in array array['submissions','grades','grading_runs','grading_test_results','problem_attempts','student_feedback'] loop
   begin
    execute format('update public.%I set %I=%I where false',t,case t when 'grading_test_results' then 'test_ref' when 'grades' then 'reason' else 'id' end,case t when 'grading_test_results' then 'test_ref' when 'grades' then 'reason' else 'id' end);
    raise exception 'UPDATE allowed on %',t;
   exception when insufficient_privilege then null; end;
   begin
    execute format('delete from public.%I where false',t);
    raise exception 'DELETE allowed on %',t;
   exception when insufficient_privilege then null; end;
  end loop;

  -- G. Object reads through the API function: nothing private, nothing of another student.
  for z in select * from (values (x,rq_d,'draft of A'),(x,rq_sm,'submission of A'),(x,rq_gk,'grading'),(x,rq_pm,'private_material'),(x,rq_tk,'test'),(x,rq_pp,'publication_private'),
                                 (v,rq_d2,'draft of B'),(v,rq_gk,'grading'),(v,rq_pm,'private_material'),(v,rq_tk,'test'),(v,rq_pp,'publication_private'),
                                 (y,rq_d,'draft as other teacher'),(y,rq_sm,'submission as other teacher'),(y,rq_gk,'grading as other teacher')) as q(actor,req,label) loop
   select count(*) into n from api.get_storage_object_for_actor(z.actor,z.req,false);
   if n<>0 then raise exception 'Object exposed: %',z.label; end if;
   select count(*) into n from api.get_storage_object_for_actor(z.actor,z.req,true);
   if n<>0 then raise exception 'Object writable: %',z.label; end if;
  end loop;

  -- H. SHA-256 dedup is never satisfied by another student's object (denial is also safe).
  for z in select * from (values ('student_draft',h_d,rq_d,'student-progress/'||w||'/'||en2||'/'||pr||'/'),
                                 ('submission',h_sm,rq_sm,'submissions/'||w||'/'||en2||'/'||pr||'/'||sub3||'/')) as q(purpose,sha,victim,prefix) loop
   begin
    select * into r from api.reserve_storage_object(x,gen_random_uuid(),z.purpose,10,z.sha,w,null,z.prefix||gen_random_uuid());
    if found and (r.request_id=z.victim or not starts_with(r.object_key,z.prefix)) then raise exception '%',leak; end if;
   exception when raise_exception then if sqlerrm=leak then raise; end if; end;
  end loop;

  -- F. Authenticated clients read none of the learning/grading tables.
  execute 'reset role';
  perform set_config('request.jwt.claim.sub',v::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v,'role','authenticated','session_id',sid)::text,true);
  execute 'set local role authenticated';
  foreach t in array array['submissions','grades','grading_runs','grading_test_results','problem_attempts','student_progress','student_feedback',
                           'resubmission_requests','problem_deadlines','storage_objects','storage_object_dependencies',
                           'current_official_grades','student_problem_summary','student_grade_summary'] loop
   begin
    execute format('select count(*) from public.%I',t) into n;
    if n<>0 then raise exception 'Client read % rows',t; end if;
   exception when insufficient_privilege then null; end;
  end loop;
  execute 'reset role';

  raise exception using errcode='ZX001',message='rollback fixture';
 exception when sqlstate 'ZX001' then null;
 end;
end $$;
