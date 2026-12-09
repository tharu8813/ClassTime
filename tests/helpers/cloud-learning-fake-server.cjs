'use strict';
// Fake ClassTime Student Online Learning + Submission + R2 Storage Worker server on 127.0.0.1
// for Phase 6B tests (LEARNING_SUBMISSION_API_CONTRACT.md 1.1, 1.3, 1.4, 2.1-2.3).
const http = require('node:http');
const crypto = require('node:crypto');
const { fakeJwt, USER } = require('./cloud-fake-server.cjs');

const STUDENT_ONE = USER;
const STUDENT_TWO = Object.freeze({
  id: '22222222-3333-4444-8555-666666666666',
  email: 'student2@example.test',
  password: 'second student secret'
});

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function makeUuid() {
  return crypto.randomUUID();
}

async function startFakeLearningCloud(options = {}) {
  const state = {
    accessTokens: new Map(),
    enrollments: new Map(), // enrollmentId -> { id, workspaceId, studentId, snapshotId, problems: [...] }
    progress: new Map(), // `${enrollmentId}:${problemId}` -> { enrollmentId, problemId, snapshotId, state, draftRevision, draftObjectId, draftSha256, draftSizeBytes, activeSeconds, updatedAt }
    attempts: new Map(), // `${enrollmentId}:${problemId}` -> { used, limit, items: [] }
    submissions: new Map(), // submissionId -> { id, enrollmentId, problemId, snapshotId, order, submittedAt, manifestObjectId, officialGrade, publicTests, hiddenTests, feedback, openResubmission }
    announcements: new Map(), // workspaceId -> [...]
    objects: new Map(), // objectId -> { objectId, purpose, scope, sha256, buffer }
    reservations: new Map(), // uploadId -> { uploadId, objectId, purpose, scope, sha256, sizeBytes }
    idempotency: new Map(), // `${userId}:${method}:${path}:${key}` -> { status, body }
    calls: [],
    uploadCount: 0,
    faults: {
      forceOffline: false,
      forceStatusOnce: null,
      forceStatusQueue: [],
      dropAfterSubmissionCommitOnce: false
    },
    ...options
  };

  function issue(user = STUDENT_ONE) {
    const accessToken = fakeJwt({ sub: user.id, role: 'authenticated', exp: Math.floor(Date.now() / 1000) + 3600 });
    state.accessTokens.set(accessToken, { userId: user.id, email: user.email });
    return {
      access_token: accessToken,
      token_type: 'bearer',
      expires_in: 3600,
      user: { id: user.id, email: user.email }
    };
  }

  function seedEnrollment({
    enrollmentId = makeUuid(),
    workspaceId = makeUuid(),
    snapshotId = makeUuid(),
    studentId = STUDENT_ONE.id,
    problems = []
  } = {}) {
    state.enrollments.set(enrollmentId, {
      id: enrollmentId,
      workspaceId,
      snapshotId,
      studentId,
      problems
    });
    return state.enrollments.get(enrollmentId);
  }

  function sendJson(res, status, payload, headers = {}) {
    const text = JSON.stringify(payload);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'ClassTime-Api-Version': '1.0',
      ...headers
    });
    res.end(text);
  }

  function sendError(res, status, code, message, details = undefined) {
    return sendJson(res, status, {
      error: {
        code,
        message,
        requestId: makeUuid(),
        ...(details !== undefined ? { details } : {})
      }
    });
  }

  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const rawBody = Buffer.concat(chunks);
    const url = new URL(req.url, 'http://127.0.0.1');

    state.calls.push({
      method: req.method,
      path: url.pathname + url.search,
      headers: req.headers,
      bodySize: rawBody.length
    });

    if (state.faults.forceOffline) {
      req.socket.destroy();
      return;
    }

    if (state.faults.forceStatusOnce) {
      const fault = state.faults.forceStatusOnce;
      state.faults.forceStatusOnce = null;
      return sendError(res, fault.status, fault.code, fault.message || '강제 오류', fault.details);
    }

    if (Array.isArray(state.faults.forceStatusQueue) && state.faults.forceStatusQueue.length > 0) {
      const fault = state.faults.forceStatusQueue.shift();
      return sendError(res, fault.status, fault.code, fault.message || '강제 오류', fault.details);
    }

    const authHeader = String(req.headers.authorization || '');
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';
    const session = state.accessTokens.get(token);
    if (!session) {
      return sendError(res, 401, 'unauthorized', '인증이 필요합니다.');
    }

    // Storage: POST /v1/storage/uploads
    if (req.method === 'POST' && url.pathname === '/v1/storage/uploads') {
      const body = JSON.parse(rawBody.toString('utf8'));
      if (['private_material', 'test', 'publication_private', 'grading'].includes(body.purpose)) {
        return sendError(res, 403, 'storage_scope_violation', '접근 권한이 없습니다.', [{ field: 'purpose', issue: 'storage_scope_violation' }]);
      }
      const uploadId = `up_${crypto.randomBytes(6).toString('hex')}`;
      const objectId = `obj_${crypto.randomBytes(6).toString('hex')}`;
      state.reservations.set(uploadId, {
        uploadId,
        objectId,
        purpose: body.purpose,
        scope: body.scope,
        sha256: body.sha256,
        sizeBytes: body.sizeBytes
      });
      return sendJson(res, 201, {
        data: { uploadId, objectId, alreadyStored: false }
      });
    }

    // Storage: PUT /v1/storage/uploads/:uploadId
    const putUploadMatch = /^\/v1\/storage\/uploads\/([^/]+)$/.exec(url.pathname);
    if (req.method === 'PUT' && putUploadMatch) {
      const uploadId = decodeURIComponent(putUploadMatch[1]);
      const reservation = state.reservations.get(uploadId);
      if (!reservation) return sendError(res, 404, 'not_found', '업로드 예약을 찾을 수 없습니다.');
      const actualHash = sha256(rawBody);
      if (actualHash !== reservation.sha256) {
        return sendError(res, 400, 'invalid_request', 'SHA-256 해시가 일치하지 않습니다.');
      }
      state.uploadCount++;
      state.objects.set(reservation.objectId, {
        objectId: reservation.objectId,
        purpose: reservation.purpose,
        scope: reservation.scope,
        sha256: actualHash,
        buffer: rawBody
      });
      return sendJson(res, 200, {
        data: { objectId: reservation.objectId, sha256: actualHash, sizeBytes: rawBody.length, status: 'ready' }
      });
    }

    // Storage: GET /v1/storage/objects/:objectId
    const getObjectMatch = /^\/v1\/storage\/objects\/([^/]+)$/.exec(url.pathname);
    if (req.method === 'GET' && getObjectMatch) {
      const objectId = decodeURIComponent(getObjectMatch[1]);
      const obj = state.objects.get(objectId);
      if (!obj) return sendError(res, 404, 'not_found', '객체를 찾을 수 없습니다.');
      if (['private_material', 'test', 'publication_private', 'grading'].includes(obj.purpose)) {
        return sendError(res, 403, 'forbidden', '교사 비공개 객체입니다.');
      }
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(obj.buffer.length),
        ETag: `"${obj.sha256}"`
      });
      res.end(obj.buffer);
      return;
    }

    // Announcements: GET /v1/workspaces/:wsId/publication/announcements
    const annMatch = /^\/v1\/workspaces\/([^/]+)\/publication\/announcements$/.exec(url.pathname);
    if (req.method === 'GET' && annMatch) {
      const wsId = decodeURIComponent(annMatch[1]);
      const items = state.announcements.get(wsId) || [];
      return sendJson(res, 200, { data: items, page: { nextCursor: null, hasMore: false } });
    }

    // Lesson metadata: GET /v1/enrollments/:id/lesson
    const lessonMatch = /^\/v1\/enrollments\/([^/]+)\/lesson$/.exec(url.pathname);
    if (req.method === 'GET' && lessonMatch) {
      const enrollment = state.enrollments.get(decodeURIComponent(lessonMatch[1]));
      if (!enrollment || enrollment.studentId !== session.userId) return sendError(res, 404, 'not_found', '수강 정보를 찾을 수 없습니다.');
      return sendJson(res, 200, {
        data: {
          enrollmentId: enrollment.id,
          snapshotId: enrollment.snapshotId,
          versionNumber: 1,
          manifestObjectId: 'man_stub',
          manifestSha256: 'a'.repeat(64),
          problems: enrollment.problems
        }
      });
    }

    // Progress list: GET /v1/enrollments/:id/progress
    const progressListMatch = /^\/v1\/enrollments\/([^/]+)\/progress$/.exec(url.pathname);
    if (req.method === 'GET' && progressListMatch) {
      const eId = decodeURIComponent(progressListMatch[1]);
      const enrollment = state.enrollments.get(eId);
      if (!enrollment || enrollment.studentId !== session.userId) return sendError(res, 404, 'not_found', '수강 정보를 찾을 수 없습니다.');
      const items = [];
      for (const [key, val] of state.progress.entries()) {
        if (key.startsWith(`${eId}:`)) items.push(val);
      }
      return sendJson(res, 200, { data: items });
    }

    // Progress single: GET/PUT /v1/enrollments/:id/progress/:problemId
    const progressMatch = /^\/v1\/enrollments\/([^/]+)\/progress\/([^/]+)$/.exec(url.pathname);
    if (progressMatch) {
      const eId = decodeURIComponent(progressMatch[1]);
      const pId = decodeURIComponent(progressMatch[2]);
      const enrollment = state.enrollments.get(eId);
      if (!enrollment || enrollment.studentId !== session.userId) return sendError(res, 404, 'not_found', '수강 정보를 찾을 수 없습니다.');
      const key = `${eId}:${pId}`;
      const existing = state.progress.get(key) || {
        enrollmentId: eId,
        problemId: pId,
        snapshotId: enrollment.snapshotId,
        state: 'not_started',
        draftRevision: 0,
        draftObjectId: null,
        draftSha256: null,
        draftSizeBytes: null,
        activeSeconds: 0,
        updatedAt: new Date().toISOString()
      };

      if (req.method === 'GET') {
        return sendJson(res, 200, { data: existing });
      }
      if (req.method === 'PUT') {
        const ifMatch = String(req.headers['if-match'] || '').replace(/"/g, '');
        const expected = ifMatch === '' ? 0 : Number(ifMatch);
        if (expected !== existing.draftRevision) {
          return sendError(res, 409, 'revision_conflict', '다른 곳에서 먼저 바뀌었습니다.', {
            currentRevision: existing.draftRevision
          });
        }
        const body = JSON.parse(rawBody.toString('utf8'));
        const obj = body.draftObjectId ? state.objects.get(body.draftObjectId) : null;
        const next = {
          enrollmentId: eId,
          problemId: pId,
          snapshotId: body.snapshotId || enrollment.snapshotId,
          state: body.state || 'in_progress',
          draftRevision: existing.draftRevision + 1,
          draftObjectId: body.draftObjectId || null,
          draftSha256: obj?.sha256 || null,
          draftSizeBytes: obj?.buffer?.length || null,
          activeSeconds: (existing.activeSeconds || 0) + (body.activeSeconds || 0),
          updatedAt: new Date().toISOString()
        };
        state.progress.set(key, next);
        return sendJson(res, 200, { data: next }, { ETag: `"${next.draftRevision}"` });
      }
    }

    // Attempts: POST /v1/enrollments/:id/attempts
    const attemptsMatch = /^\/v1\/enrollments\/([^/]+)\/attempts$/.exec(url.pathname);
    if (req.method === 'POST' && attemptsMatch) {
      const eId = decodeURIComponent(attemptsMatch[1]);
      const enrollment = state.enrollments.get(eId);
      if (!enrollment || enrollment.studentId !== session.userId) return sendError(res, 404, 'not_found', '수강 정보를 찾을 수 없습니다.');
      const idemKey = req.headers['idempotency-key'];
      if (!idemKey) return sendError(res, 400, 'invalid_request', 'Idempotency-Key 필수');
      const cacheKey = `${session.userId}:POST:${url.pathname}:${idemKey}`;
      if (state.idempotency.has(cacheKey)) {
        const cached = state.idempotency.get(cacheKey);
        return sendJson(res, 200, cached.body);
      }

      const body = JSON.parse(rawBody.toString('utf8'));
      // Mirrors ProblemAttemptCreate (strict): snapshotId is required by the real Worker.
      if (typeof body.snapshotId !== 'string' || !body.snapshotId) return sendError(res, 400, 'invalid_request', 'snapshotId 필수', [{ field: 'snapshotId', issue: 'required' }]);
      const pMeta = enrollment.problems.find(p => p.problemId === body.problemId);
      const limit = Number.isSafeInteger(pMeta?.attemptLimit) ? pMeta.attemptLimit : 3;
      const attKey = `${eId}:${body.problemId}`;
      const record = state.attempts.get(attKey) || { used: 0, limit, items: [] };
      if (!body.practice && record.used >= record.limit) {
        return sendError(res, 422, 'limit_exceeded', '정답 확인 횟수를 초과했습니다.', [{ field: 'attemptLimit', issue: 'attempt_limit' }]);
      }
      if (!body.practice) record.used++;
      record.items.push({ ...body, idempotencyKey: idemKey });
      state.attempts.set(attKey, record);
      const payload = { data: { id: makeUuid(), remainingAttempts: Math.max(0, record.limit - record.used) } };
      state.idempotency.set(cacheKey, { status: 201, body: payload });
      return sendJson(res, 201, payload);
    }

    // Submissions list / create: GET/POST /v1/enrollments/:id/submissions
    const subsMatch = /^\/v1\/enrollments\/([^/]+)\/submissions$/.exec(url.pathname);
    if (subsMatch) {
      const eId = decodeURIComponent(subsMatch[1]);
      const enrollment = state.enrollments.get(eId);
      if (!enrollment || enrollment.studentId !== session.userId) return sendError(res, 404, 'not_found', '수강 정보를 찾을 수 없습니다.');

      if (req.method === 'GET') {
        const pFilter = url.searchParams.get('problemId');
        const items = [];
        for (const sub of state.submissions.values()) {
          if (sub.enrollmentId !== eId) continue;
          if (pFilter && sub.problemId !== pFilter) continue;
          items.push({
            id: sub.id,
            problemId: sub.problemId,
            snapshotId: sub.snapshotId,
            order: sub.order,
            submittedAt: sub.submittedAt,
            manifestObjectId: sub.manifestObjectId,
            officialGrade: sub.officialGrade || null,
            hasFeedback: Array.isArray(sub.feedback) && sub.feedback.length > 0,
            openResubmission: sub.openResubmission || null
          });
        }
        return sendJson(res, 200, { data: items, page: { nextCursor: null, hasMore: false } });
      }

      if (req.method === 'POST') {
        const idemKey = req.headers['idempotency-key'];
        if (!idemKey) return sendError(res, 400, 'invalid_request', 'Idempotency-Key 필수');
        const cacheKey = `${session.userId}:POST:${url.pathname}:${idemKey}`;
        const reqBodyHash = sha256(rawBody);
        if (state.idempotency.has(cacheKey)) {
          const cached = state.idempotency.get(cacheKey);
          if (cached.bodyHash && cached.bodyHash !== reqBodyHash) {
            return sendError(res, 409, 'idempotency_conflict', '같은 요청이 다른 내용으로 이미 처리되었습니다.');
          }
          return sendJson(res, 200, cached.body);
        }

        const body = JSON.parse(rawBody.toString('utf8'));
        // Same rule as private.guard_manifest_scope: a submission manifest may only depend on student_draft objects
        // (plus published files); a source file uploaded as purpose 'submission' is rejected.
        for (const childId of body.childObjectIds || []) {
          const child = state.objects.get(childId);
          if (child && child.purpose !== 'student_draft') {
            return sendError(res, 403, 'forbidden', '이 작업을 할 권한이 없습니다.', [{ field: '', issue: 'storage_scope_violation' }]);
          }
        }
        const pMeta = enrollment.problems.find(p => p.problemId === body.problemId);
        const existingSubs = [...state.submissions.values()].filter(s => s.enrollmentId === eId && s.problemId === body.problemId);
        const hasOpenResubmission = existingSubs.some(s => s.openResubmission && s.openResubmission.status === 'open');
        if (pMeta?.dueAt && Date.now() > Date.parse(pMeta.dueAt) && !hasOpenResubmission) {
          return sendError(res, 403, 'forbidden', '제출 마감이 지났습니다.', [{ field: 'dueAt', issue: 'deadline_passed' }]);
        }

        // Auto-close any open resubmission request when resubmitted
        for (const s of existingSubs) {
          if (s.openResubmission && s.openResubmission.status === 'open') {
            s.openResubmission = { ...s.openResubmission, status: 'completed', closedAt: new Date().toISOString() };
          }
        }

        const sub = {
          id: makeUuid(),
          enrollmentId: eId,
          problemId: body.problemId,
          snapshotId: body.snapshotId || enrollment.snapshotId,
          order: existingSubs.length + 1,
          submittedAt: new Date().toISOString(),
          manifestObjectId: body.manifestObjectId,
          officialGrade: null,
          publicTests: [],
          hiddenTests: [],
          feedback: [],
          openResubmission: null
        };
        state.submissions.set(sub.id, sub);
        const payload = {
          data: {
            id: sub.id,
            problemId: sub.problemId,
            snapshotId: sub.snapshotId,
            submittedAt: sub.submittedAt,
            order: sub.order,
            manifestObjectId: sub.manifestObjectId,
            officialGrade: null
          }
        };
        state.idempotency.set(cacheKey, { status: 201, bodyHash: reqBodyHash, body: payload });
        if (state.faults.dropAfterSubmissionCommitOnce) {
          state.faults.dropAfterSubmissionCommitOnce = false;
          state.faults.forceOffline = true;
          req.socket.destroy();
          return;
        }
        return sendJson(res, 201, payload);
      }
    }

    // Submission detail: GET /v1/enrollments/:id/submissions/:subId
    const subDetailMatch = /^\/v1\/enrollments\/([^/]+)\/submissions\/([^/]+)$/.exec(url.pathname);
    if (req.method === 'GET' && subDetailMatch) {
      const eId = decodeURIComponent(subDetailMatch[1]);
      const sId = decodeURIComponent(subDetailMatch[2]);
      const enrollment = state.enrollments.get(eId);
      if (!enrollment || enrollment.studentId !== session.userId) return sendError(res, 404, 'not_found', '수강 정보를 찾을 수 없습니다.');
      const sub = state.submissions.get(sId);
      if (!sub || sub.enrollmentId !== eId) return sendError(res, 404, 'not_found', '제출을 찾을 수 없습니다.');
      return sendJson(res, 200, {
        data: {
          submission: {
            id: sub.id,
            problemId: sub.problemId,
            snapshotId: sub.snapshotId,
            order: sub.order,
            submittedAt: sub.submittedAt,
            manifestObjectId: sub.manifestObjectId,
            officialGrade: sub.officialGrade
          },
          publicTests: sub.publicTests || [],
          feedback: sub.feedback || [],
          resubmissionRequest: sub.openResubmission || null
        }
      });
    }

    return sendError(res, 404, 'not_found', '지원하지 않는 경로입니다.');
  });

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    state,
    issue,
    seedEnrollment,
    close: () => new Promise(resolve => server.close(resolve))
  };
}

module.exports = {
  startFakeLearningCloud,
  STUDENT_ONE,
  STUDENT_TWO,
  sha256
};
