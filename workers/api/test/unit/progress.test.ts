import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import {
  EnrollmentProgressList,
  ErrorResponse,
  ProblemAttempt,
  StudentCodeVersionPage,
  StudentProgress,
  StudentProgressDetail,
  dataEnvelope,
} from '../../../../packages/api-contract/src/index.ts';
import { uuidToOpaqueId } from '../../src/storage/opaque-id.ts';
import { bearer, makeTestApp } from '../helpers/app.ts';
import { fakeDb, pgError } from '../helpers/fake-db.ts';
import { TEST_USER_ID, validClaims } from '../helpers/tokens.ts';

const serverEnv = () => ({ ...env, SUPABASE_SECRET_KEY: 'sb_secret_test' } as Env);
const EN_ID = '11111111-1111-4111-8111-111111111111';
const WS_ID = '22222222-2222-4222-8222-222222222222';
const PR_ID = '33333333-3333-4333-8333-333333333333';
const SNAP_ID = '44444444-4444-4444-8444-444444444444';
const OBJ_REQ_ID = '55555555-5555-4555-8555-555555555555';
const HASH = 'a'.repeat(64);
const NOW = '2026-12-09T06:00:00.000Z';

function jsonReq(method: string, body: unknown, headers: Record<string, string>): RequestInit {
  const text = JSON.stringify(body);
  return {
    method,
    body: text,
    headers: { ...headers, 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(text)) },
  };
}

