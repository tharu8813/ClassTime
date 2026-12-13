import { z } from 'zod';
import { Uuid } from '../../../../packages/api-contract/src/index.ts';
import { buildStorageObjectKey } from '../storage/keys.ts';
import { invalidBackupSource, verifyR2ObjectBytes } from './backup-draft-source.ts';

const MAX_CLOSURE_OBJECTS = 5_000;
const MAX_OBJECT_BYTES = 10_000_000;
const MAX_CLOSURE_TOTAL_BYTES = 250_000_000;
const UUID_PART = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

const ClosureObject = z.strictObject({
  key: z.string().max(1024),
  objectRequestId: Uuid,
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  sizeBytes: z.int().min(0).max(MAX_OBJECT_BYTES),
  purpose: z.enum([
    'workspace_file',
    'private_material',
    'test',
    'library',
    'publication_student',
    'publication_private',
    'student_draft',
    'student_version',
    'submission',
    'grading',
    'workspace_version',
  ]),
});

const ClosureSource = z.strictObject({
  status: z.literal('ok'),
  format: z.literal('classtime.review.backup-closure-source.v1'),
  workspaceId: Uuid,
  draftRevision: z.string().regex(/^[1-9][0-9]{0,18}$/),
  learningSource: z.object({
    status: z.literal('ok'),
    format: z.literal('classtime.review.learning-source.v1'),
    workspaceId: Uuid,
    draftRevision: z.string().regex(/^[1-9][0-9]{0,18}$/),
  }).passthrough(),
  objects: z.array(ClosureObject).max(MAX_CLOSURE_OBJECTS),
  objectCount: z.int().min(0).max(MAX_CLOSURE_OBJECTS),
  totalBytes: z.int().min(0).max(MAX_CLOSURE_TOTAL_BYTES),
  dependencyCount: z.int().min(0).max(20_000),
  dependencies: z.array(z.strictObject({parent:z.string().max(1024),child:z.string().max(1024)})).max(20_000),
});

function hasValidClosureKeyScope(
  workspaceId: string,
  object: z.infer<typeof ClosureObject>,
): boolean {
  const oid = object.objectRequestId.toLowerCase();
  const ws = workspaceId.toLowerCase();
  switch (object.purpose) {
    case 'workspace_file':
    case 'private_material':
    case 'test':
    case 'library':
    case 'workspace_version':
      return object.key === buildStorageObjectKey({ purpose: object.purpose, workspaceId: ws, objectUuid: oid });
    case 'publication_student': {
      const m = new RegExp(`^published/${ws}/(${UUID_PART})/student/${oid}$`).exec(object.key);
      return m !== null && object.key === buildStorageObjectKey({
        purpose: 'publication_student', workspaceId: ws, snapshotId: m[1], objectUuid: oid,
      });
    }
    case 'publication_private': {
      const m = new RegExp(`^published/${ws}/(${UUID_PART})/private/${oid}$`).exec(object.key);
      return m !== null && object.key === buildStorageObjectKey({
        purpose: 'publication_private', workspaceId: ws, snapshotId: m[1], objectUuid: oid,
      });
    }
    case 'student_draft': {
      const m = new RegExp(`^student-progress/${ws}/(${UUID_PART})/(${UUID_PART})/${oid}$`).exec(object.key);
      return m !== null && object.key === buildStorageObjectKey({
        purpose: 'student_draft', workspaceId: ws, enrollmentId: m[1], problemId: m[2], objectUuid: oid,
      });
    }
    case 'student_version': {
      const m = new RegExp(`^student-progress/${ws}/(${UUID_PART})/(${UUID_PART})/versions/${oid}$`).exec(object.key);
      return m !== null && object.key === buildStorageObjectKey({
        purpose: 'student_version', workspaceId: ws, enrollmentId: m[1], problemId: m[2], objectUuid: oid,
      });
    }
    case 'submission': {
      const m = new RegExp(`^submissions/${ws}/(${UUID_PART})/(${UUID_PART})/(${UUID_PART})/${oid}$`).exec(object.key);
      return m !== null && object.key === buildStorageObjectKey({
        purpose: 'submission', workspaceId: ws, enrollmentId: m[1], problemId: m[2], submissionId: m[3], objectUuid: oid,
      });
    }
    case 'grading': {
      const m = new RegExp(`^grading/(${UUID_PART})/(${UUID_PART})/private/${oid}$`).exec(object.key);
      return m !== null && object.key === buildStorageObjectKey({
        purpose: 'grading', submissionId: m[1], gradingRunId: m[2], objectUuid: oid,
      });
    }
  }
}

/**
 * Internal candidate only. Not mounted on HTTP. Reads R2 without mutating it.
 * Validates the entire transitive closure inventory before performing any bucket read,
 * then streams and verifies every object's size and SHA-256 sequentially.
 */
export function parseReviewBackupClosureSource(workspaceId: string, raw: unknown) {
  const parsed = ClosureSource.safeParse(raw);
  if (!parsed.success) return invalidBackupSource();
  const source = parsed.data;
  if (
    source.workspaceId !== workspaceId ||
    source.learningSource.workspaceId !== workspaceId ||
    source.learningSource.draftRevision !== source.draftRevision ||
    source.objectCount !== source.objects.length ||
    source.dependencyCount !== source.dependencies.length ||
    source.totalBytes !== source.objects.reduce((sum, o) => sum + o.sizeBytes, 0)
  ) {
    return invalidBackupSource();
  }

  const seenIds = new Set<string>();
  const seenKeys = new Set<string>();
  for (const object of source.objects) {
    if (
      seenIds.has(object.objectRequestId.toLowerCase()) ||
      seenKeys.has(object.key) ||
      !hasValidClosureKeyScope(workspaceId, object)
    ) {
      return invalidBackupSource();
    }
    seenIds.add(object.objectRequestId.toLowerCase());
    seenKeys.add(object.key);
  }

  const edges = new Set<string>();
  for (const edge of source.dependencies) {
    const pair = JSON.stringify([edge.parent, edge.child]);
    if (!seenKeys.has(edge.parent) || !seenKeys.has(edge.child) ||
        edge.parent === edge.child || edges.has(pair)) return invalidBackupSource();
    edges.add(pair);
  }
  return source;
}

export async function verifyReviewBackupClosureSource(
  bucket: Pick<R2Bucket, 'get'>,
  workspaceId: string,
  raw: unknown,
) {
  const source = parseReviewBackupClosureSource(workspaceId, raw);
  for (const object of source.objects) {
    await verifyR2ObjectBytes(bucket, object);
  }
  return {
    draftRevision: source.draftRevision,
    objectCount: source.objectCount,
    totalBytes: source.totalBytes,
    dependencyCount: source.dependencyCount,
  };
}
