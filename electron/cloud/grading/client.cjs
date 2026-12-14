'use strict';
// Teacher grading API client (docs/backend/LEARNING_SUBMISSION_API_CONTRACT.md 1.2, 2.4).
// Every response is reduced to an allowlisted shape: student e-mail, user ids and tokens never leave this module.
const { randomUUID } = require('node:crypto');
const { CloudError } = require('../errors.cjs');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const OPAQUE_ID = /^[A-Za-z0-9_-]{1,200}$/;
const SHA256 = /^[a-f0-9]{64}$/;
const BATCH_LIMIT = 25;
// 미제출 / 제출 완료(채점 전) / 채점 대기(실패·재채점 필요) / 채점 완료
const SUBMISSION_STATUSES = Object.freeze(['not_submitted', 'submitted', 'pending', 'graded']);
// GET /v1/workspaces/{wsId}/submissions `sort`: the server sorts the whole filtered list and pages it with a
// keyset cursor, so the desktop never sorts one page locally.
const SUBMISSION_SORTS = Object.freeze(['submitted_desc', 'submitted_asc', 'student', 'problem', 'score_desc', 'score_asc']);
const TEST_OUTCOMES = new Set(['passed', 'failed', 'skipped', 'error']);

function assertUuid(value) {
  if (typeof value !== 'string' || !UUID.test(value)) throw new CloudError('invalid_request');
  return value;
}
const optionalUuid = value => (value === undefined || value === null || value === '' ? undefined : assertUuid(value));
const num = value => (value === null || value === undefined || value === '' || !Number.isFinite(Number(value)) ? null : Number(value));
const int = value => { const n = num(value); return n === null ? null : Math.trunc(n); };
const text = (value, max = 500) => (typeof value === 'string' ? value.slice(0, max) : null);
const iso = value => (typeof value === 'string' && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null);
const bool = value => value === true;
const uuidOrNull = value => (typeof value === 'string' && UUID.test(value) ? value : null);
const opaqueOrNull = value => (typeof value === 'string' && OPAQUE_ID.test(value) ? value : null);
const shaOrNull = value => (typeof value === 'string' && SHA256.test(value) ? value : null);
const list = value => (Array.isArray(value) ? value : []);
const displayName = value => (typeof value === 'string' && value.trim() ? value.trim().slice(0, 100) : '이름 없음');

