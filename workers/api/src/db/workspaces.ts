import { ApiError } from '../errors.ts';
import type { DbContext } from './context.ts';
import { privilegedDb } from './privileged.ts';

/**
 * Grade R repository for cloud workspaces, drafts, trash, clones, and version snapshots.
 * Every exported function takes `ctx: DbContext` first and passes `ctx.actorId` to `api.*` RPCs.
 */

export interface WorkspaceRow {
  id: string;
  title: string;
  description: string;
  organization_id: string | null;
  local_workspace_id: string | null;
  source_schema_version: number | null;
  settings: Record<string, unknown>;
  draft_revision: number | string;
  permissions: ('owner' | 'edit' | 'grade' | 'clone')[];
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface LanguageCountRow {
  language: string;
  problem_count: number;
}

export interface WorkspaceCloneRow extends WorkspaceRow {
  skipped_object_count: number;
}

export interface WorkspaceTrashRow {
  workspace_id: string;
  title: string;
  organization_id: string | null;
  draft_revision: number | string;
  deleted_at: string;
  retain_until: string;
  can_restore: boolean;
}

export interface WorkspaceVersionRow {
  id: string;
  workspace_id: string;
  draft_revision: number | string;
  object_request_id: string;
  label: string;
  created_by: string;
  created_at: string;
  retain_until: string;
  can_restore: boolean;
}

export async function listReviewWorkspaceBackups(ctx: DbContext, workspaceId: string, limit: number, cursor?: { createdAt: string; id: string }): Promise<unknown[]> {
  const result = await privilegedDb(ctx).rpc<{status: string; rows?: unknown[]}>(
    'review_list_workspace_backups',
    { p_actor_id: ctx.actorId, p_session_id: ctx.sessionId, p_workspace_id: workspaceId,
      p_limit: limit, p_cursor_created_at: cursor?.createdAt ?? null, p_cursor_id: cursor?.id ?? null },
    { schema: 'api', readOnly: true },
  );
  if (result?.status === 'denied') throw new ApiError('not_found');
  if (result?.status === 'invalid') throw new ApiError('invalid_request');
  if (result?.status !== 'ok' || !Array.isArray(result.rows) || result.rows.length > limit + 1) throw new ApiError('upstream_unavailable');
  return result.rows;
}

/** Internal review source, never send this response to the renderer. */
export async function captureReviewBackupDraftSource(ctx: DbContext, workspaceId: string): Promise<unknown> {
  const result = await privilegedDb(ctx).rpc<{status: string}>(
    'review_capture_backup_draft_source',
    {p_actor_id:ctx.actorId,p_session_id:ctx.sessionId,p_workspace_id:workspaceId},
    {schema:'api',readOnly:true},
  );
  if (result?.status === 'denied') throw new ApiError('not_found');
  if (result?.status === 'too_large') throw new ApiError('payload_too_large');
  if (result?.status === 'invalid_source') throw new ApiError('state_conflict');
  if (result?.status !== 'ok') throw new ApiError('upstream_unavailable');
  return result;
}

/** Internal review learning source; never expose the data or raw storage keys. */
export async function captureReviewBackupLearningSource(ctx: DbContext, workspaceId: string): Promise<unknown> {
  const result = await privilegedDb(ctx).rpc<{status: string}>(
    'review_capture_backup_learning_source',
    {p_actor_id:ctx.actorId,p_session_id:ctx.sessionId,p_workspace_id:workspaceId},
    {schema:'api',readOnly:true},
  );
  if (result?.status === 'denied') throw new ApiError('not_found');
  if (result?.status === 'too_large') throw new ApiError('payload_too_large');
  if (result?.status === 'invalid_source') throw new ApiError('state_conflict');
  if (result?.status !== 'ok') throw new ApiError('upstream_unavailable');
  return result;
}

/** Internal review dependency-closure source; never expose raw keys over HTTP. */
export async function captureReviewBackupClosureSource(ctx: DbContext, workspaceId: string): Promise<unknown> {
  const result = await privilegedDb(ctx).rpc<{status: string}>(
    'review_capture_backup_closure_source',
    {p_actor_id:ctx.actorId,p_session_id:ctx.sessionId,p_workspace_id:workspaceId},
    {schema:'api',readOnly:true},
  );
  if (result?.status === 'denied') throw new ApiError('not_found');
  if (result?.status === 'too_large') throw new ApiError('payload_too_large');
  if (result?.status === 'invalid_source') throw new ApiError('state_conflict');
  if (result?.status !== 'ok') throw new ApiError('upstream_unavailable');
  return result;
}

/** Review-only server evidence reader. Do not accept actor/session from clients,
 * do not return evidence over HTTP. The preflight checks exact response scope. */
export async function readReviewRestoreTargetEvidence(ctx: DbContext, input: {
  actorId:string;sessionId:string;sourceWorkspaceId:string;targetWorkspaceId:string;
  targetBillingAccountId:string;accountIds:string[];targetIds:string[];targetKeys:string[];
}):Promise<unknown> {
  if(input.actorId!==ctx.actorId||input.sessionId!==ctx.sessionId)throw new ApiError('state_conflict');
  const result=await privilegedDb(ctx).rpc<unknown>('review_restore_target_evidence',{
    p_actor_id:ctx.actorId,p_session_id:ctx.sessionId,p_source_workspace_id:input.sourceWorkspaceId,
    p_target_workspace_id:input.targetWorkspaceId,p_target_billing_account_id:input.targetBillingAccountId,
    p_account_ids:input.accountIds,p_target_ids:input.targetIds,p_target_keys:input.targetKeys,
  },{schema:'api',readOnly:true});
  if(result!==null&&typeof result==='object'&&'status' in result){
    if(result.status==='denied')throw new ApiError('not_found');
    if(result.status==='invalid')throw new ApiError('state_conflict');
    throw new ApiError('upstream_unavailable');
  }
  return result;
}

export interface DraftSyncRow {
  draft_revision: number | string;
  updated_at: string;
  id_map: Record<string, string>;
}

export async function createWorkspace(ctx: DbContext, input: {
    title: string;
    description?: string | undefined;
    localWorkspaceId?: string | undefined;
    organizationId?: string | null | undefined;
    settings?: Record<string, unknown> | undefined;
    sourceSchemaVersion?: number | undefined;
  },
): Promise<WorkspaceRow> {
  const rows = await privilegedDb(ctx).rpc<WorkspaceRow[]>(
    'create_workspace',
    {
      p_actor_id: ctx.actorId,
      p_title: input.title,
      p_description: input.description ?? '',
      p_local_workspace_id: input.localWorkspaceId ?? null,
      p_organization_id: input.organizationId ?? null,
      p_settings: input.settings ?? {},
      p_source_schema_version: input.sourceSchemaVersion ?? null,
    },
    { schema: 'api', readOnly: false },
  );
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error('create_workspace returned no row');
  }
  return rows[0]!;
}

