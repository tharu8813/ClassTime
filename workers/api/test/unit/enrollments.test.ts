import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import {
  Enrollment,
  ErrorResponse,
  StudentLesson,
  dataEnvelope,
  pageEnvelope,
} from '../../../../packages/api-contract/src/index.ts';
import { uuidToOpaqueId } from '../../src/storage/opaque-id.ts';
import { bearer, makeTestApp } from '../helpers/app.ts';
import { fakeDb, pgError } from '../helpers/fake-db.ts';
import { validClaims } from '../helpers/tokens.ts';

const WS_ID = '22222222-3333-4444-8555-666666666666';
const SNAP_ID = '33333333-4444-4555-8666-777777777777';
const EN_ID = '55555555-6666-4777-8888-999999999999';
const PROB_ID = '66666666-7777-4888-9999-aaaaaaaaaaaa';
const MANIFEST_REQ_ID = '77777777-8888-4999-aaaa-bbbbbbbbbbbb';
const PRIV_REQ_ID = '88888888-9999-4aaa-bbbb-cccccccccccc';

const pubEnv = (secret: string | undefined = 'test-join-hmac-secret-value') =>
  ({
    ...env,
    SUPABASE_SECRET_KEY: 'sb_secret_test',
    ...(secret !== undefined ? { JOIN_CODE_HMAC_SECRET: secret } : {}),
  }) as Env;

function jsonReq(method: string, body: unknown, headers: Record<string, string>): RequestInit {
  const text = JSON.stringify(body);
  return {
    method,
    body: text,
    headers: {
      ...headers,
      'Content-Type': 'application/json',
      'Content-Length': String(Buffer.byteLength(text)),
    },
  };
}

const enrollmentRow = (overrides: Record<string, unknown> = {}) => ({
  id: EN_ID,
  workspace_id: WS_ID,
  lesson_title: '알고리즘 수업',
  status: 'active',
  is_live: true,
  approval_required: false,
  snapshot_id: SNAP_ID,
  version_number: 1,
  requested_at: '2026-12-09T01:00:00Z',
  approved_at: '2026-12-09T01:00:00Z',
  status_changed_at: '2026-12-09T01:00:00Z',
  ...overrides,
});

