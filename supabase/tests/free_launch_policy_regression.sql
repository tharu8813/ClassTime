-- Phase 8A free open launch policy regression. All fixtures are rolled back.
do $$
declare
  u uuid;
  operator_id uuid;
  b uuid;
  w uuid;
  l uuid;
  p uuid;
  i integer;
  v_skipped boolean;
  v_reason text;
begin
  begin
    insert into auth.users(id) values(gen_random_uuid()) returning id into u;
    insert into auth.users(id) values(gen_random_uuid()) returning id into operator_id;
    insert into public.user_roles(user_id, role) values(operator_id, 'admin');
    execute 'set local role service_role';

    -- 1. Existing catalog seeds (plans & plan_features) must remain untouched.
    if not exists(
      select 1 from public.plans
      where code = 'free'
        and storage_bytes = 3000000000
        and max_published_workspaces = 5
        and max_students_per_workspace = 30
    ) then
      raise exception 'Free plan catalog seed was mutated';
    end if;

    if not exists(
      select 1 from public.plan_features
      where plan_code = 'free'
        and feature_code = 'grading.hidden_tests'
        and enabled = false
    ) then
      raise exception 'Free plan_features seed was mutated';
    end if;

    insert into public.user_roles(user_id, role) values(u, 'teacher');
    insert into public.billing_accounts(scope, owner_user_id) values('individual', u) returning id into b;

    -- The administrator guard must remain active after schema bootstrap.
    begin
      update public.service_feature_flags set enabled=false, updated_by=u where code='free_launch_mode';
      raise exception 'Non-admin flag change accepted';
    exception when raise_exception then
      if sqlerrm <> 'Administrator required' then raise; end if;
    end;

    -- 2. With free_launch_mode = true, billing_entitlements applies free open launch limits.
    update public.service_feature_flags set enabled = true, updated_by=operator_id where code = 'free_launch_mode';
    if not exists(
      select 1 from public.billing_entitlements
      where billing_account_id = b
        and effective_plan_code = 'free'
        and storage_bytes = 200000000
        and max_published_workspaces = 5
        and max_students_per_workspace = 40
        and workspace_history_days = 14
        and student_history_days = 14
        and trash_retention_days = 14
        and backup_retention_days = 30
        and submission_retention_days = 180
    ) then
      raise exception 'Free launch entitlements override mismatch';
    end if;

    -- 3. Hidden tests and scheduled publications are allowed in free_launch_mode = true.
    insert into public.workspaces(billing_account_id, created_by, title)
    values(b, u, 'Free Launch WS') returning id into w;

    insert into public.lessons(workspace_id, title, position)
    values(w, 'Lesson 1', 1) returning id into l;

    insert into public.problems(workspace_id, lesson_id, problem_type, title, position)
    values(w, l, 'console', 'Problem 1', 1) returning id into p;

    insert into public.storage_objects(object_key, billing_account_id, workspace_id, request_id, purpose, reserved_bytes, reservation_expires_at)
    values('workspaces/' || w || '/private/tests/free-launch.json', b, w, gen_random_uuid(), 'test', 0, now() + interval '1 hour');
    update public.storage_objects set status='ready', size_bytes=0, sha256=repeat('a',64)
    where object_key='workspaces/' || w || '/private/tests/free-launch.json';
    insert into public.problem_tests(
      workspace_id, problem_id, test_type, visibility, official_only, weight, position, payload_object_key, sha256, size_bytes
    ) values(
      w, p, 'console', 'hidden', true, 1, 1, 'workspaces/' || w || '/private/tests/free-launch.json', repeat('a', 64), 0
    );

    -- 4. Per-file (> 10 MB) and per-workspace (> 50 MB) storage limits are enforced.
    begin
      insert into public.storage_objects(
        object_key, billing_account_id, workspace_id, request_id, purpose, status, reserved_bytes, reservation_expires_at
      ) values(
        'workspaces/' || w || '/files/too-big.bin', b, w, gen_random_uuid(), 'workspace_file', 'reserved', 10000001, now() + interval '1 hour'
      );
      raise exception 'Over-10MB file reservation accepted';
    exception when raise_exception then
      if sqlerrm <> 'File size limit exceeded' then raise; end if;
    end;

    for i in 1..5 loop
      insert into public.storage_objects(
        object_key, billing_account_id, workspace_id, request_id, purpose, status, reserved_bytes, reservation_expires_at
      ) values(
        'workspaces/' || w || '/files/chunk-' || i || '.bin', b, w, gen_random_uuid(), 'workspace_file', 'reserved', 10000000, now() + interval '1 hour'
      );
    end loop;

    begin
      insert into public.storage_objects(
        object_key, billing_account_id, workspace_id, request_id, purpose, status, reserved_bytes, reservation_expires_at
      ) values(
        'workspaces/' || w || '/files/chunk-6.bin', b, w, gen_random_uuid(), 'workspace_file', 'reserved', 1, now() + interval '1 hour'
      );
      raise exception 'Over-50MB workspace storage accepted';
    exception when raise_exception then
      if sqlerrm <> 'Workspace storage quota exceeded' then raise; end if;
    end;

    -- 5. Toggling free_launch_mode = false restores original free plan limits (3 GB, 30 students, no hidden tests).
    update public.service_feature_flags set enabled = false, updated_by=operator_id where code = 'free_launch_mode';
    if not exists(
      select 1 from public.billing_entitlements
      where billing_account_id = b
        and effective_plan_code = 'free'
        and storage_bytes = 3000000000
        and max_published_workspaces = 5
        and max_students_per_workspace = 30
        and workspace_history_days = 0
    ) then
      raise exception 'Catalog fallback mismatch when free_launch_mode = false';
    end if;

    begin
      insert into public.problem_tests(
        workspace_id, problem_id, test_type, visibility, official_only, weight, position, payload_object_key, sha256, size_bytes
      ) values(
        w, p, 'console', 'hidden', true, 1, 2, 'workspaces/' || w || '/private/tests/free-launch.json', repeat('a', 64), 0
      );
      raise exception 'Hidden test accepted while free_launch_mode = false';
    exception when raise_exception then
      if sqlerrm <> 'Hidden tests require eligible plan' then raise; end if;
    end;

    -- 6. automatic_storage_cleanup = false skips cleanup safely.
    update public.service_feature_flags set enabled = false, updated_by=operator_id where code = 'automatic_storage_cleanup';
    select r.skipped, r.reason into v_skipped, v_reason from api.run_storage_retention_cleanup(10) r;
    if v_skipped is not true or v_reason <> 'flag_disabled' then
      raise exception 'Cleanup should skip when automatic_storage_cleanup is false';
    end if;

    execute 'reset role';
    raise exception using errcode = 'ZX001', message = 'rollback fixture';
  exception when sqlstate 'ZX001' then
    null;
  end;
end $$;

select 'free launch policy regression passed' as result;
