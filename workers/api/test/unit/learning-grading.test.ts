import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import {
  AnnouncementPage,
  BatchGradingRunResult,
  EnrollmentProgressList,
  OfficialGrade,
  ProblemAttempt,
  ResubmissionRequest,
  StudentFeedback,
  StudentProgress,
  StudentSubmissionDetail,
  Submission,
  SubmissionManifestRef,
  UploadReservation,
  WorkspaceGradebook,
  WorkspaceSubmissionDetail,
  dataEnvelope,
} from '../../../../packages/api-contract/src/index.ts';
import { uuidToOpaqueId } from '../../src/storage/opaque-id.ts';
import { bearer, makeTestApp } from '../helpers/app.ts';
import { fakeDb, OTHER_USER_ID, PERSONAL_ACCOUNT_ID, pgError } from '../helpers/fake-db.ts';
import { TEST_USER_ID, validClaims } from '../helpers/tokens.ts';

const serverEnv = () => ({ ...env, SUPABASE_SECRET_KEY: 'sb_secret_test', PRIVATE_CLASSROOM_OWNER_ID: OTHER_USER_ID } as Env);
const WS_ID = '11111111-1111-4111-8111-111111111111';
const EN_ID = '22222222-2222-4222-8222-222222222222';
const PR_ID = '33333333-3333-4333-8333-333333333333';
const SNAP_ID = '44444444-4444-4444-8444-444444444444';
const SUB_ID = '55555555-5555-4555-8555-555555555555';
const PUB_ID = '66666666-6666-4666-8666-666666666666';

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