function query(params = {}) {
  const parts = [];
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`);
  }
  return parts.length ? `?${parts.join('&')}` : '';
}

// Contract enums (packages/api-contract/src/learning.ts WorkspaceSubmissionStatus) → desktop status names used by the
// Editor UI and the CSV labels. Requests map back with STATUS_TO_API.
const STATUS_FROM_API = Object.freeze({ unsubmitted: 'not_submitted', submitted: 'submitted', pending_grading: 'pending', graded: 'graded' });
const STATUS_TO_API = Object.freeze({ not_submitted: 'unsubmitted', submitted: 'submitted', pending: 'pending_grading', graded: 'graded' });
const gradeId = value => (Number.isInteger(value) && value > 0 ? value : null);
const gradeRevision = value => typeof value === 'string' && /^(0|[1-9][0-9]{0,18})$/.test(value) && BigInt(value) <= 9223372036854775807n;
function reviewGradeSnapshot(raw) {
  if (raw.gradeRevision === undefined && raw.gradeCellOfficial === undefined) return {};
  if (!gradeRevision(raw.gradeRevision)) throw new CloudError('invalid_response');
  const g = raw.gradeCellOfficial;
  if (g !== null && (!g || !uuidOrNull(g.submissionId) || typeof g.score !== 'number' || !Number.isFinite(g.score) || g.score < 0 ||
    typeof g.maxPoints !== 'number' || !Number.isFinite(g.maxPoints) || g.maxPoints < 0 || typeof g.passed !== 'boolean')) throw new CloudError('invalid_response');
  return { gradeRevision: raw.gradeRevision, gradeCellOfficial: g === null ? null : {
    submissionId: g.submissionId, score: g.score, maxPoints: g.maxPoints, passed: g.passed
  } };
}

function sanitizeResubmission(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const closedAt = iso(raw.closedAt);
  const fulfilled = Boolean(closedAt && uuidOrNull(raw.fulfilledBy));
  return {
    id: uuidOrNull(raw.id),
    submissionId: uuidOrNull(raw.submissionId),
    message: text(raw.message, 1000) || '',
    status: closedAt ? (fulfilled ? 'fulfilled' : 'closed') : 'open',
    expiresAt: iso(raw.expiresAt),
    createdAt: iso(raw.requestedAt),
    closedAt,
    fulfilledAt: fulfilled ? closedAt : null
  };
}

function sanitizeFeedback(raw) {
  if (!raw || typeof raw !== 'object') return null;
  return {
    id: uuidOrNull(raw.id),
    submissionId: uuidOrNull(raw.submissionId),
    body: text(raw.body, 5000) || '',
    filePath: text(raw.filePath, 260),
    lineStart: int(raw.lineStart),
    lineEnd: int(raw.lineEnd),
    authorName: null,
    createdAt: iso(raw.createdAt)
  };
}

// OfficialGrade (full row) and OfficialGradeSummary (gradeId) share one desktop shape.
function sanitizeGrade(raw) {
  if (!raw || typeof raw !== 'object') return null;
  return {
    id: gradeId(raw.id ?? raw.gradeId),
    submissionId: uuidOrNull(raw.submissionId),
    source: ['verified_run', 'manual'].includes(raw.source) ? raw.source : 'verified_run',
    score: num(raw.score),
    maxPoints: num(raw.maxPoints),
    passed: raw.passed === true ? true : raw.passed === false ? false : null,
    reason: text(raw.reason, 500),
    gradingRunId: uuidOrNull(raw.gradingRunId),
    createdAt: iso(raw.recordedAt)
  };
}

function sanitizeTestResult(raw, gradingRunId = null) {
  if (!raw || typeof raw !== 'object') return null;
  return {
    testRef: text(raw.testRef, 200) || '',
    visibility: raw.visibility === 'hidden' ? 'hidden' : 'public',
    outcome: TEST_OUTCOMES.has(raw.outcome) ? raw.outcome : 'error',
    earnedPoints: num(raw.earnedPoints),
    maxPoints: num(raw.maxPoints),
    durationMs: int(raw.durationMs),
    gradingRunId
  };
}

function sanitizeGradingRun(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = uuidOrNull(raw.id);
  return {
    id,
    submissionId: uuidOrNull(raw.submissionId),
    source: raw.source === 'trusted_server' ? 'trusted_server' : 'teacher_local',
    outcome: raw.outcome === 'failed' ? 'failed' : 'completed',
    score: num(raw.score),
    passed: raw.passed === true ? true : raw.passed === false ? false : null,
    engineVersion: text(raw.engineVersion, 64),
    createdAt: iso(raw.gradedAt),
    tests: list(raw.tests).map(t => sanitizeTestResult(t, id)).filter(Boolean)
  };
}

// WorkspaceSubmissionItem (list: submissionId) and WorkspaceSubmissionDetail (detail: id) → one desktop row.
// problemTitle is not part of the API; the service fills it from the teacher's draft.
function sanitizeSubmissionRow(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = uuidOrNull(raw.submissionId !== undefined ? raw.submissionId : raw.id);
  const grade = raw.officialGrade && typeof raw.officialGrade === 'object' ? raw.officialGrade : null;
  const status = STATUS_FROM_API[raw.status] || (id ? (grade ? 'graded' : 'submitted') : 'not_submitted');
  const openRequest = list(raw.resubmissionRequests).map(sanitizeResubmission).find(r => r?.status === 'open') || null;
  return {
    id,
    enrollmentId: uuidOrNull(raw.enrollmentId),
    studentName: displayName(raw.studentDisplayName),
    problemId: uuidOrNull(raw.problemId),
    problemTitle: text(raw.problemTitle, 200) || '문제',
    order: int(raw.order),
    submittedAt: iso(raw.submittedAt),
    status,
    officialScore: num(raw.officialScore ?? grade?.score),
    maxPoints: num(raw.maxPoints ?? grade?.maxPoints),
    passed: (raw.officialPassed ?? grade?.passed) === true ? true : (raw.officialPassed ?? grade?.passed) === false ? false : null,
    // List rows carry isLate/feedbackCount; the detail carries isLate and the feedback array.
    isLate: raw.isLate === true,
    hasFeedback: (Number.isSafeInteger(raw.feedbackCount) && raw.feedbackCount > 0) || list(raw.feedback).length > 0,
    openResubmission: openRequest || (raw.hasOpenResubmissionRequest === true ? { status: 'open' } : null)
  };
}

function sanitizeDetail(raw) {
  if (!raw || typeof raw !== 'object') throw new CloudError('invalid_response');
  const row = sanitizeSubmissionRow(raw);
  if (!row?.id) throw new CloudError('invalid_response');
  const gradingRuns = list(raw.gradingRuns).map(sanitizeGradingRun).filter(Boolean);
  // Latest run's per-test results (teacher-only, may include hidden tests).
  const latest = [...gradingRuns].sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))[0];
  return {
    submission: row,
    ...reviewGradeSnapshot(raw),
    snapshotId: uuidOrNull(raw.snapshotId),
    gradingVersion: int(raw.gradingVersion),
    dueAt: iso(raw.dueAt),
    problemLegacyId: null,
    manifest: {
      objectId: opaqueOrNull(raw.manifestObjectId),
      sha256: shaOrNull(raw.sha256),
      sizeBytes: int(raw.sizeBytes)
    },
    gradingRuns,
    testResults: latest ? latest.tests : [],
    grades: list(raw.grades).map(sanitizeGrade).filter(Boolean),
    feedback: list(raw.feedback).map(sanitizeFeedback).filter(Boolean),
    resubmissionRequests: list(raw.resubmissionRequests).map(sanitizeResubmission).filter(Boolean)
  };
}

// WorkspaceGradebook → desktop gradebook. Problem titles come from the teacher's draft (service).
function sanitizeGradebook(raw) {
  const data = raw && typeof raw === 'object' ? raw : {};
  const problemMax = new Map();
  const remember = (id, max) => { if (id && !problemMax.has(id)) problemMax.set(id, null); if (id && Number.isFinite(max)) problemMax.set(id, Math.max(problemMax.get(id) ?? 0, max)); };
  const students = list(data.students).map(s => ({
    enrollmentId: uuidOrNull(s?.enrollmentId),
    displayName: displayName(s?.displayName),
    officialScoreTotal: num(s?.officialScoreTotal) ?? 0,
    gradedMaxPointsTotal: num(s?.gradedMaxPointsTotal) ?? 0,
    problems: list(s?.problems).map(p => {
      const problemId = uuidOrNull(p?.problemId);
      const submissionId = uuidOrNull(p?.latestSubmissionId);
      const officialScore = num(p?.officialScore);
      const maxPoints = num(p?.officialMaxPoints) ?? num(p?.currentMaxPoints);
      remember(problemId, num(p?.currentMaxPoints));
      return {
        problemId,
        status: submissionId ? (officialScore !== null ? 'graded' : 'submitted') : 'not_submitted',
        officialScore,
        maxPoints,
        submissionId,
        submittedAt: null,
        isLate: p?.isLate === true,
        hasFeedback: Number.isSafeInteger(p?.feedbackCount) && p.feedbackCount > 0
      };
    }).filter(p => p.problemId)
  })).filter(s => s.enrollmentId);
  const problemStats = list(data.problemStats).map(p => ({
    problemId: uuidOrNull(p?.problemId),
    submittedStudents: int(p?.submittedStudents) ?? 0,
    gradedStudents: int(p?.gradedStudents) ?? 0,
    passedStudents: int(p?.passedStudents) ?? 0,
    averageScore: num(p?.averageScore),
    averageActiveSeconds: num(p?.averageActiveSeconds)
  })).filter(p => p.problemId);
  for (const p of problemStats) remember(p.problemId, null);
  const problems = [...problemMax].map(([id, maxPoints]) => ({ id, title: '문제', maxPoints }));
  return { problems, students, problemStats, stats: null };
}

function createGradingClient({ api, uuid = randomUUID } = {}) {
  if (!api) throw new TypeError('api client is required');
  const base = workspaceId => `/v1/workspaces/${assertUuid(workspaceId)}`;
  const sub = (workspaceId, submissionId) => `${base(workspaceId)}/submissions/${assertUuid(submissionId)}`;

  async function listSubmissions({ workspaceId, problemId, enrollmentId, status, search, sort, cursor, limit, signal } = {}) {
    if (status !== undefined && status !== null && status !== '' && !SUBMISSION_STATUSES.includes(status)) throw new CloudError('invalid_request');
    if (sort !== undefined && sort !== null && sort !== '' && !SUBMISSION_SORTS.includes(sort)) throw new CloudError('invalid_request');
    const q = typeof search === 'string' ? search.trim().slice(0, 100) : undefined;
    const lim = limit === undefined || limit === null ? undefined : Math.min(200, Math.max(1, Math.trunc(Number(limit)) || 50));
    const res = await api.request('GET', `${base(workspaceId)}/submissions${query({
      problemId: optionalUuid(problemId), enrollmentId: optionalUuid(enrollmentId), status: status ? STATUS_TO_API[status] : undefined, search: q, sort,
      cursor: typeof cursor === 'string' ? cursor.slice(0, 500) : undefined, limit: lim
    })}`, { signal });
    const items = list(res.data).map(sanitizeSubmissionRow).filter(Boolean);
    return { items, page: { nextCursor: typeof res.page?.nextCursor === 'string' ? res.page.nextCursor : null } };
  }

  async function getSubmissionDetail({ workspaceId, submissionId, signal } = {}) {
    const res = await api.request('GET', sub(workspaceId, submissionId), { signal });
    return sanitizeDetail(res.data);
  }

  async function getManifestRef({ workspaceId, submissionId, signal } = {}) {
    const res = await api.request('GET', `${sub(workspaceId, submissionId)}/manifest`, { signal });
    const raw = res.data || {};
    const objectId = opaqueOrNull(raw.objectId ?? raw.manifestObjectId);
    const sha256 = shaOrNull(raw.sha256);
    if (!objectId || !sha256) throw new CloudError('invalid_response');
    return { objectId, sha256, sizeBytes: int(raw.sizeBytes) };
  }

  // Cloud problem UUID → teacher's local problem id (legacyId) and title, from the teacher's own draft.
  async function getDraftProblemIndex({ workspaceId, signal } = {}) {
    const res = await api.request('GET', `${base(workspaceId)}/draft`, { signal });
    const legacy = new Map();
    const titles = new Map();
    const draft = res.data || {};
    const problems = Array.isArray(draft.problems) ? draft.problems : list(draft.lessons).flatMap(l => list(l?.problems));
    for (const p of problems) {
      if (!uuidOrNull(p?.id)) continue;
      if (typeof p?.legacyId === 'string' && p.legacyId) legacy.set(p.id, p.legacyId);
      const title = text(p?.title, 200);
      if (title) titles.set(p.id, title);
    }
    return { legacy, titles };
  }

  async function getDraftProblemMap(params = {}) {
    return (await getDraftProblemIndex(params)).legacy;
  }

  async function recordGradingRun({ workspaceId, submissionId, run, idempotencyKey = uuid(), signal } = {}) {
    if (run?.expectedRevision !== undefined && !gradeRevision(run.expectedRevision)) throw new CloudError('invalid_request');
    const res = await api.request('POST', `${sub(workspaceId, submissionId)}/grading-runs`, { body: run, idempotencyKey, signal });
    const raw = res.data || {};
    const gradingRun = sanitizeGradingRun(raw.gradingRun || raw);
    return { gradingRun, officialGrade: sanitizeGrade(raw.officialGrade) };
  }

  async function recordGradingRunsBatch({ workspaceId, items, idempotencyKey = uuid(), signal } = {}) {
    if (!Array.isArray(items) || !items.length || items.length > BATCH_LIMIT) throw new CloudError('invalid_request');
    for (const item of items) {
      assertUuid(item?.submissionId); assertUuid(item?.requestId);
      if (item.expectedRevision !== undefined && !gradeRevision(item.expectedRevision)) throw new CloudError('invalid_request');
    }
    const res = await api.request('POST', `${base(workspaceId)}/grading-runs:batch`, { body: { items }, idempotencyKey, signal });
    const results = list(res.data?.results).map(r => ({
      submissionId: uuidOrNull(r?.submissionId),
      ok: r?.ok === true,
      gradingRun: r?.ok === true ? sanitizeGradingRun(r.gradingRun) : null,
      officialGrade: r?.ok === true ? sanitizeGrade(r.officialGrade) : null,
      error: r?.ok === true ? null : { code: typeof r?.error?.code === 'string' && /^[a-z_]{1,64}$/.test(r.error.code) ? r.error.code : 'internal' }
    }));
    return { results };
  }

  async function recordManualGrade({ workspaceId, submissionId, score, passed, reason, expectedRevision, idempotencyKey = uuid(), signal } = {}) {
    if (expectedRevision !== undefined && !gradeRevision(expectedRevision)) throw new CloudError('invalid_request');
    const body = { score, passed, reason, ...(expectedRevision === undefined ? {} : { expectedRevision }) };
    const res = await api.request('POST', `${sub(workspaceId, submissionId)}/grades`, { body, idempotencyKey, signal });
    return { officialGrade: sanitizeGrade(res.data) };
  }

  async function addFeedback({ workspaceId, submissionId, body, filePath, lineStart, lineEnd, idempotencyKey = uuid(), signal } = {}) {
    const payload = { body };
    if (filePath) payload.filePath = filePath;
    if (lineStart !== undefined && lineStart !== null) payload.lineStart = lineStart;
    if (lineEnd !== undefined && lineEnd !== null) payload.lineEnd = lineEnd;
    const res = await api.request('POST', `${sub(workspaceId, submissionId)}/feedback`, { body: payload, idempotencyKey, signal });
    return { feedback: sanitizeFeedback(res.data) };
  }

  async function createResubmissionRequest({ workspaceId, submissionId, message, expiresAt, idempotencyKey = uuid(), signal } = {}) {
    const payload = { message };
    if (expiresAt) payload.expiresAt = expiresAt;
    const res = await api.request('POST', `${sub(workspaceId, submissionId)}/resubmission-requests`, { body: payload, idempotencyKey, signal });
    return { resubmissionRequest: sanitizeResubmission(res.data) };
  }

  async function closeResubmissionRequest({ workspaceId, submissionId, requestId, signal } = {}) {
    const res = await api.request('DELETE', `${sub(workspaceId, submissionId)}/resubmission-requests/${assertUuid(requestId)}`, { signal });
    return { resubmissionRequest: sanitizeResubmission(res.data) };
  }

  async function getGradebook({ workspaceId, signal } = {}) {
    const res = await api.request('GET', `${base(workspaceId)}/gradebook`, { signal });
    return sanitizeGradebook(res.data);
  }

  function sanitizeAnnouncement(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const id = uuidOrNull(raw.id);
    if (!id) return null;
    return {
      id,
      title: text(raw.title, 200) || '공지',
      body: text(raw.body, 5000) || '',
      createdAt: iso(raw.createdAt),
      withdrawnAt: iso(raw.withdrawnAt)
    };
  }

  async function listAnnouncements({ workspaceId, cursor, limit, signal } = {}) {
    const lim = limit === undefined || limit === null ? undefined : Math.min(100, Math.max(1, Math.trunc(Number(limit)) || 50));
    const res = await api.request('GET', `${base(workspaceId)}/publication/announcements${query({
      cursor: typeof cursor === 'string' ? cursor.slice(0, 500) : undefined,
      limit: lim
    })}`, { signal });
    const items = list(res.data).map(sanitizeAnnouncement).filter(Boolean);
    return { items, page: { nextCursor: typeof res.page?.nextCursor === 'string' ? res.page.nextCursor : null } };
  }

  async function createAnnouncement({ workspaceId, title, body, idempotencyKey = uuid(), signal } = {}) {
    const res = await api.request('POST', `${base(workspaceId)}/publication/announcements`, {
      body: { title, body },
      idempotencyKey,
      signal
    });
    return { announcement: sanitizeAnnouncement(res.data) };
  }

  async function withdrawAnnouncement({ workspaceId, announcementId, signal } = {}) {
    const res = await api.request('DELETE', `${base(workspaceId)}/publication/announcements/${assertUuid(announcementId)}`, { signal });
    return { announcement: sanitizeAnnouncement(res.data) };
  }

  // ---- 실시간 학습 현황 (docs/backend/LIVE_LEARNING_MONITOR.md) ------------------------------------------------
  const live = (workspaceId, enrollmentId) => `${base(workspaceId)}/live-learning${enrollmentId ? `/${assertUuid(enrollmentId)}` : ''}`;
  const LEARNING_STATES = new Set(['not_started', 'in_progress', 'locally_passed', 'completed']);
  const gradeIdText = value => (typeof value === 'string' && /^[1-9][0-9]{0,18}$/.test(value) ? value : null);
  function sanitizeLiveGrade(raw) {
    if (!raw || !gradeIdText(raw.gradeId)) return null;
    return {
      gradeId: raw.gradeId, passed: bool(raw.passed), score: num(raw.score), maxPoints: num(raw.maxPoints),
      reason: text(raw.reason, 2000) || '', feedback: text(raw.feedback, 20000) || '',
      reviewedRevision: int(raw.reviewedRevision), recordedAt: iso(raw.recordedAt)
    };
  }

  async function getLiveOverview({ workspaceId, signal } = {}) {
    const res = await api.request('GET', live(workspaceId), { signal });
    const data = res.data || {};
    return {
      serverTime: iso(data.serverTime),
      heartbeatSeconds: int(data.heartbeatSeconds) || 25,
      offlineAfterSeconds: int(data.offlineAfterSeconds) || 75,
      items: list(data.items).map(raw => (uuidOrNull(raw?.enrollmentId) ? {
        enrollmentId: raw.enrollmentId,
        studentDisplayName: displayName(raw.studentDisplayName),
        enrollmentStatus: raw.enrollmentStatus === 'blocked' ? 'blocked' : 'active',
        online: bool(raw.online),
        lastSeenAt: iso(raw.lastSeenAt),
        connectedAt: iso(raw.connectedAt),
        currentProblemId: uuidOrNull(raw.currentProblemId),
        totalProblems: int(raw.totalProblems) || 0,
        startedProblems: int(raw.startedProblems) || 0,
        completedProblems: int(raw.completedProblems) || 0,
        correctProblems: int(raw.correctProblems) || 0,
        incorrectProblems: int(raw.incorrectProblems) || 0,
        pendingReviewProblems: int(raw.pendingReviewProblems) || 0,
        lastDraftSyncedAt: iso(raw.lastDraftSyncedAt)
      } : null)).filter(Boolean)
    };
  }

  async function getLiveStudentDetail({ workspaceId, enrollmentId, signal } = {}) {
    const res = await api.request('GET', live(workspaceId, enrollmentId), { signal });
    return {
      enrollmentId,
      items: list(res.data?.items).map(raw => (uuidOrNull(raw?.problemId) ? {
        problemId: raw.problemId,
        deferredGrading: bool(raw.deferredGrading),
        state: LEARNING_STATES.has(raw.state) ? raw.state : 'not_started',
        draftRevision: int(raw.draftRevision),
        draftObjectId: opaqueOrNull(raw.draftObjectId),
        draftSha256: shaOrNull(raw.draftSha256),
        draftSizeBytes: int(raw.draftSizeBytes),
        draftUpdatedAt: iso(raw.draftUpdatedAt),
        attempts: int(raw.attempts) || 0,
        countedAttempts: int(raw.countedAttempts) || 0,
        maxPoints: num(raw.maxPoints),
        officialScore: num(raw.officialScore),
        officialPassed: typeof raw.officialPassed === 'boolean' ? raw.officialPassed : null,
        liveGrade: sanitizeLiveGrade(raw.liveGrade),
        liveGradeCount: int(raw.liveGradeCount) || 0
      } : null)).filter(Boolean)
    };
  }

  async function listLiveGrades({ workspaceId, enrollmentId, problemId, signal } = {}) {
    const res = await api.request('GET', `${live(workspaceId, enrollmentId)}/problems/${assertUuid(problemId)}/grades`, { signal });
    return {
      items: list(res.data?.items).map(raw => {
        const grade = sanitizeLiveGrade(raw);
        if (!grade) return null;
        return { ...grade, supersedesGradeId: gradeIdText(raw.supersedesGradeId), reviewObjectId: opaqueOrNull(raw.reviewObjectId), reviewSha256: shaOrNull(raw.reviewSha256), recordedByName: displayName(raw.recordedByName) };
      }).filter(Boolean)
    };
  }

  async function recordLiveGrade({ workspaceId, enrollmentId, problemId, expectedDraftRevision, expectedPreviousGradeId, passed, score, reason, feedback, idempotencyKey = uuid(), signal } = {}) {
    if (!Number.isInteger(expectedDraftRevision) || expectedDraftRevision < 1) throw new CloudError('invalid_request');
    if (expectedPreviousGradeId !== null && !gradeIdText(expectedPreviousGradeId)) throw new CloudError('invalid_request');
    const body = {
      expectedDraftRevision, expectedPreviousGradeId, passed: passed === true,
      ...(score === null || score === undefined ? {} : { score }),
      ...(reason ? { reason } : {}), ...(feedback ? { feedback } : {})
    };
    const res = await api.request('POST', `${live(workspaceId, enrollmentId)}/problems/${assertUuid(problemId)}/grades`, { body, idempotencyKey, signal });
    return { replayed: bool(res.data?.replayed), grade: sanitizeLiveGrade(res.data?.grade) };
  }

  return {
    listSubmissions, getSubmissionDetail, getManifestRef, getDraftProblemMap, getDraftProblemIndex, recordGradingRun, recordGradingRunsBatch,
    recordManualGrade, addFeedback, createResubmissionRequest, closeResubmissionRequest, getGradebook,
    listAnnouncements, createAnnouncement, withdrawAnnouncement,
    getLiveOverview, getLiveStudentDetail, listLiveGrades, recordLiveGrade
  };
}

module.exports = {
  createGradingClient, sanitizeSubmissionRow, sanitizeDetail, sanitizeGradebook,
  SUBMISSION_STATUSES, SUBMISSION_SORTS, STATUS_FROM_API, STATUS_TO_API, BATCH_LIMIT, gradeRevision
};
