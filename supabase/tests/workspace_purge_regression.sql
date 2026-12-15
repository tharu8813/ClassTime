-- 강의 영구 삭제 회귀 검증(20261215090002). 전부 롤백된다. 합성 사용자만 사용한다.
--  A. 거부: 학생, 다른 교사, 휴지통에 없는 강의, 이미 지운 강의
--  B. 삭제: 강의에 딸린 모든 표의 행이 사라지고 다른 강의는 그대로다
--  C. 지운 뒤: 목록·복구 불가, 저장 파일은 참조가 없어져 기존 정리 작업의 대상이 된다
--  D. 보호 유지: 지우지 않은 강의의 봉인된 게시본·이력은 여전히 지울 수 없고, 표시는 service_role이 직접 쓸 수 없다
do $$
declare
  u uuid; other uuid; v uuid; a uuid; h text := repeat('a', 64);
  ws uuid[] := '{}'; w uuid; l uuid; p uuid; lib uuid; s uuid; pub uuid; en uuid; sub uuid; run uuid; snap uuid; keep uuid;
  k text; t text; n integer; before_rows jsonb := '{}'; r record; denied boolean;
begin
 begin
  insert into auth.users(id) values(gen_random_uuid()) returning id into u;
  insert into auth.users(id) values(gen_random_uuid()) returning id into other;
  insert into auth.users(id) values(gen_random_uuid()) returning id into v;
  insert into private.classroom_owner(owner_id) values(u) on conflict (singleton) do update set owner_id = excluded.owner_id;
  insert into public.user_roles(user_id, role) values(u, 'teacher'), (other, 'teacher');
  insert into public.billing_accounts(scope, owner_user_id) values('individual', u) returning id into a;

  -- Two identical lectures with one row in every dependent table. Guards are skipped for the fixture only.
  set local session_replication_role = replica;
  for i in 1..2 loop
    insert into public.workspaces(billing_account_id, created_by, title, description, legacy_id, settings) values(a, u, 'Purge fixture', 'private note', 'local_' || i, '{"x":1}') returning id into w;
    ws := ws || w;
    s := gen_random_uuid(); sub := gen_random_uuid(); run := gen_random_uuid();
    insert into public.lessons(workspace_id, title, position) values(w, 'Lesson', 0) returning id into l;
    insert into public.problems(workspace_id, lesson_id, title, problem_type, position, points) values(w, l, 'Problem', 'console', 0, 10) returning id into p;
    insert into public.publications(workspace_id, snapshot_id, status) values(w, s, 'offline') returning id into pub;
    insert into public.enrollments(publication_id, workspace_id, student_id, status, approved_at) values(pub, w, v, 'active', now()) returning id into en;
    foreach k in array array['workspaces/' || w || '/private/t', 'workspaces/' || w || '/private/lib', 'workspaces/' || w || '/student/n', 'published/' || w || '/' || s || '/student/m',
      'published/' || w || '/' || s || '/private/m', 'student-progress/' || w || '/' || en || '/' || p || '/d', 'submissions/' || w || '/' || en || '/' || p || '/' || sub || '/m', 'workspaces/' || w || '/versions/v'] loop
      insert into public.storage_objects(object_key, billing_account_id, workspace_id, request_id, purpose, status, reserved_bytes, size_bytes, sha256, reservation_expires_at, verified_at)
        values(k, a, w, gen_random_uuid(), 'test', 'ready', 10, 10, h, now() + interval '1 hour', now() - interval '2 days');
    end loop;
    insert into public.storage_object_dependencies(parent_key, child_key) values('published/' || w || '/' || s || '/private/m', 'workspaces/' || w || '/private/t');
    insert into public.problem_tests(workspace_id, problem_id, test_type, weight, position, payload_object_key, sha256, size_bytes) values(w, p, 'console', 1, 0, 'workspaces/' || w || '/private/t', h, 10);
    insert into public.workspace_libraries(workspace_id, name, purpose, object_key, sha256, size_bytes) values(w, 'a.jar', 'classpath', 'workspaces/' || w || '/private/lib', h, 10) returning id into lib;
    insert into public.problem_libraries(workspace_id, problem_id, library_id) values(w, p, lib);
    insert into public.problem_private_materials(problem_id, workspace_id, teacher_notes) values(p, w, 'answer');
    insert into public.problem_project_nodes(workspace_id, problem_id, path, node_type, object_key, sha256, size_bytes) values(w, p, 'Main.java', 'file', 'workspaces/' || w || '/student/n', h, 10);
    insert into public.workspace_shares(workspace_id, grantee_user_id, granted_by, permission) values(w, other, u, 'clone');
    insert into public.publication_snapshots(id, workspace_id, version_number, source_draft_revision, created_by, student_manifest_key, student_manifest_sha256, private_manifest_key, private_manifest_sha256, sealed_at)
      values(s, w, 1, 1, u, 'published/' || w || '/' || s || '/student/m', h, 'published/' || w || '/' || s || '/private/m', h, now());
    insert into public.publication_snapshot_problems(workspace_id, snapshot_id, problem_id, grading_version, max_points) values(w, s, p, 1, 10);
    insert into public.join_codes(publication_id, code_digest, issued_by) values(pub, md5(w::text) || md5(w::text), u);
    insert into public.problem_deadlines(workspace_id, publication_id, problem_id, due_at, updated_by) values(w, pub, p, now(), u);
    insert into public.classroom_announcements(publication_id, author_id, title, body) values(pub, u, 'Notice', 'Body');
    insert into public.enrollment_problem_visibility(workspace_id, enrollment_id, problem_id, visible, changed_by) values(w, en, p, true, u);
    insert into public.student_progress(workspace_id, enrollment_id, problem_id, snapshot_id, draft_object_key, draft_sha256, draft_size_bytes) values(w, en, p, s, 'student-progress/' || w || '/' || en || '/' || p || '/d', h, 10);
    insert into public.student_presence(enrollment_id, workspace_id) values(en, w);
    insert into public.problem_attempts(workspace_id, enrollment_id, problem_id, snapshot_id, request_id, outcome) values(w, en, p, s, gen_random_uuid(), 'passed');
    insert into public.student_code_versions(workspace_id, enrollment_id, problem_id, snapshot_id, draft_revision, object_key, retain_until) values(w, en, p, s, 1, 'student-progress/' || w || '/' || en || '/' || p || '/d', now() + interval '9 days');
    insert into public.submissions(id, workspace_id, enrollment_id, problem_id, snapshot_id, request_id, manifest_object_key, manifest_sha256, size_bytes)
      values(sub, w, en, p, s, gen_random_uuid(), 'submissions/' || w || '/' || en || '/' || p || '/' || sub || '/m', h, 10);
    insert into public.grading_runs(id, submission_id, request_id, source, outcome, engine_version, grader_user_id, score, passed) values(run, sub, gen_random_uuid(), 'teacher_local', 'completed', '1', u, 10, true);
    insert into public.grading_test_results(grading_run_id, test_ref, visibility, outcome, max_points) values(run, 't1', 'hidden', 'passed', 10);
    insert into public.grades(submission_id, source, recorded_by, score, passed, grading_run_id) values(sub, 'verified_run', u, 10, true, run);
    insert into public.student_feedback(submission_id, author_id, body) values(sub, u, 'Good');
    insert into public.resubmission_requests(submission_id, requested_by) values(sub, u);
    insert into public.live_review_snapshots(workspace_id, enrollment_id, problem_id, snapshot_id, draft_revision, object_key, sha256, size_bytes, captured_by)
      values(w, en, p, s, 1, 'student-progress/' || w || '/' || en || '/' || p || '/d', h, 10, u) returning id into snap;
    insert into public.live_review_grades(review_snapshot_id, workspace_id, enrollment_id, problem_id, request_id, recorded_by, passed, score, max_points) values(snap, w, en, p, gen_random_uuid(), u, true, 10, 10);
    insert into public.live_review_grades(review_snapshot_id, workspace_id, enrollment_id, problem_id, request_id, recorded_by, passed, score, max_points, supersedes_grade_id)
      select snap, w, en, p, gen_random_uuid(), u, false, 0, 10, g.id from public.live_review_grades g where g.workspace_id = w;
    insert into public.workspace_versions(workspace_id, draft_revision, object_key, created_by, retain_until) values(w, 1, 'workspaces/' || w || '/versions/v', u, now() + interval '9 days');
    insert into public.workspace_backups(workspace_id, draft_revision, object_key, kind, retain_until) values(w, 1, 'workspaces/' || w || '/versions/v', 'manual', now() + interval '9 days');
  end loop;
  set local session_replication_role = origin;
  w := ws[1]; keep := ws[2];

  execute 'set local role service_role';
  -- A. 거부
  foreach en in array array[v, other, u] loop
    begin perform * from api.purge_workspace(en, w); raise exception 'A purge accepted before trash';
    exception when raise_exception then if sqlerrm not in ('Teacher role required', 'Workspace unavailable') then raise; end if; end;
  end loop;
  perform * from api.trash_workspace(u, w);
  perform * from api.trash_workspace(u, keep);
  foreach en in array array[v, other] loop
    begin perform * from api.purge_workspace(en, w); raise exception 'A purge accepted for another account';
    exception when raise_exception then if sqlerrm not in ('Teacher role required', 'Workspace unavailable') then raise; end if; end;
  end loop;

  -- D. 표시를 직접 쓰거나 봉인된 게시본을 지울 수 없다
  begin update public.workspace_trash set purged_at = now(), purged_by = u where workspace_id = w; raise exception 'D marker written directly';
  exception when raise_exception then if sqlerrm <> 'Purge marker immutable' then raise; end if; end;
  begin delete from public.publication_snapshot_problems where workspace_id = w; raise exception 'D sealed snapshot deleted';
  exception when raise_exception then if sqlerrm <> 'Sealed snapshot is immutable' then raise; end if; end;
  begin delete from public.workspace_backups where workspace_id = w; raise exception 'D retained backup deleted';
  exception when raise_exception then if sqlerrm <> 'Retention period still active' then raise; end if; end;

  execute 'reset role';
  for t in select c.table_name from information_schema.columns c join information_schema.tables x using(table_schema, table_name)
    where c.table_schema = 'public' and c.column_name = 'workspace_id' and x.table_type = 'BASE TABLE' loop
    execute format('select count(*) from public.%I where workspace_id = $1', t) into n using w;
    if n = 0 then raise exception 'Fixture has no row in %: extend it and api.purge_workspace', t; end if;
    execute format('select count(*) from public.%I where workspace_id = $1', t) into n using keep;
    before_rows := before_rows || jsonb_build_object(t, n);
  end loop;
  execute 'set local role service_role';

  -- B. 삭제
  select * into r from api.purge_workspace(u, w);
  if r.workspace_id <> w or r.purged_at is null then raise exception 'B result'; end if;
  execute 'reset role';
  for t in select jsonb_object_keys(before_rows) loop
    execute format('select count(*) from public.%I where workspace_id = $1', t) into n using w;
    if n <> 0 and t not in ('storage_objects', 'workspace_trash') then raise exception 'B % rows left in %', n, t; end if;
    execute format('select count(*) from public.%I where workspace_id = $1', t) into n using keep;
    if n <> (before_rows ->> t)::integer then raise exception 'B another workspace changed in %', t; end if;
  end loop;
  foreach t in array array['grades', 'grading_runs', 'student_feedback', 'resubmission_requests'] loop
    execute format('select count(*) from public.%I x where not exists(select 1 from public.submissions s where s.id = x.submission_id)', t) into n;
    if n <> 0 then raise exception 'B orphan rows in %', t; end if;
  end loop;
  if (select count(*) from public.grades g join public.submissions s on s.id = g.submission_id where s.workspace_id = keep) <> 1 then raise exception 'B other grades lost'; end if;
  if exists(select 1 from public.workspaces x where x.id = w and (x.title <> '삭제된 강의' or x.description <> '' or x.legacy_id is not null or x.settings <> '{}')) then raise exception 'B tombstone keeps content'; end if;
  execute 'set local role service_role';

  -- C. 지운 뒤
  if exists(select 1 from api.list_workspace_trash(u) x where x.workspace_id = w) then raise exception 'C still listed'; end if;
  if not exists(select 1 from api.list_workspace_trash(u) x where x.workspace_id = keep) then raise exception 'C other trash hidden'; end if;
  begin perform * from api.restore_workspace(u, w); raise exception 'C restored';
  exception when raise_exception then if sqlerrm <> 'Workspace restore period expired' then raise; end if; end;
  begin perform * from api.purge_workspace(u, w); raise exception 'C purged twice';
  exception when raise_exception then if sqlerrm <> 'Workspace unavailable' then raise; end if; end;
  if (select count(*) from public.storage_cleanup_candidates c where c.workspace_id = w) <> 8 then raise exception 'C files not released'; end if;
  if exists(select 1 from public.storage_cleanup_candidates c where c.workspace_id = keep) then raise exception 'C other files released'; end if;
  perform * from api.restore_workspace(u, keep);

  select has_function_privilege('authenticated', 'api.purge_workspace(uuid,uuid)', 'execute') or has_function_privilege('anon', 'api.purge_workspace(uuid,uuid)', 'execute')
    or has_table_privilege('service_role', 'public.submissions', 'delete') into denied;
  if denied then raise exception 'D privileges widened'; end if;
  raise exception 'ROLLBACK_OK';
 exception when raise_exception then
  if sqlerrm <> 'ROLLBACK_OK' then raise; end if;
 end;
end $$;
