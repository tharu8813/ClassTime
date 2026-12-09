import type { PrivacyDataSummary, PrivacyRequest } from '../../../../packages/api-contract/src/index.ts';
import type { DbContext } from './context.ts';
import { privilegedDb } from './privileged.ts';
import { isoTimestamp } from './upstream.ts';

interface PrivacyRequestRow {
  replayed?: boolean;
  id: string;
  kind: PrivacyRequest['kind'];
  status: PrivacyRequest['status'];
  resolution_code: PrivacyRequest['resolutionCode'];
  created_at: string;
  updated_at: string;
  resolved_at: string | null;
}

interface PrivacyExportSummaryRow {
  owned_workspace_count: number | string;
  enrollment_count: number | string;
  submission_count: number | string;
  storage_object_count: number | string;
  storage_total_bytes: number | string;
  open_privacy_request_count: number | string;
}

function toPrivacyRequest(row: PrivacyRequestRow): PrivacyRequest {
  return {
    id: row.id,
    kind: row.kind,
    status: row.status,
    resolutionCode: row.resolution_code ?? null,
    createdAt: isoTimestamp(row.created_at),
    updatedAt: isoTimestamp(row.updated_at),
    resolvedAt: row.resolved_at ? isoTimestamp(row.resolved_at) : null,
  };
}

/**
 * Creates a deletion request in `public.privacy_requests` (grade R `api.create_deletion_request`).
 * Never executes immediate `auth.users` deletion.
 */
export async function createDeletionRequest(ctx: DbContext, input: {
  requestId: string;
  enqueueEmail?: boolean | undefined;
}): Promise<{ replayed: boolean; request: PrivacyRequest }> {
  const rows = await privilegedDb(ctx).rpc<PrivacyRequestRow[]>(
    'create_deletion_request',
    {
      p_actor_id: ctx.actorId,
      p_request_id: input.requestId,
      p_enqueue_email: Boolean(input.enqueueEmail),
    },
    { schema: 'api', readOnly: false },
  );
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error('create_deletion_request returned no row');
  }
  const row = rows[0]!;
  return {
    replayed: Boolean(row.replayed),
    request: toPrivacyRequest(row),
  };
}

/** Lists only the caller's own privacy requests, newest first (grade S, scoped to `ctx.actorId`). */
export async function listMyPrivacyRequests(ctx: DbContext): Promise<PrivacyRequest[]> {
  const rows = await privilegedDb(ctx).select<PrivacyRequestRow>('privacy_requests', {
    select: 'id,kind,status,resolution_code,created_at,updated_at,resolved_at',
    subject_user_id: `eq.${ctx.actorId}`,
    order: 'created_at.desc,id.desc',
    limit: '50',
  });
  return rows.map(toPrivacyRequest);
}

/** Counts only the caller's own records for self-service personal data export (grade R). */
export async function getMyPrivacyExportSummary(ctx: DbContext): Promise<PrivacyDataSummary> {
  const rows = await privilegedDb(ctx).rpc<PrivacyExportSummaryRow[]>(
    'get_my_privacy_export_summary',
    { p_actor_id: ctx.actorId },
    { schema: 'api', readOnly: true },
  );
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error('get_my_privacy_export_summary returned no row');
  }
  const row = rows[0]!;
  return {
    ownedWorkspaceCount: Number(row.owned_workspace_count ?? 0),
    enrollmentCount: Number(row.enrollment_count ?? 0),
    submissionCount: Number(row.submission_count ?? 0),
    storageObjectCount: Number(row.storage_object_count ?? 0),
    storageTotalBytes: Number(row.storage_total_bytes ?? 0),
    openPrivacyRequestCount: Number(row.open_privacy_request_count ?? 0),
  };
}
