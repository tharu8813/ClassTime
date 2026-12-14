'use strict';
// Main-process HTTP client for student online learning, progress, attempts, submissions,
// announcements, and student-scoped R2 storage (LEARNING_SUBMISSION_API_CONTRACT.md 1.1, 1.3, 1.4).
const { createHash, randomUUID } = require('node:crypto');
const { CloudError } = require('../errors.cjs');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const OPAQUE_ID_RE = /^[A-Za-z0-9_-]{1,200}$/;
const SHA256_RE = /^[a-f0-9]{64}$/;
const MAX_OBJECT_BYTES = 25_000_000;

const ALLOWED_STUDENT_PURPOSES = new Set(['student_draft', 'student_version', 'submission']);
const FORBIDDEN_PURPOSES = new Set(['private_material', 'test', 'publication_private', 'grading']);

function sha256Hex(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

function assertUuid(value, label = 'ID') {
  if (typeof value !== 'string' || !UUID_RE.test(value)) {
    throw new CloudError('invalid_request', { message: `${label} 형식이 올바르지 않습니다.` });
  }
  return value;
}

function assertOpaqueId(value, label = '객체 ID') {
  if (typeof value !== 'string' || !OPAQUE_ID_RE.test(value)) {
    throw new CloudError('invalid_request', { message: `${label} 형식이 올바르지 않습니다.` });
  }
  return value;
}

function validateStudentScope(purpose, scope) {
  if (!ALLOWED_STUDENT_PURPOSES.has(purpose)) {
    if (FORBIDDEN_PURPOSES.has(purpose)) {
      throw new CloudError('forbidden', { message: '교사 비공개 저장소 영역에는 접근할 수 없습니다.' });
    }
    throw new CloudError('invalid_request');
  }
  if (!scope || typeof scope !== 'object' || Array.isArray(scope)) {
    throw new CloudError('invalid_request');
  }
  const clean = {
    workspaceId: assertUuid(scope.workspaceId, '워크스페이스 ID'),
    enrollmentId: assertUuid(scope.enrollmentId, '수강 ID'),
    problemId: assertUuid(scope.problemId, '문제 ID')
  };
  if (purpose === 'submission') {
    clean.submissionId = assertUuid(scope.submissionId, '제출 ID');
  } else if (scope.submissionId !== undefined) {
    clean.submissionId = assertUuid(scope.submissionId, '제출 ID');
  }
  return clean;
}

const nonNegInt = value => (Number.isSafeInteger(value) && value >= 0 ? value : null);

function sanitizeProgressItem(raw) {
  if (!raw || typeof raw !== 'object') throw new CloudError('invalid_response');
  return {
    enrollmentId: typeof raw.enrollmentId === 'string' && UUID_RE.test(raw.enrollmentId) ? raw.enrollmentId : null,
    problemId: assertUuid(raw.problemId, '문제 ID'),
    snapshotId: typeof raw.snapshotId === 'string' && UUID_RE.test(raw.snapshotId) ? raw.snapshotId : null,
    state: typeof raw.state === 'string' ? raw.state : 'not_started',
    draftRevision: Number.isSafeInteger(raw.draftRevision) && raw.draftRevision >= 0 ? raw.draftRevision : 0,
    draftObjectId: typeof raw.draftObjectId === 'string' && OPAQUE_ID_RE.test(raw.draftObjectId) ? raw.draftObjectId : null,
    draftSha256: typeof raw.draftSha256 === 'string' && SHA256_RE.test(raw.draftSha256.toLowerCase()) ? raw.draftSha256.toLowerCase() : null,
    draftSizeBytes: Number.isSafeInteger(raw.draftSizeBytes) && raw.draftSizeBytes >= 0 ? raw.draftSizeBytes : null,
    activeSeconds: Number.isSafeInteger(raw.activeSeconds) && raw.activeSeconds >= 0 ? raw.activeSeconds : 0,
    // EnrollmentProgressItem / StudentProgressDetail: countedAttempts + attemptLimit (0 = unlimited).
    usedAttempts: nonNegInt(raw.countedAttempts ?? raw.usedAttempts),
    remainingAttempts: nonNegInt(raw.remainingAttempts)
      ?? (nonNegInt(raw.attemptLimit) > 0 && nonNegInt(raw.countedAttempts) !== null ? Math.max(0, raw.attemptLimit - raw.countedAttempts) : null),
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : null
  };
}

function filterPublicTestResults(tests) {
  if (!Array.isArray(tests)) return [];
  return tests
    .filter(item => item && typeof item === 'object' && item.visibility !== 'hidden')
    .map(item => ({
      testRef: typeof item.testRef === 'string' ? item.testRef : '',
      visibility: 'public',
      outcome: typeof item.outcome === 'string' ? item.outcome : 'unknown',
      earnedPoints: typeof item.earnedPoints === 'number' ? item.earnedPoints : null,
      maxPoints: typeof item.maxPoints === 'number' ? item.maxPoints : null,
      durationMs: typeof item.durationMs === 'number' ? item.durationMs : null,
      ...(typeof item.message === 'string' ? { message: item.message.slice(0, 500) } : {})
    }));
}

function sanitizeOfficialGrade(raw) {
  if (!raw || typeof raw !== 'object') return null;
  return {
    // OfficialGradeSummary: { gradeId, score, maxPoints, passed, source, recordedAt }.
    id: raw.gradeId ?? raw.id ?? null,
    score: typeof raw.score === 'number' ? raw.score : null,
    maxPoints: typeof raw.maxPoints === 'number' ? raw.maxPoints : null,
    passed: raw.passed === true,
    source: typeof raw.source === 'string' ? raw.source : null,
    gradedAt: typeof (raw.recordedAt ?? raw.gradedAt) === 'string' ? (raw.recordedAt ?? raw.gradedAt) : null
  };
}

function sanitizeFeedbackItem(raw) {
  if (!raw || typeof raw !== 'object') return null;
  return {
    id: typeof raw.id === 'string' ? raw.id : null,
    body: typeof raw.body === 'string' ? raw.body : '',
    filePath: typeof raw.filePath === 'string' ? raw.filePath : null,
    lineStart: Number.isSafeInteger(raw.lineStart) ? raw.lineStart : null,
    lineEnd: Number.isSafeInteger(raw.lineEnd) ? raw.lineEnd : null,
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : null
  };
}

function sanitizeResubmissionRequest(raw) {
  if (!raw || typeof raw !== 'object') return null;
  return {
    id: typeof raw.id === 'string' ? raw.id : null,
    // ResubmissionRequest has no status: closedAt + fulfilledBy decide it.
    status: typeof raw.status === 'string' ? raw.status : (raw.closedAt ? (raw.fulfilledBy ? 'fulfilled' : 'closed') : 'open'),
    message: typeof raw.message === 'string' ? raw.message : '',
    expiresAt: typeof raw.expiresAt === 'string' ? raw.expiresAt : null,
    createdAt: typeof (raw.requestedAt ?? raw.createdAt) === 'string' ? (raw.requestedAt ?? raw.createdAt) : null,
    closedAt: typeof raw.closedAt === 'string' ? raw.closedAt : null
  };
}

function sanitizeSubmissionSummary(raw) {
  if (!raw || typeof raw !== 'object') throw new CloudError('invalid_response');
  return {
    id: assertUuid(raw.id, '제출 ID'),
    problemId: assertUuid(raw.problemId, '문제 ID'),
    snapshotId: typeof raw.snapshotId === 'string' && UUID_RE.test(raw.snapshotId) ? raw.snapshotId : null,
    order: Number.isSafeInteger(raw.order) && raw.order > 0 ? raw.order : 1,
    submittedAt: typeof raw.submittedAt === 'string' ? raw.submittedAt : null,
    manifestObjectId: typeof raw.manifestObjectId === 'string' && OPAQUE_ID_RE.test(raw.manifestObjectId) ? raw.manifestObjectId : null,
    officialGrade: sanitizeOfficialGrade(raw.officialGrade),
    hasFeedback: raw.hasFeedback === true || (Number.isSafeInteger(raw.feedbackCount) && raw.feedbackCount > 0) || (Array.isArray(raw.feedback) && raw.feedback.length > 0),
    openResubmission: sanitizeResubmissionRequest(raw.openResubmission)
      || sanitizeResubmissionRequest((Array.isArray(raw.resubmissionRequests) ? raw.resubmissionRequests : []).find(r => r && !r.closedAt))
      || (raw.hasOpenResubmissionRequest === true ? { id: null, status: 'open', message: '', expiresAt: null, createdAt: null, closedAt: null } : null)
  };
}

function createLearningClient({ api, uuid = randomUUID } = {}) {
  if (!api) throw new TypeError('api client is required');

  // In-memory dedup cache scoped to (workspaceId:enrollmentId:problemId:purpose:sha256)
  const knownObjects = new Map();

  function scopeKey(scope, purpose) {
    return `${scope.workspaceId}:${scope.enrollmentId}:${scope.problemId}:${purpose}`;
  }

  async function reserveStudentUpload({ purpose, sizeBytes, sha256, scope, idempotencyKey = uuid(), signal } = {}) {
    if (!Number.isSafeInteger(sizeBytes) || sizeBytes < 0) throw new CloudError('invalid_request');
    if (sizeBytes > MAX_OBJECT_BYTES) throw new CloudError('file_too_large');
    if (typeof sha256 !== 'string' || !SHA256_RE.test(sha256.toLowerCase())) throw new CloudError('invalid_request');
    const cleanScope = validateStudentScope(purpose, scope);
    const res = await api.request('POST', '/v1/storage/uploads', {
      body: { purpose, sizeBytes, sha256: sha256.toLowerCase(), scope: cleanScope },
      idempotencyKey,
      signal
    });
    return res.data;
  }

  async function uploadStudentBody({ uploadId, buffer, signal } = {}) {
    assertOpaqueId(uploadId, '업로드 ID');
    const payload = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
    if (payload.length > MAX_OBJECT_BYTES) throw new CloudError('file_too_large');
    const res = await api.uploadBinary(`/v1/storage/uploads/${encodeURIComponent(uploadId)}`, payload, {
      contentType: 'application/octet-stream',
      signal
    });
    return res.data;
  }

  async function uploadStudentBlob({ purpose, buffer, scope, signal, skipDedup = false } = {}) {
    const payload = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
    if (payload.length > MAX_OBJECT_BYTES) throw new CloudError('file_too_large');
    const sha256 = sha256Hex(payload);
    const cleanScope = validateStudentScope(purpose, scope);
    const dedupKey = `${scopeKey(cleanScope, purpose)}:${sha256}`;

    if (!skipDedup && purpose !== 'submission' && knownObjects.has(dedupKey)) {
      return { objectId: knownObjects.get(dedupKey), sha256, sizeBytes: payload.length, status: 'ready', alreadyStored: true };
    }

    let reservation = await reserveStudentUpload({ purpose, sizeBytes: payload.length, sha256, scope: cleanScope, signal });
    if (reservation?.alreadyStored) {
      const objectId = reservation.objectId || reservation.uploadId;
      if (objectId && purpose !== 'submission') knownObjects.set(dedupKey, objectId);
      return { objectId, sha256, sizeBytes: payload.length, status: 'ready', alreadyStored: true };
    }

    const doPut = async uploadId => {
      const stored = await uploadStudentBody({ uploadId, buffer: payload, signal });
      if (stored?.sha256 && stored.sha256.toLowerCase() !== sha256) throw new CloudError('integrity_mismatch');
      if (stored?.objectId && purpose !== 'submission') knownObjects.set(dedupKey, stored.objectId);
      return { ...stored, sha256, sizeBytes: payload.length, alreadyStored: false };
    };

    try {
      return await doPut(reservation.uploadId);
    } catch (error) {
      if (error instanceof CloudError && error.code === 'gone') {
        reservation = await reserveStudentUpload({ purpose, sizeBytes: payload.length, sha256, scope: cleanScope, signal });
        if (reservation?.alreadyStored) {
          const objectId = reservation.objectId || reservation.uploadId;
          if (objectId && purpose !== 'submission') knownObjects.set(dedupKey, objectId);
          return { objectId, sha256, sizeBytes: payload.length, status: 'ready', alreadyStored: true };
        }
        return doPut(reservation.uploadId);
      }
      throw error;
    }
  }

  async function downloadStudentBlob({ objectId, expectedSha256 = null, signal } = {}) {
    assertOpaqueId(objectId, '객체 ID');
    if (expectedSha256 !== null && (typeof expectedSha256 !== 'string' || !SHA256_RE.test(expectedSha256.toLowerCase()))) {
      throw new CloudError('invalid_request');
    }
    const res = await api.downloadBinary(`/v1/storage/objects/${encodeURIComponent(objectId)}`, {
      signal,
      maxBytes: MAX_OBJECT_BYTES
    });
    const actualSha256 = sha256Hex(res.buffer);
    if (expectedSha256 && actualSha256 !== expectedSha256.toLowerCase()) {
      throw new CloudError('integrity_mismatch');
    }
    const etagHash = typeof res.etag === 'string' ? res.etag.replace(/^"|"$/g, '').trim().toLowerCase() : '';
    if (SHA256_RE.test(etagHash) && actualSha256 !== etagHash) {
      throw new CloudError('integrity_mismatch');
    }
    return { buffer: res.buffer, sha256: actualSha256, sizeBytes: res.buffer.length, etag: res.etag };
  }

  async function listProgress({ enrollmentId, signal } = {}) {
    const id = assertUuid(enrollmentId, '수강 ID');
    const res = await api.request('GET', `/v1/enrollments/${encodeURIComponent(id)}/progress`, { signal });
    const rawItems = Array.isArray(res.data) ? res.data : (Array.isArray(res.data?.items) ? res.data.items : []);
    return rawItems.map(sanitizeProgressItem);
  }

  async function getProblemProgress({ enrollmentId, problemId, signal } = {}) {
    const eId = assertUuid(enrollmentId, '수강 ID');
    const pId = assertUuid(problemId, '문제 ID');
    const res = await api.request('GET', `/v1/enrollments/${encodeURIComponent(eId)}/progress/${encodeURIComponent(pId)}`, { signal });
    return sanitizeProgressItem(res.data);
  }

  async function putProblemProgress({ enrollmentId, problemId, body, ifMatch, signal } = {}) {
    const eId = assertUuid(enrollmentId, '수강 ID');
    const pId = assertUuid(problemId, '문제 ID');
    const res = await api.request('PUT', `/v1/enrollments/${encodeURIComponent(eId)}/progress/${encodeURIComponent(pId)}`, {
      body,
      ifMatch: ifMatch === undefined || ifMatch === null ? '0' : String(ifMatch),
      signal
    });
    return sanitizeProgressItem(res.data);
  }

  async function recordAttempt({ enrollmentId, body, idempotencyKey = uuid(), signal } = {}) {
    const eId = assertUuid(enrollmentId, '수강 ID');
    const res = await api.request('POST', `/v1/enrollments/${encodeURIComponent(eId)}/attempts`, {
      body,
      idempotencyKey,
      signal
    });
    return res.data || {};
  }

  async function createSubmission({ enrollmentId, body, idempotencyKey = uuid(), signal } = {}) {
    const eId = assertUuid(enrollmentId, '수강 ID');
    const res = await api.request('POST', `/v1/enrollments/${encodeURIComponent(eId)}/submissions`, {
      body,
      idempotencyKey,
      signal
    });
    return sanitizeSubmissionSummary(res.data);
  }

  async function listSubmissions({ enrollmentId, problemId, limit, cursor, signal } = {}) {
    const eId = assertUuid(enrollmentId, '수강 ID');
    const params = new URLSearchParams();
    if (problemId !== undefined && problemId !== null) params.set('problemId', assertUuid(problemId, '문제 ID'));
    if (limit !== undefined && limit !== null) {
      if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw new CloudError('invalid_request');
      params.set('limit', String(limit));
    }
    if (cursor !== undefined && cursor !== null && String(cursor) !== '') {
      if (typeof cursor !== 'string' || cursor.length > 200) throw new CloudError('invalid_request');
      params.set('cursor', cursor);
    }
    const qs = params.toString();
    const res = await api.request('GET', `/v1/enrollments/${encodeURIComponent(eId)}/submissions${qs ? `?${qs}` : ''}`, { signal });
    const rawItems = Array.isArray(res.data) ? res.data : (Array.isArray(res.data?.items) ? res.data.items : []);
    const items = rawItems.map(sanitizeSubmissionSummary);
    const page = res.page && typeof res.page === 'object'
      ? { nextCursor: res.page.nextCursor ?? null, hasMore: res.page.hasMore === true }
      : { nextCursor: null, hasMore: false };
    return { items, page };
  }

  async function getSubmissionDetail({ enrollmentId, submissionId, signal } = {}) {
    const eId = assertUuid(enrollmentId, '수강 ID');
    const sId = assertUuid(submissionId, '제출 ID');
    const res = await api.request('GET', `/v1/enrollments/${encodeURIComponent(eId)}/submissions/${encodeURIComponent(sId)}`, { signal });
    const data = res.data;
    if (!data || typeof data !== 'object') throw new CloudError('invalid_response');
    const submission = sanitizeSubmissionSummary(data.submission || data);
    const publicTests = filterPublicTestResults(data.publicTests ?? data.testResults);
    const feedback = Array.isArray(data.feedback) ? data.feedback.map(sanitizeFeedbackItem).filter(Boolean) : [];
    const resubmissionRequest = sanitizeResubmissionRequest(data.resubmissionRequest ?? data.openResubmission)
      || sanitizeResubmissionRequest((Array.isArray(data.resubmissionRequests) ? data.resubmissionRequests : []).find(r => r && !r.closedAt));
    return {
      submission,
      manifestObjectId: data.manifestObjectId || submission.manifestObjectId || null,
      publicTests,
      feedback,
      resubmissionRequest
    };
  }

  async function listAnnouncements({ cloudWorkspaceId, limit, cursor, signal } = {}) {
    const wsId = assertUuid(cloudWorkspaceId, '워크스페이스 ID');
    const params = new URLSearchParams();
    if (limit !== undefined && limit !== null) {
      if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw new CloudError('invalid_request');
      params.set('limit', String(limit));
    }
    if (cursor !== undefined && cursor !== null && String(cursor) !== '') {
      if (typeof cursor !== 'string' || cursor.length > 200) throw new CloudError('invalid_request');
      params.set('cursor', cursor);
    }
    const qs = params.toString();
    const res = await api.request('GET', `/v1/workspaces/${encodeURIComponent(wsId)}/publication/announcements${qs ? `?${qs}` : ''}`, { signal });
    const rawItems = Array.isArray(res.data) ? res.data : (Array.isArray(res.data?.items) ? res.data.items : []);
    const items = rawItems
      .filter(item => item && typeof item === 'object')
      .map(item => ({
        id: typeof item.id === 'string' ? item.id : '',
        title: typeof item.title === 'string' ? item.title.slice(0, 200) : '',
        body: typeof item.body === 'string' ? item.body : '',
        createdAt: typeof item.createdAt === 'string' ? item.createdAt : null
      }));
    const page = res.page && typeof res.page === 'object'
      ? { nextCursor: res.page.nextCursor ?? null, hasMore: res.page.hasMore === true }
      : { nextCursor: null, hasMore: false };
    return { items, page };
  }

  // ---- 실시간 학습 현황 (docs/backend/LIVE_LEARNING_MONITOR.md) ---------------------------------------------
  // 접속 상태는 수강 ID·세션 ID·현재 문제 ID만 보낸다. 키 입력·화면·다른 프로그램 정보는 보내지 않는다.
  async function putPresence({ enrollmentId, sessionId, problemId = null, closing = false, signal } = {}) {
    const eId = assertUuid(enrollmentId, '수강 ID');
    const body = { sessionId: assertUuid(sessionId, '세션 ID'), problemId: problemId ? assertUuid(problemId, '문제 ID') : null, ...(closing ? { closing: true } : {}) };
    const res = await api.request('PUT', `/v1/enrollments/${encodeURIComponent(eId)}/presence`, { body, signal });
    const data = res.data || {};
    const marker = typeof data.latestLiveGradeId === 'string' && /^[1-9][0-9]{0,18}$/.test(data.latestLiveGradeId) ? data.latestLiveGradeId : null;
    return {
      accepted: data.accepted === true,
      otherSessionActive: data.otherSessionActive === true,
      lastSeenAt: typeof data.lastSeenAt === 'string' ? data.lastSeenAt : null,
      heartbeatSeconds: Number.isInteger(data.heartbeatSeconds) ? data.heartbeatSeconds : 25,
      offlineAfterSeconds: Number.isInteger(data.offlineAfterSeconds) ? data.offlineAfterSeconds : 75,
      latestLiveGradeId: marker
    };
  }

  async function listLiveGrades({ enrollmentId, signal } = {}) {
    const eId = assertUuid(enrollmentId, '수강 ID');
    const res = await api.request('GET', `/v1/enrollments/${encodeURIComponent(eId)}/live-grades`, { signal });
    const items = Array.isArray(res.data?.items) ? res.data.items : [];
    return items.filter(item => item && UUID_RE.test(item.problemId || '') && /^[1-9][0-9]{0,18}$/.test(item.gradeId || '')).map(item => ({
      problemId: item.problemId,
      gradeId: item.gradeId,
      passed: item.passed === true,
      score: Number.isFinite(item.score) ? item.score : 0,
      maxPoints: Number.isFinite(item.maxPoints) ? item.maxPoints : null,
      reason: typeof item.reason === 'string' ? item.reason.slice(0, 2000) : '',
      feedback: typeof item.feedback === 'string' ? item.feedback.slice(0, 20000) : '',
      reviewedRevision: Number.isInteger(item.reviewedRevision) ? item.reviewedRevision : null,
      currentRevision: Number.isInteger(item.currentRevision) ? item.currentRevision : null,
      recordedAt: typeof item.recordedAt === 'string' ? item.recordedAt : null
    }));
  }

  function clearKnownObjects() {
    knownObjects.clear();
  }

  return {
    uploadStudentBlob,
    downloadStudentBlob,
    listProgress,
    getProblemProgress,
    putProblemProgress,
    recordAttempt,
    createSubmission,
    listSubmissions,
    getSubmissionDetail,
    listAnnouncements,
    putPresence,
    listLiveGrades,
    clearKnownObjects
  };
}

module.exports = {
  createLearningClient,
  filterPublicTestResults,
  sha256Hex,
  UUID_RE,
  OPAQUE_ID_RE,
  SHA256_RE,
  ALLOWED_STUDENT_PURPOSES,
  FORBIDDEN_PURPOSES
};
