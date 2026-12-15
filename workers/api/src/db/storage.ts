import type { DbContext } from './context.ts';
import { privilegedDb } from './privileged.ts';

/**
 * Grade R repository for storage objects and billing account storage usage.
 * Every exported function takes `ctx: DbContext` first and passes `ctx.actorId` to `api.*` RPCs.
 */

export interface ReservedObjectRow {
  request_id: string;
  object_key: string;
  status: 'reserved' | 'ready' | 'delete_pending' | 'deleted';
  expires_at: string;
  already_stored: boolean;
  sha256: string | null;
  size_bytes: number | null;
}

export interface CompletedObjectRow {
  request_id: string;
  object_key: string;
  status: 'reserved' | 'ready' | 'delete_pending' | 'deleted';
  sha256: string | null;
  size_bytes: number | null;
}

export interface ActorStorageObjectRow {
  request_id: string;
  object_key: string;
  billing_account_id: string;
  workspace_id: string | null;
  purpose: string;
  status: 'reserved' | 'ready' | 'delete_pending' | 'deleted';
  reserved_bytes: number;
  size_bytes: number | null;
  sha256: string | null;
  reservation_expires_at: string;
}

export interface StorageUsageRow {
  billing_account_id: string;
  plan_code: 'free' | 'pro' | 'education';
  access_state: 'free' | 'active' | 'organization_grace' | 'read_only';
  can_write: boolean;
  limit_bytes: number | string;
  used_bytes: number | string;
  reserved_bytes: number | string;
  pending_delete_bytes: number | string;
  available_bytes: number | string;
  over_bytes: number | string;
}

export async function reserveStorageObject(ctx: DbContext, input: {
    requestId: string;
    purpose: string;
    sizeBytes: number;
    sha256: string;
    workspaceId?: string | undefined;
    organizationId?: string | undefined;
    objectKey: string;
  },
): Promise<ReservedObjectRow> {
  const rows = await privilegedDb(ctx).rpc<ReservedObjectRow[]>(
    'reserve_storage_object',
    {
      p_actor_id: ctx.actorId,
      p_request_id: input.requestId,
      p_purpose: input.purpose,
      p_size_bytes: input.sizeBytes,
      p_sha256: input.sha256,
      p_workspace_id: input.workspaceId ?? null,
      p_organization_id: input.organizationId ?? null,
      p_object_key: input.objectKey,
    },
    { schema: 'api', readOnly: false },
  );
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error('reserve_storage_object returned no row');
  }
  return rows[0]!;
}

export async function completeStorageObject(ctx: DbContext, input: { requestId: string; sizeBytes: number; sha256: string }): Promise<CompletedObjectRow> {
  const rows = await privilegedDb(ctx).rpc<CompletedObjectRow[]>(
    'complete_storage_object',
    {
      p_actor_id: ctx.actorId,
      p_request_id: input.requestId,
      p_size_bytes: input.sizeBytes,
      p_sha256: input.sha256,
    },
    { schema: 'api', readOnly: false },
  );
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error('complete_storage_object returned no row');
  }
  return rows[0]!;
}

export async function getStorageObjectForActor(ctx: DbContext, requestId: string, requireWrite = false): Promise<ActorStorageObjectRow | null> {
  const rows = await privilegedDb(ctx).rpc<ActorStorageObjectRow[]>(
    'get_storage_object_for_actor',
    {
      p_actor_id: ctx.actorId,
      p_request_id: requestId,
      p_require_write: requireWrite,
    },
    { schema: 'api', readOnly: true },
  );
  return Array.isArray(rows) && rows.length > 0 ? rows[0]! : null;
}

// Batch only publication test objects; SQL still checks the existing actor scope for every ID.
export async function getPublicationTestObjectsForActor(ctx: DbContext, workspaceId: string, requestIds: string[]): Promise<ActorStorageObjectRow[]> {
  if (!requestIds.length) return [];
  if (requestIds.length > 250) throw new RangeError('publication test lookup batch too large');
  const rows = await privilegedDb(ctx).rpc<ActorStorageObjectRow[]>(
    'get_publication_test_objects_for_actor',
    { p_actor_id: ctx.actorId, p_workspace_id: workspaceId, p_request_ids: requestIds },
    { schema: 'api', readOnly: true },
  );
  if (!Array.isArray(rows)) throw new Error('Invalid publication test lookup response');
  return rows;
}

export async function requestDeleteStorageObject(ctx: DbContext, requestId: string): Promise<Omit<CompletedObjectRow, 'object_key'>> {
  const rows = await privilegedDb(ctx).rpc<Omit<CompletedObjectRow, 'object_key'>[]>(
    'request_delete_storage_object',
    {
      p_actor_id: ctx.actorId,
      p_request_id: requestId,
    },
    { schema: 'api', readOnly: false },
  );
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error('request_delete_storage_object returned no row');
  }
  return rows[0]!;
}

export async function getStorageUsage(ctx: DbContext, organizationId?: string): Promise<StorageUsageRow | null> {
  const rows = await privilegedDb(ctx).rpc<StorageUsageRow[]>(
    'get_storage_usage',
    {
      p_actor_id: ctx.actorId,
      p_organization_id: organizationId ?? null,
    },
    { schema: 'api', readOnly: false },
  );
  return Array.isArray(rows) && rows.length > 0 ? rows[0]! : null;
}

export async function reviewStorageLookup(ctx: DbContext, requestId: string, requireWrite = false): Promise<ActorStorageObjectRow | null> {
 const rows=await privilegedDb(ctx).rpc<ActorStorageObjectRow[]>('review_storage_lookup',{
   p_actor_id:ctx.actorId,p_session_id:ctx.sessionId,p_request_id:requestId,p_require_write:requireWrite,
 },{schema:'api',readOnly:true});
 return Array.isArray(rows)&&rows.length===1?rows[0]!:null;
}
