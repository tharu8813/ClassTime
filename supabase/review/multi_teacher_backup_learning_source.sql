-- REVIEW ONLY. Internal learning-data source, not a restorable archive.
-- The STABLE outer RPC and nested draft capture share one MVCC snapshot.
-- Explicit field allowlists omit request receipts and unrelated account data.
create function api.review_capture_backup_learning_source(
  p_actor_id uuid,p_session_id uuid,p_workspace_id uuid
) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  draft_source jsonb; records jsonb:='{}'::jsonb; items jsonb;
  row_count integer:=0;
begin
  draft_source:=api.review_capture_backup_draft_source(p_actor_id,p_session_id,p_workspace_id);
  if draft_source->>'status' is distinct from 'ok' then
    return jsonb_build_object('status',coalesce(draft_source->>'status','invalid_source'));
  end if;
  -- Preserve every lesson/problem identity and deletion marker, including
  -- problems with a deleted ancestor. The ordinary draft DTO is unchanged.
  -- Child project/test/material/library rows and their objects are captured
  -- by draftSource; these rows supply the missing historical parent records.
  select coalesce(jsonb_agg(r.item order by r.sort_0),'[]'::jsonb) into items
    from (select jsonb_build_object(
          'id',t.id,
          'workspace_id',t.workspace_id,
          'legacy_id',t.legacy_id,
          'title',t.title,
          'settings',t.settings,
          'position',t.position,
          'created_at',t.created_at,
          'updated_at',t.updated_at,
          'deleted_at',t.deleted_at) as item, t.id as sort_0
          from public.lessons t where t.workspace_id=p_workspace_id
          order by t.id limit 5001) r;
  if jsonb_array_length(items)>5000 then return jsonb_build_object('status','too_large'); end if;
  row_count:=row_count+jsonb_array_length(items);
  if row_count>10000 then return jsonb_build_object('status','too_large'); end if;
  records:=records||jsonb_build_object('draft_lessons',items);
  if octet_length(records::text)>5000000 then return jsonb_build_object('status','too_large'); end if;

  select coalesce(jsonb_agg(r.item order by r.sort_0),'[]'::jsonb) into items
    from (select jsonb_build_object(
          'id',t.id,
          'workspace_id',t.workspace_id,
          'lesson_id',t.lesson_id,
          'legacy_id',t.legacy_id,
          'title',t.title,
          'description',t.description,
          'problem_type',t.problem_type,
          'language',t.language,
          'points',t.points,
          'position',t.position,
          'difficulty',t.difficulty,
          'learning_objectives',t.learning_objectives,
          'hint',t.hint,
          'examples',t.examples,
          'settings',t.settings,
          'quiz_prompt',t.quiz_prompt,
          'project_settings',t.project_settings,
          'assessment_mode',t.assessment_mode,
          'require_identity_confirmation',t.require_identity_confirmation,
          'ai_help',t.ai_help,
          'ai_tutor_guidance',t.ai_tutor_guidance,
          'deferred_grading',t.deferred_grading,
          'grading_version',t.grading_version::text,
          'allow_student_create_file',t.allow_student_create_file,
          'allow_student_create_folder',t.allow_student_create_folder,
          'created_at',t.created_at,
          'updated_at',t.updated_at,
          'deleted_at',t.deleted_at) as item, t.id as sort_0
          from public.problems t where t.workspace_id=p_workspace_id
          order by t.id limit 5001) r;
  if jsonb_array_length(items)>5000 then return jsonb_build_object('status','too_large'); end if;
  row_count:=row_count+jsonb_array_length(items);
  if row_count>10000 then return jsonb_build_object('status','too_large'); end if;
  records:=records||jsonb_build_object('draft_problems',items);
  if octet_length(records::text)>5000000 then return jsonb_build_object('status','too_large'); end if;

  select coalesce(jsonb_agg(r.item order by r.sort_0),'[]'::jsonb) into items
    from (select jsonb_build_object(
          'id',t.id,
          'workspace_id',t.workspace_id,
          'snapshot_id',t.snapshot_id,
          'status',t.status,
          'approval_required',t.approval_required,
          'join_enabled',t.join_enabled,
          'scheduled_start_at',t.scheduled_start_at,
          'scheduled_end_at',t.scheduled_end_at,
          'published_at',t.published_at,
          'updated_at',t.updated_at,
          'enrollment_revision',t.enrollment_revision::text) as item, t.id as sort_0
          from public.publications t where t.workspace_id=p_workspace_id
          order by t.id limit 5001) r;
  if jsonb_array_length(items)>5000 then return jsonb_build_object('status','too_large'); end if;
  row_count:=row_count+jsonb_array_length(items);
  if row_count>10000 then return jsonb_build_object('status','too_large'); end if;
  records:=records||jsonb_build_object('publications',items);
  if octet_length(records::text)>5000000 then return jsonb_build_object('status','too_large'); end if;

  select coalesce(jsonb_agg(r.item order by r.sort_0),'[]'::jsonb) into items
    from (select jsonb_build_object(
          'id',t.id,
          'workspace_id',t.workspace_id,
          'version_number',t.version_number::text,
          'source_draft_revision',t.source_draft_revision::text,
          'created_by',t.created_by,
          'student_manifest_key',t.student_manifest_key,
          'student_manifest_sha256',t.student_manifest_sha256,
          'private_manifest_key',t.private_manifest_key,
          'private_manifest_sha256',t.private_manifest_sha256,
          'created_at',t.created_at,
          'sealed_at',t.sealed_at) as item, t.id as sort_0
          from public.publication_snapshots t where t.workspace_id=p_workspace_id
          order by t.id limit 5001) r;
  if jsonb_array_length(items)>5000 then return jsonb_build_object('status','too_large'); end if;
  row_count:=row_count+jsonb_array_length(items);
  if row_count>10000 then return jsonb_build_object('status','too_large'); end if;
  records:=records||jsonb_build_object('publication_snapshots',items);
  if octet_length(records::text)>5000000 then return jsonb_build_object('status','too_large'); end if;

  select coalesce(jsonb_agg(r.item order by r.sort_0,r.sort_1),'[]'::jsonb) into items
    from (select jsonb_build_object(
          'workspace_id',t.workspace_id,
          'snapshot_id',t.snapshot_id,
          'problem_id',t.problem_id,
          'grading_version',t.grading_version::text,
          'max_points',t.max_points,
          'attempt_limit',t.attempt_limit,
          'exhaustion_action',t.exhaustion_action) as item, t.snapshot_id as sort_0, t.problem_id as sort_1
          from public.publication_snapshot_problems t where t.workspace_id=p_workspace_id
          order by t.snapshot_id,t.problem_id limit 5001) r;
  if jsonb_array_length(items)>5000 then return jsonb_build_object('status','too_large'); end if;
  row_count:=row_count+jsonb_array_length(items);
  if row_count>10000 then return jsonb_build_object('status','too_large'); end if;
  records:=records||jsonb_build_object('publication_snapshot_problems',items);
  if octet_length(records::text)>5000000 then return jsonb_build_object('status','too_large'); end if;

  select coalesce(jsonb_agg(r.item order by r.sort_0),'[]'::jsonb) into items
    from (select jsonb_build_object(
          'id',t.id,
          'publication_id',t.publication_id,
          'workspace_id',t.workspace_id,
          'student_id',t.student_id,
          'status',t.status,
          'requested_at',t.requested_at,
          'approved_at',t.approved_at,
          'status_changed_at',t.status_changed_at) as item, t.id as sort_0
          from public.enrollments t where t.workspace_id=p_workspace_id
          order by t.id limit 5001) r;
  if jsonb_array_length(items)>5000 then return jsonb_build_object('status','too_large'); end if;
  row_count:=row_count+jsonb_array_length(items);
  if row_count>10000 then return jsonb_build_object('status','too_large'); end if;
  records:=records||jsonb_build_object('enrollments',items);
  if octet_length(records::text)>5000000 then return jsonb_build_object('status','too_large'); end if;

  select coalesce(jsonb_agg(r.item order by r.sort_0,r.sort_1),'[]'::jsonb) into items
    from (select jsonb_build_object(
          'workspace_id',t.workspace_id,
          'enrollment_id',t.enrollment_id,
          'problem_id',t.problem_id,
          'snapshot_id',t.snapshot_id,
          'state',t.state,
          'draft_revision',t.draft_revision::text,
          'draft_object_key',t.draft_object_key,
          'draft_sha256',t.draft_sha256,
          'draft_size_bytes',t.draft_size_bytes::text,
          'active_seconds',t.active_seconds::text,
          'started_at',t.started_at,
          'updated_at',t.updated_at) as item, t.enrollment_id as sort_0, t.problem_id as sort_1
          from public.student_progress t where t.workspace_id=p_workspace_id
          order by t.enrollment_id,t.problem_id limit 5001) r;
  if jsonb_array_length(items)>5000 then return jsonb_build_object('status','too_large'); end if;
  row_count:=row_count+jsonb_array_length(items);
  if row_count>10000 then return jsonb_build_object('status','too_large'); end if;
  records:=records||jsonb_build_object('student_progress',items);
  if octet_length(records::text)>5000000 then return jsonb_build_object('status','too_large'); end if;

  select coalesce(jsonb_agg(r.item order by r.sort_0),'[]'::jsonb) into items
    from (select jsonb_build_object(
          'id',t.id,
          'workspace_id',t.workspace_id,
          'enrollment_id',t.enrollment_id,
          'problem_id',t.problem_id,
          'snapshot_id',t.snapshot_id,
          'draft_revision',t.draft_revision::text,
          'object_key',t.object_key,
          'created_at',t.created_at,
          'retain_until',t.retain_until) as item, t.id as sort_0
          from public.student_code_versions t where t.workspace_id=p_workspace_id
          order by t.id limit 5001) r;
  if jsonb_array_length(items)>5000 then return jsonb_build_object('status','too_large'); end if;
  row_count:=row_count+jsonb_array_length(items);
  if row_count>10000 then return jsonb_build_object('status','too_large'); end if;
  records:=records||jsonb_build_object('student_code_versions',items);
  if octet_length(records::text)>5000000 then return jsonb_build_object('status','too_large'); end if;

  select coalesce(jsonb_agg(r.item order by r.sort_0),'[]'::jsonb) into items
    from (select jsonb_build_object(
          'id',t.id,
          'workspace_id',t.workspace_id,
          'enrollment_id',t.enrollment_id,
          'problem_id',t.problem_id,
          'snapshot_id',t.snapshot_id,
          'outcome',t.outcome,
          'counted',t.counted,
          'reported_score',t.reported_score,
          'duration_ms',t.duration_ms::text,
          'recorded_at',t.recorded_at,
          'practice',t.practice) as item, t.id as sort_0
          from public.problem_attempts t where t.workspace_id=p_workspace_id
          order by t.id limit 5001) r;
  if jsonb_array_length(items)>5000 then return jsonb_build_object('status','too_large'); end if;
  row_count:=row_count+jsonb_array_length(items);
  if row_count>10000 then return jsonb_build_object('status','too_large'); end if;
  records:=records||jsonb_build_object('problem_attempts',items);
  if octet_length(records::text)>5000000 then return jsonb_build_object('status','too_large'); end if;

  select coalesce(jsonb_agg(r.item order by r.sort_0,r.sort_1),'[]'::jsonb) into items
    from (select jsonb_build_object(
          'id',t.id,
          'workspace_id',t.workspace_id,
          'enrollment_id',t.enrollment_id,
          'problem_id',t.problem_id,
          'snapshot_id',t.snapshot_id,
          'manifest_object_key',t.manifest_object_key,
          'manifest_sha256',t.manifest_sha256,
          'size_bytes',t.size_bytes::text,
          'submitted_at',t.submitted_at,
          'submission_order',t.submission_order::text) as item, t.submission_order as sort_0, t.id as sort_1
          from public.submissions t where t.workspace_id=p_workspace_id
          order by t.submission_order,t.id limit 5001) r;
  if jsonb_array_length(items)>5000 then return jsonb_build_object('status','too_large'); end if;
  row_count:=row_count+jsonb_array_length(items);
  if row_count>10000 then return jsonb_build_object('status','too_large'); end if;
  records:=records||jsonb_build_object('submissions',items);
  if octet_length(records::text)>5000000 then return jsonb_build_object('status','too_large'); end if;

  select coalesce(jsonb_agg(r.item order by r.sort_0),'[]'::jsonb) into items
    from (select jsonb_build_object(
          'id',t.id,
          'submission_id',t.submission_id,
          'source',t.source,
          'grader_user_id',t.grader_user_id,
          'outcome',t.outcome,
          'score',t.score,
          'passed',t.passed,
          'engine_version',t.engine_version,
          'details_object_key',t.details_object_key,
          'details_sha256',t.details_sha256,
          'graded_at',t.graded_at) as item, t.id as sort_0
          from public.grading_runs t where exists(select 1 from public.submissions s where s.id=t.submission_id and s.workspace_id=p_workspace_id)
          order by t.id limit 5001) r;
  if jsonb_array_length(items)>5000 then return jsonb_build_object('status','too_large'); end if;
  row_count:=row_count+jsonb_array_length(items);
  if row_count>10000 then return jsonb_build_object('status','too_large'); end if;
  records:=records||jsonb_build_object('grading_runs',items);
  if octet_length(records::text)>5000000 then return jsonb_build_object('status','too_large'); end if;

  select coalesce(jsonb_agg(r.item order by r.sort_0,r.sort_1),'[]'::jsonb) into items
    from (select jsonb_build_object(
          'grading_run_id',t.grading_run_id,
          'test_ref',t.test_ref,
          'visibility',t.visibility,
          'outcome',t.outcome,
          'earned_points',t.earned_points,
          'max_points',t.max_points,
          'duration_ms',t.duration_ms::text) as item, t.grading_run_id as sort_0, t.test_ref as sort_1
          from public.grading_test_results t where exists(select 1 from public.grading_runs g join public.submissions s on s.id=g.submission_id where g.id=t.grading_run_id and s.workspace_id=p_workspace_id)
          order by t.grading_run_id,t.test_ref limit 5001) r;
  if jsonb_array_length(items)>5000 then return jsonb_build_object('status','too_large'); end if;
  row_count:=row_count+jsonb_array_length(items);
  if row_count>10000 then return jsonb_build_object('status','too_large'); end if;
  records:=records||jsonb_build_object('grading_test_results',items);
  if octet_length(records::text)>5000000 then return jsonb_build_object('status','too_large'); end if;

  select coalesce(jsonb_agg(r.item order by r.sort_0),'[]'::jsonb) into items
    from (select jsonb_build_object(
          'id',t.id::text,
          'submission_id',t.submission_id,
          'grading_run_id',t.grading_run_id,
          'source',t.source,
          'recorded_by',t.recorded_by,
          'score',t.score,
          'passed',t.passed,
          'reason',t.reason,
          'recorded_at',t.recorded_at) as item, t.id as sort_0
          from public.grades t where exists(select 1 from public.submissions s where s.id=t.submission_id and s.workspace_id=p_workspace_id)
          order by t.id limit 5001) r;
  if jsonb_array_length(items)>5000 then return jsonb_build_object('status','too_large'); end if;
  row_count:=row_count+jsonb_array_length(items);
  if row_count>10000 then return jsonb_build_object('status','too_large'); end if;
  records:=records||jsonb_build_object('grades',items);
  if octet_length(records::text)>5000000 then return jsonb_build_object('status','too_large'); end if;

  select coalesce(jsonb_agg(r.item order by r.sort_0),'[]'::jsonb) into items
    from (select jsonb_build_object(
          'id',t.id,
          'submission_id',t.submission_id,
          'author_id',t.author_id,
          'body',t.body,
          'file_path',t.file_path,
          'line_start',t.line_start,
          'line_end',t.line_end,
          'created_at',t.created_at) as item, t.id as sort_0
          from public.student_feedback t where exists(select 1 from public.submissions s where s.id=t.submission_id and s.workspace_id=p_workspace_id)
          order by t.id limit 5001) r;
  if jsonb_array_length(items)>5000 then return jsonb_build_object('status','too_large'); end if;
  row_count:=row_count+jsonb_array_length(items);
  if row_count>10000 then return jsonb_build_object('status','too_large'); end if;
  records:=records||jsonb_build_object('student_feedback',items);
  if octet_length(records::text)>5000000 then return jsonb_build_object('status','too_large'); end if;

  select coalesce(jsonb_agg(r.item order by r.sort_0),'[]'::jsonb) into items
    from (select jsonb_build_object(
          'id',t.id,
          'submission_id',t.submission_id,
          'requested_by',t.requested_by,
          'message',t.message,
          'requested_at',t.requested_at,
          'expires_at',t.expires_at,
          'fulfilled_by',t.fulfilled_by,
          'closed_at',t.closed_at) as item, t.id as sort_0
          from public.resubmission_requests t where exists(select 1 from public.submissions s where s.id=t.submission_id and s.workspace_id=p_workspace_id)
          order by t.id limit 5001) r;
  if jsonb_array_length(items)>5000 then return jsonb_build_object('status','too_large'); end if;
  row_count:=row_count+jsonb_array_length(items);
  if row_count>10000 then return jsonb_build_object('status','too_large'); end if;
  records:=records||jsonb_build_object('resubmission_requests',items);
  if octet_length(records::text)>5000000 then return jsonb_build_object('status','too_large'); end if;

  select coalesce(jsonb_agg(r.item order by r.sort_0),'[]'::jsonb) into items
    from (select jsonb_build_object(
          'workspace_id',t.workspace_id,
          'publication_id',t.publication_id,
          'problem_id',t.problem_id,
          'due_at',t.due_at,
          'updated_by',t.updated_by,
          'updated_at',t.updated_at) as item, t.problem_id as sort_0
          from public.problem_deadlines t where t.workspace_id=p_workspace_id
          order by t.problem_id limit 5001) r;
  if jsonb_array_length(items)>5000 then return jsonb_build_object('status','too_large'); end if;
  row_count:=row_count+jsonb_array_length(items);
  if row_count>10000 then return jsonb_build_object('status','too_large'); end if;
  records:=records||jsonb_build_object('problem_deadlines',items);
  if octet_length(records::text)>5000000 then return jsonb_build_object('status','too_large'); end if;

  select coalesce(jsonb_agg(r.item order by r.sort_0,r.sort_1),'[]'::jsonb) into items
    from (select jsonb_build_object(
          'workspace_id',t.workspace_id,
          'enrollment_id',t.enrollment_id,
          'problem_id',t.problem_id,
          'visible',t.visible,
          'changed_by',t.changed_by,
          'updated_at',t.updated_at) as item, t.enrollment_id as sort_0, t.problem_id as sort_1
          from public.enrollment_problem_visibility t where t.workspace_id=p_workspace_id
          order by t.enrollment_id,t.problem_id limit 5001) r;
  if jsonb_array_length(items)>5000 then return jsonb_build_object('status','too_large'); end if;
  row_count:=row_count+jsonb_array_length(items);
  if row_count>10000 then return jsonb_build_object('status','too_large'); end if;
  records:=records||jsonb_build_object('enrollment_problem_visibility',items);
  if octet_length(records::text)>5000000 then return jsonb_build_object('status','too_large'); end if;

  select coalesce(jsonb_agg(r.item order by r.sort_0),'[]'::jsonb) into items
    from (select jsonb_build_object(
          'id',t.id,
          'publication_id',t.publication_id,
          'author_id',t.author_id,
          'title',t.title,
          'body',t.body,
          'created_at',t.created_at,
          'withdrawn_at',t.withdrawn_at) as item, t.id as sort_0
          from public.classroom_announcements t where exists(select 1 from public.publications p where p.id=t.publication_id and p.workspace_id=p_workspace_id)
          order by t.id limit 5001) r;
  if jsonb_array_length(items)>5000 then return jsonb_build_object('status','too_large'); end if;
  row_count:=row_count+jsonb_array_length(items);
  if row_count>10000 then return jsonb_build_object('status','too_large'); end if;
  records:=records||jsonb_build_object('classroom_announcements',items);
  if octet_length(records::text)>5000000 then return jsonb_build_object('status','too_large'); end if;

  select coalesce(jsonb_agg(r.item order by r.sort_0),'[]'::jsonb) into items
    from (select jsonb_build_object(
          'id',t.id,
          'workspace_id',t.workspace_id,
          'draft_revision',t.draft_revision::text,
          'object_key',t.object_key,
          'created_by',t.created_by,
          'created_at',t.created_at,
          'retain_until',t.retain_until,
          'label',t.label) as item, t.id as sort_0
          from public.workspace_versions t where t.workspace_id=p_workspace_id
          order by t.id limit 5001) r;
  if jsonb_array_length(items)>5000 then return jsonb_build_object('status','too_large'); end if;
  row_count:=row_count+jsonb_array_length(items);
  if row_count>10000 then return jsonb_build_object('status','too_large'); end if;
  records:=records||jsonb_build_object('workspace_versions',items);
  if octet_length(records::text)>5000000 then return jsonb_build_object('status','too_large'); end if;

  -- Historical student enrollment/publication states are evidence, not live
  -- authority. No join digests, profiles, sessions, invitations, role grants,
  -- receipt rows, or previous backup bytes are exported by this RPC.
  return jsonb_build_object('status','ok','format','classtime.review.learning-source.v1',
    'workspaceId',p_workspace_id,'draftRevision',draft_source->>'draftRevision',
    'draftSource',draft_source,'records',records,'recordCount',row_count);
end $$;
revoke all on function api.review_capture_backup_learning_source(uuid,uuid,uuid)
 from public,anon,authenticated,service_role;
grant execute on function api.review_capture_backup_learning_source(uuid,uuid,uuid)
 to service_role;
