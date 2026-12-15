import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import {
  ErrorResponse,
  StorageUsage,
  StoredObject,
  UploadReservation,
  dataEnvelope,
} from '../../../../packages/api-contract/src/index.ts';
import { uuidToOpaqueId } from '../../src/storage/opaque-id.ts';
import { bearer, makeTestApp } from '../helpers/app.ts';
import { fakeDb, OTHER_USER_ID, PERSONAL_ACCOUNT_ID, pgError } from '../helpers/fake-db.ts';
import { TEST_USER_ID, validClaims } from '../helpers/tokens.ts';

const serverEnv = () => ({ ...env, SUPABASE_SECRET_KEY: 'sb_secret_test' } as Env);
const WS_ID = '22222222-3333-4444-8555-666666666666';

async function sha256Hex(data: Uint8Array): Promise<string> {
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  const buf = await crypto.subtle.digest('SHA-256', copy.buffer);
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function jsonReq(method: string, body: unknown, headers: Record<string, string>): RequestInit {
  const text = JSON.stringify(body);
  return {
    method,
    body: text,
    headers: { ...headers, 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(text)) },
  };
}

describe('storage API (/v1/storage/*)', () => {
  it('counts file transfers against their own limit, with a short Retry-After', async () => {
    const keys: string[] = [];
    const { request, signer } = await makeTestApp({
      fetch: fakeDb({ roles: ['teacher'] }, {}).fetch,
      rateLimit: async (_env, scope, key) => { keys.push(`${scope}:${key}`); return false; },
    });
    const headers = bearer(await signer.sign(validClaims()));
    const path = '/v1/storage/uploads/' + uuidToOpaqueId(crypto.randomUUID());
    for (const [method, url] of [['POST', '/v1/storage/uploads'], ['PUT', path], ['GET', path.replace('uploads', 'objects')]] as const) {
      const res = await request(url, { method, headers: { ...headers, 'Content-Length': '0' } }, serverEnv());
      expect(res.status, method).toBe(429);
      expect(res.headers.get('Retry-After')).toBe('10');
    }
    expect(new Set(keys)).toEqual(new Set([`transfer:transfer:${TEST_USER_ID}`]));
    const usage = await request('/v1/storage/usage', { headers }, serverEnv());
    expect(usage.headers.get('Retry-After')).toBe('60');
    expect(keys.at(-1)).toBe(`user:user:${TEST_USER_ID}`);
  });

  it('denies legacy staff storage operations even when DB scope would permit them', async () => {
    const id = crypto.randomUUID();
    const opaque = uuidToOpaqueId(id);
    const hash = 'a'.repeat(64);
    let purpose = 'private_material';
    const db = fakeDb({ roles: ['teacher'] }, {
      'POST /rest/v1/rpc/get_storage_object_for_actor': () => Response.json([{
        request_id: id, object_key: 'test-only-object', billing_account_id: PERSONAL_ACCOUNT_ID,
        workspace_id: WS_ID, purpose, status: 'ready', reserved_bytes: 1, size_bytes: 1,
        sha256: hash, reservation_expires_at: new Date(Date.now() + 60_000).toISOString(),
      }]),
    });
    const { request, signer } = await makeTestApp({ fetch: db.fetch });
    const other = bearer(await signer.sign(validClaims({ sub: OTHER_USER_ID })));
    const owner = bearer(await signer.sign(validClaims()));
    const binding = { ...serverEnv(), PRIVATE_CLASSROOM_OWNER_ID: TEST_USER_ID };
    const reserve = await request('/v1/storage/uploads', jsonReq('POST', {
      purpose: 'workspace_file', sizeBytes: 1, sha256: hash, scope: { workspaceId: WS_ID },
    }, { ...other, 'Idempotency-Key': crypto.randomUUID() }), binding);
    expect(reserve.status).toBe(403);
    expect(ErrorResponse.parse(await reserve.json()).error.code).toBe('role_required');
    expect((await request('/v1/storage/uploads/' + opaque, {
      method: 'PUT', headers: { ...other, 'Content-Type': 'application/octet-stream', 'Content-Length': '1' },
      body: new Uint8Array([1]),
    }, binding)).status).toBe(403);
    expect((await request('/v1/storage/objects/' + opaque, { method: 'DELETE', headers: other }, binding)).status).toBe(403);
    expect((await request('/v1/storage/usage', { headers: other }, binding)).status).toBe(403);
    for (const blockedPurpose of ['private_material', 'test', 'publication_private', 'grading', 'backup', 'workspace_version', 'organization_logo']) {
      purpose = blockedPurpose;
      const response = await request('/v1/storage/objects/' + opaque, {
        headers: { ...other, 'If-None-Match': '"' + hash + '"' },
      }, binding);
      expect(response.status, blockedPurpose).toBe(404);
    }
    expect(db.callsTo('POST', '/rest/v1/rpc/reserve_storage_object')).toHaveLength(0);
    expect(db.callsTo('POST', '/rest/v1/rpc/complete_storage_object')).toHaveLength(0);
    expect(db.callsTo('POST', '/rest/v1/rpc/request_delete_storage_object')).toHaveLength(0);
    expect(db.callsTo('POST', '/rest/v1/rpc/get_storage_usage')).toHaveLength(0);
    // For the configured owner, the existing DB scope and conditional GET still work.
    purpose = 'private_material';
    expect((await request('/v1/storage/objects/' + opaque, {
      headers: { ...owner, 'If-None-Match': '"' + hash + '"' },
    }, binding)).status).toBe(304);
    // A DB owner with the wrong Worker binding cannot use mixed reads.
    purpose = 'publication_student';
    expect((await request('/v1/storage/objects/' + opaque, {
      headers: { ...other, 'If-None-Match': '"' + hash + '"' },
    }, binding)).status).toBe(404);
    // A non-owner student's existing enrollment-scoped authorization still works.
    db.state.ownerAgreement = false;
    expect((await request('/v1/storage/objects/' + opaque, {
      headers: { ...other, 'If-None-Match': '"' + hash + '"' },
    }, binding)).status).toBe(304);
  });

  it('preserves non-owner student draft reservation through existing enrollment-scoped RPC', async () => {
    const id = crypto.randomUUID();
    const db = fakeDb({ roles: ['student'] }, {
      'POST /rest/v1/rpc/reserve_storage_object': () => Response.json([{
        request_id: id, object_key: 'test-only-student-object', status: 'reserved',
        expires_at: new Date(Date.now() + 60_000).toISOString(), already_stored: false, sha256: null, size_bytes: null,
      }]),
    });
    const { request, signer } = await makeTestApp({ fetch: db.fetch });
    const other = bearer(await signer.sign(validClaims({ sub: OTHER_USER_ID })));
    const binding = { ...serverEnv(), PRIVATE_CLASSROOM_OWNER_ID: TEST_USER_ID };
    const response = await request('/v1/storage/uploads', jsonReq('POST', {
      purpose: 'student_draft', sizeBytes: 1, sha256: 'a'.repeat(64),
      scope: { workspaceId: WS_ID, enrollmentId: crypto.randomUUID(), problemId: crypto.randomUUID() },
    }, { ...other, 'Idempotency-Key': id }), binding);
    expect(response.status).toBe(201);
    expect(db.callsTo('POST', '/rest/v1/rpc/reserve_storage_object')[0]?.body).toMatchObject({
      p_actor_id: OTHER_USER_ID, p_purpose: 'student_draft',
    });
  });

  it('preserves a concurrent writer and never adopts a PUT with a lost reply', async () => {
    const id = crypto.randomUUID();
    const key = 'workspaces/' + WS_ID + '/student/files/' + id;
    const db = fakeDb({ roles: ['teacher'] }, {
      'POST /rest/v1/rpc/get_storage_object_for_actor': () => Response.json([{
        request_id: id, object_key: key, billing_account_id: PERSONAL_ACCOUNT_ID,
        workspace_id: WS_ID, purpose: 'workspace_file', status: 'reserved', reserved_bytes: 1,
        size_bytes: null, sha256: null, reservation_expires_at: new Date(Date.now() + 60000).toISOString(),
      }]),
    });
    const { request, signer } = await makeTestApp({ fetch: db.fetch });
    const token = await signer.sign(validClaims());
    const upload = (value: number) => request('/v1/storage/uploads/' + uuidToOpaqueId(id), {
      method: 'PUT', body: new Uint8Array([value]),
      headers: { ...bearer(token), 'Content-Type': 'application/octet-stream', 'Content-Length': '1' },
    }, serverEnv());
    const original = await env.CLASSTIME_STORAGE.put(key, new Uint8Array([7]), {
      customMetadata: { requestId: id },
    });
    for (const value of [8, 7]) {
      expect((await upload(value)).status).toBe(409);
      expect((await env.CLASSTIME_STORAGE.head(key))?.version).toBe(original.version);
    }
    expect(db.callsTo('POST', '/rest/v1/rpc/complete_storage_object')).toHaveLength(0);
  });

  it('reserves, uploads to R2, verifies SHA-256, downloads with ETag/304, and deletes', async () => {
    const payload = new TextEncoder().encode('print("hello classtime")\n');
    const hash = await sha256Hex(payload);
    const reqId = crypto.randomUUID();
    const objectKey = `workspaces/${WS_ID}/student/files/${reqId}`;

    let storedRecord: Record<string, unknown> = {
      request_id: reqId,
      object_key: objectKey,
      billing_account_id: PERSONAL_ACCOUNT_ID,
      workspace_id: WS_ID,
      purpose: 'workspace_file',
      status: 'reserved',
      reserved_bytes: payload.byteLength,
      size_bytes: null,
      sha256: null,
      reservation_expires_at: new Date(Date.now() + 30 * 60_000).toISOString(),
    };

    const db = fakeDb(
      { roles: ['teacher'] },
      {
        'POST /rest/v1/rpc/reserve_storage_object': () =>
          Response.json([{
            request_id: reqId,
            object_key: objectKey,
            status: 'reserved',
            expires_at: storedRecord['reservation_expires_at'],
            already_stored: false,
            sha256: null,
            size_bytes: null,
          }]),
        'POST /rest/v1/rpc/get_storage_object_for_actor': () => Response.json([storedRecord]),
        'POST /rest/v1/rpc/complete_storage_object': () => {
          storedRecord = { ...storedRecord, status: 'ready', size_bytes: payload.byteLength, sha256: hash };
          return Response.json([{
            request_id: reqId,
            object_key: objectKey,
            status: 'ready',
            sha256: hash,
            size_bytes: payload.byteLength,
          }]);
        },
        'POST /rest/v1/rpc/request_delete_storage_object': () => {
          storedRecord = { ...storedRecord, status: 'delete_pending' };
          return Response.json([{
            request_id: reqId,
            status: 'delete_pending',
            sha256: hash,
            size_bytes: payload.byteLength,
          }]);
        },
      },
    );

    const { request, signer } = await makeTestApp({ fetch: db.fetch });
    const token = await signer.sign(validClaims());

    // 1. Reserve
    const reserveRes = await request(
      '/v1/storage/uploads',
      jsonReq('POST', { purpose: 'workspace_file', sizeBytes: payload.byteLength, sha256: hash, scope: { workspaceId: WS_ID } }, {
        ...bearer(token),
        'Idempotency-Key': reqId,
      }),
      serverEnv(),
    );
    expect(reserveRes.status).toBe(201);
    const reservation = dataEnvelope(UploadReservation).parse(await reserveRes.json()).data;
    expect(reservation.uploadId).toBe(uuidToOpaqueId(reqId));
    expect(reservation.alreadyStored).toBeUndefined();

    // Verify actorId was passed to RPC, never trusted from client
    const reserveCall = db.callsTo('POST', '/rest/v1/rpc/reserve_storage_object')[0]!;
    expect((reserveCall.body as Record<string, unknown>)['p_actor_id']).toBe(TEST_USER_ID);

    // 2. Upload binary body
    const putRes = await request(
      `/v1/storage/uploads/${reservation.uploadId}`,
      {
        method: 'PUT',
        body: payload,
        headers: {
          ...bearer(token),
          'Content-Type': 'application/octet-stream',
          'Content-Length': String(payload.byteLength),
        },
      },
      serverEnv(),
    );
    expect(putRes.status).toBe(200);
    const completed = dataEnvelope(StoredObject).parse(await putRes.json()).data;
    expect(completed).toMatchObject({ objectId: reservation.uploadId, sha256: hash, sizeBytes: payload.byteLength, status: 'ready' });

    // 3. Download object
    const getRes = await request(`/v1/storage/objects/${reservation.uploadId}`, { headers: bearer(token) }, serverEnv());
    expect(getRes.status).toBe(200);
    expect(getRes.headers.get('ETag')).toBe(`"${hash}"`);
    expect(getRes.headers.get('Cache-Control')).toBe('private, no-store');
    expect(new Uint8Array(await getRes.arrayBuffer())).toEqual(payload);

    // 4. Conditional GET -> 304 Not Modified
    const cachedRes = await request(
      `/v1/storage/objects/${reservation.uploadId}`,
      { headers: { ...bearer(token), 'If-None-Match': `"${hash}"` } },
      serverEnv(),
    );
    expect(cachedRes.status).toBe(304);

    // 5. Delete request -> delete_pending
    const delRes = await request(`/v1/storage/objects/${reservation.uploadId}`, { method: 'DELETE', headers: bearer(token) }, serverEnv());
    expect(delRes.status).toBe(200);
    expect(dataEnvelope(StoredObject).parse(await delRes.json()).data.status).toBe('delete_pending');
  });

  it('returns alreadyStored: true on duplicate SHA-256 in the same scope', async () => {
    const existingReqId = crypto.randomUUID();
    const db = fakeDb(
      { roles: ['teacher'] },
      {
        'POST /rest/v1/rpc/reserve_storage_object': () =>
          Response.json([{
            request_id: existingReqId,
            object_key: `workspaces/${WS_ID}/student/files/${existingReqId}`,
            status: 'ready',
            expires_at: new Date(Date.now() + 30 * 60_000).toISOString(),
            already_stored: true,
            sha256: 'a'.repeat(64),
            size_bytes: 100,
          }]),
      },
    );
    const { request, signer } = await makeTestApp({ fetch: db.fetch });
    const token = await signer.sign(validClaims());

    const res = await request(
      '/v1/storage/uploads',
      jsonReq('POST', { purpose: 'workspace_file', sizeBytes: 100, sha256: 'a'.repeat(64), scope: { workspaceId: WS_ID } }, {
        ...bearer(token),
        'Idempotency-Key': crypto.randomUUID(),
      }),
      serverEnv(),
    );
    expect(res.status).toBe(201);
    const data = dataEnvelope(UploadReservation).parse(await res.json()).data;
    expect(data.alreadyStored).toBe(true);
    expect(data.uploadId).toBe(uuidToOpaqueId(existingReqId));
  });

  it('maps quota exceeded (422), read-only account (403), expired reservation (410), and size mismatch (400)', async () => {
    const expiredReqId = crypto.randomUUID();
    const db = fakeDb(
      { roles: ['teacher'] },
      {
        'POST /rest/v1/rpc/reserve_storage_object': (call) => {
          const body = call.body as Record<string, unknown>;
          if (body['p_size_bytes'] === 20_000_000) return pgError(400, 'P0001', 'Storage quota exceeded');
          return pgError(400, 'P0001', 'Billing account is read-only');
        },
        'POST /rest/v1/rpc/get_storage_object_for_actor': () =>
          Response.json([{
            request_id: expiredReqId,
            object_key: `workspaces/${WS_ID}/student/files/${expiredReqId}`,
            billing_account_id: PERSONAL_ACCOUNT_ID,
            workspace_id: WS_ID,
            purpose: 'workspace_file',
            status: 'reserved',
            reserved_bytes: 4,
            size_bytes: null,
            sha256: null,
            reservation_expires_at: new Date(Date.now() - 60_000).toISOString(),
          }]),
      },
    );
    const { request, signer } = await makeTestApp({ fetch: db.fetch });
    const token = await signer.sign(validClaims());

    // 422 quota_exceeded
    const quotaRes = await request(
      '/v1/storage/uploads',
      jsonReq('POST', { purpose: 'workspace_file', sizeBytes: 20_000_000, sha256: 'b'.repeat(64), scope: { workspaceId: WS_ID } }, {
        ...bearer(token),
        'Idempotency-Key': crypto.randomUUID(),
      }),
      serverEnv(),
    );
    expect(quotaRes.status).toBe(422);
    expect(ErrorResponse.parse(await quotaRes.json()).error.code).toBe('quota_exceeded');

    // 403 read_only_account
    const roRes = await request(
      '/v1/storage/uploads',
      jsonReq('POST', { purpose: 'workspace_file', sizeBytes: 10, sha256: 'b'.repeat(64), scope: { workspaceId: WS_ID } }, {
        ...bearer(token),
        'Idempotency-Key': crypto.randomUUID(),
      }),
      serverEnv(),
    );
    expect(roRes.status).toBe(403);
    expect(ErrorResponse.parse(await roRes.json()).error.code).toBe('read_only_account');

    // 413 payload_too_large (> 25 MB)
    const bigRes = await request(
      `/v1/storage/uploads/${uuidToOpaqueId(expiredReqId)}`,
      {
        method: 'PUT',
        body: new Uint8Array(10),
        headers: { ...bearer(token), 'Content-Type': 'application/octet-stream', 'Content-Length': '25000001' },
      },
      serverEnv(),
    );
    expect(bigRes.status).toBe(413);

    // 400 size_mismatch
    const mismatchRes = await request(
      `/v1/storage/uploads/${uuidToOpaqueId(expiredReqId)}`,
      {
        method: 'PUT',
        body: new Uint8Array([1, 2]),
        headers: { ...bearer(token), 'Content-Type': 'application/octet-stream', 'Content-Length': '2' },
      },
      serverEnv(),
    );
    expect(mismatchRes.status).toBe(400);

    // 410 gone (expired reservation)
    const expRes = await request(
      `/v1/storage/uploads/${uuidToOpaqueId(expiredReqId)}`,
      {
        method: 'PUT',
        body: new Uint8Array([1, 2, 3, 4]),
        headers: { ...bearer(token), 'Content-Type': 'application/octet-stream', 'Content-Length': '4' },
      },
      serverEnv(),
    );
    expect(expRes.status).toBe(410);
    expect(ErrorResponse.parse(await expRes.json()).error.code).toBe('gone');
  });

  it('serves GET /v1/storage/usage and blocks students with 403 role_required', async () => {
    const db = fakeDb(
      { roles: ['teacher'] },
      {
        'POST /rest/v1/rpc/get_storage_usage': () =>
          Response.json([{
            billing_account_id: PERSONAL_ACCOUNT_ID,
            plan_code: 'pro',
            access_state: 'active',
            can_write: true,
            limit_bytes: 10_000_000_000,
            used_bytes: 1024,
            reserved_bytes: 256,
            pending_delete_bytes: 0,
            available_bytes: 9_999_998_720,
            over_bytes: 0,
          }]),
      },
    );
    const { request, signer } = await makeTestApp({ fetch: db.fetch });
    const token = await signer.sign(validClaims());

    const okRes = await request('/v1/storage/usage', { headers: bearer(token) }, serverEnv());
    expect(okRes.status).toBe(200);
    const usage = dataEnvelope(StorageUsage).parse(await okRes.json()).data;
    expect(usage).toMatchObject({ planCode: 'pro', usedBytes: 1024, reservedBytes: 256, canWrite: true });

    // Student blocked
    const studentDb = fakeDb(
      { roles: ['student'] },
      { 'POST /rest/v1/rpc/get_storage_usage': () => pgError(400, 'P0001', 'Teacher role required') },
    );
    const studentApp = await makeTestApp({ fetch: studentDb.fetch }, signer);
    const studentRes = await studentApp.request('/v1/storage/usage', { headers: bearer(token) }, serverEnv());
    expect(studentRes.status).toBe(403);
    expect(ErrorResponse.parse(await studentRes.json()).error.code).toBe('role_required');
  });

  it('returns 404 when another teacher attempts to download an unowned object', async () => {
    const db = fakeDb(
      { roles: ['teacher'] },
      { 'POST /rest/v1/rpc/get_storage_object_for_actor': () => Response.json([]) },
    );
    const { request, signer } = await makeTestApp({ fetch: db.fetch });
    const token = await signer.sign(validClaims());
    const res = await request(`/v1/storage/objects/${uuidToOpaqueId(crypto.randomUUID())}`, { headers: bearer(token) }, serverEnv());
    expect(res.status).toBe(404);
  });

  it('reserves student_draft, student_version, submission, and grading objects with scope validation', async () => {
    const payload = new TextEncoder().encode('{"format":"classtime.manifest","version":1}');
    const hash = await sha256Hex(payload);
    const enId = crypto.randomUUID();
    const prId = crypto.randomUUID();
    const subId = crypto.randomUUID();
    const runId = crypto.randomUUID();

    const reservedKeys: string[] = [];
    const db = fakeDb(
      { roles: ['student', 'teacher'] },
      {
        'POST /rest/v1/rpc/reserve_storage_object': (call) => {
          const body = call.body as Record<string, unknown>;
          reservedKeys.push(String(body['p_object_key']));
          return Response.json([{
            request_id: body['p_request_id'],
            object_key: body['p_object_key'],
            status: 'reserved',
            expires_at: new Date(Date.now() + 30 * 60_000).toISOString(),
            already_stored: false,
            sha256: null,
            size_bytes: null,
          }]);
        },
      },
    );

    const { request, signer } = await makeTestApp({ fetch: db.fetch });
    const token = await signer.sign(validClaims());

    const draftReq = crypto.randomUUID();
    const r1 = await request(
      '/v1/storage/uploads',
      jsonReq('POST', { purpose: 'student_draft', sizeBytes: payload.byteLength, sha256: hash, scope: { workspaceId: WS_ID, enrollmentId: enId, problemId: prId } }, { ...bearer(token), 'Idempotency-Key': draftReq }),
      serverEnv(),
    );
    expect(r1.status).toBe(201);

    const verReq = crypto.randomUUID();
    const r2 = await request(
      '/v1/storage/uploads',
      jsonReq('POST', { purpose: 'student_version', sizeBytes: payload.byteLength, sha256: hash, scope: { workspaceId: WS_ID, enrollmentId: enId, problemId: prId } }, { ...bearer(token), 'Idempotency-Key': verReq }),
      serverEnv(),
    );
    expect(r2.status).toBe(201);

    const subReq = crypto.randomUUID();
    const r3 = await request(
      '/v1/storage/uploads',
      jsonReq('POST', { purpose: 'submission', sizeBytes: payload.byteLength, sha256: hash, scope: { workspaceId: WS_ID, enrollmentId: enId, problemId: prId, submissionId: subId } }, { ...bearer(token), 'Idempotency-Key': subReq }),
      serverEnv(),
    );
    expect(r3.status).toBe(201);

    const gradeReq = crypto.randomUUID();
    const r4 = await request(
      '/v1/storage/uploads',
      jsonReq('POST', { purpose: 'grading', sizeBytes: payload.byteLength, sha256: hash, scope: { workspaceId: WS_ID, submissionId: subId, gradingRunId: runId } }, { ...bearer(token), 'Idempotency-Key': gradeReq }),
      serverEnv(),
    );
    expect(r4.status).toBe(201);

    expect(reservedKeys).toEqual([
      `student-progress/${WS_ID}/${enId}/${prId}/${draftReq}`,
      `student-progress/${WS_ID}/${enId}/${prId}/versions/${verReq}`,
      `submissions/${WS_ID}/${enId}/${prId}/${subId}/${subReq}`,
      `grading/${subId}/${runId}/private/${gradeReq}`,
    ]);

    // Missing gradingRunId on grading purpose returns 400
    const bad = await request(
      '/v1/storage/uploads',
      jsonReq('POST', { purpose: 'grading', sizeBytes: payload.byteLength, sha256: hash, scope: { workspaceId: WS_ID, submissionId: subId } }, { ...bearer(token), 'Idempotency-Key': crypto.randomUUID() }),
      serverEnv(),
    );
    expect(bad.status).toBe(400);
  });
});
