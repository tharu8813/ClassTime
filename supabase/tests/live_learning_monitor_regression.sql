-- 실시간 학습 현황·추후 채점 실시간 채점 회귀 검증(M-LIVE, 20261214090000). 전부 롤백된다.
-- 합성 사용자만 사용(개인정보 없음). 일회용 로컬 스택에서만 실행한다.
--  A. presence: 등록·문제 이동·숨김 문제 무시·다중 PC·종료 정리·차단 수강 거부·다른 학생 거부
--  B. 교사 현황/상세: 권한 없는 교사 거부, TTL 오프라인 판정, 채점 대기 집계
--  C. 실시간 채점: 정답·오답·점수 상한, 오래된 리비전, 동시 채점 충돌, 재전송(멱등), 요청 재사용 거부, 비-추후채점 문제 거부
--  D. 불변성: 스냅샷·채점 이력은 service_role도 수정·삭제 불가, 학생 submissions를 만들지 않음, 정리 대상에서 제외
--  E. 학생 결과 조회: 본인만, 초안 변경 후 리비전 차이 노출
--  F. 권한 철회: 공유 교사 권한 철회 즉시 차단, authenticated는 표를 직접 읽지 못함
do $$
declare
  u uuid; v uuid; x uuid; y uuid; g uuid;
  a uuid; w uuid; l uuid; pr uuid; pr2 uuid; pr_hidden uuid; s uuid := gen_random_uuid(); pub uuid; en uuid; en2 uuid; rev bigint;
  k text; d text; d_new text; rq_d uuid := gen_random_uuid(); rq_d_new uuid := gen_random_uuid();
  h text := repeat('a', 64);
  sess1 uuid := gen_random_uuid(); sess2 uuid := gen_random_uuid();
  r record; n integer; subs integer; g1 bigint; g2 bigint; req uuid := gen_random_uuid();
