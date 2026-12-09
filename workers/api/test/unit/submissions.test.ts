import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import {
  ErrorResponse,
  StudentSubmissionDetail,
  StudentSubmissionPage,
  Submission,
  SubmissionManifestRef,
  WorkspaceSubmissionDetail,
  WorkspaceSubmissionPage,
  dataEnvelope,
} from '../../../../packages/api-contract/src/index.ts';
import { uuidToOpaqueId } from '../../src/storage/opaque-id.ts';
import { bearer, makeTestApp } from '../helpers/app.ts';
import { fakeDb, pgError } from '../helpers/fake-db.ts';
import { validClaims } from '../helpers/tokens.ts';

const serverEnv = () => ({ ...env, SUPABASE_SECRET_KEY: 'sb_secret_test' } as Env);
const EN_ID = '11111111-1111-4111-8111-111111111111';
const WS_ID = '22222222-2222-4222-8222-222222222222';
const PR_ID = '33333333-3333-4333-8333-333333333333';
const SNAP_ID = '44444444-4444-4444-8444-444444444444';
const SUB_ID = '55555555-5555-4555-8555-555555555555';
const MANIFEST_REQ_ID = '66666666-6666-4666-8666-666666666666';
const STUDENT_ID = '77777777-7777-4777-8777-777777777777';
const HASH = 'b'.repeat(64);
const NOW = '2026-12-09T06:01:00.000Z';

function jsonReq(method: string, body: unknown, headers: Record<string, string>): RequestInit {
  const text = JSON.stringify(body);
  return {
    method,
    body: text,
    headers: { ...headers, 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(text)) },
  };
}

