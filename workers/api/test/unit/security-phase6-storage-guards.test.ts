import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { ErrorResponse, UploadReservation, dataEnvelope } from '../../../../packages/api-contract/src/index.ts';
import { mapDbError } from '../../src/db/errors.ts';
import { buildStorageObjectKey } from '../../src/storage/keys.ts';
import { uuidToOpaqueId } from '../../src/storage/opaque-id.ts';
import { bearer, makeTestApp } from '../helpers/app.ts';
import { fakeDb, OTHER_USER_ID, PERSONAL_ACCOUNT_ID, pgError } from '../helpers/fake-db.ts';
import { TEST_USER_ID, validClaims } from '../helpers/tokens.ts';

/**
 * Phase 6D security regression (LEARNING_SUBMISSION_API_CONTRACT.md §3, ONLINE_GRADING_ARCHITECTURE.md §3.2).
 * These checks hold before and after Phase 6A adds the learning/submission routes:
 * - the DB guard decides deadlines, scopes and grader rights; the Worker maps them to fixed 403/409/422 codes
 *   and never forwards the raw DB text (which can name hidden tests or other students' objects);
 * - object reads are authorised by the DB for the JWT subject only; denied objects are indistinguishable from
 *   missing ones and R2 is never read for them;
 * - student/submission/grading objects are never cacheable by shared caches;
 * - clients cannot choose object keys, and student-scope keys are partitioned by enrollment and problem.
 */

const serverEnv = () => ({ ...env, SUPABASE_SECRET_KEY: 'sb_secret_test' } as Env);
const WS = '22222222-3333-4444-8555-666666666666';
const EN_A = '33333333-4444-4555-8666-777777777777';
const EN_B = '44444444-5555-4666-8777-888888888888';
const PR = '55555555-6666-4777-8888-999999999999';
const SUB = '66666666-7777-4888-9999-000000000000';
const HASH = 'a'.repeat(64);

function jsonReq(method: string, body: unknown, headers: Record<string, string>): RequestInit {
  const text = JSON.stringify(body);
  return { method, body: text, headers: { ...headers, 'Content-Type': 'application/json', 'Content-Length': String(text.length) } };
}

describe('Phase 6 DB guard → API error mapping', () => {
  const cases: Array<[string, number, string]> = [
    ['Submission deadline passed', 403, 'deadline_passed'],
    ['Student file scope mismatch', 403, 'storage_scope_violation'],
    ['Private or unsupported student dependency', 403, 'storage_scope_violation'],
    ['Authorized grader required', 403, 'workspace_permission_required'],
    ['Authorized workspace editor required', 403, 'workspace_permission_required'],
    ['Attempt limit exceeded', 422, 'attempt_limit'],
    ['Referenced manifest dependencies immutable', 409, 'immutable'],
    ['Progress identity is immutable', 409, 'immutable'],
    ['Resubmission request identity is immutable', 409, 'immutable'],
    ['Enrollment not active', 403, 'enrollment_not_active'],
  ];
  it.each(cases)('%s → %i %s', (message, status, issue) => {
    const error = mapDbError({ status: 400, code: 'P0001', message, grade: 'R' });
    expect(error.status).toBe(status);
    expect(error.details).toEqual([{ issue }]);
    expect(error.message).not.toContain(message);
  });

  it('unknown guard text (e.g. naming a hidden test) becomes a generic 500, never echoed', () => {
    const error = mapDbError({ status: 400, code: 'P0001', message: 'hidden test tc-secret-7 expected 42', grade: 'R' });
    expect(error.status).toBe(500);
    expect(JSON.stringify({ message: error.message, details: error.details ?? null })).not.toContain('tc-secret-7');
  });
});