begin
 begin
  insert into auth.users(id) values(gen_random_uuid()) returning id into u;   -- 강의 교사(소유자)
  insert into auth.users(id) values(gen_random_uuid()) returning id into v;   -- 학생 A
  insert into auth.users(id) values(gen_random_uuid()) returning id into x;   -- 학생 B
  insert into auth.users(id) values(gen_random_uuid()) returning id into y;   -- 무관한 교사
  insert into private.classroom_owner(owner_id) values(u) on conflict (singleton) do update set owner_id = excluded.owner_id;
  execute 'set local role service_role';
  insert into public.user_roles(user_id,role) values(u,'teacher'),(y,'teacher');
  insert into public.billing_accounts(scope,owner_user_id) values('individual',u) returning id into a;
  insert into public.workspaces(billing_account_id,created_by,title,settings) values(a,u,'Live fixture','{}') returning id into w;
  insert into public.lessons(workspace_id,title,position) values(w,'Lesson',0) returning id into l;
  insert into public.problems(workspace_id,lesson_id,title,problem_type,position,points,deferred_grading) values(w,l,'Deferred','console',0,20,true) returning id into pr;
  insert into public.problems(workspace_id,lesson_id,title,problem_type,position,points) values(w,l,'Auto','console',1,10) returning id into pr2;
  insert into public.problems(workspace_id,lesson_id,title,problem_type,position,points) values(w,l,'Hidden','console',2,10) returning id into pr_hidden;

  k := 'published/'||w||'/'||s;
  insert into public.storage_objects(object_key,billing_account_id,workspace_id,request_id,purpose,reserved_bytes,reservation_expires_at) values
   (k||'/student/m',a,w,gen_random_uuid(),'publication_student',10,now()+interval '1 hour'),
   (k||'/private/m',a,w,gen_random_uuid(),'publication_private',10,now()+interval '1 hour');
  update public.storage_objects set status='ready',size_bytes=10,sha256=h where object_key in(k||'/student/m',k||'/private/m');
  select draft_revision into rev from public.workspaces where id=w;
  insert into public.publication_snapshots(id,workspace_id,version_number,source_draft_revision,created_by,student_manifest_key,student_manifest_sha256,private_manifest_key,private_manifest_sha256)
   values(s,w,1,rev,u,k||'/student/m',h,k||'/private/m',h);
  insert into public.publication_snapshot_problems(workspace_id,snapshot_id,problem_id,grading_version,max_points)
   select w,s,p.id,p.grading_version,20 from public.problems p where p.id in (pr,pr2,pr_hidden);
  update public.publication_snapshots set sealed_at=now() where id=s;
  insert into public.publications(workspace_id,snapshot_id,status,published_at) values(w,s,'published',now()) returning id into pub;
  insert into public.enrollments(publication_id,workspace_id,student_id,status) values(pub,w,v,'pending') returning id into en;
  insert into public.enrollments(publication_id,workspace_id,student_id,status) values(pub,w,x,'pending') returning id into en2;
  update public.enrollments set status='active',approved_at=now() where id in (en,en2);
  insert into public.enrollment_problem_visibility(workspace_id,enrollment_id,problem_id,visible,changed_by) values(w,en,pr_hidden,false,u);

  -- A. presence
  select * into r from api.touch_student_presence(v,en,sess1,pr,false);
  if not r.accepted or r.other_session_active or r.heartbeat_seconds<>25 or r.offline_after_seconds<>75 then raise exception 'A1 presence register'; end if;
  select * into r from api.touch_student_presence(v,en,sess1,pr2,false);
  if (select current_problem_id from public.student_presence where enrollment_id=en)<>pr2 then raise exception 'A2 problem move'; end if;
  perform api.touch_student_presence(v,en,sess1,pr_hidden,false);
  if (select current_problem_id from public.student_presence where enrollment_id=en) is not null then raise exception 'A3 hidden problem recorded'; end if;
  select * into r from api.touch_student_presence(v,en,sess2,pr,false);
  if not r.other_session_active then raise exception 'A4 multi-PC not reported'; end if;
  perform api.touch_student_presence(v,en,sess1,null,true);   -- 오래된 PC의 종료는 새 PC 상태를 지우지 않음
  if not exists(select 1 from public.student_presence where enrollment_id=en and session_id=sess2) then raise exception 'A5 stale session cleared newer'; end if;
  begin perform api.touch_student_presence(x,en,sess1,pr,false); raise exception 'A6 other student touched';
  exception when raise_exception then if sqlerrm<>'Enrollment missing' then raise; end if; end;

  -- B. 교사 현황: 권한·TTL·집계
  begin perform * from api.get_live_learning_overview(y,w); raise exception 'B1 unrelated teacher read';
  exception when raise_exception then if sqlerrm<>'Authorized workspace grader required' then raise; end if; end;
  begin perform * from api.get_live_student_detail(y,w,en); raise exception 'B2 unrelated teacher detail';
  exception when raise_exception then if sqlerrm<>'Authorized workspace grader required' then raise; end if; end;
  begin perform * from api.get_live_learning_overview(v,w); raise exception 'B3 student overview';
  exception when raise_exception then if sqlerrm<>'Authorized workspace grader required' then raise; end if; end;
  select * into r from api.get_live_learning_overview(u,w) o where o.enrollment_id=en;
  if not r.online or r.current_problem_id<>pr or r.total_problems<>2 then raise exception 'B4 online overview % % %',r.online,r.current_problem_id,r.total_problems; end if;
  execute 'reset role';
  alter table public.student_presence disable trigger guard_presence;
  update public.student_presence set last_seen_at=now()-interval '76 seconds' where enrollment_id=en;
  alter table public.student_presence enable trigger guard_presence;
  execute 'set local role service_role';
  select * into r from api.get_live_learning_overview(u,w) o where o.enrollment_id=en;
  if r.online or r.current_problem_id is not null then raise exception 'B5 TTL offline'; end if;

  -- 초안 동기화 후 채점 대기 집계
  d := 'student-progress/'||w||'/'||en||'/'||pr||'/'||rq_d;
  d_new := 'student-progress/'||w||'/'||en||'/'||pr||'/'||rq_d_new;
  insert into public.storage_objects(object_key,billing_account_id,workspace_id,request_id,purpose,reserved_bytes,reservation_expires_at) values
   (d,a,w,rq_d,'student_draft',10,now()+interval '1 hour'),(d_new,a,w,rq_d_new,'student_draft',10,now()+interval '1 hour');
  update public.storage_objects set status='ready',size_bytes=10,sha256=h where object_key in(d,d_new);
  perform * from api.upsert_student_progress(v,en,pr,s,null,'in_progress',0,rq_d,null,false);
  select * into r from api.get_live_learning_overview(u,w) o where o.enrollment_id=en;
  if r.pending_review_problems<>1 or r.last_draft_synced_at is null then raise exception 'B6 pending %',r.pending_review_problems; end if;
  select * into r from api.get_live_student_detail(u,w,en) dd where dd.problem_id=pr;
  if r.draft_revision<>1 or r.draft_object_request_id<>rq_d or not r.deferred_grading or r.live_grade_id is not null then raise exception 'B7 detail'; end if;

  -- C. 실시간 채점
  begin perform * from api.record_live_review_grade(y,w,en,pr,gen_random_uuid(),1,null,true); raise exception 'C1 unrelated teacher graded';
  exception when raise_exception then if sqlerrm<>'Authorized workspace grader required' then raise; end if; end;
  begin perform * from api.record_live_review_grade(u,w,en,pr2,gen_random_uuid(),1,null,true); raise exception 'C2 non-deferred graded';
  exception when raise_exception then if sqlerrm<>'Deferred grading problem required' then raise; end if; end;
  begin perform * from api.record_live_review_grade(u,w,en2,pr,gen_random_uuid(),1,null,true); raise exception 'C3 graded without draft';
  exception when raise_exception then if sqlerrm<>'Synced draft required' then raise; end if; end;
  begin perform * from api.record_live_review_grade(u,w,en,pr,gen_random_uuid(),1,null,true,21); raise exception 'C4 score above max';
  exception when raise_exception then if sqlerrm<>'Score exceeds published maximum' then raise; end if; end;
  select count(*) into subs from public.submissions where enrollment_id=en;

  select * into r from api.record_live_review_grade(u,w,en,pr,req,1,null,true,null,'정상 동작','잘했어요');
  if r.code<>'recorded' or r.score<>20 or r.reviewed_revision<>1 then raise exception 'C5 correct %',r.code; end if;
  g1 := r.grade_id;
  select * into r from api.record_live_review_grade(u,w,en,pr,req,1,null,true,null,'정상 동작','잘했어요');
  if r.code<>'replayed' or r.grade_id<>g1 then raise exception 'C6 replay'; end if;
  begin perform * from api.record_live_review_grade(u,w,en,pr,req,1,null,false); raise exception 'C7 request reuse';
  exception when raise_exception then if sqlerrm<>'Idempotency parameter mismatch' then raise; end if; end;
  -- 다른 교사 화면이 이전 결과를 기준으로 수정하려 하면 충돌
  select * into r from api.record_live_review_grade(u,w,en,pr,gen_random_uuid(),1,null,false);
  if r.code<>'grade_conflict' or r.current_grade_id<>g1 then raise exception 'C8 concurrent grade'; end if;
  -- 오답으로 수정(이력 추가)
  select * into r from api.record_live_review_grade(u,w,en,pr,gen_random_uuid(),1,g1,false,5,'출력 형식 오류','줄바꿈 확인');
  if r.code<>'recorded' or r.passed or r.score<>5 then raise exception 'C9 incorrect'; end if;
  g2 := r.grade_id;
  if (select count(*) from public.live_review_snapshots where enrollment_id=en and problem_id=pr)<>1 then raise exception 'C10 snapshot reused'; end if;
  -- 학생이 초안을 바꾸면 오래된 리비전으로 채점 불가
  perform * from api.upsert_student_progress(v,en,pr,s,1,'in_progress',0,rq_d_new,null,false);
  select * into r from api.record_live_review_grade(u,w,en,pr,gen_random_uuid(),1,g2,true);
  if r.code<>'stale_revision' or r.current_revision<>2 then raise exception 'C11 stale revision'; end if;
  select * into r from api.get_live_learning_overview(u,w) o where o.enrollment_id=en;
  if r.pending_review_problems<>1 or r.incorrect_problems<>1 then raise exception 'C12 old grade must not cover new draft'; end if;

  -- D. 불변성·제출 위조 없음·정리 제외
  if (select count(*) from public.submissions where enrollment_id=en)<>subs then raise exception 'D1 submission forged'; end if;
  begin update public.live_review_grades set passed=true where id=g2; raise exception 'D2 grade mutable';
  exception when insufficient_privilege then null; end;
  begin delete from public.live_review_snapshots where enrollment_id=en; raise exception 'D3 snapshot deletable';
  exception when insufficient_privilege then null; end;
  if not exists(select 1 from public.storage_live_references where object_key=d and source='live_review_snapshots') then raise exception 'D4 reviewed draft not retained'; end if;
  -- D5. 채점 이력은 채점 시점 리비전의 불변 초안 객체(요청 ID·SHA-256)를 가리켜 과거 코드를 다시 열 수 있다.
  select * into r from api.list_live_review_grades(u,w,en,pr) order by grade_id limit 1;
  if r.review_object_request_id<>rq_d or r.review_sha256<>h or r.reviewed_revision<>1 then raise exception 'D5 review revision pointer'; end if;
  -- D6. 학생 현재 초안에서 빠진 채점 시점 객체도 정리 실행기가 삭제 대상으로 고르지 않는다(대조: 참조 없는 객체는 고른다).
  execute 'reset role';
  -- 정리 플래그는 서비스 관리자(지정 교사 + admin 역할)만 바꿀 수 있다. 롤백되는 fixture 안에서만 켠다.
  insert into public.user_roles(user_id,role) values(u,'admin');
  update public.service_feature_flags set enabled=true, updated_by=u where code='automatic_storage_cleanup';
  insert into public.storage_objects(object_key,billing_account_id,workspace_id,request_id,purpose,reserved_bytes,reservation_expires_at)
   values('student-progress/'||w||'/'||en||'/'||pr||'/orphan',a,w,gen_random_uuid(),'student_draft',10,now()+interval '1 hour');
  update public.storage_objects set status='ready',size_bytes=10,sha256=h where object_key='student-progress/'||w||'/'||en||'/'||pr||'/orphan';
  -- 시간 이동만 fixture에서 처리한다: 검증 시각은 트리거가 불변으로 지키므로 이 한 문장만 트리거를 건너뛰고 바로 되돌린다.
  -- 정리 실행기·참조 보존 트리거 자체는 아래에서 그대로 실행된다.
  set local session_replication_role = replica;
  update public.storage_objects set verified_at=now()-interval '2 days' where object_key in(d,'student-progress/'||w||'/'||en||'/'||pr||'/orphan');
  set local session_replication_role = origin;
  execute 'set local role service_role';
  select * into r from api.run_storage_retention_cleanup(500);
  if r.skipped or d = any(r.object_keys_to_delete) or (select status from public.storage_objects where object_key=d)<>'ready' then raise exception 'D6 reviewed draft cleaned'; end if;
  if not ('student-progress/'||w||'/'||en||'/'||pr||'/orphan') = any(r.object_keys_to_delete) then raise exception 'D6 cleanup control did not run'; end if;
  begin update public.storage_objects set status='delete_pending' where object_key=d; raise exception 'D7 referenced object marked';
  exception when raise_exception then if sqlerrm<>'Object is still referenced' then raise; end if; end;
  if api.mark_storage_objects_deleted(array[d])<>0 then raise exception 'D7 reviewed draft deleted'; end if;

  -- E. 학생 결과 조회
  select * into r from api.touch_student_presence(v,en,sess2,pr,false);
  if r.latest_live_grade_id<>g2 then raise exception 'E0 heartbeat grade marker'; end if;
  select * into r from api.list_my_live_review_grades(v,en) m where m.problem_id=pr;
  if r.grade_id<>g2 or r.passed or r.reviewed_revision<>1 or r.current_revision<>2 or r.feedback<>'줄바꿈 확인' then raise exception 'E1 student result'; end if;
  begin perform * from api.list_my_live_review_grades(x,en); raise exception 'E2 other student read';
  exception when raise_exception then if sqlerrm<>'Enrollment missing' then raise; end if; end;
  select count(*) into n from api.list_my_live_review_grades(x,en2);
  if n<>0 then raise exception 'E3 leaked grade'; end if;
  select count(*) into n from api.list_live_review_grades(u,w,en,pr);
  if n<>2 then raise exception 'E4 history %',n; end if;

  -- A7. 차단된 수강은 접속 등록 불가, 종료 정리는 가능
  update public.enrollments set status='blocked',status_changed_at=now() where id=en2;
  begin perform api.touch_student_presence(x,en2,sess1,pr,false); raise exception 'A7 blocked touched';
  exception when raise_exception then if sqlerrm<>'Enrollment blocked' then raise; end if; end;
  perform api.touch_student_presence(x,en2,sess1,null,true);

  -- F. 클라이언트 직접 읽기 차단
  execute 'reset role';
  execute 'set local role authenticated';
  foreach k in array array['live_review_snapshots','live_review_grades','student_presence'] loop
   begin
    execute format('select count(*) from public.%I',k) into n;
    if n<>0 then raise exception 'F1 client read % rows',k; end if;
   exception when insufficient_privilege then null; end;
  end loop;
  execute 'reset role';

  -- F2. 지정 교사 변경(권한 철회) 즉시 차단
  insert into auth.users(id) values(gen_random_uuid()) returning id into g;
  update private.classroom_owner set owner_id=g;
  execute 'set local role service_role';
  begin perform * from api.get_live_learning_overview(u,w); raise exception 'F2 revoked teacher read';
  exception when raise_exception then if sqlerrm<>'Authorized workspace grader required' then raise; end if; end;
  begin perform * from api.record_live_review_grade(u,w,en,pr,gen_random_uuid(),2,g2,true); raise exception 'F3 revoked teacher graded';
  exception when raise_exception then if sqlerrm<>'Authorized workspace grader required' then raise; end if; end;
  execute 'reset role';

  raise notice 'live_learning_monitor_regression: ok';
  raise exception using errcode='ZX001',message='rollback fixture';
 exception when sqlstate 'ZX001' then null;
 end;
end $$;