describe('progress & attempts API (/v1/enrollments/:id/progress*, /attempts)', () => {
  it('lists and gets student progress and updates with If-Match / ETag', async () => {
    const db = fakeDb(
      { roles: ['student'] },
      {
        'POST /rest/v1/rpc/list_enrollment_progress': () =>
          Response.json([{
            problem_id: PR_ID,
            snapshot_id: SNAP_ID,
            state: 'in_progress',
            draft_revision: 1,
            draft_object_request_id: OBJ_REQ_ID,
            draft_sha256: HASH,
            draft_size_bytes: 256,
            active_seconds: 120,
            attempt_limit: 5,
            exhaustion_action: 'practice',
            attempts: 1,
            counted_attempts: 1,
            updated_at: NOW,
          }]),
        'POST /rest/v1/rpc/get_student_progress': () =>
          Response.json([{
            enrollment_id: EN_ID,
            workspace_id: WS_ID,
            problem_id: PR_ID,
            snapshot_id: SNAP_ID,
            state: 'in_progress',
            draft_revision: 1,
            draft_object_request_id: OBJ_REQ_ID,
            draft_sha256: HASH,
            draft_size_bytes: 256,
            active_seconds: 120,
            attempt_limit: 5,
            exhaustion_action: 'practice',
            attempts: 1,
            counted_attempts: 1,
            updated_at: NOW,
          }]),
        'POST /rest/v1/rpc/upsert_student_progress': (call) => {
          const body = call.body as Record<string, unknown>;
          expect(body['p_actor_id']).toBe(TEST_USER_ID);
          if (body['p_expected_revision'] === 1) {
            return Response.json([{
              conflict: false,
              enrollment_id: EN_ID,
              problem_id: PR_ID,
              snapshot_id: SNAP_ID,
              state: 'in_progress',
              draft_revision: 2,
              draft_object_request_id: OBJ_REQ_ID,
              draft_sha256: HASH,
              draft_size_bytes: 256,
              active_seconds: 180,
              updated_at: NOW,
            }]);
          }
          return Response.json([{
            conflict: true,
            enrollment_id: EN_ID,
            problem_id: PR_ID,
            snapshot_id: SNAP_ID,
            state: 'in_progress',
            draft_revision: 2,
            draft_object_request_id: OBJ_REQ_ID,
            draft_sha256: HASH,
            draft_size_bytes: 256,
            active_seconds: 180,
            updated_at: NOW,
          }]);
        },
      },
    );

    const { request, signer } = await makeTestApp({ fetch: db.fetch });
    const token = await signer.sign(validClaims());

    const listRes = await request(`/v1/enrollments/${EN_ID}/progress`, { headers: bearer(token) }, serverEnv());
    expect(listRes.status).toBe(200);
    const listDto = dataEnvelope(EnrollmentProgressList).parse(await listRes.json()).data;
    expect(listDto.items[0]?.draftObjectId).toBe(uuidToOpaqueId(OBJ_REQ_ID));

    const getRes = await request(`/v1/enrollments/${EN_ID}/progress/${PR_ID}`, { headers: bearer(token) }, serverEnv());
    expect(getRes.status).toBe(200);
    expect(dataEnvelope(StudentProgressDetail).parse(await getRes.json()).data.draftRevision).toBe(1);

    const putRes = await request(
      `/v1/enrollments/${EN_ID}/progress/${PR_ID}`,
      jsonReq('PUT', { snapshotId: SNAP_ID, state: 'in_progress', activeSeconds: 180, draftObjectId: uuidToOpaqueId(OBJ_REQ_ID) }, {
        ...bearer(token),
        'If-Match': '"1"',
      }),
      serverEnv(),
    );
    expect(putRes.status).toBe(200);
    expect(putRes.headers.get('ETag')).toBe('"2"');
    expect(dataEnvelope(StudentProgress).parse(await putRes.json()).data.draftRevision).toBe(2);

    // 409 revision_conflict includes server latest revision & objectId
    const conflictRes = await request(
      `/v1/enrollments/${EN_ID}/progress/${PR_ID}`,
      jsonReq('PUT', { snapshotId: SNAP_ID, state: 'in_progress', activeSeconds: 190 }, {
        ...bearer(token),
        'If-Match': '"99"',
      }),
      serverEnv(),
    );
    expect(conflictRes.status).toBe(409);
    const conflictJson = await conflictRes.json() as { error: { code: string }; data: { draftRevision: number; draftObjectId: string } };
    expect(conflictJson.error.code).toBe('revision_conflict');
    expect(conflictJson.data.draftRevision).toBe(2);
    expect(conflictJson.data.draftObjectId).toBe(uuidToOpaqueId(OBJ_REQ_ID));
  });

  it('lists student code versions or returns 403 plan_required on free plan', async () => {
    const db = fakeDb(
      { roles: ['student'] },
      {
        'POST /rest/v1/rpc/list_student_code_versions': () =>
          Response.json([{
            id: crypto.randomUUID(),
            snapshot_id: SNAP_ID,
            draft_revision: 2,
            object_request_id: OBJ_REQ_ID,
            sha256: HASH,
            size_bytes: 256,
            created_at: NOW,
            retain_until: '2027-03-09T06:00:00.000Z',
          }]),
      },
    );
    const { request, signer } = await makeTestApp({ fetch: db.fetch });
    const token = await signer.sign(validClaims());

    const okRes = await request(`/v1/enrollments/${EN_ID}/progress/${PR_ID}/versions`, { headers: bearer(token) }, serverEnv());
    expect(okRes.status).toBe(200);
    expect(StudentCodeVersionPage.parse(await okRes.json()).data).toHaveLength(1);

    const freeDb = fakeDb(
      { roles: ['student'] },
      { 'POST /rest/v1/rpc/list_student_code_versions': () => pgError(400, 'P0001', 'History not available for plan') },
    );
    const freeApp = await makeTestApp({ fetch: freeDb.fetch }, signer);
    const freeRes = await freeApp.request(`/v1/enrollments/${EN_ID}/progress/${PR_ID}/versions`, { headers: bearer(token) }, serverEnv());
    expect(freeRes.status).toBe(403);
    expect(ErrorResponse.parse(await freeRes.json()).error.code).toBe('plan_required');
  });

  it('records problem attempts idempotently and maps attempt_limit to 422', async () => {
    const reqKey = crypto.randomUUID();
    const attId = crypto.randomUUID();
    let count = 0;

    const db = fakeDb(
      { roles: ['student'] },
      {
        'POST /rest/v1/rpc/record_problem_attempt': () => {
          count += 1;
          if (count > 2) {
            return pgError(400, 'P0001', 'Attempt limit exceeded');
          }
          return Response.json([{
            replayed: count === 2,
            id: attId,
            problem_id: PR_ID,
            snapshot_id: SNAP_ID,
            outcome: 'passed',
            counted: true,
            practice: false,
            reported_score: 10,
            duration_ms: 120,
            recorded_at: NOW,
            counted_attempts: 1,
            attempt_limit: 5,
            remaining_attempts: 4,
            exhaustion_action: 'practice',
          }]);
        },
      },
    );

    const { request, signer } = await makeTestApp({ fetch: db.fetch });
    const token = await signer.sign(validClaims());

    const r1 = await request(
      `/v1/enrollments/${EN_ID}/attempts`,
      jsonReq('POST', { problemId: PR_ID, snapshotId: SNAP_ID, outcome: 'passed', reportedScore: 10, durationMs: 120 }, {
        ...bearer(token),
        'Idempotency-Key': reqKey,
      }),
      serverEnv(),
    );
    expect(r1.status).toBe(201);
    expect(dataEnvelope(ProblemAttempt).parse(await r1.json()).data.remainingAttempts).toBe(4);

    // Replay with new cache instance / DB replay returns 200
    const r2 = await request(
      `/v1/enrollments/${EN_ID}/attempts`,
      jsonReq('POST', { problemId: PR_ID, snapshotId: SNAP_ID, outcome: 'passed', reportedScore: 10, durationMs: 120 }, {
        ...bearer(token),
        'Idempotency-Key': crypto.randomUUID(),
      }),
      serverEnv(),
    );
    expect(r2.status).toBe(200);

    const r3 = await request(
      `/v1/enrollments/${EN_ID}/attempts`,
      jsonReq('POST', { problemId: PR_ID, snapshotId: SNAP_ID, outcome: 'failed' }, {
        ...bearer(token),
        'Idempotency-Key': crypto.randomUUID(),
      }),
      serverEnv(),
    );
    expect(r3.status).toBe(422);
    expect(ErrorResponse.parse(await r3.json()).error.code).toBe('limit_exceeded');
  });
});