export async function listWorkspaces(ctx: DbContext, input: {
    organizationId?: string | undefined;
    query?: string | undefined;
    cursorUpdatedAt?: string | undefined;
    cursorId?: string | undefined;
    limit: number;
  },
): Promise<WorkspaceRow[]> {
  return privilegedDb(ctx).rpc<WorkspaceRow[]>(
    'list_workspaces',
    {
      p_actor_id: ctx.actorId,
      p_organization_id: input.organizationId ?? null,
      p_query: input.query ?? null,
      p_cursor_updated_at: input.cursorUpdatedAt ?? null,
      p_cursor_id: input.cursorId ?? null,
      p_limit: input.limit,
    },
    { schema: 'api', readOnly: true },
  );
}

/** Code problem counts by language for the listed workspaces. */
export async function listWorkspaceLanguages(ctx: DbContext, workspaceIds: string[]): Promise<(LanguageCountRow & { workspace_id: string })[]> {
  return privilegedDb(ctx).rpc<(LanguageCountRow & { workspace_id: string })[]>(
    'list_workspace_languages',
    { p_actor_id: ctx.actorId, p_workspace_ids: workspaceIds },
    { schema: 'api', readOnly: true },
  );
}

export async function getWorkspace(ctx: DbContext, workspaceId: string): Promise<WorkspaceRow | null> {
  const rows = await privilegedDb(ctx).rpc<WorkspaceRow[]>(
    'get_workspace',
    {
      p_actor_id: ctx.actorId,
      p_workspace_id: workspaceId,
    },
    { schema: 'api', readOnly: true },
  );
  return Array.isArray(rows) && rows.length > 0 ? rows[0]! : null;
}

