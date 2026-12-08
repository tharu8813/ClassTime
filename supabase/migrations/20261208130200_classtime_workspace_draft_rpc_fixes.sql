-- Phase 4D additive fix: support problemLegacyId/libraryLegacyId in problem_library and default nodeType in api.apply_draft_changes.

create or replace function api.apply_draft_changes(
  p_actor_id uuid,
  p_workspace_id uuid,
  p_expected_revision bigint,
  p_changes jsonb
) returns table(
  draft_revision bigint,
  updated_at timestamptz,
  id_map jsonb
)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_ws public.workspaces%rowtype;
  v_can_write boolean;
  v_item jsonb;
  v_op text;
  v_entity text;
  v_id uuid;
  v_legacy text;
  v_fields jsonb;
  v_id_map jsonb := '{}'::jsonb;
  v_obj_key text;
  v_obj_sha text;
  v_obj_size bigint;
  v_req_id uuid;
  v_lesson_id uuid;
  v_problem_id uuid;
  v_library_id uuid;
  v_after public.workspaces%rowtype;
begin
  if p_actor_id is null or not exists(select 1 from public.user_roles r where r.user_id = p_actor_id and r.role = 'teacher') then
    raise exception 'Teacher role required';
  end if;

  select * into v_ws
  from public.workspaces w
  where w.id = p_workspace_id
    and w.deleted_at is null
  for update;
  if not found then
    raise exception 'Workspace unavailable';
  end if;

  select e.can_write into v_can_write
  from public.billing_entitlements e
  where e.billing_account_id = v_ws.billing_account_id;
  if v_can_write is not true then
    raise exception 'Billing account is read-only';
  end if;

  if not private.can_edit_workspace(p_workspace_id, p_actor_id) then
    raise exception 'Workspace unavailable';
  end if;

  if v_ws.draft_revision <> p_expected_revision then
    raise exception 'Stale or missing draft revision';
  end if;

  for v_item in select * from jsonb_array_elements(p_changes)
  loop
    v_op := v_item->>'op';
    v_entity := v_item->>'entity';
    v_id := nullif(v_item->>'id', '')::uuid;
    v_legacy := nullif(v_item->>'legacyId', '');
    v_fields := coalesce(v_item->'fields', '{}'::jsonb);

    if v_entity = 'workspace' and v_op = 'upsert' then
      update public.workspaces w
      set
        title = case when v_fields ? 'title' then v_fields->>'title' else w.title end,
        description = case when v_fields ? 'description' then coalesce(v_fields->>'description', '') else w.description end,
        settings = case when v_fields ? 'settings' then coalesce(v_fields->'settings', '{}'::jsonb) else w.settings end,
        source_schema_version = case when v_fields ? 'sourceSchemaVersion' then (v_fields->>'sourceSchemaVersion')::integer else w.source_schema_version end,
        legacy_id = case when v_fields ? 'localWorkspaceId' then v_fields->>'localWorkspaceId' else w.legacy_id end
      where w.id = p_workspace_id;

    elsif v_entity = 'lesson' then
      if v_op = 'delete' then
        update public.lessons l
        set deleted_at = now()
        where l.workspace_id = p_workspace_id
          and l.deleted_at is null
          and (l.id = v_id or (v_legacy is not null and lower(l.legacy_id) = lower(v_legacy)));
      elsif v_op = 'move' then
        update public.lessons l
        set position = (v_fields->>'position')::integer, updated_at = now()
        where l.workspace_id = p_workspace_id
          and l.deleted_at is null
          and l.id = v_id;
      elsif v_op = 'upsert' then
        if v_id is null and v_legacy is not null then
          select l.id into v_id from public.lessons l
          where l.workspace_id = p_workspace_id and lower(l.legacy_id) = lower(v_legacy);
        end if;
        if v_id is null then
          v_id := gen_random_uuid();
          insert into public.lessons(id, workspace_id, legacy_id, title, settings, position)
          values (
            v_id,
            p_workspace_id,
            v_legacy,
            v_fields->>'title',
            coalesce(v_fields->'settings', '{}'::jsonb),
            coalesce((v_fields->>'position')::integer, 0)
          );
        else
          update public.lessons l
          set
            title = case when v_fields ? 'title' then v_fields->>'title' else l.title end,
            settings = case when v_fields ? 'settings' then coalesce(v_fields->'settings', '{}'::jsonb) else l.settings end,
            position = case when v_fields ? 'position' then (v_fields->>'position')::integer else l.position end,
            legacy_id = coalesce(v_legacy, l.legacy_id),
            deleted_at = null,
            updated_at = now()
          where l.id = v_id and l.workspace_id = p_workspace_id;
        end if;
        if v_legacy is not null then
          v_id_map := jsonb_set(v_id_map, array['lesson:' || v_legacy], to_jsonb(v_id));
        end if;
      end if;

    elsif v_entity = 'problem' then
      if v_op = 'delete' then
        update public.problems p
        set deleted_at = now()
        where p.workspace_id = p_workspace_id
          and p.deleted_at is null
          and (p.id = v_id or (v_legacy is not null and lower(p.legacy_id) = lower(v_legacy)));
      elsif v_op = 'move' then
        update public.problems p
        set
          lesson_id = coalesce(nullif(v_fields->>'lessonId', '')::uuid, p.lesson_id),
          position = coalesce((v_fields->>'position')::integer, p.position),
          updated_at = now()
        where p.workspace_id = p_workspace_id
          and p.deleted_at is null
          and p.id = v_id;
      elsif v_op = 'upsert' then
        v_lesson_id := nullif(v_fields->>'lessonId', '')::uuid;
        if v_lesson_id is null and v_fields ? 'lessonLegacyId' then
          select l.id into v_lesson_id from public.lessons l
          where l.workspace_id = p_workspace_id and lower(l.legacy_id) = lower(v_fields->>'lessonLegacyId');
        end if;
        if v_id is null and v_legacy is not null then
          select p.id into v_id from public.problems p
          where p.workspace_id = p_workspace_id and lower(p.legacy_id) = lower(v_legacy);
        end if;
        if v_id is null then
          v_id := gen_random_uuid();
          insert into public.problems(
            id, workspace_id, lesson_id, legacy_id, title, description, problem_type, language,
            points, position, difficulty, learning_objectives, hint, examples, settings,
            quiz_prompt, project_settings, assessment_mode, require_identity_confirmation,
            ai_help, ai_tutor_guidance, deferred_grading, allow_student_create_file, allow_student_create_folder
          ) values (
            v_id,
            p_workspace_id,
            v_lesson_id,
            v_legacy,
            v_fields->>'title',
            coalesce(v_fields->>'description', ''),
            v_fields->>'problemType',
            v_fields->>'language',
            coalesce((v_fields->>'points')::numeric, 10),
            coalesce((v_fields->>'position')::integer, 0),
            v_fields->>'difficulty',
            coalesce(v_fields->>'learningObjectives', ''),
            coalesce(v_fields->>'hint', ''),
            coalesce(v_fields->'examples', '[]'::jsonb),
            coalesce(v_fields->'settings', '{}'::jsonb),
            v_fields->'quizPrompt',
            coalesce(v_fields->'projectSettings', '{}'::jsonb),
            coalesce(v_fields->>'assessmentMode', 'learning'),
            coalesce((v_fields->>'requireIdentityConfirmation')::boolean, false),
            coalesce((v_fields->>'aiHelp')::boolean, false),
            coalesce(v_fields->>'aiTutorGuidance', ''),
            coalesce((v_fields->>'deferredGrading')::boolean, false),
            coalesce((v_fields->>'allowStudentCreateFile')::boolean, false),
            coalesce((v_fields->>'allowStudentCreateFolder')::boolean, false)
          );
        else
          update public.problems p
          set
            lesson_id = coalesce(v_lesson_id, p.lesson_id),
            title = case when v_fields ? 'title' then v_fields->>'title' else p.title end,
            description = case when v_fields ? 'description' then coalesce(v_fields->>'description', '') else p.description end,
            problem_type = case when v_fields ? 'problemType' then v_fields->>'problemType' else p.problem_type end,
            language = case when v_fields ? 'language' then v_fields->>'language' else p.language end,
            points = case when v_fields ? 'points' then (v_fields->>'points')::numeric else p.points end,
            position = case when v_fields ? 'position' then (v_fields->>'position')::integer else p.position end,
            difficulty = case when v_fields ? 'difficulty' then v_fields->>'difficulty' else p.difficulty end,
            learning_objectives = case when v_fields ? 'learningObjectives' then coalesce(v_fields->>'learningObjectives', '') else p.learning_objectives end,
            hint = case when v_fields ? 'hint' then coalesce(v_fields->>'hint', '') else p.hint end,
            examples = case when v_fields ? 'examples' then coalesce(v_fields->'examples', '[]'::jsonb) else p.examples end,
            settings = case when v_fields ? 'settings' then coalesce(v_fields->'settings', '{}'::jsonb) else p.settings end,
            quiz_prompt = case when v_fields ? 'quizPrompt' then v_fields->'quizPrompt' else p.quiz_prompt end,
            project_settings = case when v_fields ? 'projectSettings' then coalesce(v_fields->'projectSettings', '{}'::jsonb) else p.project_settings end,
            assessment_mode = case when v_fields ? 'assessmentMode' then v_fields->>'assessmentMode' else p.assessment_mode end,
            require_identity_confirmation = case when v_fields ? 'requireIdentityConfirmation' then (v_fields->>'requireIdentityConfirmation')::boolean else p.require_identity_confirmation end,
            ai_help = case when v_fields ? 'aiHelp' then (v_fields->>'aiHelp')::boolean else p.ai_help end,
            ai_tutor_guidance = case when v_fields ? 'aiTutorGuidance' then coalesce(v_fields->>'aiTutorGuidance', '') else p.ai_tutor_guidance end,
            deferred_grading = case when v_fields ? 'deferredGrading' then (v_fields->>'deferredGrading')::boolean else p.deferred_grading end,
            allow_student_create_file = case when v_fields ? 'allowStudentCreateFile' then (v_fields->>'allowStudentCreateFile')::boolean else p.allow_student_create_file end,
            allow_student_create_folder = case when v_fields ? 'allowStudentCreateFolder' then (v_fields->>'allowStudentCreateFolder')::boolean else p.allow_student_create_folder end,
            grading_version = p.grading_version + 1,
            legacy_id = coalesce(v_legacy, p.legacy_id),
            deleted_at = null,
            updated_at = now()
          where p.id = v_id and p.workspace_id = p_workspace_id;
        end if;
        if v_legacy is not null then
          v_id_map := jsonb_set(v_id_map, array['problem:' || v_legacy], to_jsonb(v_id));
        end if;
      end if;

    elsif v_entity = 'project_node' then
      if v_op = 'delete' then
        delete from public.problem_project_nodes n
        where n.workspace_id = p_workspace_id
          and (n.id = v_id or (v_legacy is not null and lower(n.legacy_id) = lower(v_legacy)));
      elsif v_op = 'upsert' then
        v_problem_id := nullif(v_fields->>'problemId', '')::uuid;
        if v_problem_id is null and v_fields ? 'problemLegacyId' then
          select p.id into v_problem_id from public.problems p
          where p.workspace_id = p_workspace_id and lower(p.legacy_id) = lower(v_fields->>'problemLegacyId');
        end if;
        v_obj_key := null; v_obj_sha := null; v_obj_size := null;
        if v_fields ? 'objectRequestId' and v_fields->>'objectRequestId' is not null then
          v_req_id := (v_fields->>'objectRequestId')::uuid;
          select so.object_key, so.sha256, so.size_bytes
          into v_obj_key, v_obj_sha, v_obj_size
          from public.storage_objects so
          where so.request_id = v_req_id
            and so.workspace_id = p_workspace_id;
          if not found then
            raise exception 'Ready storage object in matching scope required';
          end if;
        end if;
        if v_id is null and v_legacy is not null then
          select n.id into v_id from public.problem_project_nodes n
          where n.workspace_id = p_workspace_id and lower(n.legacy_id) = lower(v_legacy);
        end if;
        if v_id is null then
          v_id := gen_random_uuid();
          insert into public.problem_project_nodes(
            id, workspace_id, problem_id, legacy_id, path, node_type,
            object_key, sha256, size_bytes, read_only, allow_student_delete,
            allow_student_rename, required_gui_form
          ) values (
            v_id, p_workspace_id, v_problem_id, v_legacy, v_fields->>'path',
            coalesce(nullif(v_fields->>'nodeType', ''), 'file'), v_obj_key, v_obj_sha, v_obj_size,
            coalesce((v_fields->>'readOnly')::boolean, false),
            coalesce((v_fields->>'allowStudentDelete')::boolean, false),
            coalesce((v_fields->>'allowStudentRename')::boolean, false),
            v_fields->'requiredGuiForm'
          );
        else
          update public.problem_project_nodes n
          set
            path = case when v_fields ? 'path' then v_fields->>'path' else n.path end,
            object_key = coalesce(v_obj_key, n.object_key),
            sha256 = coalesce(v_obj_sha, n.sha256),
            size_bytes = coalesce(v_obj_size, n.size_bytes),
            read_only = case when v_fields ? 'readOnly' then (v_fields->>'readOnly')::boolean else n.read_only end,
            allow_student_delete = case when v_fields ? 'allowStudentDelete' then (v_fields->>'allowStudentDelete')::boolean else n.allow_student_delete end,
            allow_student_rename = case when v_fields ? 'allowStudentRename' then (v_fields->>'allowStudentRename')::boolean else n.allow_student_rename end,
            required_gui_form = case when v_fields ? 'requiredGuiForm' then v_fields->'requiredGuiForm' else n.required_gui_form end
          where n.id = v_id and n.workspace_id = p_workspace_id;
        end if;
        if v_legacy is not null then
          v_id_map := jsonb_set(v_id_map, array['project_node:' || v_legacy], to_jsonb(v_id));
        end if;
      end if;

    elsif v_entity = 'test' then
      if v_op = 'delete' then
        delete from public.problem_tests t
        where t.workspace_id = p_workspace_id
          and (t.id = v_id or (v_legacy is not null and lower(t.legacy_id) = lower(v_legacy)));
      elsif v_op = 'upsert' then
        v_problem_id := nullif(v_fields->>'problemId', '')::uuid;
        if v_problem_id is null and v_fields ? 'problemLegacyId' then
          select p.id into v_problem_id from public.problems p
          where p.workspace_id = p_workspace_id and lower(p.legacy_id) = lower(v_fields->>'problemLegacyId');
        end if;
        v_obj_key := null; v_obj_sha := null; v_obj_size := null;
        if v_fields ? 'objectRequestId' and v_fields->>'objectRequestId' is not null then
          v_req_id := (v_fields->>'objectRequestId')::uuid;
          select so.object_key, so.sha256, so.size_bytes
          into v_obj_key, v_obj_sha, v_obj_size
          from public.storage_objects so
          where so.request_id = v_req_id
            and so.workspace_id = p_workspace_id;
          if not found then
            raise exception 'Ready storage object in matching scope required';
          end if;
        end if;
        if v_id is null and v_legacy is not null then
          select t.id into v_id from public.problem_tests t
          where t.workspace_id = p_workspace_id and lower(t.legacy_id) = lower(v_legacy);
        end if;
        if v_id is null then
          v_id := gen_random_uuid();
          insert into public.problem_tests(
            id, workspace_id, problem_id, legacy_id, test_type, visibility,
            official_only, weight, required, position, payload_object_key, sha256, size_bytes
          ) values (
            v_id, p_workspace_id, v_problem_id, v_legacy,
            v_fields->>'testType',
            coalesce(v_fields->>'visibility', 'public'),
            coalesce((v_fields->>'officialOnly')::boolean, false),
            coalesce((v_fields->>'weight')::numeric, 1),
            coalesce((v_fields->>'required')::boolean, false),
            coalesce((v_fields->>'position')::integer, 0),
            v_obj_key, v_obj_sha, v_obj_size
          );
        else
          update public.problem_tests t
          set
            test_type = case when v_fields ? 'testType' then v_fields->>'testType' else t.test_type end,
            visibility = case when v_fields ? 'visibility' then v_fields->>'visibility' else t.visibility end,
            official_only = case when v_fields ? 'officialOnly' then (v_fields->>'officialOnly')::boolean else t.official_only end,
            weight = case when v_fields ? 'weight' then (v_fields->>'weight')::numeric else t.weight end,
            required = case when v_fields ? 'required' then (v_fields->>'required')::boolean else t.required end,
            position = case when v_fields ? 'position' then (v_fields->>'position')::integer else t.position end,
            payload_object_key = coalesce(v_obj_key, t.payload_object_key),
            sha256 = coalesce(v_obj_sha, t.sha256),
            size_bytes = coalesce(v_obj_size, t.size_bytes)
          where t.id = v_id and t.workspace_id = p_workspace_id;
        end if;
        if v_legacy is not null then
          v_id_map := jsonb_set(v_id_map, array['test:' || v_legacy], to_jsonb(v_id));
        end if;
      end if;

    elsif v_entity = 'library' then
      if v_op = 'delete' then
        delete from public.workspace_libraries wl
        where wl.workspace_id = p_workspace_id
          and (wl.id = v_id or (v_legacy is not null and lower(wl.legacy_id) = lower(v_legacy)));
      elsif v_op = 'upsert' then
        v_obj_key := null; v_obj_sha := null; v_obj_size := null;
        if v_fields ? 'objectRequestId' and v_fields->>'objectRequestId' is not null then
          v_req_id := (v_fields->>'objectRequestId')::uuid;
          select so.object_key, so.sha256, so.size_bytes
          into v_obj_key, v_obj_sha, v_obj_size
          from public.storage_objects so
          where so.request_id = v_req_id
            and so.workspace_id = p_workspace_id;
          if not found then
            raise exception 'Ready storage object in matching scope required';
          end if;
        end if;
        if v_id is null and v_legacy is not null then
          select wl.id into v_id from public.workspace_libraries wl
          where wl.workspace_id = p_workspace_id and lower(wl.legacy_id) = lower(v_legacy);
        end if;
        if v_id is null then
          v_id := gen_random_uuid();
          insert into public.workspace_libraries(
            id, workspace_id, legacy_id, name, purpose, object_key, sha256, size_bytes
          ) values (
            v_id, p_workspace_id, v_legacy, v_fields->>'name', v_fields->>'purpose',
            v_obj_key, v_obj_sha, v_obj_size
          );
        else
          update public.workspace_libraries wl
          set
            name = case when v_fields ? 'name' then v_fields->>'name' else wl.name end,
            purpose = case when v_fields ? 'purpose' then v_fields->>'purpose' else wl.purpose end,
            object_key = coalesce(v_obj_key, wl.object_key),
            sha256 = coalesce(v_obj_sha, wl.sha256),
            size_bytes = coalesce(v_obj_size, wl.size_bytes)
          where wl.id = v_id and wl.workspace_id = p_workspace_id;
        end if;
        if v_legacy is not null then
          v_id_map := jsonb_set(v_id_map, array['library:' || v_legacy], to_jsonb(v_id));
        end if;
      end if;

    elsif v_entity = 'problem_library' then
      v_problem_id := nullif(v_fields->>'problemId', '')::uuid;
      if v_problem_id is null and v_fields ? 'problemLegacyId' then
        select p.id into v_problem_id from public.problems p
        where p.workspace_id = p_workspace_id and lower(p.legacy_id) = lower(v_fields->>'problemLegacyId');
      end if;
      v_library_id := nullif(v_fields->>'libraryId', '')::uuid;
      if v_library_id is null and v_fields ? 'libraryLegacyId' then
        select wl.id into v_library_id from public.workspace_libraries wl
        where wl.workspace_id = p_workspace_id and lower(wl.legacy_id) = lower(v_fields->>'libraryLegacyId');
      end if;
      if v_op = 'delete' then
        delete from public.problem_libraries pl
        where pl.workspace_id = p_workspace_id
          and pl.problem_id = v_problem_id
          and pl.library_id = v_library_id;
      elsif v_op = 'upsert' then
        insert into public.problem_libraries(workspace_id, problem_id, library_id)
        values (p_workspace_id, v_problem_id, v_library_id)
        on conflict do nothing;
      end if;

    elsif v_entity = 'private_material' then
      v_problem_id := coalesce(v_id, nullif(v_fields->>'problemId', '')::uuid);
      if v_problem_id is null and v_fields ? 'problemLegacyId' then
        select p.id into v_problem_id from public.problems p
        where p.workspace_id = p_workspace_id and lower(p.legacy_id) = lower(v_fields->>'problemLegacyId');
      end if;
      if v_op = 'delete' then
        delete from public.problem_private_materials pm
        where pm.workspace_id = p_workspace_id and pm.problem_id = v_problem_id;
      elsif v_op = 'upsert' then
        v_obj_key := null; v_obj_sha := null;
        if v_fields ? 'answerObjectRequestId' and v_fields->>'answerObjectRequestId' is not null then
          v_req_id := (v_fields->>'answerObjectRequestId')::uuid;
          select so.object_key, so.sha256
          into v_obj_key, v_obj_sha
          from public.storage_objects so
          where so.request_id = v_req_id
            and so.workspace_id = p_workspace_id;
          if not found then
            raise exception 'Ready storage object in matching scope required';
          end if;
        end if;
        insert into public.problem_private_materials(
          problem_id, workspace_id, teacher_notes, answer_object_key, answer_sha256, grading_settings
        ) values (
          v_problem_id,
          p_workspace_id,
          coalesce(v_fields->>'teacherNotes', ''),
          v_obj_key,
          v_obj_sha,
          coalesce(v_fields->'gradingSettings', '{}'::jsonb)
        )
        on conflict (problem_id) do update set
          teacher_notes = case when v_fields ? 'teacherNotes' then coalesce(v_fields->>'teacherNotes', '') else public.problem_private_materials.teacher_notes end,
          answer_object_key = case when v_fields ? 'answerObjectRequestId' then v_obj_key else public.problem_private_materials.answer_object_key end,
          answer_sha256 = case when v_fields ? 'answerObjectRequestId' then v_obj_sha else public.problem_private_materials.answer_sha256 end,
          grading_settings = case when v_fields ? 'gradingSettings' then coalesce(v_fields->'gradingSettings', '{}'::jsonb) else public.problem_private_materials.grading_settings end;
      end if;
    end if;
  end loop;

  select * into v_after from public.workspaces w where w.id = p_workspace_id;

  return query select
    v_after.draft_revision,
    v_after.updated_at,
    v_id_map;
end $$;