describe('Phase 6 storage guards over HTTP', () => {
  it('a DB scope violation on reserve returns 403 without the raw DB message', async () => {
    const db = fakeDb({ roles: ['student'] }, {
      'POST /rest/v1/rpc/reserve_storage_object': () => pgError(400, 'P0001', 'Student file scope mismatch'),
    });
    const { request, signer } = await makeTestApp({ fetch: db.fetch });
    const res = await request('/v1/storage/uploads', jsonReq('POST',
      { purpose: 'workspace_file', sizeBytes: 3, sha256: HASH, scope: { workspaceId: WS } },
      { ...bearer(await signer.sign(validClaims())), 'Idempotency-Key': crypto.randomUUID() }), serverEnv());
    expect(res.status).toBe(403);
    const text = await res.text();
    expect(text).not.toContain('Student file scope mismatch');
    const body = ErrorResponse.parse(JSON.parse(text));
    expect(body.error.code).toBe('forbidden');
    expect(body.error.details).toEqual([{ issue: 'storage_scope_violation' }]);
  });

  it('clients cannot pick the object key or the actor; the key is derived from the Idempotency-Key', async () => {
    const db = fakeDb({ roles: ['teacher'] }, {
      'POST /rest/v1/rpc/reserve_storage_object': (call) => {
        const body = call.body as Record<string, unknown>;
        return Response.json([{ request_id: body['p_request_id'], object_key: body['p_object_key'], status: 'reserved',
          expires_at: new Date(Date.now() + 60_000).toISOString(), already_stored: false, sha256: null, size_bytes: null }]);
      },
    });
    const { request, signer } = await makeTestApp({ fetch: db.fetch });
    const token = await signer.sign(validClaims());
    const victimKey = `student-progress/${WS}/${EN_B}/${PR}/${crypto.randomUUID()}`;

    const smuggled = await request('/v1/storage/uploads', jsonReq('POST',
      { purpose: 'workspace_file', sizeBytes: 3, sha256: HASH, scope: { workspaceId: WS }, objectKey: victimKey, actorId: OTHER_USER_ID },
      { ...bearer(token), 'Idempotency-Key': crypto.randomUUID() }), serverEnv());
    expect(smuggled.status).toBe(400);
    const scopeSmuggle = await request('/v1/storage/uploads', jsonReq('POST',
      { purpose: 'workspace_file', sizeBytes: 3, sha256: HASH, scope: { workspaceId: WS, objectKey: victimKey } },
      { ...bearer(token), 'Idempotency-Key': crypto.randomUUID() }), serverEnv());
    expect(scopeSmuggle.status).toBe(400);
    expect(db.callsTo('POST', '/rest/v1/rpc/reserve_storage_object')).toHaveLength(0);

    const key = crypto.randomUUID();
    const ok = await request('/v1/storage/uploads?actorId=' + OTHER_USER_ID, jsonReq('POST',
      { purpose: 'workspace_file', sizeBytes: 3, sha256: HASH, scope: { workspaceId: WS } },
      { ...bearer(token), 'Idempotency-Key': key, 'X-Actor-Id': OTHER_USER_ID }), serverEnv());
    expect(ok.status).toBe(201);
    const sent = db.callsTo('POST', '/rest/v1/rpc/reserve_storage_object')[0]!.body as Record<string, unknown>;
    expect(sent['p_actor_id']).toBe(TEST_USER_ID);
    expect(sent['p_object_key']).toBe(`workspaces/${WS}/student/files/${key}`);
    const data = dataEnvelope(UploadReservation).parse(await ok.json()).data;
    expect(data.uploadId).toBe(uuidToOpaqueId(key));
  });

  it('an already_stored reservation exposes only the opaque id — never the object key or scope', async () => {
    const existing = crypto.randomUUID();
    const db = fakeDb({ roles: ['teacher'] }, {
      'POST /rest/v1/rpc/reserve_storage_object': () => Response.json([{ request_id: existing,
        object_key: `workspaces/${WS}/student/files/${existing}`, status: 'ready',
        expires_at: new Date(Date.now() + 60_000).toISOString(), already_stored: true, sha256: HASH, size_bytes: 3 }]),
    });
    const { request, signer } = await makeTestApp({ fetch: db.fetch });
    const res = await request('/v1/storage/uploads', jsonReq('POST',
      { purpose: 'workspace_file', sizeBytes: 3, sha256: HASH, scope: { workspaceId: WS } },
      { ...bearer(await signer.sign(validClaims())), 'Idempotency-Key': crypto.randomUUID() }), serverEnv());
    expect(res.status).toBe(201);
    const raw = (await res.json()) as { data: Record<string, unknown> };
    expect(Object.keys(raw.data).sort()).toEqual(['alreadyStored', 'expiresAt', 'uploadId']);
    expect(JSON.stringify(raw)).not.toContain(WS);
  });

  it('an object the DB does not authorise for this actor is a 404 and R2 is not read', async () => {
    const objectUuid = crypto.randomUUID();
    const key = buildStorageObjectKey({ purpose: 'student_draft', objectUuid, workspaceId: WS, enrollmentId: EN_B, problemId: PR });
    await env.CLASSTIME_STORAGE.put(key, new TextEncoder().encode('other student code'));
    const db = fakeDb({ roles: ['student'] }, {
      // private.can_access_storage_scope denied → api.get_storage_object_for_actor returns no row.
      'POST /rest/v1/rpc/get_storage_object_for_actor': () => Response.json([]),
    });
    const { request, signer } = await makeTestApp({ fetch: db.fetch });
    const res = await request(`/v1/storage/objects/${uuidToOpaqueId(objectUuid)}?actorId=${OTHER_USER_ID}`,
      { headers: { ...bearer(await signer.sign(validClaims())), 'X-Actor-Id': OTHER_USER_ID } }, serverEnv());
    expect(res.status).toBe(404);
    expect(await res.text()).not.toContain('other student code');
    const sent = db.callsTo('POST', '/rest/v1/rpc/get_storage_object_for_actor')[0]!.body as Record<string, unknown>;
    expect(sent).toMatchObject({ p_actor_id: TEST_USER_ID, p_request_id: objectUuid, p_require_write: false });
  });

  it.each(['student_draft', 'student_version', 'submission', 'grading', 'test', 'private_material', 'publication_private'])(
    '%s objects are served with no-store (never shared-cacheable)',
    async (purpose) => {
      const objectUuid = crypto.randomUUID();
      const objectKey = `phase6d-cache/${purpose}/${objectUuid}`;
      const bytes = new TextEncoder().encode('payload');
      await env.CLASSTIME_STORAGE.put(objectKey, bytes);
      const db = fakeDb({ roles: ['teacher'] }, {
        'POST /rest/v1/rpc/get_storage_object_for_actor': () => Response.json([{ request_id: objectUuid, object_key: objectKey,
          billing_account_id: PERSONAL_ACCOUNT_ID, workspace_id: WS, purpose, status: 'ready', reserved_bytes: bytes.byteLength,
          size_bytes: bytes.byteLength, sha256: HASH, reservation_expires_at: new Date().toISOString() }]),
      });
      const { request, signer } = await makeTestApp({ fetch: db.fetch });
      const res = await request(`/v1/storage/objects/${uuidToOpaqueId(objectUuid)}`,
        { headers: bearer(await signer.sign(validClaims())) }, serverEnv());
      expect(res.status).toBe(200);
      expect(res.headers.get('Cache-Control')).toBe('private, no-store');
      await res.arrayBuffer();
    },
  );

  it('a ready (sealed) object cannot be overwritten with different bytes', async () => {
    const objectUuid = crypto.randomUUID();
    const objectKey = buildStorageObjectKey({ purpose: 'submission', objectUuid, workspaceId: WS, enrollmentId: EN_A, problemId: PR, submissionId: SUB });
    const original = new TextEncoder().encode('sealed!');
    await env.CLASSTIME_STORAGE.put(objectKey, original);
    const db = fakeDb({ roles: ['student'] }, {
      'POST /rest/v1/rpc/get_storage_object_for_actor': () => Response.json([{ request_id: objectUuid, object_key: objectKey,
        billing_account_id: PERSONAL_ACCOUNT_ID, workspace_id: WS, purpose: 'submission', status: 'ready', reserved_bytes: original.byteLength,
        size_bytes: original.byteLength, sha256: HASH, reservation_expires_at: new Date(Date.now() + 60_000).toISOString() }]),
    });
    const { request, signer } = await makeTestApp({ fetch: db.fetch });
    const forged = new TextEncoder().encode('forged!');
    const res = await request(`/v1/storage/uploads/${uuidToOpaqueId(objectUuid)}`, {
      method: 'PUT', body: forged,
      headers: { ...bearer(await signer.sign(validClaims())), 'Content-Type': 'application/octet-stream', 'Content-Length': String(forged.byteLength) },
    }, serverEnv());
    expect(res.status).toBe(409);
    expect(db.callsTo('POST', '/rest/v1/rpc/complete_storage_object')).toHaveLength(0);
    const stored = await env.CLASSTIME_STORAGE.get(objectKey);
    expect(new TextDecoder().decode(await stored!.arrayBuffer())).toBe('sealed!');
  });
});

