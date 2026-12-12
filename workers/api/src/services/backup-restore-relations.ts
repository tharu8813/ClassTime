import { z } from 'zod';
import { Uuid } from '../../../../packages/api-contract/src/index.ts';
import { parseReviewBackupClosureSource } from './backup-closure-source.ts';
import { invalidBackupSource } from './backup-draft-source.ts';
import { verifyReviewBackupLearningRelations } from './backup-learning-relations.ts';
import type { buildReviewRestoreIdPlan } from './backup-restore-id-plan.ts';

type IdPlan = ReturnType<typeof buildReviewRestoreIdPlan>;
type Kind = IdPlan['ids'][number]['kind'];
type Purpose = IdPlan['objects'][number]['purpose'];
type Row = Record<string, unknown>;
type RewrittenObject = { sourceKey: string; targetKey: string; sha256: string; sizeBytes: number };
const ObjectRow = z.record(z.string(), z.unknown());
const Rows = z.array(ObjectRow).max(10_000);
const Hash = z.string().regex(/^[a-f0-9]{64}$/);
const BigintText = z.string().regex(/^(0|[1-9][0-9]{0,18})$/).refine(value =>
  value.length < 19 || value <= '9223372036854775807');

// Explicit allowlists track the SQL review capture. An unfamiliar field
// requires a policy decision before this planner can produce insert rows.
const columns = {
  draft_lessons: 'id workspace_id legacy_id title settings position created_at updated_at deleted_at',
  draft_problems: 'id workspace_id lesson_id legacy_id title description problem_type language points position difficulty learning_objectives hint examples settings quiz_prompt project_settings assessment_mode require_identity_confirmation ai_help ai_tutor_guidance deferred_grading grading_version allow_student_create_file allow_student_create_folder created_at updated_at deleted_at',
  publications: 'id workspace_id snapshot_id status approval_required join_enabled scheduled_start_at scheduled_end_at published_at updated_at enrollment_revision',
  publication_snapshots: 'id workspace_id version_number source_draft_revision created_by student_manifest_key student_manifest_sha256 private_manifest_key private_manifest_sha256 created_at sealed_at',
  publication_snapshot_problems: 'workspace_id snapshot_id problem_id grading_version max_points attempt_limit exhaustion_action',
  enrollments: 'id publication_id workspace_id student_id status requested_at approved_at status_changed_at',
  student_progress: 'workspace_id enrollment_id problem_id snapshot_id state draft_revision draft_object_key draft_sha256 draft_size_bytes active_seconds started_at updated_at',
  student_code_versions: 'id workspace_id enrollment_id problem_id snapshot_id draft_revision object_key created_at retain_until',
  problem_attempts: 'id workspace_id enrollment_id problem_id snapshot_id outcome counted reported_score duration_ms recorded_at practice',
  submissions: 'id workspace_id enrollment_id problem_id snapshot_id manifest_object_key manifest_sha256 size_bytes submitted_at submission_order',
  grading_runs: 'id submission_id source grader_user_id outcome score passed engine_version details_object_key details_sha256 graded_at',
  grading_test_results: 'grading_run_id test_ref visibility outcome earned_points max_points duration_ms',
  grades: 'id submission_id grading_run_id source recorded_by score passed reason recorded_at',
  student_feedback: 'id submission_id author_id body file_path line_start line_end created_at',
  resubmission_requests: 'id submission_id requested_by message requested_at expires_at fulfilled_by closed_at',
  problem_deadlines: 'workspace_id publication_id problem_id due_at updated_by updated_at',
  enrollment_problem_visibility: 'workspace_id enrollment_id problem_id visible changed_by updated_at',
  classroom_announcements: 'id publication_id author_id title body created_at withdrawn_at',
  workspace_versions: 'id workspace_id draft_revision object_key created_by created_at retain_until label',
};
type CapturedTable = keyof typeof columns;
const rowIdKind: Partial<Record<CapturedTable, Kind>> = {
  draft_lessons: 'lesson', draft_problems: 'problem', publications: 'publication',
  publication_snapshots: 'snapshot', enrollments: 'enrollment', student_code_versions: 'studentVersion',
  problem_attempts: 'attempt', submissions: 'submission', grading_runs: 'gradingRun',
  student_feedback: 'feedback', resubmission_requests: 'resubmission',
  classroom_announcements: 'announcement', workspace_versions: 'workspaceVersion',
};
const referenceKinds: Record<string, Kind> = {
  workspace_id: 'workspace', lesson_id: 'lesson', problem_id: 'problem', publication_id: 'publication',
  snapshot_id: 'snapshot', enrollment_id: 'enrollment', submission_id: 'submission', grading_run_id: 'gradingRun',
  fulfilled_by: 'submission',
};
const accountColumns = new Set(['created_by','student_id','grader_user_id','recorded_by',
  'author_id','requested_by','updated_by','changed_by']);
