import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import {
  BatchGradingRunResult,
  ErrorResponse,
  GradingRun,
  OfficialGrade,
  ResubmissionRequest,
  StudentFeedback,
  WorkspaceGradebook,
  dataEnvelope,
} from '../../../../packages/api-contract/src/index.ts';
import { bearer, makeTestApp } from '../helpers/app.ts';
import { fakeDb, pgError } from '../helpers/fake-db.ts';
import { TEST_USER_ID, validClaims } from '../helpers/tokens.ts';

const serverEnv = () => ({ ...env, SUPABASE_SECRET_KEY: 'sb_secret_test' } as Env);
const WS_ID = '22222222-2222-4222-8222-222222222222';
const SUB_ID = '55555555-5555-4555-8555-555555555555';
const SUB_ID_2 = '66666666-6666-4666-8666-666666666666';
const RUN_ID = '77777777-7777-4777-8777-777777777777';
const REQ_ID = '88888888-8888-4888-8888-888888888888';
const NOW = '2026-12-09T06:05:00.000Z';

function jsonReq(method: string, body: unknown, headers: Record<string, string>): RequestInit {
  const text = JSON.stringify(body);
  return {
    method,
    body: text,
    headers: { ...headers, 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(text)) },
  };
}

describe('grading, feedback, resubmission, and gradebook API', () => {
  it('records single grading run and batch grading runs with partial failure', async () => {
    const db = fakeDb(
      { roles: ['teacher'] },
      {
        'POST /rest/v1/rpc/record_grading_run': (call) => {
          const b = call.body as Record<string, unknown>;
          if (b['p_submission_id'] === SUB_ID_2) {
            return pgError(400, 'P0001', 'Submission missing');
          }
          return Response.json({
            replayed: false,
            gradingRun: {
              id: RUN_ID,
              submissionId: b['p_submission_id'],
              source: 'teacher_local',
              graderUserId: TEST_USER_ID,
              outcome: 'completed',
              score: 10,
              passed: true,
              engineVersion: 'classtime-core/2.0.0',
              detailsRequestId: null,
              gradedAt: NOW,
              tests: [{ testRef: 'tc-1', visibility: 'public', outcome: 'passed', earnedPoints: 10, maxPoints: 10, durationMs: 20 }],
            },
            officialGrade: {
              id: 1,
              submissionId: b['p_submission_id'],
              gradingRunId: RUN_ID,
              source: 'verified_run',
              recordedBy: TEST_USER_ID,
              score: 10,
              maxPoints: 10,
              passed: true,
              reason: '',
              recordedAt: NOW,
            },
          });
        },
      },
    );

    const { request, signer } = await makeTestApp({ fetch: db.fetch });
    const token = await signer.sign(validClaims());

    const singleRes = await request(
      `/v1/workspaces/${WS_ID}/submissions/${SUB_ID}/grading-runs`,
      jsonReq('POST', {
        outcome: 'completed',
        score: 10,
        passed: true,
        engineVersion: 'classtime-core/2.0.0',
        recordAsOfficialGrade: true,
        tests: [{ testRef: 'tc-1', visibility: 'public', outcome: 'passed', earnedPoints: 10, maxPoints: 10, durationMs: 20 }],
      }, { ...bearer(token), 'Idempotency-Key': crypto.randomUUID() }),
      serverEnv(),
    );
    expect(singleRes.status).toBe(201);
    expect(dataEnvelope(GradingRun).parse(await singleRes.json()).data.id).toBe(RUN_ID);

    const batchRes = await request(
      `/v1/workspaces/${WS_ID}/grading-runs:batch`,
      jsonReq('POST', {
        items: [
          {
            submissionId: SUB_ID,
            requestId: crypto.randomUUID(),
            outcome: 'completed',
            score: 10,
            passed: true,
            engineVersion: 'classtime-core/2.0.0',
            tests: [],
          },
          {
            submissionId: SUB_ID_2,
            requestId: crypto.randomUUID(),
            outcome: 'completed',
            score: 10,
            passed: true,
            engineVersion: 'classtime-core/2.0.0',
            tests: [],
          },
        ],
      }, { ...bearer(token), 'Idempotency-Key': crypto.randomUUID() }),
      serverEnv(),
    );
    expect(batchRes.status).toBe(200);
    const batch = dataEnvelope(BatchGradingRunResult).parse(await batchRes.json()).data;
    expect(batch.results).toHaveLength(2);
    expect(batch.results[0]?.ok).toBe(true);
    expect(batch.results[1]?.ok).toBe(false);
    expect(batch.results[1]?.error?.code).toBe('not_found');
  });

  it('records manual grade, feedback, resubmission request, and gradebook', async () => {
    const fbId = crypto.randomUUID();
    const db = fakeDb(
      { roles: ['teacher'] },
      {
        'POST /rest/v1/rpc/record_manual_grade': () =>
          Response.json([{
            id: 2,
            submission_id: SUB_ID,
            grading_run_id: null,
            source: 'manual',
            recorded_by: TEST_USER_ID,
            score: 8,
            max_points: 10,
            passed: true,
            reason: '부분 점수 인정',
            recorded_at: NOW,
          }]),
        'POST /rest/v1/rpc/create_student_feedback': () =>
          Response.json([{
            id: fbId,
            submission_id: SUB_ID,
            author_id: TEST_USER_ID,
            body: '반복문 경계를 확인하세요.',
            file_path: 'main.py',
            line_start: 10,
            line_end: 12,
            created_at: NOW,
          }]),
        'POST /rest/v1/rpc/create_resubmission_request': () =>
          Response.json([{
            id: REQ_ID,
            submission_id: SUB_ID,
            requested_by: TEST_USER_ID,
            message: '재제출 바랍니다.',
            requested_at: NOW,
            expires_at: null,
            fulfilled_by: null,
            closed_at: null,
          }]),
        'POST /rest/v1/rpc/close_resubmission_request': () =>
          Response.json([{
            id: REQ_ID,
            submission_id: SUB_ID,
            requested_by: TEST_USER_ID,
            message: '재제출 바랍니다.',
            requested_at: NOW,
            expires_at: null,
            fulfilled_by: null,
            closed_at: NOW,
          }]),
        'POST /rest/v1/rpc/get_workspace_gradebook': () =>
          Response.json({
            workspaceId: WS_ID,
            students: [],
            problemStats: [],
          }),
      },
    );

    const { request, signer } = await makeTestApp({ fetch: db.fetch });
    const token = await signer.sign(validClaims());

    const gradeRes = await request(
      `/v1/workspaces/${WS_ID}/submissions/${SUB_ID}/grades`,
      jsonReq('POST', { score: 8, passed: true, reason: '부분 점수 인정' }, { ...bearer(token), 'Idempotency-Key': crypto.randomUUID() }),
      serverEnv(),
    );
    expect(gradeRes.status).toBe(201);
    expect(dataEnvelope(OfficialGrade).parse(await gradeRes.json()).data.source).toBe('manual');

    // Empty reason rejected by Zod (400)
    const badGrade = await request(
      `/v1/workspaces/${WS_ID}/submissions/${SUB_ID}/grades`,
      jsonReq('POST', { score: 8, passed: true, reason: '   ' }, { ...bearer(token), 'Idempotency-Key': crypto.randomUUID() }),
      serverEnv(),
    );
    expect(badGrade.status).toBe(400);
    expect(ErrorResponse.parse(await badGrade.json()).error.code).toBe('invalid_request');

    const fbRes = await request(
      `/v1/workspaces/${WS_ID}/submissions/${SUB_ID}/feedback`,
      jsonReq('POST', { body: '반복문 경계를 확인하세요.', filePath: 'main.py', lineStart: 10, lineEnd: 12 }, { ...bearer(token), 'Idempotency-Key': crypto.randomUUID() }),
      serverEnv(),
    );
    expect(fbRes.status).toBe(201);
    expect(dataEnvelope(StudentFeedback).parse(await fbRes.json()).data.id).toBe(fbId);

    const rrRes = await request(
      `/v1/workspaces/${WS_ID}/submissions/${SUB_ID}/resubmission-requests`,
      jsonReq('POST', { message: '재제출 바랍니다.' }, { ...bearer(token), 'Idempotency-Key': crypto.randomUUID() }),
      serverEnv(),
    );
    expect(rrRes.status).toBe(201);
    expect(dataEnvelope(ResubmissionRequest).parse(await rrRes.json()).data.id).toBe(REQ_ID);

    const closeRes = await request(
      `/v1/workspaces/${WS_ID}/submissions/${SUB_ID}/resubmission-requests/${REQ_ID}`,
      { method: 'DELETE', headers: bearer(token) },
      serverEnv(),
    );
    expect(closeRes.status).toBe(200);
    expect(dataEnvelope(ResubmissionRequest).parse(await closeRes.json()).data.closedAt).toBe(NOW);

    const gbRes = await request(`/v1/workspaces/${WS_ID}/gradebook`, { headers: bearer(token) }, serverEnv());
    expect(gbRes.status).toBe(200);
    expect(dataEnvelope(WorkspaceGradebook).parse(await gbRes.json()).data.workspaceId).toBe(WS_ID);
  });
});