describe('submissions API (student & teacher)', () => {
  it('submits idempotently, lists, and fetches student detail without hidden tests', async () => {
    let calls = 0;
    const db = fakeDb(
      { roles: ['student'] },
      {
        'POST /rest/v1/rpc/submit': () => {
          calls += 1;
          return Response.json([{
            replayed: calls > 1,
            id: SUB_ID,
            problem_id: PR_ID,
            snapshot_id: SNAP_ID,
            submitted_at: NOW,
            submission_order: 1,
            manifest_request_id: MANIFEST_REQ_ID,
            official_grade_id: null,
            official_score: null,
            official_max_points: null,
            official_passed: null,
            official_source: null,
            official_recorded_at: null,
          }]);
        },
        'POST /rest/v1/rpc/list_my_submissions': () =>
          Response.json([{
            id: SUB_ID,
            problem_id: PR_ID,
            snapshot_id: SNAP_ID,
            submitted_at: NOW,
            submission_order: 1,
            manifest_request_id: MANIFEST_REQ_ID,
            official_grade_id: 1,
            official_score: 10,
            official_max_points: 10,
            official_passed: true,
            official_source: 'verified_run',
            official_recorded_at: NOW,
            feedback_count: 1,
            has_open_resubmission_request: false,
          }]),
        'POST /rest/v1/rpc/get_my_submission': () =>
          Response.json({
            id: SUB_ID,
            enrollmentId: EN_ID,
            workspaceId: WS_ID,
            problemId: PR_ID,
            snapshotId: SNAP_ID,
            submittedAt: NOW,
            order: 1,
            manifestRequestId: MANIFEST_REQ_ID,
            sha256: HASH,
            sizeBytes: 512,
            officialGrade: {
              gradeId: 1,
              score: 10,
              maxPoints: 10,
              passed: true,
              source: 'verified_run',
              recordedAt: NOW,
            },
            publicTests: [{ testRef: 'tc-1', outcome: 'passed', earnedPoints: 5, maxPoints: 5, durationMs: 12 }],
            feedback: [],
            resubmissionRequests: [],
          }),
      },
    );

    const { request, signer } = await makeTestApp({ fetch: db.fetch });
    const token = await signer.sign(validClaims());

    const subRes = await request(
      `/v1/enrollments/${EN_ID}/submissions`,
      jsonReq('POST', { problemId: PR_ID, snapshotId: SNAP_ID, manifestObjectId: uuidToOpaqueId(MANIFEST_REQ_ID), sha256: HASH, sizeBytes: 512 }, {
        ...bearer(token),
        'Idempotency-Key': crypto.randomUUID(),
      }),
      serverEnv(),
    );
    expect(subRes.status).toBe(201);
    expect(dataEnvelope(Submission).parse(await subRes.json()).data.id).toBe(SUB_ID);

    const listRes = await request(`/v1/enrollments/${EN_ID}/submissions?problemId=${PR_ID}`, { headers: bearer(token) }, serverEnv());
    expect(listRes.status).toBe(200);
    expect(StudentSubmissionPage.parse(await listRes.json()).data).toHaveLength(1);

    const detailRes = await request(`/v1/enrollments/${EN_ID}/submissions/${SUB_ID}`, { headers: bearer(token) }, serverEnv());
    expect(detailRes.status).toBe(200);
    const detail = dataEnvelope(StudentSubmissionDetail).parse(await detailRes.json()).data;
    expect(detail.publicTests).toHaveLength(1);
  });

  it('maps deadline_passed to 403', async () => {
    const db = fakeDb(
      { roles: ['student'] },
      { 'POST /rest/v1/rpc/submit': () => pgError(400, 'P0001', 'Submission deadline passed') },
    );
    const { request, signer } = await makeTestApp({ fetch: db.fetch });
    const token = await signer.sign(validClaims());
    const res = await request(
      `/v1/enrollments/${EN_ID}/submissions`,
      jsonReq('POST', { problemId: PR_ID, snapshotId: SNAP_ID, manifestObjectId: uuidToOpaqueId(MANIFEST_REQ_ID), sha256: HASH, sizeBytes: 512 }, {
        ...bearer(token),
        'Idempotency-Key': crypto.randomUUID(),
      }),
      serverEnv(),
    );
    expect(res.status).toBe(403);
    expect(ErrorResponse.parse(await res.json()).error.code).toBe('forbidden');
  });

  it('lists workspace submissions, returns detail with hidden tests, and returns manifest ref for teacher', async () => {
    const db = fakeDb(
      { roles: ['teacher'] },
      {
        'POST /rest/v1/rpc/list_workspace_submissions': () =>
          Response.json([{
            enrollment_id: EN_ID,
            student_id: STUDENT_ID,
            student_display_name: '학생 1',
            problem_id: PR_ID,
            submission_id: SUB_ID,
            snapshot_id: SNAP_ID,
            submitted_at: NOW,
            submission_order: 1,
            status: 'graded',
            official_score: 10,
            max_points: 10,
            official_passed: true,
            has_open_resubmission_request: false,
          }]),
        'POST /rest/v1/rpc/get_workspace_submission_detail': () =>
          Response.json({
            id: SUB_ID,
            workspaceId: WS_ID,
            enrollmentId: EN_ID,
            studentId: STUDENT_ID,
            studentDisplayName: '학생 1',
            problemId: PR_ID,
            snapshotId: SNAP_ID,
            gradingVersion: 1,
            maxPoints: 10,
            submittedAt: NOW,
            order: 1,
            manifestRequestId: MANIFEST_REQ_ID,
            sha256: HASH,
            sizeBytes: 512,
            officialGrade: null,
            gradingRuns: [{
              id: crypto.randomUUID(),
              source: 'teacher_local',
              graderUserId: STUDENT_ID,
              outcome: 'completed',
              score: 10,
              passed: true,
              engineVersion: '2.0.0',
              detailsRequestId: null,
              gradedAt: NOW,
              tests: [
                { testRef: 'tc-1', visibility: 'public', outcome: 'passed', earnedPoints: 5, maxPoints: 5, durationMs: 10 },
                { testRef: 'tc-2', visibility: 'hidden', outcome: 'passed', earnedPoints: 5, maxPoints: 5, durationMs: 15 },
              ],
            }],
            grades: [],
            feedback: [],
            resubmissionRequests: [],
          }),
        'POST /rest/v1/rpc/get_workspace_submission_manifest': () =>
          Response.json([{
            submission_id: SUB_ID,
            manifest_request_id: MANIFEST_REQ_ID,
            manifest_sha256: HASH,
            size_bytes: 512,
            snapshot_id: SNAP_ID,
            problem_id: PR_ID,
            enrollment_id: EN_ID,
          }]),
      },
    );

    const { request, signer } = await makeTestApp({ fetch: db.fetch });
    const token = await signer.sign(validClaims());

    const listRes = await request(`/v1/workspaces/${WS_ID}/submissions?status=graded&sort=submitted_desc`, { headers: bearer(token) }, serverEnv());
    expect(listRes.status).toBe(200);
    expect(WorkspaceSubmissionPage.parse(await listRes.json()).data).toHaveLength(1);

    const detailRes = await request(`/v1/workspaces/${WS_ID}/submissions/${SUB_ID}`, { headers: bearer(token) }, serverEnv());
    expect(detailRes.status).toBe(200);
    const detail = dataEnvelope(WorkspaceSubmissionDetail).parse(await detailRes.json()).data;
    expect(detail.gradingRuns[0]?.tests.map((t) => t.visibility)).toEqual(['public', 'hidden']);

    const manRes = await request(`/v1/workspaces/${WS_ID}/submissions/${SUB_ID}/manifest`, { headers: bearer(token) }, serverEnv());
    expect(manRes.status).toBe(200);
    expect(dataEnvelope(SubmissionManifestRef).parse(await manRes.json()).data.manifestObjectId).toBe(uuidToOpaqueId(MANIFEST_REQ_ID));
  });
  it('sorts the whole teacher list with a keyset cursor and returns late/feedback badges', async () => {
    const row = (sub: string, order: number, k: { k1: string; t: string; k2: string; k3: string }) => ({
      enrollment_id: EN_ID,
      student_id: STUDENT_ID,
      student_display_name: '학생 1',
      problem_id: PR_ID,
      submission_id: sub,
      snapshot_id: SNAP_ID,
      submitted_at: NOW,
      submission_order: order,
      status: 'submitted',
      official_score: null,
      max_points: 10,
      official_passed: null,
      has_open_resubmission_request: false,
      is_late: order === 2,
      feedback_count: order === 2 ? '3' : 0,
      sort_k1: k.k1,
      sort_text: k.t,
      sort_k2: k.k2,
      sort_k3: k.k3,
      sort_id: sub,
    });
    const SUB_2 = '88888888-8888-4888-8888-888888888888';
    const db = fakeDb(
      { roles: ['teacher'] },
      {
        'POST /rest/v1/rpc/list_workspace_submissions': () =>
          Response.json([
            row(SUB_ID, 1, { k1: '0', t: '학생 1\u0001' + EN_ID + '\u0001', k2: '1000001', k3: '-1' }),
            row(SUB_2, 2, { k1: '0', t: '학생 1\u0001' + EN_ID + '\u0001', k2: '1000002', k3: '-2' }),
          ]),
      },
    );
    const { request, signer } = await makeTestApp({ fetch: db.fetch });
    const token = await signer.sign(validClaims());

    const first = await request(`/v1/workspaces/${WS_ID}/submissions?sort=student&limit=1`, { headers: bearer(token) }, serverEnv());
    expect(first.status).toBe(200);
    const page = WorkspaceSubmissionPage.parse(await first.json());
    expect(page.data).toHaveLength(1);
    expect(page.data[0]).toMatchObject({ isLate: false, feedbackCount: 0 });
    expect(page.page.nextCursor).toBeTruthy();
    const firstCall = db.callsTo('POST', '/rest/v1/rpc/list_workspace_submissions')[0]!.body as Record<string, unknown>;
    expect(firstCall).toMatchObject({ p_sort: 'student', p_limit: 1, p_cursor_id: null, p_cursor_k1: null });

    const second = await request(
      `/v1/workspaces/${WS_ID}/submissions?sort=student&limit=1&cursor=${encodeURIComponent(page.page.nextCursor!)}`,
      { headers: bearer(token) },
      serverEnv(),
    );
    expect(second.status).toBe(200);
    const secondCall = db.callsTo('POST', '/rest/v1/rpc/list_workspace_submissions')[1]!.body as Record<string, unknown>;
    // The cursor is the full sort key of the last row, so the database continues the global order.
    expect(secondCall).toMatchObject({ p_sort: 'student', p_cursor_k1: '0', p_cursor_k2: '1000001', p_cursor_k3: '-1', p_cursor_id: SUB_ID });
    expect(secondCall['p_cursor_text']).toBe('학생 1\u0001' + EN_ID + '\u0001');

    for (const sort of ['problem', 'score_desc', 'score_asc', 'submitted_asc']) {
      const res = await request(`/v1/workspaces/${WS_ID}/submissions?sort=${sort}`, { headers: bearer(token) }, serverEnv());
      expect(res.status).toBe(200);
      const items = WorkspaceSubmissionPage.parse(await res.json()).data;
      expect(items[1]).toMatchObject({ isLate: true, feedbackCount: 3 });
    }

    // A 100-character Korean display name still fits the list cursor.
    const longName = '가'.repeat(100);
    const longCursor = btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify({ k1: '0', t: `${longName}\u0001${EN_ID}\u0001${PR_ID}`, k2: '-1000000000000000', k3: '-123456789', id: SUB_ID }))))
      .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
    expect(longCursor.length).toBeGreaterThan(512);
    const longRes = await request(`/v1/workspaces/${WS_ID}/submissions?sort=student&cursor=${longCursor}`, { headers: bearer(token) }, serverEnv());
    expect(longRes.status).toBe(200);

    const badSort = await request(`/v1/workspaces/${WS_ID}/submissions?sort=name`, { headers: bearer(token) }, serverEnv());
    expect(badSort.status).toBe(400);
    const badCursor = await request(`/v1/workspaces/${WS_ID}/submissions?sort=student&cursor=${encodeURIComponent(btoa(JSON.stringify({ order: 3 })))}`, { headers: bearer(token) }, serverEnv());
    expect(badCursor.status).toBe(400);
  });
});
