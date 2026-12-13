import type { SystemDbContext } from '../db/context.ts';
import {
  markStorageObjectsDeletedRpc,
  runStorageRetentionCleanupRpc,
} from '../db/storage-cleanup.ts';

export interface StorageCleanupResult {
  skipped: boolean;
  reason: string;
  prunedWorkspaceVersions: number;
  prunedStudentVersions: number;
  prunedWorkspaceBackups: number;
  markedDeletePending: number;
  deletedR2Objects: number;
  markedDeletedRows: number;
}

/**
 * Automatic storage retention cleanup job (Phase 8A, gated by `automatic_storage_cleanup` flag in DB).
 * Designed to be invoked by Phase 7A Cron registry or an operator trigger.
 */
export async function runAutomaticStorageCleanup(
  ctx: SystemDbContext,
  bucket: R2Bucket | undefined,
  options: { batchLimit?: number } = {},
): Promise<StorageCleanupResult> {
  // Do not even mark rows pending when the deployment lacks a safe deleter.
  if (!ctx.isolatedDelete || !bucket) {
    return { skipped: true, reason: 'physical_cleanup_disabled', prunedWorkspaceVersions: 0,
      prunedStudentVersions: 0, prunedWorkspaceBackups: 0, markedDeletePending: 0,
      deletedR2Objects: 0, markedDeletedRows: 0 };
  }
  const rpcResult = await runStorageRetentionCleanupRpc(ctx, options.batchLimit ?? 100);
  if (rpcResult.skipped) {
    return {
      skipped: true,
      reason: rpcResult.reason,
      prunedWorkspaceVersions: 0,
      prunedStudentVersions: 0,
      prunedWorkspaceBackups: 0,
      markedDeletePending: 0,
      deletedR2Objects: 0,
      markedDeletedRows: 0,
    };
  }

  const keys = Array.isArray(rpcResult.object_keys_to_delete) ? rpcResult.object_keys_to_delete : [];
  let deletedR2Objects = 0;
  let markedDeletedRows = 0;

  if (keys.length > 0 && bucket) {
    const deletedKeys: string[] = [];
    for (const key of keys) {
      // Retention can select a reservation whose conditional PUT lost a race.
      // Quarantine absent, foreign and dedicated archive/restore objects.
      // This consistency check still requires exclusive control of writers.
      const object = await bucket.head(key);
      const meta = object?.customMetadata;
      if (!meta?.requestId || !key.endsWith('/' + meta.requestId) ||
          meta.backupWriteToken || meta.restoreWriteToken || meta.restoreJobId) continue;
      await ctx.isolatedDelete(bucket, key);
      deletedKeys.push(key);
    }
    deletedR2Objects = deletedKeys.length;
    if (deletedKeys.length > 0) {
      markedDeletedRows = await markStorageObjectsDeletedRpc(ctx, deletedKeys);
    }
  }

  return {
    skipped: false,
    reason: rpcResult.reason,
    prunedWorkspaceVersions: rpcResult.pruned_workspace_versions,
    prunedStudentVersions: rpcResult.pruned_student_versions,
    prunedWorkspaceBackups: rpcResult.pruned_workspace_backups,
    markedDeletePending: rpcResult.marked_delete_pending,
    deletedR2Objects,
    markedDeletedRows,
  };
}
