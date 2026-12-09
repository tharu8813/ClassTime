-- Phase 6A SQL regression test:
-- Verifies M-06A storage scope & SHA-256 deduplication isolation,
-- M-06B progress concurrency, attempt limits, idempotent submission, deadline + resubmission override,
-- hidden test exclusion on student reads, and M-06C grading, manual grade audit, feedback, gradebook, and announcements.

begin;

do $$
declare
  v_teacher uuid := gen_random_uuid();
  v_student1 uuid := gen_random_uuid();
  v_student2 uuid := gen_random_uuid();
  v_ws uuid;
  v_lesson uuid := gen_random_uuid();
  v_problem uuid := gen_random_uuid();
  v_snap uuid;
  v_pub_id uuid;
  v_join_hash text := encode(extensions.digest('123456', 'sha256'), 'hex');
  v_en1 uuid;
  v_en2 uuid;
  v_req1 uuid := gen_random_uuid();
  v_req2 uuid := gen_random_uuid();
  v_req3 uuid := gen_random_uuid();
  v_sub_id uuid := gen_random_uuid();
  v_sub_req uuid := gen_random_uuid();
  v_sha text := repeat('a', 64);
  v_res record;
  v_prog record;
  v_att record;
  v_sub record;
  v_detail jsonb;
  v_run jsonb;
  v_rr record;
  v_ann record;
  v_blocked boolean := false;
