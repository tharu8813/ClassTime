import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import {
  ErrorResponse,
  LiveLearningOverview,
  LiveReviewGradeHistory,
  LiveReviewGradeResult,
  LiveStudentDetail,
  MyLiveReviewGradeList,
  StudentPresence,
  dataEnvelope,
} from '../../../../packages/api-contract/src/index.ts';
import { uuidToOpaqueId } from '../../src/storage/opaque-id.ts';
import { bearer, makeTestApp } from '../helpers/app.ts';
import { fakeDb, pgError } from '../helpers/fake-db.ts';
import { TEST_USER_ID, validClaims } from '../helpers/tokens.ts';

// 합성 데이터만 사용한다(실제 이름·코드 없음).
const serverEnv = () => ({ ...env, SUPABASE_SECRET_KEY: 'sb_secret_test' } as Env);
const EN_ID = '11111111-1111-4111-8111-111111111111';
const WS_ID = '22222222-2222-4222-8222-222222222222';
const PR_ID = '33333333-3333-4333-8333-333333333333';
const SESSION = '44444444-4444-4444-8444-444444444444';
const OBJ_REQ_ID = '55555555-5555-4555-8555-555555555555';
const KEY = '66666666-6666-4666-8666-666666666666';
const NOW = '2026-12-14T06:00:00.000Z';

function jsonReq(method: string, body: unknown, headers: Record<string, string>): RequestInit {
  const text = JSON.stringify(body);
  return { method, body: text, headers: { ...headers, 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(text)) } };
}

