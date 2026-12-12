import { z } from 'zod';
import { Uuid } from '../../../../packages/api-contract/src/index.ts';
import { MAX_REVIEW_BACKUP_ARCHIVE_BYTES, verifyReviewBackupArchive } from './backup-archive.ts';
import { invalidBackupSource, verifyR2ObjectBytes } from './backup-draft-source.ts';
import { prepareReviewRestoreStoragePreflight } from './backup-restore-storage-preflight.ts';
import { buildReviewRestoreRelations } from './backup-restore-relations.ts';
import type { ReadReviewRestoreTargetEvidence } from './backup-restore-target-preflight.ts';

const Id = Uuid.refine(id => id === id.toLowerCase());
const Hash = z.string().regex(/^[a-f0-9]{64}$/);
const Request = z.strictObject({
  backupId: Id,
  sourceWorkspaceId: Id,
  actorId: Id,
  sessionId: Id,
  targetBillingAccountId: Id,
});
type Request = z.infer<typeof Request>;
const Evidence = z.strictObject({
  format: z.literal('classtime.review.archive-provenance.v1'),
  archiveFormat: z.literal('CTBK0001'),
  state: z.literal('sealed'),
  environmentId: Id,
  backupId: Id,
  sourceWorkspaceId: Id,
  captureId: Id,
  ownerId: Id,
  sessionId: Id,
  draftRevision: z.string().regex(/^[1-9][0-9]{0,18}$/),
  createdAt: z.string().datetime({ precision: 3 }),
  byteLength: z.int().min(1).max(MAX_REVIEW_BACKUP_ARCHIVE_BYTES),
  metadataSha256: Hash,
  archiveSha256: Hash,
});

type ArchiveKey = { environmentId: string; sourceWorkspaceId: string; backupId: string };
type Dependencies = {
  /** Server-configured identifier for the isolated environment. */
  environmentId: string;
  /** Server-owned catalog lookup. Return evidence only for an active personal
   * course with current owner/edit permission and a live actor session.
   * The capture record must have been sealed by the authorized server.
   * Archive headers, client JSON and legacy backup rows cannot supply it. */
  readSealedArchive: (query: ArchiveKey & { actorId: string; sessionId: string }) => Promise<unknown>;
  /** Read the immutable blob, with the expected size as a hard read cap. */
  readArchiveBytes: (key: ArchiveKey & { byteLength: number }) => Promise<Uint8Array | null>;
  readCurrentTarget: ReadReviewRestoreTargetEvidence;
  targetBucket: Pick<R2Bucket, 'head'>;
  includeRelations?: true;
  /** Internal staging only: materialize verified bytes, never an HTTP DTO. */
  includeTargetBytes?: true;
  verifyExistingTarget?: (key:string, existing:R2Object)=>Promise<void>;
};

/** Read-only review composition. Trusted provenance is checked before bytes
 * are read. Target authority is separately rechecked after archive inspection. */
export async function prepareReviewArchiveRestorePreflight(
  request: Request, deps: Dependencies, allocate?: () => string,
) {
  const parsed = Request.safeParse(request);
  const environment = Id.safeParse(deps.environmentId);
  if (!parsed.success || !environment.success) return invalidBackupSource();
  const { backupId, sourceWorkspaceId, actorId, sessionId, targetBillingAccountId } = parsed.data;
  const key = { backupId, sourceWorkspaceId, environmentId: environment.data };
  const result = Evidence.safeParse(await deps.readSealedArchive({ ...key, actorId, sessionId }));
  if (!result.success) return invalidBackupSource();
  const evidence = result.data;
  if (evidence.backupId !== backupId || evidence.sourceWorkspaceId !== sourceWorkspaceId ||
      evidence.environmentId !== key.environmentId || evidence.ownerId !== actorId ||
      evidence.sessionId !== sessionId) return invalidBackupSource();

  const bytes = await deps.readArchiveBytes({ ...key, byteLength: evidence.byteLength });
  if (!bytes || bytes.byteLength !== evidence.byteLength) return invalidBackupSource();
  const archive = await verifyReviewBackupArchive(bytes, sourceWorkspaceId, evidence.archiveSha256);
  if (archive.source.draftRevision !== evidence.draftRevision || archive.createdAt !== evidence.createdAt ||
      archive.metadataSha256 !== evidence.metadataSha256) return invalidBackupSource();

  const sourceAndTarget = { get: archive.bucket.get, head: deps.targetBucket.head.bind(deps.targetBucket) };
  const review = await prepareReviewRestoreStoragePreflight(sourceAndTarget, sourceWorkspaceId,
    archive.source, { actorId, sessionId, targetBillingAccountId }, deps.readCurrentTarget, allocate, deps.verifyExistingTarget);
  const relations = deps.includeRelations ? buildReviewRestoreRelations(sourceWorkspaceId, archive.source, {
    plan: review.plan, verifiedAccounts: review.verifiedAccounts,
    rewrites: [...review.rewritten, ...review.publicationRewrites, ...review.workspaceVersionRewrites, ...review.gradingDetailRewrites],
  }, { actorId, targetBillingAccountId }) : undefined;
  const targetObjects = deps.includeTargetBytes ? await (async () => {
    if (!relations) return invalidBackupSource();
    const rewrites = [...review.rewritten, ...review.publicationRewrites,
      ...review.workspaceVersionRewrites, ...review.gradingDetailRewrites];
    const bySource = new Map(rewrites.map(item => [item.sourceKey, item]));
    const rows = new Map(relations.rows.storage_objects.map(row => [row.object_key, row]));
    const objects = [];
    for (const item of review.plan.objects) {
      const row = rows.get(item.targetKey);
      if (!row || row.request_id !== item.targetObjectId || row.purpose !== item.purpose) return invalidBackupSource();
      const rewrite = bySource.get(item.sourceKey);
      const bytes = rewrite ? new Uint8Array(rewrite.bytes) : await verifyR2ObjectBytes(archive.bucket, {
        key: item.sourceKey, sizeBytes: item.sourceSizeBytes, sha256: item.sourceSha256,
      });
      const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
        byte => byte.toString(16).padStart(2, '0')).join('');
      if (String(bytes.byteLength) !== row.size_bytes || hash !== row.sha256) return invalidBackupSource();
      objects.push({ ...row, bytes });
      rows.delete(item.targetKey);
    }
    if (rows.size || objects.length !== relations.rows.storage_objects.length ||
      objects.reduce((sum, item) => sum + BigInt(item.bytes.byteLength), 0n).toString() !== review.storageQuota.requiredBytes)
      return invalidBackupSource();
    return objects;
  })() : undefined;
  return {
    ...review, ...(relations ? { relations } : {}), ...(targetObjects ? { targetObjects } : {}), provenance: { backupId, captureId: evidence.captureId, archiveSha256: evidence.archiveSha256 },
    canRestore: false as const,
  };
}
