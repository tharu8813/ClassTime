-- Phase 4A workspace & storage regression (rolled back completely).
-- Synthetic users only (no personal data).
do $$
declare
  u_student uuid;
  u_teacher_a uuid;
  u_teacher_b uuid;
  operator_id uuid;
  ws_id uuid;
  ws_clone_id uuid;
  ws_rev bigint;
  req_file uuid := gen_random_uuid();
  req_test uuid := gen_random_uuid();
  req_ver uuid := gen_random_uuid();
  req_big uuid := gen_random_uuid();
  sha_file text := repeat('a', 64);
  sha_test text := repeat('b', 64);
  sha_ver text := repeat('c', 64);
  r record;
  draft jsonb;
  n int;
begin
  begin
    insert into auth.users(id) values(gen_random_uuid()) returning id into u_student;
    insert into auth.users(id) values(gen_random_uuid()) returning id into u_teacher_a;
    insert into auth.users(id) values(gen_random_uuid()) returning id into u_teacher_b;
    insert into public.user_roles(user_id, role) values (u_teacher_a, 'teacher'), (u_teacher_b, 'teacher');

    insert into auth.users(id) values(gen_random_uuid()) returning id into operator_id;
    insert into public.user_roles(user_id, role) values(operator_id, 'admin');
    -- Private classroom policy (20261210): a service admin must also be the designated teacher, and only the
    -- designated teacher may own and edit workspaces. Skipped when replaying stages before that table exists.
    -- The operator is designated only for the flag change below, then teacher A becomes the designated teacher;
    -- teacher B stays undesignated, so every cross-teacher denial below is still exercised unchanged.
    if to_regclass('private.classroom_owner') is not null then
      execute 'insert into private.classroom_owner(owner_id) values($1) on conflict (singleton) do update set owner_id=excluded.owner_id' using operator_id;
    end if;
    execute 'set local role service_role';
    -- Exercise legacy plan behavior independently of the new free-launch defaults. Rolled back with fixtures.
    update public.service_feature_flags set enabled=false, updated_by=operator_id where code='free_launch_mode';
    if to_regclass('private.classroom_owner') is not null then
      execute 'reset role';
      execute 'update private.classroom_owner set owner_id=$1' using u_teacher_a;
      execute 'set local role service_role';
    end if;

    -- 1. Student blocked from teacher workspace APIs
    begin
      perform * from api.create_workspace(u_student, 'Student WS', '', null, null, '{}'::jsonb, null);
      raise exception 'Student workspace creation accepted';
    exception when raise_exception then
      if sqlerrm <> 'Teacher role required' then raise; end if;
    end;

    -- 2. Teacher A creates multiple workspaces on Free plan (unlimited drafts, not capped by max_published_workspaces=1)
    select * into r from api.create_workspace(u_teacher_a, 'WS One', 'Desc 1', 'local_ws_1', null, '{}'::jsonb, 2);
    ws_id := r.id;
    ws_rev := r.draft_revision;
    if ws_rev <> 1 or not ('owner' = any(r.permissions)) then
      raise exception 'Unexpected initial workspace state';
    end if;

    for n in 2..4 loop
      perform * from api.create_workspace(u_teacher_a, 'WS ' || n, '', 'local_ws_' || n, null, '{}'::jsonb, 2);
    end loop;

    select count(*) into n from api.list_workspaces(u_teacher_a, null, null, null, null, 50);
    if n <> 4 then raise exception 'Expected 4 workspaces for Teacher A, got %', n; end if;

    -- 3. Cross-teacher isolation: Teacher B sees 0 workspaces and cannot read/update/trash Teacher A's workspace
    -- After the private classroom policy an undesignated teacher is refused outright (stricter than an empty list).
    begin
      select count(*) into n from api.list_workspaces(u_teacher_b, null, null, null, null, 50);
      if n <> 0 then raise exception 'Teacher B saw % workspaces of Teacher A', n; end if;
    exception when raise_exception then
      if sqlerrm <> 'Teacher role required' or to_regclass('private.classroom_owner') is null then raise; end if;
    end;
    select count(*) into n from api.get_workspace(u_teacher_b, ws_id);
    if n <> 0 then raise exception 'Teacher B read Teacher A workspace'; end if;

    begin
      perform * from api.update_workspace(u_teacher_b, ws_id, ws_rev, '{"title":"Hijack"}'::jsonb);
      raise exception 'Teacher B updated Teacher A workspace';
    exception when raise_exception then
      if sqlerrm <> 'Workspace unavailable' then raise; end if;
    end;

    -- 4. Optimistic concurrency on update_workspace
    select * into r from api.update_workspace(u_teacher_a, ws_id, ws_rev, '{"title":"WS One Updated"}'::jsonb);
    if r.draft_revision <= ws_rev or r.title <> 'WS One Updated' then
      raise exception 'Workspace update did not advance revision';
    end if;
    begin
      perform * from api.update_workspace(u_teacher_a, ws_id, ws_rev, '{"title":"Stale"}'::jsonb);
      raise exception 'Stale workspace update accepted';
    exception when raise_exception then
      if sqlerrm <> 'Stale or missing draft revision' then raise; end if;
    end;
    ws_rev := r.draft_revision;

    -- 5. Storage reservation, completion, deduplication, isolation, and quota enforcement
    select * into r from api.reserve_storage_object(
      u_teacher_a, req_file, 'workspace_file', 128, sha_file, ws_id, null,
      'workspaces/' || ws_id::text || '/student/files/' || req_file::text
    );
    if r.already_stored or r.status <> 'reserved' then
      raise exception 'Unexpected reservation status: %', r.status;
    end if;

    select * into r from api.complete_storage_object(u_teacher_a, req_file, 128, sha_file);
    if r.status <> 'ready' then raise exception 'Complete failed'; end if;

    -- Deduplication returns already_stored = true
    select * into r from api.reserve_storage_object(
      u_teacher_a, gen_random_uuid(), 'workspace_file', 128, sha_file, ws_id, null,
      'workspaces/' || ws_id::text || '/student/files/unused'
    );
    if not r.already_stored or r.request_id <> req_file then
      raise exception 'Deduplication did not match ready object';
    end if;

    -- Teacher B and Student cannot read Teacher A's storage object
    select count(*) into n from api.get_storage_object_for_actor(u_teacher_b, req_file, false);
    if n <> 0 then raise exception 'Teacher B saw Teacher A storage object'; end if;
    select count(*) into n from api.get_storage_object_for_actor(u_student, req_file, false);
    if n <> 0 then raise exception 'Student saw Teacher A storage object'; end if;

    -- Quota exceeded rejected
    begin
      perform * from api.reserve_storage_object(
        u_teacher_a, req_big, 'workspace_file', 999999999999, repeat('f', 64), ws_id, null,
        'workspaces/' || ws_id::text || '/student/files/' || req_big::text
      );
      raise exception 'Oversized quota reservation accepted';
    exception when raise_exception then
      if sqlerrm <> 'Storage quota exceeded' then raise; end if;
    end;

    -- Reserve & complete test payload
    perform * from api.reserve_storage_object(
      u_teacher_a, req_test, 'test', 64, sha_test, ws_id, null,
      'workspaces/' || ws_id::text || '/private/tests/' || req_test::text
    );
    perform * from api.complete_storage_object(u_teacher_a, req_test, 64, sha_test);

    -- 6. Atomic draft sync (lesson, code problem, file node, public test, private material)
    select * into r from api.apply_draft_changes(
      u_teacher_a, ws_id, ws_rev,
      jsonb_build_array(
        jsonb_build_object('op', 'upsert', 'entity', 'lesson', 'legacyId', 'les-1', 'fields', jsonb_build_object('title', 'Lesson 1', 'position', 0)),
        jsonb_build_object('op', 'upsert', 'entity', 'problem', 'legacyId', 'prob-1', 'fields', jsonb_build_object('lessonLegacyId', 'les-1', 'title', 'Hello', 'problemType', 'console', 'language', 'python', 'position', 0)),
        jsonb_build_object('op', 'upsert', 'entity', 'project_node', 'legacyId', 'node-1', 'fields', jsonb_build_object('problemLegacyId', 'prob-1', 'path', 'main.py', 'nodeType', 'file', 'objectRequestId', req_file)),
        jsonb_build_object('op', 'upsert', 'entity', 'test', 'legacyId', 'test-1', 'fields', jsonb_build_object('problemLegacyId', 'prob-1', 'testType', 'console', 'visibility', 'public', 'position', 0, 'objectRequestId', req_test)),
        jsonb_build_object('op', 'upsert', 'entity', 'private_material', 'fields', jsonb_build_object('problemLegacyId', 'prob-1', 'teacherNotes', 'Secret note'))
      )
    );
    if r.draft_revision <= ws_rev then raise exception 'Draft sync did not bump revision'; end if;
    ws_rev := r.draft_revision;

    draft := api.get_workspace_draft(u_teacher_a, ws_id);
    if jsonb_array_length(draft->'lessons') <> 1 or jsonb_array_length(draft->'problems') <> 1
       or jsonb_array_length(draft->'projectNodes') <> 1 or jsonb_array_length(draft->'tests') <> 1
       or jsonb_array_length(draft->'privateMaterials') <> 1 then
      raise exception 'Draft contents incomplete: %', draft;
    end if;

    -- Referenced storage object cannot be deleted
    begin
      perform * from api.request_delete_storage_object(u_teacher_a, req_file);
      raise exception 'Referenced storage object deletion accepted';
    exception when raise_exception then
      if sqlerrm not in ('Object is still referenced', 'Object cleanup grace period active') then raise; end if;
    end;

    -- Hidden test on Free plan rejected by guard_problem_project_child
    begin
      perform * from api.apply_draft_changes(
        u_teacher_a, ws_id, ws_rev,
        jsonb_build_array(
          jsonb_build_object('op', 'upsert', 'entity', 'test', 'legacyId', 'test-hidden', 'fields', jsonb_build_object('problemLegacyId', 'prob-1', 'testType', 'console', 'visibility', 'hidden', 'officialOnly', true, 'position', 1, 'objectRequestId', req_test))
        )
      );
      raise exception 'Hidden test accepted on Free plan';
    exception when raise_exception then
      if sqlerrm <> 'Hidden tests require eligible plan' then raise; end if;
    end;

    -- 7. Clone workspace
    select * into r from api.clone_workspace(u_teacher_a, ws_id, 'Cloned WS', 'local_clone', null);
    ws_clone_id := r.id;
    if r.skipped_object_count <> 2 then
      raise exception 'Expected 2 skipped objects (1 file + 1 test), got %', r.skipped_object_count;
    end if;

    -- 8. Version snapshot object & storage usage
    perform * from api.reserve_storage_object(
      u_teacher_a, req_ver, 'workspace_version', 32, sha_ver, ws_id, null,
      'workspaces/' || ws_id::text || '/versions/' || req_ver::text
    );
    perform * from api.complete_storage_object(u_teacher_a, req_ver, 32, sha_ver);

    -- Check usage reports non-zero used_bytes
    select * into r from api.get_storage_usage(u_teacher_a, null);
    if r.used_bytes < 224 then raise exception 'Expected used_bytes >= 224, got %', r.used_bytes; end if;

    -- 9. Trash and restore
    select * into r from api.trash_workspace(u_teacher_a, ws_clone_id, null);
    if not r.can_restore then raise exception 'Freshly trashed workspace should be restorable'; end if;

    select count(*) into n from api.list_workspace_trash(u_teacher_a, null, null, 50);
    if n <> 1 then raise exception 'Expected 1 trashed workspace, got %', n; end if;

    select * into r from api.restore_workspace(u_teacher_a, ws_clone_id);
    if r.deleted_at is not null then raise exception 'Restored workspace still has deleted_at'; end if;

    execute 'reset role';
    raise exception using errcode = 'ZX001', message = 'rollback fixture';
  exception when sqlstate 'ZX001' then
    null;
  end;
end $$;

-- Static privilege check: no client access to api.* functions
do $$
declare bad text;
begin
  select string_agg(p.proname, ',') into bad
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'api'
    and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'));
  if bad is not null then raise exception 'Client can execute api functions: %', bad; end if;

  if exists(
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'api'
      and not coalesce(array_to_string(p.proconfig, ',') like '%search_path=%', false)
  ) then
    raise exception 'api function without fixed search_path';
  end if;
end $$;

select 'workspace & storage regression passed' as result;