export async function updateWorkspace(ctx: DbContext, workspaceId: string, expectedRevision: number, patch: Record<string, unknown>): Promise<WorkspaceRow> {
  const rows = await privilegedDb(ctx).rpc<WorkspaceRow[]>(
    'update_workspace',
    {
      p_actor_id: ctx.actorId,
      p_workspace_id: workspaceId,
      p_expected_revision: expectedRevision,
      p_patch: patch,
    },
    { schema: 'api', readOnly: false },
  );
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error('update_workspace returned no row');
  }
  return rows[0]!;
}

export async function cloneWorkspace(ctx: DbContext, workspaceId: string, input: {
    title?: string | undefined;
    localWorkspaceId?: string | undefined;
    organizationId?: string | null | undefined;
  },
): Promise<WorkspaceCloneRow> {
  const rows = await privilegedDb(ctx).rpc<WorkspaceCloneRow[]>(
    'clone_workspace',
    {
      p_actor_id: ctx.actorId,
      p_source_workspace_id: workspaceId,
      p_title: input.title ?? null,
      p_local_workspace_id: input.localWorkspaceId ?? null,
      p_organization_id: input.organizationId ?? null,
    },
    { schema: 'api', readOnly: false },
  );
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error('clone_workspace returned no row');
  }
  return rows[0]!;
}

export async function trashWorkspace(ctx: DbContext, workspaceId: string, expectedRevision?: number): Promise<WorkspaceTrashRow> {
  const rows = await privilegedDb(ctx).rpc<WorkspaceTrashRow[]>(
    'trash_workspace',
    {
      p_actor_id: ctx.actorId,
      p_workspace_id: workspaceId,
      p_expected_revision: expectedRevision ?? null,
    },
    { schema: 'api', readOnly: false },
  );
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error('trash_workspace returned no row');
  }
  return rows[0]!;
}

export async function listWorkspaceTrash(ctx: DbContext, input: {
    cursorDeletedAt?: string | undefined;
    cursorId?: string | undefined;
    limit: number;
  },
): Promise<WorkspaceTrashRow[]> {
  return privilegedDb(ctx).rpc<WorkspaceTrashRow[]>(
    'list_workspace_trash',
    {
      p_actor_id: ctx.actorId,
      p_cursor_deleted_at: input.cursorDeletedAt ?? null,
      p_cursor_id: input.cursorId ?? null,
      p_limit: input.limit,
    },
    { schema: 'api', readOnly: true },
  );
}

export async function restoreWorkspace(ctx: DbContext, workspaceId: string): Promise<WorkspaceRow> {
  const rows = await privilegedDb(ctx).rpc<WorkspaceRow[]>(
    'restore_workspace',
    {
      p_actor_id: ctx.actorId,
      p_workspace_id: workspaceId,
    },
    { schema: 'api', readOnly: false },
  );
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error('restore_workspace returned no row');
  }
  return rows[0]!;
}

/** Permanently deletes the content of a trashed workspace. Cannot be undone. */
export async function purgeWorkspace(ctx: DbContext, workspaceId: string): Promise<{ workspace_id: string; purged_at: string }> {
  const rows = await privilegedDb(ctx).rpc<{ workspace_id: string; purged_at: string }[]>(
    'purge_workspace',
    { p_actor_id: ctx.actorId, p_workspace_id: workspaceId },
    { schema: 'api', readOnly: false },
  );
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error('purge_workspace returned no row');
  }
  return rows[0]!;
}

