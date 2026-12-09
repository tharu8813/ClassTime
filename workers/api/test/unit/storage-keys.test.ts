import { describe, expect, it } from 'vitest';
import { ApiError } from '../../src/errors.ts';
import { buildStorageObjectKey } from '../../src/storage/keys.ts';
import { opaqueIdToUuid, uuidToOpaqueId } from '../../src/storage/opaque-id.ts';

const WS = '11111111-2222-4333-8444-555555555555';
const ORG = '66666666-7777-4888-9999-aaaaaaaaaaaa';
const EN = 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff';
const PR = '12121212-3434-4567-89ab-cdef01234567';
const SNAP = '99999999-8888-4777-8666-555555555555';
const SUB = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const RUN = '77777777-6666-4555-8444-333333333333';
const OID = 'abcdef01-2345-4678-9abc-def012345678';

describe('storage/opaque-id', () => {
  it('round-trips any UUID to a 22-char base64url opaqueId and back', () => {
    for (const id of [WS, ORG, EN, PR, SNAP, SUB, OID]) {
      const opaque = uuidToOpaqueId(id);
      expect(opaque).toMatch(/^[A-Za-z0-9_-]{22}$/);
      expect(opaqueIdToUuid(opaque)).toBe(id);
    }
  });

  it('rejects malformed opaque IDs with 400 invalid_request', () => {
    for (const bad of ['', 'not-22', 'workspaces/123/files', '======================', 'a'.repeat(23)]) {
      expect(() => opaqueIdToUuid(bad)).toThrowError(ApiError);
    }
  });
});

describe('storage/keys', () => {
  it('generates keys matching Postgres CHECK constraints and STORAGE_ARCHITECTURE.md', () => {
    expect(buildStorageObjectKey({ purpose: 'workspace_file', workspaceId: WS, objectUuid: OID }))
      .toBe(`workspaces/${WS}/student/files/${OID}`);
    expect(buildStorageObjectKey({ purpose: 'private_material', workspaceId: WS, objectUuid: OID }))
      .toBe(`workspaces/${WS}/private/materials/${OID}`);
    expect(buildStorageObjectKey({ purpose: 'test', workspaceId: WS, objectUuid: OID }))
      .toBe(`workspaces/${WS}/private/tests/${OID}`);
    expect(buildStorageObjectKey({ purpose: 'library', workspaceId: WS, objectUuid: OID }))
      .toBe(`workspaces/${WS}/private/libraries/${OID}`);
    expect(buildStorageObjectKey({ purpose: 'workspace_version', workspaceId: WS, objectUuid: OID }))
      .toBe(`workspaces/${WS}/versions/${OID}`);
    expect(buildStorageObjectKey({ purpose: 'backup', workspaceId: WS, objectUuid: OID }))
      .toBe(`workspaces/${WS}/backups/${OID}`);
    expect(buildStorageObjectKey({ purpose: 'attachment', workspaceId: WS, objectUuid: OID }))
      .toBe(`workspaces/${WS}/attachments/${OID}`);
    expect(buildStorageObjectKey({ purpose: 'organization_logo', organizationId: ORG, objectUuid: OID }))
      .toBe(`organizations/${ORG}/logo/${OID}`);
    expect(buildStorageObjectKey({ purpose: 'publication_student', workspaceId: WS, snapshotId: SNAP, objectUuid: OID }))
      .toBe(`published/${WS}/${SNAP}/student/${OID}`);
    expect(buildStorageObjectKey({ purpose: 'publication_private', workspaceId: WS, snapshotId: SNAP, objectUuid: OID }))
      .toBe(`published/${WS}/${SNAP}/private/${OID}`);
    expect(buildStorageObjectKey({ purpose: 'student_draft', workspaceId: WS, enrollmentId: EN, problemId: PR, objectUuid: OID }))
      .toBe(`student-progress/${WS}/${EN}/${PR}/${OID}`);
    expect(buildStorageObjectKey({ purpose: 'student_version', workspaceId: WS, enrollmentId: EN, problemId: PR, objectUuid: OID }))
      .toBe(`student-progress/${WS}/${EN}/${PR}/versions/${OID}`);
    expect(buildStorageObjectKey({ purpose: 'submission', workspaceId: WS, enrollmentId: EN, problemId: PR, submissionId: SUB, objectUuid: OID }))
      .toBe(`submissions/${WS}/${EN}/${PR}/${SUB}/${OID}`);
    expect(buildStorageObjectKey({ purpose: 'grading', submissionId: SUB, gradingRunId: RUN, objectUuid: OID }))
      .toBe(`grading/${SUB}/${RUN}/private/${OID}`);
  });

  it('requires scope IDs and rejects missing scope with 400 invalid_request', () => {
    expect(() => buildStorageObjectKey({ purpose: 'workspace_file', objectUuid: OID })).toThrowError(ApiError);
    expect(() => buildStorageObjectKey({ purpose: 'organization_logo', objectUuid: OID })).toThrowError(ApiError);
  });
});
