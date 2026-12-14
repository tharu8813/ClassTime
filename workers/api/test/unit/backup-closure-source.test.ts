import { describe, expect, it } from 'vitest';
import { verifyReviewBackupClosureSource } from '../../src/services/backup-closure-source.ts';
import { buildStorageObjectKey } from '../../src/storage/keys.ts';

const workspaceId = '11111111-1111-4111-8111-111111111111';
const otherWorkspaceId = '99999999-9999-4999-8999-999999999999';
const snapshotId = '22222222-2222-4222-8222-222222222222';
const enrollmentId = '33333333-3333-4333-8333-333333333333';
const problemId = '44444444-4444-4444-8444-444444444444';
const submissionId = '55555555-5555-4555-8555-555555555555';
const gradingRunId = '66666666-6666-4666-8666-666666666666';

const shaAbc = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';

function makeObject(
  purpose:
    | 'private_material'
    | 'publication_student'
    | 'student_draft'
    | 'student_version'
    | 'submission'
    | 'grading'
    | 'workspace_version',
  objectRequestId: string,
) {
  const key = buildStorageObjectKey({
    purpose,
    workspaceId,
    snapshotId,
    enrollmentId,
    problemId,
    submissionId,
    gradingRunId,
    objectUuid: objectRequestId,
  });
  return { key, objectRequestId, purpose, sizeBytes: 3, sha256: shaAbc };
}

const objects = [
  makeObject('private_material', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1'),
  makeObject('publication_student', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2'),
  makeObject('student_draft', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3'),
  makeObject('student_version', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa4'),
  makeObject('submission', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa5'),
  makeObject('grading', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa6'),
  makeObject('workspace_version', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa7'),
];

const validSource = {
  status: 'ok' as const,
  format: 'classtime.review.backup-closure-source.v1' as const,
  workspaceId,
  draftRevision: '9007199254740993',
  learningSource: {
    status: 'ok' as const,
    format: 'classtime.review.learning-source.v1' as const,
    workspaceId,
    draftRevision: '9007199254740993',
  },
  objects,
  objectCount: objects.length,
  totalBytes: objects.length * 3,
  dependencyCount: 2,
  dependencies: [{parent:objects[4]!.key,child:objects[2]!.key},{parent:objects[6]!.key,child:objects[0]!.key}],
};

function makeBucket(overrides: Record<string, { data: string | null; size?: number }> = {}) {
  const reads: string[] = [];
  const bucket = {
    async get(key: string) {
      reads.push(key);
      const override = overrides[key];
      if (override) {
        if (override.data === null) return null;
        return {
          size: override.size ?? override.data.length,
          body: new Response(override.data).body,
        } as unknown as R2ObjectBody;
      }
      return {
        size: 3,
        body: new Response('abc').body,
      } as unknown as R2ObjectBody;
    },
  } as Pick<R2Bucket, 'get'>;
  return { bucket, reads };
}

describe('internal review backup closure source verification', () => {
  it('verifies all direct and transitive objects sequentially and preserves bigint revision', async () => {
    const f = makeBucket();
    expect(await verifyReviewBackupClosureSource(f.bucket, workspaceId, validSource)).toEqual({
      draftRevision: validSource.draftRevision,
      objectCount: objects.length,
      totalBytes: objects.length * 3,
      dependencyCount: 2,
    });
    expect(f.reads).toEqual(objects.map((o) => o.key));
  });

  it('fails closed before any bucket read on cross-workspace keys, duplicates, or budget mismatches', async () => {
    const foreignKey = buildStorageObjectKey({
      purpose: 'publication_student',
      workspaceId: otherWorkspaceId,
      snapshotId,
      objectUuid: objects[1]!.objectRequestId,
    });
    const invalidPayloads = [
      { ...validSource, workspaceId: otherWorkspaceId },
      { ...validSource, learningSource: { ...validSource.learningSource, workspaceId: otherWorkspaceId } },
      { ...validSource, learningSource: { ...validSource.learningSource, draftRevision: '1' } },
      { ...validSource, objectCount: objects.length + 1 },
      { ...validSource, dependencyCount: 20_001 },
      { ...validSource, dependencies: [] },
      { ...validSource, dependencies: [validSource.dependencies[0], validSource.dependencies[0]] },
      { ...validSource, dependencies: [{parent:objects[4]!.key,child:'missing'},validSource.dependencies[1]] },
      { ...validSource, objects: [objects[0]!, {...objects[0]!, objectRequestId: objects[0]!.objectRequestId.toUpperCase()}], objectCount: 2, totalBytes: 6 },
      { ...validSource, totalBytes: objects.length * 3 + 1 },
      { ...validSource, objects: [{ ...objects[0]!, key: 'untrusted/key' }], objectCount: 1, totalBytes: 3 },
      { ...validSource, objects: [{ ...objects[1]!, key: foreignKey }], objectCount: 1, totalBytes: 3 },
      { ...validSource, objects: [objects[0]!, objects[0]!], objectCount: 2, totalBytes: 6 },
      {
        ...validSource,
        objects: [{ ...objects[0]!, sizeBytes: 10_000_001 }],
        objectCount: 1,
        totalBytes: 10_000_001,
      },
    ];

    for (const payload of invalidPayloads) {
      const f = makeBucket();
      await expect(verifyReviewBackupClosureSource(f.bucket, workspaceId, payload)).rejects.toMatchObject({
        code: 'state_conflict',
      });
      expect(f.reads).toEqual([]);
    }
  });

  it('fails closed when a referenced dependency object is missing, tampered, or size-mismatched in R2', async () => {
    const targetKey = objects[4]!.key;
    for (const override of [
      { data: null },
      { data: 'abd', size: 3 },
      { data: 'ab', size: 2 },
      { data: 'abc', size: 4 },
    ]) {
      const f = makeBucket({ [targetKey]: override });
      await expect(verifyReviewBackupClosureSource(f.bucket, workspaceId, validSource)).rejects.toMatchObject({
        code: 'state_conflict',
      });
    }
  });
});
