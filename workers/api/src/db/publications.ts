import type { DbContext } from './context.ts';
import { privilegedDb } from './privileged.ts';

/**
 * Grade R repository for publication snapshots, publication lifecycle, join codes,
 * workspace enrollment management, visibility, and problem deadlines.
 * Every exported function takes `ctx: DbContext` first and passes `ctx.actorId` to `api.*` RPCs.
 */

export interface PublicationSnapshotRow {
  id: string;
  workspace_id: string;
  version_number: number | string;
  source_draft_revision: number | string;
  created_by: string;
  created_at: string;
  sealed_at: string;
}

export interface PublicationDetailRow {
  workspace_id: string;
  publication_id: string | null;
  snapshot_id: string | null;
  published_draft_revision: number | string | null;
  current_draft_revision: number | string;
  settings_revision: number | string;
  status: 'offline' | 'scheduled' | 'published';
  is_live: boolean;
  can_join: boolean;
  approval_required: boolean;
  join_enabled: boolean;
  scheduled_start_at: string | null;
  scheduled_end_at: string | null;
  published_at: string | null;
  updated_at: string;
  active_students: number | string;
  pending_students: number | string;
  student_limit: number | null;
  active_join_code_id: string | null;
  active_join_code_created_at: string | null;
  active_join_code_expires_at: string | null;
}

export interface JoinCodeIssuedRow {
  id: string;
  created_at: string;
  expires_at: string | null;
}

export interface JoinCodeRevokedRow {
  id: string;
  revoked_at: string;
}

export interface WorkspaceEnrollmentRow {
  id: string;
  display_name: string;
  status: 'pending' | 'active' | 'blocked' | 'withdrawn' | 'rejected';
  requested_at: string;
  approved_at: string | null;
  status_changed_at: string;
}

export interface ProblemVisibilityRow {
  enrollment_id: string;
  problem_id: string;
  visible: boolean;
  updated_at: string;
}

export interface ProblemDeadlineRow {
  workspace_id: string;
  publication_id: string;
  problem_id: string;
  due_at: string | null;
  updated_at: string;
}

export async function createPublicationSnapshot(ctx: DbContext, input: {
    workspaceId: string;
    expectedDraftRevision: number;
    studentManifestKey: string;
    studentManifestSha256: string;
    privateManifestKey: string;
    privateManifestSha256: string;
    problems: { problemId: string; gradingVersion: number }[];
    studentDependencyRequestIds: string[];
    privateDependencyRequestIds?: string[];
  },
): Promise<PublicationSnapshotRow> {
  const rows = await privilegedDb(ctx).rpc<PublicationSnapshotRow[]>(
    input.privateDependencyRequestIds === undefined ? 'create_publication_snapshot' : 'review_create_publication_snapshot',
    {
      p_actor_id: ctx.actorId,
      p_workspace_id: input.workspaceId,
      p_expected_draft_revision: input.expectedDraftRevision,
      p_student_manifest_key: input.studentManifestKey,
      p_student_manifest_sha256: input.studentManifestSha256,
      p_private_manifest_key: input.privateManifestKey,
      p_private_manifest_sha256: input.privateManifestSha256,
      p_problems: input.problems,
      ...(input.privateDependencyRequestIds === undefined ? {p_student_dependency_keys: []} : {
        p_session_id:ctx.sessionId,p_private_dependency_request_ids:input.privateDependencyRequestIds,
      }),
      p_student_dependency_request_ids: input.studentDependencyRequestIds,
    },
    { schema: 'api', readOnly: false },
  );
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error('create_publication_snapshot returned no row');
  }
  return rows[0]!;
}

export async function listPublicationSnapshots(ctx: DbContext, workspaceId: string, input: { limit: number; cursorVersion?: number | undefined }): Promise<PublicationSnapshotRow[]> {
  return privilegedDb(ctx).rpc<PublicationSnapshotRow[]>(
    'list_publication_snapshots',
    {
      p_actor_id: ctx.actorId,
      p_workspace_id: workspaceId,
      p_limit: input.limit,
      p_cursor_version: input.cursorVersion ?? null,
    },
    { schema: 'api', readOnly: true },
  );
}

export async function getPublicationDetail(ctx: DbContext, workspaceId: string): Promise<PublicationDetailRow | null> {
  const rows = await privilegedDb(ctx).rpc<PublicationDetailRow[]>(
    'get_publication_detail',
    {
      p_actor_id: ctx.actorId,
      p_workspace_id: workspaceId,
    },
    { schema: 'api', readOnly: true },
  );
  return Array.isArray(rows) && rows.length > 0 ? rows[0]! : null;
}

/** Scoped single-row read (Grade S) after the publication detail RPC authorizes the workspace.
 * Require the verified actor to be the snapshot creator; never expose object keys to callers.
 */
export async function getOwnedStudentManifestRef(ctx: DbContext, workspaceId: string, snapshotId: string): Promise<{ student_manifest_key: string; student_manifest_sha256: string } | null> {
  const rows = await privilegedDb(ctx).select<{ student_manifest_key: string; student_manifest_sha256: string }>('publication_snapshots', {
    select: 'student_manifest_key,student_manifest_sha256',
    id: `eq.${snapshotId}`,
    workspace_id: `eq.${workspaceId}`,
    created_by: `eq.${ctx.actorId}`,
    sealed_at: 'not.is.null',
    limit: '1',
  });
  return rows[0] ?? null;
}