describe('Phase 6A end-to-end learning, submission, and grading flow', () => {
  it('completes student draft -> attempt -> submit -> teacher regrade -> gradebook & announcements with isolation', async () => {
    const objects = new Map<string, Record<string, unknown>>();
    let draftRevision = 0;
    let draftReqId: string | null = null;
    let submissionCreated = false;
    let submissionManifestReqId: string | null = null;
    let submissionSha = '';
    let submissionSize = 0;
    let latestRun: Record<string, unknown> | null = null;
    let latestGrade: Record<string, unknown> | null = null;
    let latestResub: Record<string, unknown> | null = null;
    let latestFeedback: Record<string, unknown> | null = null;
    const now = '2026-12-09T06:30:00.000Z';

    const db = fakeDb(
      { roles: ['student', 'teacher'] },
      {
        'POST /rest/v1/rpc/classroom_owner_matches': (call) => Response.json((call.body as Record<string, unknown>)['p_actor_id'] === OTHER_USER_ID),
        'POST /rest/v1/rpc/reserve_storage_object': (call) => {
          const b = call.body as Record<string, unknown>;
          const reqId = String(b['p_request_id']);
          const objKey = String(b['p_object_key']);
          const row = {
            request_id: reqId,
            object_key: objKey,
            billing_account_id: PERSONAL_ACCOUNT_ID,
            workspace_id: WS_ID,
            purpose: String(b['p_purpose']),
            status: 'reserved',
            reserved_bytes: Number(b['p_size_bytes']),
            size_bytes: null,
            sha256: null,
            reservation_expires_at: new Date(Date.now() + 30 * 60_000).toISOString(),
          };
          objects.set(reqId, row);
          return Response.json([{
            request_id: reqId,
            object_key: objKey,
            status: 'reserved',
            expires_at: row.reservation_expires_at,
            already_stored: false,
            sha256: null,
            size_bytes: null,
          }]);
        },
        'POST /rest/v1/rpc/get_storage_object_for_actor': (call) => {
          const b = call.body as Record<string, unknown>;
          const row = objects.get(String(b['p_request_id']));
          return Response.json(row ? [row] : []);
        },
        'POST /rest/v1/rpc/complete_storage_object': (call) => {
          const b = call.body as Record<string, unknown>;
          const reqId = String(b['p_request_id']);
          const row = objects.get(reqId)!;
          const updated = { ...row, status: 'ready', size_bytes: b['p_size_bytes'], sha256: b['p_sha256'] };
          objects.set(reqId, updated);
          return Response.json([{
            request_id: reqId,
            object_key: row['object_key'],
            status: 'ready',
            sha256: updated['sha256'],
            size_bytes: updated['size_bytes'],
          }]);
        },
        'POST /rest/v1/rpc/upsert_student_progress': (call) => {
          const b = call.body as Record<string, unknown>;
          const expected = b['p_expected_revision'] as number | null;
          if (expected !== null && expected !== draftRevision) {
            return Response.json([{
              conflict: true,
              enrollment_id: EN_ID,
              problem_id: PR_ID,
              snapshot_id: SNAP_ID,
              state: 'in_progress',
              draft_revision: draftRevision,
              draft_object_request_id: draftReqId,
              draft_sha256: null,
              draft_size_bytes: null,
              active_seconds: 60,
              updated_at: now,
            }]);
          }
          draftRevision += 1;
          draftReqId = (b['p_draft_object_request_id'] as string | null) ?? draftReqId;
          const obj = draftReqId ? objects.get(draftReqId) : null;
          return Response.json([{
            conflict: false,
            enrollment_id: EN_ID,
            problem_id: PR_ID,
            snapshot_id: SNAP_ID,
            state: b['p_state'],
            draft_revision: draftRevision,
            draft_object_request_id: draftReqId,
            draft_sha256: obj ? obj['sha256'] : null,
            draft_size_bytes: obj ? obj['size_bytes'] : null,
            active_seconds: b['p_active_seconds'],
            updated_at: now,
          }]);
        },
        'POST /rest/v1/rpc/list_enrollment_progress': () =>
          Response.json([{
            problem_id: PR_ID,
            snapshot_id: SNAP_ID,
            state: 'in_progress',
            draft_revision: draftRevision,
            draft_object_request_id: draftReqId,
            draft_sha256: null,
            draft_size_bytes: null,
            active_seconds: 60,
            attempt_limit: 5,
            exhaustion_action: 'practice',
            attempts: 1,
            counted_attempts: 1,
            updated_at: now,
          }]),
        'POST /rest/v1/rpc/record_problem_attempt': () =>
          Response.json([{
            replayed: false,
            id: crypto.randomUUID(),
            problem_id: PR_ID,
            snapshot_id: SNAP_ID,
            outcome: 'passed',
            counted: true,
            practice: false,
            reported_score: 10,
            duration_ms: 40,
            recorded_at: now,
            counted_attempts: 1,
            attempt_limit: 5,
            remaining_attempts: 4,
            exhaustion_action: 'practice',
          }]),
        'POST /rest/v1/rpc/submit': (call) => {
          const b = call.body as Record<string, unknown>;
          submissionCreated = true;
          submissionManifestReqId = String(b['p_manifest_request_id']);
          submissionSha = String(b['p_sha256']);
          submissionSize = Number(b['p_size_bytes']);
          return Response.json([{
            replayed: false,
            id: SUB_ID,
            problem_id: PR_ID,
            snapshot_id: SNAP_ID,
            submitted_at: now,
            submission_order: 1,
            manifest_request_id: submissionManifestReqId,
            official_grade_id: null,
            official_score: null,
            official_max_points: null,
            official_passed: null,
            official_source: null,
            official_recorded_at: null,
          }]);
        },
        'POST /rest/v1/rpc/get_workspace_submission_manifest': (call) => {
          const b = call.body as Record<string, unknown>;
          if (b['p_actor_id'] !== OTHER_USER_ID) {
            return pgError(400, 'P0001', 'Authorized grader required');
          }
          return Response.json([{
            submission_id: SUB_ID,
            manifest_request_id: submissionManifestReqId,
            manifest_sha256: submissionSha,
            size_bytes: submissionSize,
            snapshot_id: SNAP_ID,
            problem_id: PR_ID,
            enrollment_id: EN_ID,
          }]);
        },
        'POST /rest/v1/rpc/record_grading_run': (call) => {
          const b = call.body as Record<string, unknown>;
          const runId = crypto.randomUUID();
          latestRun = {
            id: runId,
            submissionId: SUB_ID,
            source: 'teacher_local',
            graderUserId: b['p_actor_id'],
            outcome: 'completed',
            score: 10,
            passed: true,
            engineVersion: 'classtime-core/2.0.0',
            detailsRequestId: null,
            gradedAt: now,
            tests: b['p_tests_json'],
          };
          latestGrade = {
            id: 1,
            submissionId: SUB_ID,
            gradingRunId: runId,
            source: 'verified_run',
            recordedBy: b['p_actor_id'],
            score: 10,
            maxPoints: 10,
            passed: true,
            reason: '',
            recordedAt: now,
          };
          return Response.json({ replayed: false, gradingRun: latestRun, officialGrade: latestGrade });
        },
        'POST /rest/v1/rpc/record_manual_grade': (call) => {
          const b = call.body as Record<string, unknown>;
          latestGrade = {
            id: 2,
            submission_id: SUB_ID,
            grading_run_id: null,
            source: 'manual',
            recorded_by: b['p_actor_id'],
            score: b['p_score'],
            max_points: 10,
            passed: b['p_passed'],
            reason: b['p_reason'],
            recorded_at: now,
          };
          return Response.json([latestGrade]);
        },
        'POST /rest/v1/rpc/create_student_feedback': (call) => {
          const b = call.body as Record<string, unknown>;
          latestFeedback = {
            id: crypto.randomUUID(),
            submission_id: SUB_ID,
            author_id: b['p_actor_id'],
            body: b['p_body'],
            file_path: b['p_file_path'],
            line_start: b['p_line_start'],
            line_end: b['p_line_end'],
            created_at: now,
          };
          return Response.json([latestFeedback]);
        },
        'POST /rest/v1/rpc/create_resubmission_request': (call) => {
          const b = call.body as Record<string, unknown>;
          latestResub = {
            id: crypto.randomUUID(),
            submission_id: SUB_ID,
            requested_by: b['p_actor_id'],
            message: b['p_message'],
            requested_at: now,
            expires_at: null,
            fulfilled_by: null,
            closed_at: null,
          };
          return Response.json([latestResub]);
        },
        'POST /rest/v1/rpc/get_my_submission': (call) => {
          const b = call.body as Record<string, unknown>;
          if (b['p_actor_id'] !== TEST_USER_ID || !submissionCreated) {
            return Response.json(null);
          }
          return Response.json({
            id: SUB_ID,
            enrollmentId: EN_ID,
            workspaceId: WS_ID,
            problemId: PR_ID,
            snapshotId: SNAP_ID,
            submittedAt: now,
            order: 1,
            manifestRequestId: submissionManifestReqId,
            sha256: submissionSha,
            sizeBytes: submissionSize,
            officialGrade: {
              gradeId: 2,
              score: 9,
              maxPoints: 10,
              passed: true,
              source: 'manual',
              recordedAt: now,
            },
            publicTests: [{ testRef: 'tc-public', outcome: 'passed', earnedPoints: 5, maxPoints: 5, durationMs: 10 }],
            feedback: latestFeedback ? [{
              id: latestFeedback['id'],
              authorId: latestFeedback['author_id'],
              body: latestFeedback['body'],
              filePath: latestFeedback['file_path'],
              lineStart: latestFeedback['line_start'],
              lineEnd: latestFeedback['line_end'],
              createdAt: now,
            }] : [],
            resubmissionRequests: latestResub ? [{
              id: latestResub['id'],
              requestedBy: latestResub['requested_by'],
              message: latestResub['message'],
              requestedAt: now,
              expiresAt: null,
              fulfilledBy: null,
              closedAt: null,
            }] : [],
          });
        },
        'POST /rest/v1/rpc/get_workspace_submission_detail': () =>
          Response.json({
            id: SUB_ID,
            workspaceId: WS_ID,
            enrollmentId: EN_ID,
            studentId: TEST_USER_ID,
            studentDisplayName: '학생 1',
            problemId: PR_ID,
            snapshotId: SNAP_ID,
            gradingVersion: 1,
            maxPoints: 10,
            submittedAt: now,
            order: 1,
            manifestRequestId: submissionManifestReqId,
            sha256: submissionSha,
            sizeBytes: submissionSize,
            officialGrade: null,
            gradingRuns: latestRun ? [latestRun] : [],
            grades: [],
            feedback: [],
            resubmissionRequests: [],
          }),
        'POST /rest/v1/rpc/get_workspace_gradebook': () =>
          Response.json({ workspaceId: WS_ID, students: [], problemStats: [] }),
        'POST /rest/v1/rpc/list_announcements': () =>
          Response.json([{
            id: crypto.randomUUID(),
            publication_id: PUB_ID,
            author_id: OTHER_USER_ID,
            author_display_name: '선생님',
            title: '공지',
            body: '채점 완료',
            created_at: now,
            withdrawn_at: null,
          }]),
      },
    );

    const { request, signer } = await makeTestApp({ fetch: db.fetch });
    const studentToken = await signer.sign(validClaims({ sub: TEST_USER_ID }));
    const teacherToken = await signer.sign(validClaims({ sub: OTHER_USER_ID }));

    // 1. Student reserves & uploads draft manifest
    const draftBytes = new TextEncoder().encode(JSON.stringify({ format: 'classtime.manifest', version: 1, kind: 'student_draft' }));
    const draftHash = await sha256Hex(draftBytes);
    const resv1 = await request(
      '/v1/storage/uploads',
      jsonReq('POST', { purpose: 'student_draft', sizeBytes: draftBytes.byteLength, sha256: draftHash, scope: { workspaceId: WS_ID, enrollmentId: EN_ID, problemId: PR_ID } }, { ...bearer(studentToken), 'Idempotency-Key': crypto.randomUUID() }),
      serverEnv(),
    );
    expect(resv1.status).toBe(201);
    const draftUploadId = dataEnvelope(UploadReservation).parse(await resv1.json()).data.uploadId;

    const putDraft = await request(
      `/v1/storage/uploads/${draftUploadId}`,
      { method: 'PUT', body: draftBytes, headers: { ...bearer(studentToken), 'Content-Type': 'application/octet-stream', 'Content-Length': String(draftBytes.byteLength) } },
      serverEnv(),
    );
    expect(putDraft.status).toBe(200);

    // 2. Student updates progress & checks progress list
    const progPut = await request(
      `/v1/enrollments/${EN_ID}/progress/${PR_ID}`,
      jsonReq('PUT', { snapshotId: SNAP_ID, state: 'in_progress', activeSeconds: 60, draftObjectId: draftUploadId }, { ...bearer(studentToken), 'If-Match': '"0"' }),
      serverEnv(),
    );
    expect(progPut.status).toBe(200);
    expect(dataEnvelope(StudentProgress).parse(await progPut.json()).data.draftRevision).toBe(1);

    const progList = await request(`/v1/enrollments/${EN_ID}/progress`, { headers: bearer(studentToken) }, serverEnv());
    expect(progList.status).toBe(200);
    expect(dataEnvelope(EnrollmentProgressList).parse(await progList.json()).data.items).toHaveLength(1);

    // 3. Student records attempt
    const attRes = await request(
      `/v1/enrollments/${EN_ID}/attempts`,
      jsonReq('POST', { problemId: PR_ID, snapshotId: SNAP_ID, outcome: 'passed', reportedScore: 10 }, { ...bearer(studentToken), 'Idempotency-Key': crypto.randomUUID() }),
      serverEnv(),
    );
    expect(attRes.status).toBe(201);
    expect(dataEnvelope(ProblemAttempt).parse(await attRes.json()).data.counted).toBe(true);

    // 4. Student reserves & uploads submission manifest, then submits
    const subBytes = new TextEncoder().encode(JSON.stringify({ format: 'classtime.manifest', version: 1, kind: 'submission' }));
    const subHash = await sha256Hex(subBytes);
    const resv2 = await request(
      '/v1/storage/uploads',
      jsonReq('POST', { purpose: 'submission', sizeBytes: subBytes.byteLength, sha256: subHash, scope: { workspaceId: WS_ID, enrollmentId: EN_ID, problemId: PR_ID, submissionId: SUB_ID } }, { ...bearer(studentToken), 'Idempotency-Key': crypto.randomUUID() }),
      serverEnv(),
    );
    expect(resv2.status).toBe(201);
    const subUploadId = dataEnvelope(UploadReservation).parse(await resv2.json()).data.uploadId;

    const putSub = await request(
      `/v1/storage/uploads/${subUploadId}`,
      { method: 'PUT', body: subBytes, headers: { ...bearer(studentToken), 'Content-Type': 'application/octet-stream', 'Content-Length': String(subBytes.byteLength) } },
      serverEnv(),
    );
    expect(putSub.status).toBe(200);

    const subRes = await request(
      `/v1/enrollments/${EN_ID}/submissions`,
      jsonReq('POST', { problemId: PR_ID, snapshotId: SNAP_ID, manifestObjectId: subUploadId, sha256: subHash, sizeBytes: subBytes.byteLength }, { ...bearer(studentToken), 'Idempotency-Key': crypto.randomUUID() }),
      serverEnv(),
    );
    expect(subRes.status).toBe(201);
    expect(dataEnvelope(Submission).parse(await subRes.json()).data.manifestObjectId).toBe(subUploadId);

    // 5. Student cannot access teacher manifest endpoint (403)
    const studentMan = await request(`/v1/workspaces/${WS_ID}/submissions/${SUB_ID}/manifest`, { headers: bearer(studentToken) }, serverEnv());
    expect(studentMan.status).toBe(403);

    // 6. Teacher fetches manifest, records batch grading run (with hidden test), manual grade, feedback, resubmission
    const teacherMan = await request(`/v1/workspaces/${WS_ID}/submissions/${SUB_ID}/manifest`, { headers: bearer(teacherToken) }, serverEnv());
    expect(teacherMan.status).toBe(200);
    expect(dataEnvelope(SubmissionManifestRef).parse(await teacherMan.json()).data.manifestObjectId).toBe(subUploadId);

    const batchRes = await request(
      `/v1/workspaces/${WS_ID}/grading-runs:batch`,
      jsonReq('POST', {
        items: [{
          submissionId: SUB_ID,
          requestId: crypto.randomUUID(),
          outcome: 'completed',
          score: 10,
          passed: true,
          engineVersion: 'classtime-core/2.0.0',
          tests: [
            { testRef: 'tc-public', visibility: 'public', outcome: 'passed', earnedPoints: 5, maxPoints: 5 },
            { testRef: 'tc-hidden', visibility: 'hidden', outcome: 'passed', earnedPoints: 5, maxPoints: 5 },
          ],
        }],
      }, { ...bearer(teacherToken), 'Idempotency-Key': crypto.randomUUID() }),
      serverEnv(),
    );
    expect(batchRes.status).toBe(200);
    expect(dataEnvelope(BatchGradingRunResult).parse(await batchRes.json()).data.results[0]?.ok).toBe(true);

    const manGrade = await request(
      `/v1/workspaces/${WS_ID}/submissions/${SUB_ID}/grades`,
      jsonReq('POST', { score: 9, passed: true, reason: '코드 스타일 감점' }, { ...bearer(teacherToken), 'Idempotency-Key': crypto.randomUUID() }),
      serverEnv(),
    );
    expect(manGrade.status).toBe(201);
    expect(dataEnvelope(OfficialGrade).parse(await manGrade.json()).data.score).toBe(9);

    const fbRes = await request(
      `/v1/workspaces/${WS_ID}/submissions/${SUB_ID}/feedback`,
      jsonReq('POST', { body: '잘 작성했습니다.' }, { ...bearer(teacherToken), 'Idempotency-Key': crypto.randomUUID() }),
      serverEnv(),
    );
    expect(fbRes.status).toBe(201);
    expect(dataEnvelope(StudentFeedback).parse(await fbRes.json()).data.body).toBe('잘 작성했습니다.');

    const rrRes = await request(
      `/v1/workspaces/${WS_ID}/submissions/${SUB_ID}/resubmission-requests`,
      jsonReq('POST', { message: '주석 추가 후 재제출' }, { ...bearer(teacherToken), 'Idempotency-Key': crypto.randomUUID() }),
      serverEnv(),
    );
    expect(rrRes.status).toBe(201);
    expect(dataEnvelope(ResubmissionRequest).parse(await rrRes.json()).data.message).toBe('주석 추가 후 재제출');

    // 7. Teacher detail includes hidden test; student detail excludes hidden test; other student gets 404
    const teacherDetail = await request(`/v1/workspaces/${WS_ID}/submissions/${SUB_ID}`, { headers: bearer(teacherToken) }, serverEnv());
    expect(teacherDetail.status).toBe(200);
    expect(dataEnvelope(WorkspaceSubmissionDetail).parse(await teacherDetail.json()).data.gradingRuns[0]?.tests).toHaveLength(2);

    const studentDetail = await request(`/v1/enrollments/${EN_ID}/submissions/${SUB_ID}`, { headers: bearer(studentToken) }, serverEnv());
    expect(studentDetail.status).toBe(200);
    const studentDetailDto = dataEnvelope(StudentSubmissionDetail).parse(await studentDetail.json()).data;
    expect(studentDetailDto.publicTests).toHaveLength(1);
    expect(studentDetailDto.publicTests[0]?.testRef).toBe('tc-public');

    const otherStudentDetail = await request(`/v1/enrollments/${EN_ID}/submissions/${SUB_ID}`, { headers: bearer(teacherToken) }, serverEnv());
    expect(otherStudentDetail.status).toBe(404);

    // 8. Gradebook & Announcements
    const gb = await request(`/v1/workspaces/${WS_ID}/gradebook`, { headers: bearer(teacherToken) }, serverEnv());
    expect(gb.status).toBe(200);
    expect(dataEnvelope(WorkspaceGradebook).parse(await gb.json()).data.workspaceId).toBe(WS_ID);

    const ann = await request(`/v1/workspaces/${WS_ID}/publication/announcements`, { headers: bearer(studentToken) }, serverEnv());
    expect(ann.status).toBe(200);
    expect(AnnouncementPage.parse(await ann.json()).data).toHaveLength(1);

    expect(uuidToOpaqueId(SUB_ID)).toHaveLength(22);
  });
});
