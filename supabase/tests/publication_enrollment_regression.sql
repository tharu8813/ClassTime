-- Phase 5A publication, join code, enrollment, and storage access regression (rolled back completely).
-- Synthetic users only (no personal data).
do $$
declare
  u_teacher_a uuid;
  u_teacher_b uuid;
  u_student_a uuid;
  u_student_b uuid;
  ws_id uuid;
  ws_id_2 uuid;
  ws_rev bigint;
  pub_revision bigint;
  lesson_id uuid;
  prob_id uuid;
  snap_id uuid := gen_random_uuid();
  snap_id_2 uuid := gen_random_uuid();
  req_pub_student uuid := gen_random_uuid();
  req_pub_private uuid := gen_random_uuid();
  req_ws_file uuid := gen_random_uuid();
  req_priv_mat uuid := gen_random_uuid();
  req_test_obj uuid := gen_random_uuid();
  key_pub_student text;
  key_pub_private text;
  key_ws_file text;
  key_priv_mat text;
  key_test_obj text;
  sha_a text := repeat('a', 64);
  sha_b text := repeat('b', 64);
  sha_c text := repeat('c', 64);
  sha_d text := repeat('d', 64);
  sha_e text := repeat('e', 64);
  digest_good text := repeat('1', 64);
  digest_good_2 text := repeat('2', 64);
  digest_bad text := repeat('9', 64);
  r record;
  jc record;
  join_res jsonb;
  en_a_id uuid;
  en_b_id uuid;
  n int;