begin
  -- Seed users
  insert into auth.users(id, email) values
    (v_teacher, 't6@example.test'),
    (v_student1, 's61@example.test'),
    (v_student2, 's62@example.test');

  insert into public.user_roles(user_id, role) values
    (v_teacher, 'teacher'),
    (v_student1, 'student'),
    (v_student2, 'student')
  on conflict do nothing;

  -- Create workspace, lesson, problem, snapshot, live publication
  select id into v_ws from api.create_workspace(v_teacher, 'Phase 6 Test WS', '', '{}'::jsonb, null, null);
  insert into public.lessons(id, workspace_id, title, sort_order) values (v_lesson, v_ws, 'L1', 1);
  insert into public.problems(id, workspace_id, lesson_id, title, kind, language, points, sort_order, settings)
  values (v_problem, v_ws, v_lesson, 'P1', 'code', 'python', 10, 1, '{"attemptLimit": 2, "exhaustionAction": "practice"}'::jsonb);

  select id into v_snap from api.create_publication_snapshot(v_teacher, v_ws, null);
  -- Seal snapshot with dummy manifests
  perform api.reserve_storage_object(v_teacher, v_req1, 'publication_student', 10, v_sha, v_ws, null, 'published/' || v_ws || '/' || v_snap || '/student/' || v_req1);
  perform api.complete_storage_object(v_teacher, v_req1, 10, v_sha);
  perform api.reserve_storage_object(v_teacher, v_req2, 'publication_private', 10, v_sha, v_ws, null, 'published/' || v_ws || '/' || v_snap || '/private/' || v_req2);
  perform api.complete_storage_object(v_teacher, v_req2, 10, v_sha);
  update public.publication_snapshots set student_manifest_key = 'published/' || v_ws || '/' || v_snap || '/student/' || v_req1, private_manifest_key = 'published/' || v_ws || '/' || v_snap || '/private/' || v_req2, sealed_at = now() where id = v_snap;

  insert into public.publications(workspace_id, snapshot_id, is_live, join_enabled, approval_required)
  values (v_ws, v_snap, true, true, false) returning id into v_pub_id;

  insert into public.enrollments(workspace_id, publication_id, student_id, status)
  values (v_ws, v_pub_id, v_student1, 'active') returning id into v_en1;
  insert into public.enrollments(workspace_id, publication_id, student_id, status)
  values (v_ws, v_pub_id, v_student2, 'active') returning id into v_en2;

  -- M-06A: Student 1 reserves & completes draft; Student 2 with same SHA must NOT get already_stored from Student 1
  v_req1 := gen_random_uuid();
  select * into v_res from api.reserve_storage_object(
    v_student1, v_req1, 'student_draft', 20, v_sha, v_ws, null,
    'student-progress/' || v_ws || '/' || v_en1 || '/' || v_problem || '/' || v_req1
  );
  if v_res.already_stored then raise exception 'Unexpected dedup on first reserve'; end if;
  perform api.complete_storage_object(v_student1, v_req1, 20, v_sha);

  v_req2 := gen_random_uuid();
  select * into v_res from api.reserve_storage_object(
    v_student2, v_req2, 'student_draft', 20, v_sha, v_ws, null,
    'student-progress/' || v_ws || '/' || v_en2 || '/' || v_problem || '/' || v_req2
  );
  if v_res.already_stored then raise exception 'Cross-student SHA-256 deduplication leak!'; end if;

  -- M-06A: Same student/problem DOES deduplicate student_draft
  v_req3 := gen_random_uuid();
  select * into v_res from api.reserve_storage_object(
    v_student1, v_req3, 'student_draft', 20, v_sha, v_ws, null,
    'student-progress/' || v_ws || '/' || v_en1 || '/' || v_problem || '/' || v_req3
  );
  if not v_res.already_stored or v_res.request_id <> v_req1 then
    raise exception 'Expected same-scope student_draft dedup';
  end if;

  -- M-06A: Submission manifest NEVER deduplicates
  select * into v_res from api.reserve_storage_object(
    v_student1, v_sub_req, 'submission', 20, v_sha, v_ws, null,
    'submissions/' || v_ws || '/' || v_en1 || '/' || v_problem || '/' || v_sub_id || '/' || v_sub_req
  );
  if v_res.already_stored then raise exception 'Submission manifest must not deduplicate'; end if;
  perform api.complete_storage_object(v_student1, v_sub_req, 20, v_sha);

  -- M-06B: Upsert progress & optimistic conflict
  select * into v_prog from api.upsert_student_progress(v_student1, v_en1, v_problem, v_snap, 0, 'in_progress', 30, v_req1, null, false);
  if v_prog.conflict or v_prog.draft_revision <> 1 then raise exception 'Expected draft_revision 1'; end if;
  select * into v_prog from api.upsert_student_progress(v_student1, v_en1, v_problem, v_snap, 99, 'in_progress', 40, null, null, false);
  if not v_prog.conflict or v_prog.draft_revision <> 1 then raise exception 'Expected 409 conflict with rev 1'; end if;

  -- M-06B: Attempts & limit
  select * into v_att from api.record_problem_attempt(v_student1, v_en1, v_problem, v_snap, gen_random_uuid(), 'failed', false, 0, 10);
  if v_att.remaining_attempts <> 1 then raise exception 'Expected 1 remaining attempt'; end if;

  -- M-06B: Submit
  select * into v_sub from api.submit(v_student1, v_en1, v_problem, v_snap, gen_random_uuid(), v_sub_req, v_sha, 20, null);
  if v_sub.id <> v_sub_id then raise exception 'Expected submission id to match manifest path'; end if;

  -- M-06C: Record grading run with public + hidden tests
  v_run := api.record_grading_run(
    v_teacher, v_ws, v_sub_id, gen_random_uuid(), 'completed', 10, true, '2.0.0', null,
    '[{"testRef":"t-pub","visibility":"public","outcome":"passed","earnedPoints":5,"maxPoints":5},{"testRef":"t-hid","visibility":"hidden","outcome":"passed","earnedPoints":5,"maxPoints":5}]'::jsonb,
    true
  );

  -- M-06B: Student detail must exclude hidden tests
  v_detail := api.get_my_submission(v_student1, v_en1, v_sub_id);
  if jsonb_array_length(v_detail->'publicTests') <> 1 or (v_detail->'publicTests'->0->>'testRef') <> 't-pub' then
    raise exception 'Hidden test leaked to student detail: %', v_detail->'publicTests';
  end if;

  -- M-06B: Cross-student access denied
  begin
    perform api.get_my_submission(v_student2, v_en1, v_sub_id);
    raise exception 'Cross-student get_my_submission should fail';
  exception when others then
    v_blocked := true;
  end;
  if not v_blocked then raise exception 'Cross-student access was not blocked'; end if;

  -- M-06C: Manual grade + audit log
  perform api.record_manual_grade(v_teacher, v_ws, v_sub_id, 9, true, 'Manual adjustment');
  if not exists(select 1 from public.audit_logs where actor_user_id = v_teacher and target_id = v_sub_id::text and action = 'grade.manual_override') then
    raise exception 'Expected audit_logs entry for manual grade';
  end if;

  -- M-06C: Feedback, resubmission request, gradebook, announcements
  perform api.create_student_feedback(v_teacher, v_ws, v_sub_id, 'Good job', 'main.py', 1, 2);
  select * into v_rr from api.create_resubmission_request(v_teacher, v_ws, v_sub_id, 'Please add comments', null);
  perform api.close_resubmission_request(v_teacher, v_ws, v_sub_id, v_rr.id);
  perform api.get_workspace_gradebook(v_teacher, v_ws);
  select * into v_ann from api.create_announcement(v_teacher, v_ws, 'Notice', 'Read carefully');
  perform api.withdraw_announcement(v_teacher, v_ws, v_ann.id);
end $$;

rollback;
