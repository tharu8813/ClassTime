import { Uuid } from '../../../../packages/api-contract/src/index.ts';
import { runReviewBackupArchiveJob } from '../db/backup-archive-jobs.ts';
import type { DbContext } from '../db/context.ts';
import { captureReviewBackupClosureSource } from '../db/workspaces.ts';
import { createReviewBackupArchive, verifyReviewBackupArchive } from './backup-archive.ts';
import {
  decryptReviewBackupArchive, encryptReviewBackupArchive, reviewEncryptedBackupSize, type ReviewBackupKeyring,
} from './backup-archive-encryption.ts';
import { invalidBackupSource, verifyR2ObjectBytes } from './backup-draft-source.ts';
import { prepareReviewBackupIntegrityBundle } from './backup-integrity-bundle.ts';

/** Internal candidate for a new manual backup. A retry after a successful PUT
 * uses the stored encrypted bytes and the DB's fixed evidence. An interrupted
 * reservation with no object stays quarantined for the job compensator. */
export async function storeReviewBackupArchive(
  ctx: DbContext,
  input: { workspaceId: string; jobId: string },
  deps: { bucket: Pick<R2Bucket, 'get' | 'put'>; keyring: ReviewBackupKeyring; writeKeyVersion: number },
) {
  const scope = { ...input, environmentId: deps.keyring.environmentId };
  if ([scope.workspaceId, scope.jobId, scope.environmentId]
    .some(id => !Uuid.safeParse(id).success || id !== id.toLowerCase())) return invalidBackupSource();
  let job = await runReviewBackupArchiveJob(ctx, scope, { action: 'read' });
  const archiveScope = {
    backupId: scope.jobId, sourceWorkspaceId: scope.workspaceId, ownerId: ctx.actorId, billingAccountId: job.billingAccountId,
  };

  if (job.status === 'missing') {
    const source = await captureReviewBackupClosureSource(ctx, scope.workspaceId);
    const bundle = await prepareReviewBackupIntegrityBundle(deps.bucket, scope.workspaceId, source);
    const archive = await createReviewBackupArchive(bundle);
    const { createdAt, archiveSha256, metadataSha256, source: { draftRevision } } =
      await verifyReviewBackupArchive(archive.bytes, scope.workspaceId, archive.archiveSha256);
    const encrypted = await encryptReviewBackupArchive(archive.bytes, archiveScope, deps.keyring, deps.writeKeyVersion);
    job = await runReviewBackupArchiveJob(ctx, scope, { action: 'reserve', evidence: {
      createdAt, draftRevision, archiveBytes: archive.bytes.byteLength, archiveSha256, metadataSha256,
      storedBytes: encrypted.bytes.byteLength, storedSha256: encrypted.storedSha256, keyVersion: deps.writeKeyVersion,
    } });
    if (job.status !== 'ok' || job.billingAccountId !== archiveScope.billingAccountId) return invalidBackupSource();
    if (job.state === 'reserved' && job.evidence.storedSha256 === encrypted.storedSha256) {
      // A null result means a key already exists. Only the job's own exact
      // object is eligible for recovery and verification below.
      await deps.bucket.put(job.objectKey, encrypted.bytes, {
        onlyIf: new Headers({ 'If-None-Match': '*' }), customMetadata: { backupWriteToken: job.writeToken },
      });
    }
  }

  if (job.state === 'reserved') {
    const { evidence, objectKey, writeToken } = job;
    if (evidence.storedBytes !== reviewEncryptedBackupSize(evidence.archiveBytes)) return invalidBackupSource();
    const ciphertext = await verifyR2ObjectBytes({
      get: (async (key: string) => {
        const object = await deps.bucket.get(key);
        if (object && object.customMetadata?.backupWriteToken !== writeToken) {
          await object.body.cancel();
          return null;
        }
        return object;
      }) as R2Bucket['get'],
    }, { key: objectKey, sizeBytes: evidence.storedBytes, sha256: evidence.storedSha256 });
    const plaintext = await decryptReviewBackupArchive(ciphertext, archiveScope, deps.keyring, evidence.keyVersion);
    const archive = await verifyReviewBackupArchive(plaintext, scope.workspaceId, evidence.archiveSha256);
    if (plaintext.byteLength !== evidence.archiveBytes || archive.metadataSha256 !== evidence.metadataSha256 ||
      archive.createdAt !== evidence.createdAt || archive.source.draftRevision !== evidence.draftRevision) return invalidBackupSource();
    const complete = await runReviewBackupArchiveJob(ctx, scope, { action: 'seal', evidence });
    if (complete.status !== 'ok' || complete.state !== 'sealed' || complete.requestId !== job.requestId) return invalidBackupSource();
  }
  return { backupId: scope.jobId, canRestore: false as const };
}