const bigintColumns = new Set(['grading_version','version_number','source_draft_revision','enrollment_revision',
  'draft_revision','draft_size_bytes','size_bytes','active_seconds','duration_ms','submission_order']);
const nullableColumns = new Set(['grader_user_id', 'fulfilled_by', 'duration_ms', 'draft_size_bytes']);
const objectReferences: Partial<Record<CapturedTable, readonly {
  key: string; purpose: Purpose; hash?: string; size?: string; nullable?: boolean;
}[]>> = {
  publication_snapshots: [
    { key: 'student_manifest_key', purpose: 'publication_student', hash: 'student_manifest_sha256' },
    { key: 'private_manifest_key', purpose: 'publication_private', hash: 'private_manifest_sha256' },
  ],
  student_progress: [{ key: 'draft_object_key', purpose: 'student_draft', hash: 'draft_sha256', size: 'draft_size_bytes', nullable: true }],
  student_code_versions: [{ key: 'object_key', purpose: 'student_draft' }],
  submissions: [{ key: 'manifest_object_key', purpose: 'submission', hash: 'manifest_sha256', size: 'size_bytes' }],
  grading_runs: [{ key: 'details_object_key', purpose: 'grading', hash: 'details_sha256', nullable: true }],
  workspace_versions: [{ key: 'object_key', purpose: 'workspace_version' }],
};

function exactFields(row: Row, fields: string) {
  const keys = fields.split(' ');
  if (Object.keys(row).length !== keys.length || keys.some(key => !Object.hasOwn(row, key))) return invalidBackupSource();
  return row;
}

function record(value: unknown): Row {
  const parsed = ObjectRow.safeParse(value);
  if (!parsed.success) return invalidBackupSource();
  return parsed.data;
}

function allowedRows(value: unknown, fields: string) {
  const parsed = Rows.safeParse(value);
  if (!parsed.success) return invalidBackupSource();
  return parsed.data.map(row => exactFields(row, fields));
}

function camelToColumn(key: string) {
  return key.replace(/[A-Z]/g, letter => '_' + letter.toLowerCase());
}

function knownText(value: unknown): string {
  if (typeof value !== 'string') return invalidBackupSource();
  return value;
}

/** Compile rows for an internal restore candidate using the allocation, live
 * account checks and byte rewrites from the same inspected archive. */