export async function getWorkspaceDraft(ctx: DbContext, workspaceId: string): Promise<Record<string, unknown>> {
  return privilegedDb(ctx).rpc<Record<string, unknown>>(
    'get_workspace_draft',
    {
      p_actor_id: ctx.actorId,
      p_workspace_id: workspaceId,
    },
    { schema: 'api', readOnly: true },
  );
}

export async function applyDraftChanges(ctx: DbContext, workspaceId: string, expectedRevision: number, changes: unknown[]): Promise<DraftSyncRow> {
  const rows = await privilegedDb(ctx).rpc<DraftSyncRow[]>(
    'apply_draft_changes',
    {
      p_actor_id: ctx.actorId,
      p_workspace_id: workspaceId,
      p_expected_revision: expectedRevision,
      p_changes: changes,
    },
    { schema: 'api', readOnly: false },
  );
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error('apply_draft_changes returned no row');
  }
  return rows[0]!;
}

export async function listWorkspaceVersions(ctx: DbContext, workspaceId: string, input: {
    cursorRevision?: number | undefined;
    limit: number;
  },
): Promise<WorkspaceVersionRow[]> {
  return privilegedDb(ctx).rpc<WorkspaceVersionRow[]>(
    'list_workspace_versions',
    {
      p_actor_id: ctx.actorId,
      p_workspace_id: workspaceId,
      p_cursor_revision: input.cursorRevision ?? null,
      p_limit: input.limit,
    },
    { schema: 'api', readOnly: true },
  );
}

export async function createWorkspaceVersion(ctx: DbContext, workspaceId: string, expectedRevision: number, input: {
    objectRequestId: string;
    label?: string | undefined;
  },
): Promise<WorkspaceVersionRow> {
  const rows = await privilegedDb(ctx).rpc<WorkspaceVersionRow[]>(
    'create_workspace_version',
    {
      p_actor_id: ctx.actorId,
      p_workspace_id: workspaceId,
      p_expected_revision: expectedRevision,
      p_object_request_id: input.objectRequestId,
      p_label: input.label ?? '',
    },
    { schema: 'api', readOnly: false },
  );
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error('create_workspace_version returned no row');
  }
  return rows[0]!;
}

/** Internal owner-only capture; the SQL text must reach R2 unchanged. */
export async function captureReviewWorkspaceVersionSource(ctx: DbContext, workspaceId: string):Promise<unknown> {
  return privilegedDb(ctx).rpc<unknown>('review_capture_workspace_version_source',{
    p_actor_id:ctx.actorId,p_session_id:ctx.sessionId,p_workspace_id:workspaceId,
  },{schema:'api',readOnly:true});
}

export async function sealReviewWorkspaceVersion(ctx: DbContext, workspaceId: string, revision: number, input: {
  objectRequestId:string;sha256:string;label:string;
}):Promise<WorkspaceVersionRow> {
  const result=await privilegedDb(ctx).rpc<{status:string;row?:WorkspaceVersionRow}>('review_seal_workspace_version',{
    p_actor_id:ctx.actorId,p_session_id:ctx.sessionId,p_workspace_id:workspaceId,p_expected_revision:revision,
    p_object_request_id:input.objectRequestId,p_manifest_sha256:input.sha256,p_label:input.label,
  },{schema:'api',readOnly:false});
  if(result?.status==='denied') throw new ApiError('not_found');
  if(result?.status==='stale') throw new ApiError('revision_conflict');
  if(result?.status==='too_large') throw new ApiError('payload_too_large');
  if(result?.status==='invalid_source'||result?.status==='already_exists') throw new ApiError('state_conflict');
  if(result?.status!=='ok'||!result.row||result.row.workspace_id!==workspaceId||
    Number(result.row.draft_revision)!==revision||result.row.object_request_id!==input.objectRequestId||
    result.row.can_restore!==false) throw new ApiError('upstream_unavailable');
  return result.row;
}
