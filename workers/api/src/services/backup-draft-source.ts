import { z } from 'zod';
import { Uuid } from '../../../../packages/api-contract/src/index.ts';
import { ApiError } from '../errors.ts';
import { buildStorageObjectKey } from '../storage/keys.ts';

const MAX_OBJECTS = 500;
const MAX_OBJECT_BYTES = 10_000_000;
const MAX_TOTAL_BYTES = 50_000_000;
const Source = z.strictObject({
  status: z.literal('ok'),
  format: z.literal('classtime.review.draft-source.v1'),
  workspaceId: Uuid,
  draftRevision: z.string().regex(/^[1-9][0-9]{0,18}$/),
  draft: z.object({workspace: z.object({id: Uuid}).passthrough()}).passthrough(),
  objects: z.array(z.strictObject({
    key: z.string().max(1024), objectRequestId: Uuid,
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
    sizeBytes: z.int().min(0).max(MAX_OBJECT_BYTES),
    purpose: z.enum(['workspace_file','private_material','test','library']),
  })).max(MAX_OBJECTS),
  objectCount: z.int().min(0).max(MAX_OBJECTS),
  totalBytes: z.int().min(0).max(MAX_TOTAL_BYTES),
});

export function invalidBackupSource(): never {
  // Never attach keys, data, hashes or upstream errors to public diagnostics.
  throw new ApiError('state_conflict', {message:'백업 원본의 파일 무결성을 확인하지 못했습니다.'});
}

export async function verifyR2ObjectBytes(
  bucket: Pick<R2Bucket, 'get'>,
  object: { key: string; sizeBytes: number; sha256: string },
): Promise<Uint8Array<ArrayBuffer>> {
  const stored = await bucket.get(object.key);
  if (!stored) return invalidBackupSource();
  if (stored.size !== object.sizeBytes) {
    await stored.body.cancel();
    return invalidBackupSource();
  }
  const bytes = new Uint8Array(object.sizeBytes);
  const reader = stored.body.getReader();
  let offset = 0;
  try {
    for (;;) {
      const {done,value} = await reader.read();
      if (done) break;
      if (offset + value.byteLength > bytes.byteLength) {
        await reader.cancel();
        return invalidBackupSource();
      }
      bytes.set(value,offset);
      offset += value.byteLength;
    }
  } finally { reader.releaseLock(); }
  if (offset !== bytes.byteLength) return invalidBackupSource();
  const digest = await crypto.subtle.digest('SHA-256',bytes.buffer);
  const hash = [...new Uint8Array(digest)].map(b=>b.toString(16).padStart(2,'0')).join('');
  if (hash !== object.sha256) return invalidBackupSource();
  return bytes;
}

/** Internal candidate only. Not mounted on HTTP. Reads without writing R2.
 * A successful result verifies the captured draft references, not the whole
 * course, not archival authenticity, and not the continued existence of bytes.
 */
export async function verifyReviewBackupDraftSource(bucket: Pick<R2Bucket,'get'>, workspaceId: string, raw: unknown) {
  const parsed = Source.safeParse(raw);
  if (!parsed.success) return invalidBackupSource();
  const source = parsed.data;
  if (source.workspaceId !== workspaceId || source.draft.workspace.id !== workspaceId ||
      source.objectCount !== source.objects.length ||
      source.totalBytes !== source.objects.reduce((sum,o)=>sum+o.sizeBytes,0)) return invalidBackupSource();
  const seen = new Set<string>();
  // Validate every registry row before performing any bucket read.
  for (const object of source.objects) {
    if (seen.has(object.objectRequestId) || object.key !== buildStorageObjectKey({
      purpose:object.purpose,workspaceId,objectUuid:object.objectRequestId
    })) return invalidBackupSource();
    seen.add(object.objectRequestId);
  }
  for (const object of source.objects) {
    await verifyR2ObjectBytes(bucket, object);
  }
  return {draftRevision:source.draftRevision,objectCount:source.objectCount,totalBytes:source.totalBytes};
}
