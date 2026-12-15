-- 강의 목록 언어 비율 회귀 검증(20261215090003). 전부 롤백된다. 합성 사용자만 사용한다.
do $$
declare
  u uuid; other uuid; v uuid; x uuid; a uuid; w uuid; l uuid; gone uuid; s uuid := gen_random_uuid(); pub uuid; en uuid; p uuid; hidden uuid; got jsonb;
begin
 begin
  insert into auth.users(id) values(gen_random_uuid()) returning id into u;
  insert into auth.users(id) values(gen_random_uuid()) returning id into other;
  insert into auth.users(id) values(gen_random_uuid()) returning id into v;
  insert into auth.users(id) values(gen_random_uuid()) returning id into x;
  insert into private.classroom_owner(owner_id) values(u) on conflict (singleton) do update set owner_id = excluded.owner_id;
  insert into public.user_roles(user_id, role) values(u, 'teacher'), (other, 'teacher');
  insert into public.billing_accounts(scope, owner_user_id) values('individual', u) returning id into a;
  insert into public.workspaces(billing_account_id, created_by, title, settings) values(a, u, 'Language fixture', '{}') returning id into w;
  insert into public.lessons(workspace_id, title, position) values(w, 'Lesson', 0) returning id into l;
  insert into public.lessons(workspace_id, title, position) values(w, 'Removed', 1) returning id into gone;
  insert into public.problems(workspace_id, lesson_id, title, problem_type, position, points, language) values
    (w, l, 'J1', 'console', 0, 10, 'java'), (w, l, 'J2', 'method', 1, 10, 'java'), (w, l, 'Quiz', 'choice', 2, 10, null), (w, gone, 'C', 'console', 0, 10, 'c');
  insert into public.problems(workspace_id, lesson_id, title, problem_type, position, points, language) values(w, l, 'P', 'class', 3, 10, 'python') returning id into p;
  insert into public.problems(workspace_id, lesson_id, title, problem_type, position, points, language) values(w, l, 'H', 'console', 4, 10, 'cpp') returning id into hidden;
  update public.lessons set deleted_at = now() where id = gone;

  set local session_replication_role = replica;
  insert into public.publications(workspace_id, snapshot_id, status) values(w, s, 'offline') returning id into pub;
  insert into public.publication_snapshot_problems(workspace_id, snapshot_id, problem_id, grading_version, max_points) values(w, s, p, 1, 10), (w, s, hidden, 1, 10);
  insert into public.enrollments(publication_id, workspace_id, student_id, status, approved_at) values(pub, w, v, 'active', now()) returning id into en;
  insert into public.enrollment_problem_visibility(workspace_id, enrollment_id, problem_id, visible, changed_by) values(w, en, hidden, false, u);
  set local session_replication_role = origin;

  execute 'set local role service_role';
  select jsonb_object_agg(t.language, t.problem_count) into got from api.list_workspace_languages(u, array[w]) t;
  if got <> '{"java":2,"python":1,"cpp":1}' then raise exception 'teacher counts %', got; end if;
  if exists(select 1 from api.list_workspace_languages(other, array[w])) then raise exception 'another teacher read languages'; end if;
  select jsonb_object_agg(t.language, t.problem_count) into got from api.list_enrollment_languages(v, array[en]) t;
  if got <> '{"python":1}' then raise exception 'student counts must skip hidden and unpublished problems: %', got; end if;
  if exists(select 1 from api.list_enrollment_languages(x, array[en])) then raise exception 'another student read languages'; end if;
  begin perform * from api.list_workspace_languages(v, array[w]); raise exception 'student used the teacher function';
  exception when raise_exception then if sqlerrm <> 'Teacher role required' then raise; end if; end;
  if has_function_privilege('authenticated', 'api.list_workspace_languages(uuid,uuid[])', 'execute') or has_function_privilege('authenticated', 'api.list_enrollment_languages(uuid,uuid[])', 'execute') then raise exception 'privileges widened'; end if;
  raise exception 'ROLLBACK_OK';
 exception when raise_exception then
  if sqlerrm <> 'ROLLBACK_OK' then raise; end if;
 end;
end $$;