export async function setPublicationState(ctx: DbContext, workspaceId: string, input: {
    action: 'publish' | 'unpublish' | 'patch';
    snapshotId?: string | undefined;
    joinEnabled?: boolean | undefined;
    scheduledStartAt?: string | null | undefined;
    scheduledEndAt?: string | null | undefined;
    expectedRevision?: number | undefined;
  },
): Promise<PublicationDetailRow> {
  const rows = await privilegedDb(ctx).rpc<PublicationDetailRow[]>(
    'set_publication_state',
    {
      p_actor_id: ctx.actorId,
      p_workspace_id: workspaceId,
      p_action: input.action,
      p_snapshot_id: input.snapshotId ?? null,
      // Preserve the legacy request schema, but never allow an online publication to opt out of approval.
      p_approval_required: true,
      p_join_enabled: input.joinEnabled ?? null,
      p_scheduled_start_at: input.scheduledStartAt ?? null,
      p_scheduled_end_at: input.scheduledEndAt ?? null,
      p_expected_revision: input.expectedRevision ?? null,
    },
    { schema: 'api', readOnly: false },
  );
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error('set_publication_state returned no row');
  }
  return rows[0]!;
}

export async function issueJoinCode(ctx: DbContext, workspaceId: string, input: {
    codeDigest: string;
    expiresAt?: string | undefined;
    revokeExisting?: boolean | undefined;
  },
): Promise<JoinCodeIssuedRow> {
  const rows = await privilegedDb(ctx).rpc<JoinCodeIssuedRow[]>(
    'issue_join_code',
    {
      p_actor_id: ctx.actorId,
      p_workspace_id: workspaceId,
      p_code_digest: input.codeDigest,
      p_expires_at: input.expiresAt ?? null,
      p_revoke_existing: input.revokeExisting ?? true,
    },
    { schema: 'api', readOnly: false },
  );
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error('issue_join_code returned no row');
  }
  return rows[0]!;
}

export async function revokeJoinCode(ctx: DbContext, workspaceId: string, joinCodeId: string): Promise<JoinCodeRevokedRow> {
  const rows = await privilegedDb(ctx).rpc<JoinCodeRevokedRow[]>(
    'revoke_join_code',
    {
      p_actor_id: ctx.actorId,
      p_workspace_id: workspaceId,
      p_join_code_id: joinCodeId,
    },
    { schema: 'api', readOnly: false },
  );
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error('revoke_join_code returned no row');
  }
  return rows[0]!;
}

export async function listWorkspaceEnrollments(ctx: DbContext, workspaceId: string, input: {
    status?: string | undefined;
    limit: number;
    cursorRequestedAt?: string | undefined;
    cursorId?: string | undefined;
  },
): Promise<WorkspaceEnrollmentRow[]> {
  return privilegedDb(ctx).rpc<WorkspaceEnrollmentRow[]>(
    'list_workspace_enrollments',
    {
      p_actor_id: ctx.actorId,
      p_workspace_id: workspaceId,
      p_status: input.status ?? null,
      p_limit: input.limit,
      p_cursor_requested_at: input.cursorRequestedAt ?? null,
      p_cursor_id: input.cursorId ?? null,
    },
    { schema: 'api', readOnly: true },
  );
}

export async function updateEnrollmentStatus(ctx: DbContext, workspaceId: string, enrollmentId: string, status: 'active' | 'rejected' | 'blocked'): Promise<WorkspaceEnrollmentRow> {
  const rows = await privilegedDb(ctx).rpc<WorkspaceEnrollmentRow[]>(
    'update_enrollment_status',
    {
      p_actor_id: ctx.actorId,
      p_workspace_id: workspaceId,
      p_enrollment_id: enrollmentId,
      p_status: status,
    },
    { schema: 'api', readOnly: false },
  );
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error('update_enrollment_status returned no row');
  }
  return rows[0]!;
}

export async function setEnrollmentVisibility(ctx: DbContext, workspaceId: string, enrollmentId: string, problemId: string, visible: boolean): Promise<ProblemVisibilityRow> {
  const rows = await privilegedDb(ctx).rpc<ProblemVisibilityRow[]>(
    'set_enrollment_visibility',
    {
      p_actor_id: ctx.actorId,
      p_workspace_id: workspaceId,
      p_enrollment_id: enrollmentId,
      p_problem_id: problemId,
      p_visible: visible,
    },
    { schema: 'api', readOnly: false },
  );
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error('set_enrollment_visibility returned no row');
  }
  return rows[0]!;
}

export async function setProblemDeadline(ctx: DbContext, workspaceId: string, problemId: string, dueAt: string | null): Promise<ProblemDeadlineRow> {
  const rows = await privilegedDb(ctx).rpc<ProblemDeadlineRow[]>(
    'set_problem_deadline',
    {
      p_actor_id: ctx.actorId,
      p_workspace_id: workspaceId,
      p_publication_id: null,
      p_problem_id: problemId,
      p_due_at: dueAt,
    },
    { schema: 'api', readOnly: false },
  );
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error('set_problem_deadline returned no row');
  }
  return rows[0]!;
}

export async function reviewCurrentStudentManifestRef(ctx: DbContext, workspaceId: string, snapshotId: string): Promise<{ student_manifest_key: string; student_manifest_sha256: string } | null> {
 const rows=await privilegedDb(ctx).rpc<{student_manifest_key:string;student_manifest_sha256:string}[]>('review_current_student_manifest',{
   p_actor_id:ctx.actorId,p_session_id:ctx.sessionId,p_workspace_id:workspaceId,p_snapshot_id:snapshotId,
 },{schema:'api',readOnly:true});
 return Array.isArray(rows)&&rows.length===1?rows[0]!:null;
}
