import type { SystemDbContext } from './context.ts';
import { privilegedDb } from './privileged.ts';

export interface StorageRetentionCleanupRow {
  skipped: boolean;
  reason: string;
  pruned_workspace_versions: number;
  pruned_student_versions: number;
  pruned_workspace_backups: number;
  marked_delete_pending: number;
  object_keys_to_delete: string[];
}

export async function runStorageRetentionCleanupRpc(
  ctx: SystemDbContext,
  batchLimit = 100,
): Promise<StorageRetentionCleanupRow> {
  const rows = await privilegedDb(ctx).rpc<StorageRetentionCleanupRow[]>(
    'run_storage_retention_cleanup',
    { p_batch_limit: batchLimit },
    { schema: 'api', readOnly: false },
  );
  return (
    rows[0] ?? {
      skipped: true,
      reason: 'empty_response',
      pruned_workspace_versions: 0,
      pruned_student_versions: 0,
      pruned_workspace_backups: 0,
      marked_delete_pending: 0,
      object_keys_to_delete: [],
    }
  );
}

export async function markStorageObjectsDeletedRpc(
  ctx: SystemDbContext,
  objectKeys: readonly string[],
): Promise<number> {
  if (objectKeys.length === 0) return 0;
  return privilegedDb(ctx).rpc<number>(
    'mark_storage_objects_deleted',
    { p_object_keys: [...objectKeys] },
    { schema: 'api', readOnly: false },
  );
}