describe('enrollments API (/v1/enrollments*)', () => {
  it('enforces RATE_LIMIT_JOIN (429) and DB brute-force lock (429 join_code_locked)', async () => {
    const db = fakeDb(
      { roles: ['student'] },
      {
        'POST /rest/v1/rpc/join_publication': () => pgError(400, 'P0001', 'Join code rate limit exceeded'),
      },
    );

    const limitedApp = await makeTestApp({
      fetch: db.fetch,
      rateLimit: async (_env, scope) => scope !== 'join',
    });
    const token = await limitedApp.signer.sign(validClaims());

    const rlRes = await limitedApp.request(
      '/v1/enrollments:join',
      jsonReq('POST', { code: '123456' }, { ...bearer(token), 'Idempotency-Key': crypto.randomUUID() }),
      pubEnv(),
    );
    expect(rlRes.status).toBe(429);
    expect(rlRes.headers.get('Retry-After')).toBe('60');

    const lockApp = await makeTestApp({ fetch: db.fetch });
    const lockToken = await lockApp.signer.sign(validClaims());
    const lockRes = await lockApp.request(
      '/v1/enrollments:join',
      jsonReq('POST', { code: '123456' }, { ...bearer(lockToken), 'Idempotency-Key': crypto.randomUUID() }),
      pubEnv(),
    );
    expect(lockRes.status).toBe(429);
    const lockErr = ErrorResponse.parse(await lockRes.json());
    expect(lockErr.error.details?.[0]?.issue).toBe('join_code_locked');
  });

  it('returns uniform 404 for unknown/expired/revoked codes, 201 for new join, 200 for duplicate, 403 blocked, 422 limit', async () => {
    let mode: 'not_found' | 'joined' | 'existing' | 'blocked' | 'limit' = 'not_found';
    const db = fakeDb(
      { roles: ['student'] },
      {
        'POST /rest/v1/rpc/join_publication': () => {
          if (mode === 'not_found') return Response.json({ outcome: 'not_found', locked: false });
          if (mode === 'blocked') return Response.json({ outcome: 'blocked' });
          if (mode === 'limit') return pgError(400, 'P0001', 'Student limit exceeded');
          if (mode === 'existing') {
            return Response.json({ outcome: 'existing', created: false, enrollment: enrollmentRow() });
          }
          return Response.json({ outcome: 'joined', created: true, enrollment: enrollmentRow() });
        },
      },
    );

    const { request, signer } = await makeTestApp({ fetch: db.fetch });
    const token = await signer.sign(validClaims());

    const nfRes = await request(
      '/v1/enrollments:join',
      jsonReq('POST', { code: '000000' }, { ...bearer(token), 'Idempotency-Key': crypto.randomUUID() }),
      pubEnv(),
    );
    expect(nfRes.status).toBe(404);
    expect(ErrorResponse.parse(await nfRes.json()).error.details?.[0]?.issue).toBe('join_code_not_found');

    mode = 'joined';
    const joinRes = await request(
      '/v1/enrollments:join',
      jsonReq('POST', { code: '654321' }, { ...bearer(token), 'Idempotency-Key': crypto.randomUUID() }),
      pubEnv(),
    );
    expect(joinRes.status).toBe(201);
    expect(dataEnvelope(Enrollment).parse(await joinRes.json()).data.status).toBe('active');

    mode = 'existing';
    const dupRes = await request(
      '/v1/enrollments:join',
      jsonReq('POST', { code: '654321' }, { ...bearer(token), 'Idempotency-Key': crypto.randomUUID() }),
      pubEnv(),
    );
    expect(dupRes.status).toBe(200);

    mode = 'blocked';
    const blkRes = await request(
      '/v1/enrollments:join',
      jsonReq('POST', { code: '654321' }, { ...bearer(token), 'Idempotency-Key': crypto.randomUUID() }),
      pubEnv(),
    );
    expect(blkRes.status).toBe(403);

    mode = 'limit';
    const limRes = await request(
      '/v1/enrollments:join',
      jsonReq('POST', { code: '654321' }, { ...bearer(token), 'Idempotency-Key': crypto.randomUUID() }),
      pubEnv(),
    );
    expect(limRes.status).toBe(422);
  });

  it('lists student enrollments, withdraws, and fetches lesson with ETag / 304', async () => {
    const manifestSha = 'a'.repeat(64);
    const db = fakeDb(
      { roles: ['student'] },
      {
        'POST /rest/v1/rpc/list_my_enrollments': () => Response.json([enrollmentRow()]),
        'POST /rest/v1/rpc/list_enrollment_languages': () => Response.json([{ enrollment_id: EN_ID, language: 'csharp', problem_count: 2 }]),
        'POST /rest/v1/rpc/withdraw_enrollment': () =>
          Response.json([enrollmentRow({ status: 'withdrawn' })]),
        'POST /rest/v1/rpc/get_student_lesson': () =>
          Response.json([
            {
              enrollment_id: EN_ID,
              workspace_id: WS_ID,
              snapshot_id: SNAP_ID,
              version_number: 1,
              manifest_request_id: MANIFEST_REQ_ID,
              manifest_sha256: manifestSha,
              problems: [
                {
                  problemId: PROB_ID,
                  visible: true,
                  dueAt: null,
                  attemptLimit: 10,
                  exhaustionAction: 'practice',
                },
              ],
            },
          ]),
      },
    );

    const { request, signer } = await makeTestApp({ fetch: db.fetch });
    const token = await signer.sign(validClaims());

    const listRes = await request('/v1/enrollments', { headers: bearer(token) }, pubEnv());
    expect(listRes.status).toBe(200);
    expect(pageEnvelope(Enrollment).parse(await listRes.json()).data.map((item) => item.languages)).toEqual([[{ language: 'csharp', problems: 2 }]]);

    const lessonRes = await request(`/v1/enrollments/${EN_ID}/lesson`, { headers: bearer(token) }, pubEnv());
    expect(lessonRes.status).toBe(200);
    expect(lessonRes.headers.get('ETag')).toBe(`"${manifestSha}"`);
    const lesson = dataEnvelope(StudentLesson).parse(await lessonRes.json());
    expect(lesson.data.manifestObjectId).toBe(uuidToOpaqueId(MANIFEST_REQ_ID));

    const notModRes = await request(
      `/v1/enrollments/${EN_ID}/lesson`,
      { headers: { ...bearer(token), 'If-None-Match': `"${manifestSha}"` } },
      pubEnv(),
    );
    expect(notModRes.status).toBe(304);

    const wdRes = await request(
      `/v1/enrollments/${EN_ID}:withdraw`,
      { method: 'POST', headers: { ...bearer(token), 'Idempotency-Key': crypto.randomUUID() } },
      pubEnv(),
    );
    expect(wdRes.status).toBe(200);
    expect(dataEnvelope(Enrollment).parse(await wdRes.json()).data.status).toBe('withdrawn');
  });

  it('allows active student to download publication_student without HTTP storage and rechecks access on conditional GET', async () => {
    const manifestBytes = new TextEncoder().encode('{"format":"classtime.manifest"}');
    const digestBuf = await crypto.subtle.digest('SHA-256', manifestBytes);
    const manifestSha = [...new Uint8Array(digestBuf)].map((b) => b.toString(16).padStart(2, '0')).join('');
    const manifestKey = `published/${WS_ID}/${SNAP_ID}/student/${MANIFEST_REQ_ID}`;

    await env.CLASSTIME_STORAGE.put(manifestKey, manifestBytes);
    let active = true;

    const db = fakeDb(
      { roles: ['student'] },
      {
        'POST /rest/v1/rpc/get_storage_object_for_actor': (call) => {
          const reqId = (call.body as Record<string, unknown>)['p_request_id'];
          if (active && reqId === MANIFEST_REQ_ID) {
            return Response.json([
              {
                request_id: MANIFEST_REQ_ID,
                object_key: manifestKey,
                billing_account_id: '11111111-2222-4333-8444-555555555555',
                workspace_id: WS_ID,
                purpose: 'publication_student',
                status: 'ready',
                reserved_bytes: manifestBytes.byteLength,
                size_bytes: manifestBytes.byteLength,
                sha256: manifestSha,
                reservation_expires_at: '2026-12-09T01:30:00Z',
              },
            ]);
          }
          // Denied for private_material / test / publication_private
          return Response.json([]);
        },
      },
    );

    const { request, signer } = await makeTestApp({ fetch: db.fetch });
    const token = await signer.sign(validClaims());

    const okRes = await request(
      `/v1/storage/objects/${uuidToOpaqueId(MANIFEST_REQ_ID)}`,
      { headers: bearer(token) },
      pubEnv(),
    );
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get('Cache-Control')).toBe('private, no-store');
    expect(okRes.headers.get('ETag')).toBe(`"${manifestSha}"`);

    const notModRes = await request(
      `/v1/storage/objects/${uuidToOpaqueId(MANIFEST_REQ_ID)}`,
      { headers: { ...bearer(token), 'If-None-Match': `"${manifestSha}"` } },
      pubEnv(),
    );
    expect(notModRes.status).toBe(304);
    expect(notModRes.headers.get('Cache-Control')).toBe('private, no-store');

    active = false;
    for (const conditional of [false, true]) {
      const revokedRes = await request(
        `/v1/storage/objects/${uuidToOpaqueId(MANIFEST_REQ_ID)}`,
        { headers: { ...bearer(token), ...(conditional ? { 'If-None-Match': `"${manifestSha}"` } : {}) } },
        pubEnv(),
      );
      expect(revokedRes.status).toBe(404);
    }

    const deniedRes = await request(
      `/v1/storage/objects/${uuidToOpaqueId(PRIV_REQ_ID)}`,
      { headers: bearer(token) },
      pubEnv(),
    );
    expect(deniedRes.status).toBe(404);
  });
});