begin
  begin
    insert into auth.users(id) values(gen_random_uuid()) returning id into u_teacher_a;
    insert into auth.users(id) values(gen_random_uuid()) returning id into u_teacher_b;
    insert into auth.users(id) values(gen_random_uuid()) returning id into u_student_a;
    insert into auth.users(id) values(gen_random_uuid()) returning id into u_student_b;
    insert into public.user_roles(user_id, role) values (u_teacher_a, 'teacher'), (u_teacher_b, 'teacher');

    execute 'set local role service_role';

    -- 1. Teacher A creates workspace + lesson + problem + storage objects
    select * into r from api.create_workspace(u_teacher_a, 'Pub Lesson', '', 'local_pub_1', null, '{}'::jsonb, 2);
    ws_id := r.id;
    ws_rev := r.draft_revision;

    select * into r from api.create_workspace(u_teacher_a, 'Pub Lesson 2', '', 'local_pub_2', null, '{}'::jsonb, 2);
    ws_id_2 := r.id;

    key_ws_file := 'workspaces/' || ws_id || '/student/files/' || req_ws_file;
    key_priv_mat := 'workspaces/' || ws_id || '/private/materials/' || req_priv_mat;
    key_test_obj := 'workspaces/' || ws_id || '/private/tests/' || req_test_obj;
    key_pub_student := 'published/' || ws_id || '/' || snap_id || '/student/' || req_pub_student;
    key_pub_private := 'published/' || ws_id || '/' || snap_id || '/private/' || req_pub_private;

    perform * from api.reserve_storage_object(u_teacher_a, req_ws_file, 'workspace_file', 128, sha_c, ws_id, null, key_ws_file);
    perform * from api.complete_storage_object(u_teacher_a, req_ws_file, 128, sha_c);

    perform * from api.reserve_storage_object(u_teacher_a, req_priv_mat, 'private_material', 128, sha_d, ws_id, null, key_priv_mat);
    perform * from api.complete_storage_object(u_teacher_a, req_priv_mat, 128, sha_d);

    perform * from api.reserve_storage_object(u_teacher_a, req_test_obj, 'test', 128, sha_e, ws_id, null, key_test_obj);
    perform * from api.complete_storage_object(u_teacher_a, req_test_obj, 128, sha_e);

    select * into r from api.apply_draft_changes(
      u_teacher_a,
      ws_id,
      ws_rev,
      jsonb_build_array(
        jsonb_build_object('op', 'upsert_lesson', 'legacyId', 'l1', 'title', 'Lesson 1', 'sortOrder', 1),
        jsonb_build_object('op', 'upsert_problem', 'legacyId', 'p1', 'lessonRef', 'l1', 'title', 'Prob 1', 'language', 'python', 'problemType', 'coding', 'assessmentMode', 'learning', 'points', 10, 'sortOrder', 1),
        jsonb_build_object('op', 'upsert_project_node', 'problemRef', 'p1', 'path', 'main.py', 'nodeType', 'file', 'objectKey', key_ws_file, 'sha256', sha_c, 'sizeBytes', 128)
      )
    );
    ws_rev := r.draft_revision;
    lesson_id := (r.id_map->>'l1')::uuid;
    prob_id := (r.id_map->>'p1')::uuid;

    perform * from api.reserve_storage_object(u_teacher_a, req_pub_student, 'publication_student', 256, sha_a, ws_id, null, key_pub_student);
    perform * from api.complete_storage_object(u_teacher_a, req_pub_student, 256, sha_a);
    perform * from api.reserve_storage_object(u_teacher_a, req_pub_private, 'publication_private', 256, sha_b, ws_id, null, key_pub_private);
    perform * from api.complete_storage_object(u_teacher_a, req_pub_private, 256, sha_b);

    -- 2. Private object rejected in student manifest dependencies
    begin
      perform * from api.create_publication_snapshot(
        u_teacher_a, ws_id, ws_rev,
        key_pub_student, sha_a, key_pub_private, sha_b,
        jsonb_build_array(jsonb_build_object('problemId', prob_id, 'gradingVersion', 1)),
        array[key_priv_mat]
      );
      raise exception 'Private material accepted in student publication';
    exception when raise_exception then
      if sqlerrm <> 'Private object in student publication' then raise; end if;
    end;

    -- 3. Create & seal valid snapshot
    select * into r from api.create_publication_snapshot(
      u_teacher_a, ws_id, ws_rev,
      key_pub_student, sha_a, key_pub_private, sha_b,
      jsonb_build_array(jsonb_build_object('problemId', prob_id, 'gradingVersion', 1)),
      array[key_ws_file]
    );
    if r.sealed_at is null or r.version_number <> 1 then
      raise exception 'Expected sealed snapshot v1';
    end if;

    -- 4. Publish & Free plan schedule gate
    begin
      perform * from api.set_publication_state(
        u_teacher_a, ws_id, 'publish', snap_id, false, true, now() + interval '1 hour', null, null
      );
      raise exception 'Scheduled publish allowed on free plan';
    exception when raise_exception then
      if sqlerrm <> 'Scheduled publication requires eligible plan' then raise; end if;
    end;

    select * into r from api.set_publication_state(
      u_teacher_a, ws_id, 'publish', snap_id, false, true, null, null, null
    );
    if r.status <> 'published' or r.is_live is not true or r.can_join is not true then
      raise exception 'Expected live publication';
    end if;

    -- A second editor with the prior settings revision cannot replace the live pointer.
    -- Republish the same sealed snapshot with an exact revision; a stale request must roll back.
    pub_revision := r.settings_revision;
    select * into r from api.set_publication_state(
      u_teacher_a, ws_id, 'publish', snap_id, false, true, null, null, pub_revision
    );
    if r.settings_revision <> pub_revision + 1 or r.snapshot_id is distinct from snap_id then
      raise exception 'Expected guarded publish to advance settings revision';
    end if;
    begin
      perform * from api.set_publication_state(
        u_teacher_a, ws_id, 'publish', snap_id, false, false, null, null, pub_revision
      );
      raise exception 'Stale publication settings revision accepted';
    exception when raise_exception then
      if sqlerrm <> 'Current workspace revision required' then raise; end if;
    end;
    select * into r from api.get_publication_detail(u_teacher_a, ws_id);
    if r.settings_revision <> pub_revision + 1 or r.snapshot_id is distinct from snap_id or r.join_enabled is not true then
      raise exception 'Stale publication changed live settings';
    end if;

    -- 5. Cross-teacher isolation: Teacher B cannot publish or issue join code
    begin
      perform * from api.issue_join_code(u_teacher_b, ws_id, digest_good, null, true);
      raise exception 'Teacher B issued join code on Teacher A workspace';
    exception when raise_exception then
      if sqlerrm <> 'Authorized workspace editor required' then raise; end if;
    end;

    -- 6. Issue & rotate join code
    select * into jc from api.issue_join_code(u_teacher_a, ws_id, digest_good, null, true);
    select * into jc from api.issue_join_code(u_teacher_a, ws_id, digest_good_2, null, true);

    -- 7. Brute-force guard: Student B fails 10 times -> locked on 11th
    for n in 1..10 loop
      join_res := api.join_publication(u_student_b, digest_bad);
      if join_res->>'outcome' <> 'not_found' then
        raise exception 'Expected not_found on bad code attempt %', n;
      end if;
    end loop;

    begin
      perform api.join_publication(u_student_b, digest_good_2);
      raise exception 'Locked student was allowed to join';
    exception when raise_exception then
      if sqlerrm <> 'Join code rate limit exceeded' then raise; end if;
    end;

    -- 8. Student A joins with active code -> active, duplicate join returns existing
    join_res := api.join_publication(u_student_a, digest_good_2);
    if join_res->>'outcome' <> 'joined' or (join_res->'enrollment'->>'status') <> 'active' then
      raise exception 'Expected Student A active enrollment';
    end if;
    en_a_id := (join_res->'enrollment'->>'id')::uuid;

    join_res := api.join_publication(u_student_a, digest_good_2);
    if join_res->>'outcome' <> 'existing' or (join_res->>'created')::boolean is not false then
      raise exception 'Expected idempotent existing enrollment';
    end if;

    -- 9. Active student can read publication_student and workspace_file, NEVER private_material/test/publication_private
    select count(*) into n from api.get_storage_object_for_actor(u_student_a, req_pub_student, false);
    if n <> 1 then raise exception 'Active student denied publication_student'; end if;

    select count(*) into n from api.get_storage_object_for_actor(u_student_a, req_ws_file, false);
    if n <> 1 then raise exception 'Active student denied workspace_file'; end if;

    select count(*) into n from api.get_storage_object_for_actor(u_student_a, req_priv_mat, false);
    if n <> 0 then raise exception 'Student read private_material'; end if;

    select count(*) into n from api.get_storage_object_for_actor(u_student_a, req_test_obj, false);
    if n <> 0 then raise exception 'Student read test object'; end if;

    select count(*) into n from api.get_storage_object_for_actor(u_student_a, req_pub_private, false);
    if n <> 0 then raise exception 'Student read publication_private'; end if;

    -- 10. Per-student visibility false hides workspace_file for that student
    perform * from api.set_enrollment_visibility(u_teacher_a, ws_id, en_a_id, prob_id, false);
    select count(*) into n from api.get_storage_object_for_actor(u_student_a, req_ws_file, false);
    if n <> 0 then raise exception 'Student read workspace_file of hidden problem'; end if;

    perform * from api.set_enrollment_visibility(u_teacher_a, ws_id, en_a_id, prob_id, true);
    perform * from api.set_problem_deadline(u_teacher_a, ws_id, null, prob_id, now() + interval '2 days');

    select count(*) into n from api.get_student_lesson(u_student_a, en_a_id);
    if n <> 1 then raise exception 'Expected student lesson row'; end if;

    -- 11. Blocked student cannot rejoin
    perform * from api.update_enrollment_status(u_teacher_a, ws_id, en_a_id, 'blocked');
    join_res := api.join_publication(u_student_a, digest_good_2);
    if join_res->>'outcome' <> 'blocked' then
      raise exception 'Expected blocked outcome';
    end if;

    -- 12. Revoke join code and unpublish
    perform * from api.revoke_join_code(u_teacher_a, ws_id, jc.id);
    perform * from api.set_publication_state(u_teacher_a, ws_id, 'unpublish', null, null, null, null, null, null);

    raise exception 'regression_ok';
  exception when raise_exception then
    if sqlerrm <> 'regression_ok' then raise; end if;
  end;
end $$;