describe('Phase 6 student-scope object keys', () => {
  it('draft/version/submission keys are partitioned by enrollment and problem and carry no PII', () => {
    const oid = crypto.randomUUID();
    const a = buildStorageObjectKey({ purpose: 'student_draft', objectUuid: oid, workspaceId: WS, enrollmentId: EN_A, problemId: PR });
    const b = buildStorageObjectKey({ purpose: 'student_draft', objectUuid: oid, workspaceId: WS, enrollmentId: EN_B, problemId: PR });
    expect(a).toBe(`student-progress/${WS}/${EN_A}/${PR}/${oid}`);
    expect(b.startsWith(`student-progress/${WS}/${EN_A}/`)).toBe(false);
    const v = buildStorageObjectKey({ purpose: 'student_version', objectUuid: oid, workspaceId: WS, enrollmentId: EN_A, problemId: PR });
    expect(v).toBe(`student-progress/${WS}/${EN_A}/${PR}/versions/${oid}`);
    const s = buildStorageObjectKey({ purpose: 'submission', objectUuid: oid, workspaceId: WS, enrollmentId: EN_A, problemId: PR, submissionId: SUB });
    expect(s).toBe(`submissions/${WS}/${EN_A}/${PR}/${SUB}/${oid}`);
    for (const key of [a, b, v, s]) expect(key).toMatch(/^[a-z-]+(\/[0-9a-f-]{36}|\/versions)+$/);
  });

  it.each([
    ['student_draft', { workspaceId: WS, problemId: PR }],
    ['student_draft', { workspaceId: WS, enrollmentId: EN_A }],
    ['student_version', { enrollmentId: EN_A, problemId: PR }],
    ['submission', { workspaceId: WS, enrollmentId: EN_A, problemId: PR }],
    ['student_draft', { workspaceId: WS, enrollmentId: '../' + EN_A, problemId: PR }],
  ] as const)('%s without a complete UUID scope is rejected (%j)', (purpose, scope) => {
    expect(() => buildStorageObjectKey({ purpose, objectUuid: crypto.randomUUID(), ...scope })).toThrow();
  });
});