export function buildReviewRestoreRelations(workspaceId: string, raw: unknown, review: {
  plan: IdPlan;
  verifiedAccounts: readonly string[];
  rewrites: readonly RewrittenObject[];
}, context: { actorId: string; targetBillingAccountId: string }) {
  const source = parseReviewBackupClosureSource(workspaceId, raw);
  verifyReviewBackupLearningRelations(workspaceId, source.learningSource);
  const { plan } = review;
  if (plan.sourceWorkspaceId !== workspaceId || plan.draftRevision !== source.draftRevision ||
      !Uuid.safeParse(context.targetBillingAccountId).success) return invalidBackupSource();
  const learning = record(source.learningSource);
  const captured = record(learning.records);
  const draft = record(record(learning.draftSource).draft);
  const accounts = new Set(review.verifiedAccounts);
  if (!accounts.has(context.actorId) || accounts.size !== review.verifiedAccounts.length) return invalidBackupSource();
  const ids = new Map(plan.ids.map(entry => [entry.kind + '/' + entry.sourceId, entry.targetId]));
  const sourceKeys = new Map(plan.objects.map(entry => [entry.sourceKey, entry]));
  const sourceObjects = new Map(plan.objects.map(entry => [entry.sourceObjectId, entry]));
  const rewrites = new Map(review.rewrites.map(entry => [entry.sourceKey, entry]));
  if (ids.size !== plan.ids.length || sourceKeys.size !== source.objects.length ||
      sourceObjects.size !== sourceKeys.size || rewrites.size !== review.rewrites.length ||
      review.rewrites.some(rewrite => !sourceKeys.get(rewrite.sourceKey)?.requiresManifestRewrite) ||
      Object.keys(captured).length !== Object.keys(columns).length) return invalidBackupSource();

  function mapId(kind: Kind, id: unknown) {
    const target = ids.get(kind + '/' + knownText(id));
    if (!target) return invalidBackupSource();
    return target;
  }

  function mapObject(key: unknown, purpose: Purpose) {
    const entry = sourceKeys.get(knownText(key));
    if (!entry || entry.purpose !== purpose) return invalidBackupSource();
    const rewrite = rewrites.get(entry.sourceKey);
    if (rewrite && (rewrite.targetKey !== entry.targetKey || !Hash.safeParse(rewrite.sha256).success ||
        !Number.isSafeInteger(rewrite.sizeBytes) || rewrite.sizeBytes < 0 || rewrite.sizeBytes > 10_000_000)) {
      return invalidBackupSource();
    }
    if (!rewrite && entry.requiresManifestRewrite && entry.purpose !== 'student_draft') return invalidBackupSource();
    return { entry, object_key: entry.targetKey, size_bytes: String(rewrite?.sizeBytes ?? entry.sourceSizeBytes),
      sha256: rewrite?.sha256 ?? entry.sourceSha256 };
  }

  function rewriteTable(table: CapturedTable) {
    return allowedRows(captured[table], columns[table]).map(sourceRow => {
      const row = { ...sourceRow };
      for (const [column, value] of Object.entries(sourceRow)) {
        if (bigintColumns.has(column) && !(value === null && nullableColumns.has(column)) &&
          !BigintText.safeParse(value).success) return invalidBackupSource();
        if (accountColumns.has(column) && !(value === null && nullableColumns.has(column)) &&
          !accounts.has(knownText(value))) return invalidBackupSource();
        const reference = referenceKinds[column];
        if (Object.hasOwn(referenceKinds, column) && reference) {
          if (value === null && (nullableColumns.has(column) || table === 'publications' && column === 'snapshot_id' ||
            table === 'grades' && column === 'grading_run_id')) continue;
          row[column] = mapId(reference, value);
        }
      }
      const kind = rowIdKind[table];
      if (kind) row.id = mapId(kind, row.id);
      for (const ref of objectReferences[table] ?? []) {
        const value = sourceRow[ref.key];
        if (value === null && ref.nullable) {
          if ((ref.hash && sourceRow[ref.hash] !== null) || (ref.size && sourceRow[ref.size] !== null))
            return invalidBackupSource();
          continue;
        }
        const object = mapObject(value, ref.purpose);
        if ((ref.hash && sourceRow[ref.hash] !== object.entry.sourceSha256) ||
          (ref.size && sourceRow[ref.size] !== String(object.entry.sourceSizeBytes))) return invalidBackupSource();
        row[ref.key] = object.object_key;
        if (ref.hash) row[ref.hash] = object.sha256;
        if (ref.size) row[ref.size] = object.size_bytes;
      }
      return row;
    });
  }

  exactFields(draft, 'workspace lessons problems projectNodes tests libraries problemLibraries privateMaterials');
  const workspace = exactFields(record(draft.workspace),
    'id title description organizationId localWorkspaceId sourceSchemaVersion settings draftRevision createdAt updatedAt deletedAt');
  if (workspace.organizationId !== null || workspace.deletedAt !== null || workspace.id !== workspaceId ||
      mapId('workspace', workspace.id) !== plan.targetWorkspaceId) return invalidBackupSource();
  const workspaces = [{
    id: plan.targetWorkspaceId, created_by: context.actorId, billing_account_id: context.targetBillingAccountId,
    organization_id: null, title: workspace.title, description: workspace.description, legacy_id: workspace.localWorkspaceId,
    source_schema_version: workspace.sourceSchemaVersion, settings: workspace.settings, draft_revision: source.draftRevision,
    created_at: workspace.createdAt, updated_at: workspace.updatedAt, deleted_at: null,
  }];
  function rewriteDraft(table: 'projectNodes' | 'tests' | 'libraries' | 'privateMaterials' | 'problemLibraries',
    fields: string, kind?: Kind, purpose?: Purpose, keyColumn?: string) {
    return allowedRows(draft[table], fields).map(rawRow => {
      const row: Row = { workspace_id: plan.targetWorkspaceId };
      for (const [key, value] of Object.entries(rawRow)) {
        if (key === 'objectRequestId' || key === 'answerObjectRequestId') continue;
        const column = camelToColumn(key);
        if (key === 'id' && kind) row[column] = mapId(kind, value);
        else if (key === 'problemId') row[column] = mapId('problem', value);
        else if (key === 'libraryId') row[column] = mapId('library', value);
        else row[column] = value;
      }
      const sourceId = Object.hasOwn(rawRow, 'answerObjectRequestId') ? rawRow.answerObjectRequestId : rawRow.objectRequestId;
      if (purpose && keyColumn) {
        if (sourceId === null) {
          if (!['projectNodes','privateMaterials'].includes(table)) return invalidBackupSource();
          row[keyColumn] = null;
        } else {
          const entry = sourceObjects.get(knownText(sourceId));
          if (!entry) return invalidBackupSource();
          const object = mapObject(entry.sourceKey, purpose);
          const hash = table === 'privateMaterials' ? row.answer_sha256 : row.sha256;
          if (hash !== object.entry.sourceSha256 ||
            (table !== 'privateMaterials' && String(row.size_bytes) !== object.size_bytes)) return invalidBackupSource();
          row[keyColumn] = object.object_key;
          if (table !== 'privateMaterials') row.size_bytes = object.size_bytes;
        }
      }
      return row;
    });
  }

  const publications = rewriteTable('publications');
  const enrollments = rewriteTable('enrollments');
  if (enrollments.some(row => !['active','pending','blocked','withdrawn','rejected'].includes(knownText(row.status))))
    return invalidBackupSource();
  const stored = source.objects.map(object => {
    const target = mapObject(object.key, object.purpose);
    if (target.entry.sourceObjectId !== object.objectRequestId || target.entry.sourceSha256 !== object.sha256 ||
      target.entry.sourceSizeBytes !== object.sizeBytes) return invalidBackupSource();
    return { object_key: target.object_key, request_id: target.entry.targetObjectId, purpose: object.purpose,
      billing_account_id: context.targetBillingAccountId, workspace_id: plan.targetWorkspaceId,
      size_bytes: target.size_bytes, sha256: target.sha256 };
  });
  const submissionRows = new Map(rewriteTable('submissions').map(row => [row.submission_order, row]));
  const gradeRows = new Map(rewriteTable('grades').map(row => [row.id, row]));
  const submissions = plan.submissionInsertOrder.map(({ sourceOrder, targetSubmissionId }) => {
    const row = submissionRows.get(sourceOrder);
    if (!row || row.id !== targetSubmissionId) return invalidBackupSource();
    const { submission_order, ...insert } = row;
    return { sourceOrder: submission_order, row: insert };
  });
  const grades = plan.gradeInsertOrder.map(sourceGradeId => {
    const row = gradeRows.get(sourceGradeId);
    if (!row || !BigintText.safeParse(sourceGradeId).success) return invalidBackupSource();
    const { id, ...insert } = row;
    return { sourceGradeId: id, row: insert };
  });
  if (submissionRows.size !== submissions.length || gradeRows.size !== grades.length) return invalidBackupSource();

  return {
    format: 'classtime.review.restore-relations.v1' as const,
    rows: {
      workspaces,
      lessons: rewriteTable('draft_lessons'), problems: rewriteTable('draft_problems'),
      storage_objects: stored, storage_object_dependencies: plan.dependencies.map(edge =>
        ({ parent_key: edge.parent, child_key: edge.child })),
      problem_project_nodes: rewriteDraft('projectNodes',
        'id problemId legacyId path nodeType objectRequestId sha256 sizeBytes readOnly allowStudentDelete allowStudentRename requiredGuiForm',
        'projectNode', 'workspace_file', 'object_key'),
      problem_tests: rewriteDraft('tests',
        'id problemId legacyId testType visibility officialOnly weight required position objectRequestId sha256 sizeBytes',
        'test', 'test', 'payload_object_key'),
      workspace_libraries: rewriteDraft('libraries', 'id legacyId name purpose objectRequestId sha256 sizeBytes', 'library', 'library', 'object_key'),
      problem_libraries: rewriteDraft('problemLibraries', 'problemId libraryId'),
      problem_private_materials: rewriteDraft('privateMaterials',
        'problemId teacherNotes answerObjectRequestId answerSha256 gradingSettings', undefined, 'private_material', 'answer_object_key'),
      publication_snapshots: rewriteTable('publication_snapshots'),
      publication_snapshot_problems: rewriteTable('publication_snapshot_problems'),
      publications: publications.map((row): Row => ({ ...row, status: 'offline', join_enabled: false, approval_required: true })),
      enrollments: enrollments.map((row): Row => ({
        ...row, status: row.status === 'active' ? 'pending' : row.status, approved_at: null,
      })),
      student_progress: rewriteTable('student_progress'), student_code_versions: rewriteTable('student_code_versions'),
      problem_attempts: rewriteTable('problem_attempts'), submissions: submissions.map(item => item.row),
      grading_runs: rewriteTable('grading_runs'), grading_test_results: rewriteTable('grading_test_results'),
      grades: grades.map(item => item.row), student_feedback: rewriteTable('student_feedback'),
      resubmission_requests: rewriteTable('resubmission_requests'), problem_deadlines: rewriteTable('problem_deadlines'),
      enrollment_problem_visibility: rewriteTable('enrollment_problem_visibility'),
      classroom_announcements: rewriteTable('classroom_announcements'), workspace_versions: rewriteTable('workspace_versions'),
    },
    history: {
      publications: publications.map(row => ({ id: row.id, status: row.status,
        joinEnabled: row.join_enabled, approvalRequired: row.approval_required })),
      enrollments: enrollments.map((row): Row => ({ id: row.id, status: row.status, approvedAt: row.approved_at })),
      submissionSourceOrder: submissions.map(item => item.sourceOrder),
      gradeSourceId: grades.map(item => item.sourceGradeId),
    },
    canRestore: false as const,
  };
}