describe('live learning API (presence, live grades, teacher monitor)', () => {
  it('student heartbeat sends session/problem and returns the grade marker; closing forwards the flag', async () => {
    const calls: Record<string, unknown>[] = [];
    const db = fakeDb({ roles: ['student'] }, {
      'POST /rest/v1/rpc/touch_student_presence': (call) => {
        const body = call.body as Record<string, unknown>;
        calls.push(body);
        expect(body['p_actor_id']).toBe(TEST_USER_ID);
        return Response.json([{ accepted: true, other_session_active: body['p_closing'] !== true, last_seen_at: NOW, heartbeat_seconds: 25, offline_after_seconds: 75, latest_live_grade_id: body['p_closing'] ? null : 7 }]);
      },
      'POST /rest/v1/rpc/list_my_live_review_grades': () => Response.json([{
        problem_id: PR_ID, grade_id: 7, passed: false, score: '5.0000', max_points: '20.0000', reason: '형식', feedback: '줄바꿈',
        reviewed_revision: 1, current_revision: 2, recorded_at: NOW,
      }]),
    });
    const { request, signer } = await makeTestApp({ fetch: db.fetch });
    const token = await signer.sign(validClaims());

    const res = await request(`/v1/enrollments/${EN_ID}/presence`, jsonReq('PUT', { sessionId: SESSION, problemId: PR_ID }, bearer(token)), serverEnv());
    expect(res.status).toBe(200);
    const dto = dataEnvelope(StudentPresence).parse(await res.json()).data;
    expect(dto).toMatchObject({ otherSessionActive: true, heartbeatSeconds: 25, offlineAfterSeconds: 75, latestLiveGradeId: '7' });
    expect(calls[0]).toMatchObject({ p_enrollment_id: EN_ID, p_session_id: SESSION, p_problem_id: PR_ID, p_closing: false });

    const closing = await request(`/v1/enrollments/${EN_ID}/presence`, jsonReq('PUT', { sessionId: SESSION, closing: true }, bearer(token)), serverEnv());
    expect(closing.status).toBe(200);
    expect(calls[1]).toMatchObject({ p_problem_id: null, p_closing: true });

    const bad = await request(`/v1/enrollments/${EN_ID}/presence`, jsonReq('PUT', { sessionId: SESSION, keystrokes: 'x' }, bearer(token)), serverEnv());
    expect(bad.status).toBe(400);

    const grades = await request(`/v1/enrollments/${EN_ID}/live-grades`, { headers: bearer(token) }, serverEnv());
    expect(grades.status).toBe(200);
    const list = dataEnvelope(MyLiveReviewGradeList).parse(await grades.json()).data;
    expect(list.items[0]).toMatchObject({ gradeId: '7', passed: false, score: 5, maxPoints: 20, reviewedRevision: 1, currentRevision: 2 });
  });

  it('blocked or foreign enrollments are rejected by the database guard', async () => {
    const db = fakeDb({ roles: ['student'] }, {
      'POST /rest/v1/rpc/touch_student_presence': () => pgError(400, 'P0001', 'Enrollment blocked'),
      'POST /rest/v1/rpc/list_my_live_review_grades': () => pgError(400, 'P0001', 'Enrollment missing'),
    });
    const { request, signer } = await makeTestApp({ fetch: db.fetch });
    const token = await signer.sign(validClaims());
    const blocked = await request(`/v1/enrollments/${EN_ID}/presence`, jsonReq('PUT', { sessionId: SESSION }, bearer(token)), serverEnv());
    expect(blocked.status).toBe(403);
    const foreign = await request(`/v1/enrollments/${EN_ID}/live-grades`, { headers: bearer(token) }, serverEnv());
    expect(foreign.status).toBe(404);
  });

  it('teacher overview, detail and history map rows; unauthorized graders get 403', async () => {
    const db = fakeDb({ roles: ['teacher'] }, {
      'POST /rest/v1/rpc/get_live_learning_overview': () => Response.json([{
        enrollment_id: EN_ID, student_display_name: '학생1', enrollment_status: 'active', online: true, last_seen_at: NOW, connected_at: NOW,
        current_problem_id: PR_ID, total_problems: 3, started_problems: 2, completed_problems: 1, correct_problems: 1, incorrect_problems: 0,
        pending_review_problems: 1, last_draft_synced_at: NOW, server_time: NOW,
      }]),
      'POST /rest/v1/rpc/get_live_student_detail': () => Response.json([{
        problem_id: PR_ID, deferred_grading: true, learning_state: 'in_progress', draft_revision: 2, draft_object_request_id: OBJ_REQ_ID,
        draft_sha256: 'a'.repeat(64), draft_size_bytes: 10, draft_updated_at: NOW, attempts: 0, counted_attempts: 0, max_points: '20',
        official_score: null, official_passed: null, live_grade_id: 7, live_passed: false, live_score: '5', live_max_points: '20',
        live_reason: '', live_feedback: '줄바꿈', live_reviewed_revision: 1, live_recorded_at: NOW, live_grade_count: 2,
      }]),
      'POST /rest/v1/rpc/list_live_review_grades': () => Response.json([{
        grade_id: 7, supersedes_grade_id: 6, passed: false, score: 5, max_points: 20, reason: '', feedback: '', reviewed_revision: 1,
        review_object_request_id: OBJ_REQ_ID, review_sha256: 'a'.repeat(64), recorded_by_name: '교사', recorded_at: NOW,
      }]),
    });
    const { request, signer } = await makeTestApp({ fetch: db.fetch });
    const token = await signer.sign(validClaims());
    const overview = dataEnvelope(LiveLearningOverview).parse(await (await request(`/v1/workspaces/${WS_ID}/live-learning`, { headers: bearer(token) }, serverEnv())).json()).data;
    expect(overview.items[0]).toMatchObject({ online: true, currentProblemId: PR_ID, pendingReviewProblems: 1 });
    const detail = dataEnvelope(LiveStudentDetail).parse(await (await request(`/v1/workspaces/${WS_ID}/live-learning/${EN_ID}`, { headers: bearer(token) }, serverEnv())).json()).data;
    expect(detail.items[0]).toMatchObject({ draftRevision: 2, draftObjectId: uuidToOpaqueId(OBJ_REQ_ID), liveGradeCount: 2 });
    expect(detail.items[0]?.liveGrade).toMatchObject({ gradeId: '7', reviewedRevision: 1 });
    const history = dataEnvelope(LiveReviewGradeHistory).parse(await (await request(`/v1/workspaces/${WS_ID}/live-learning/${EN_ID}/problems/${PR_ID}/grades`, { headers: bearer(token) }, serverEnv())).json()).data;
    expect(history.items[0]).toMatchObject({ supersedesGradeId: '6', recordedByName: '교사', reviewObjectId: uuidToOpaqueId(OBJ_REQ_ID), reviewSha256: 'a'.repeat(64) });

    const denied = fakeDb({ roles: ['teacher'] }, { 'POST /rest/v1/rpc/get_live_learning_overview': () => pgError(400, 'P0001', 'Authorized workspace grader required') });
    const other = await makeTestApp({ fetch: denied.fetch }, signer);
    const res = await other.request(`/v1/workspaces/${WS_ID}/live-learning`, { headers: bearer(token) }, serverEnv());
    expect(res.status).toBe(403);
  });

  it('records a live grade, replays the same key, and returns 409 for stale revision or concurrent grade', async () => {
    let mode: 'recorded' | 'replayed' | 'stale_revision' | 'grade_conflict' = 'recorded';
    const db = fakeDb({ roles: ['teacher'] }, {
      'POST /rest/v1/rpc/record_live_review_grade': (call) => {
        const body = call.body as Record<string, unknown>;
        expect(body).toMatchObject({ p_request_id: KEY, p_expected_draft_revision: 2, p_expected_previous_grade_id: null, p_passed: true });
        if (mode === 'stale_revision' || mode === 'grade_conflict') {
          return Response.json([{ code: mode, grade_id: null, passed: null, score: null, max_points: null, reviewed_revision: null, current_revision: 3, current_grade_id: 8, recorded_at: null }]);
        }
        return Response.json([{ code: mode, grade_id: 9, passed: true, score: '20', max_points: '20', reviewed_revision: 2, current_revision: 2, current_grade_id: 9, recorded_at: NOW }]);
      },
    });
    const { request, signer } = await makeTestApp({ fetch: db.fetch });
    const token = await signer.sign(validClaims());
    const send = () => request(
      `/v1/workspaces/${WS_ID}/live-learning/${EN_ID}/problems/${PR_ID}/grades`,
      jsonReq('POST', { expectedDraftRevision: 2, expectedPreviousGradeId: null, passed: true, feedback: '좋아요' }, { ...bearer(token), 'Idempotency-Key': KEY }),
      serverEnv(),
    );
    const created = await send();
    expect(created.status).toBe(201);
    expect(dataEnvelope(LiveReviewGradeResult).parse(await created.json()).data.grade).toMatchObject({ gradeId: '9', reviewedRevision: 2 });
    mode = 'replayed';
    expect((await send()).status).toBe(200);
    for (const conflict of ['stale_revision', 'grade_conflict'] as const) {
      mode = conflict;
      const res = await send();
      expect(res.status).toBe(409);
      const raw = await res.json() as { error: { code: string; details: Record<string, unknown>[] } };
      ErrorResponse.parse(raw);
      const err = raw;
      expect(err.error.code).toBe('revision_conflict');
      expect(err.error.details?.[0]).toMatchObject({ issue: conflict, currentRevision: 3, currentGradeId: '8' });
    }
    const noKey = await request(`/v1/workspaces/${WS_ID}/live-learning/${EN_ID}/problems/${PR_ID}/grades`,
      jsonReq('POST', { expectedDraftRevision: 2, expectedPreviousGradeId: null, passed: true }, bearer(token)), serverEnv());
    expect(noKey.status).toBe(400);
  });
});
