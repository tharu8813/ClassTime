'use strict';
// Teacher-only cloud:grading-* IPC (docs/backend/CLOUD_LEARNING_GRADING_IPC.md 3).
// electron/ipc-security.cjs keeps these channels to the Editor's trusted main window; payloads are validated here.
const { CloudError, toPublicError } = require('../errors.cjs');
const { createCloudGradingService, extractIssue } = require('./service.cjs');
const { SUBMISSION_STATUSES, SUBMISSION_SORTS, gradeRevision } = require('./client.cjs');

const GRADING_CLOUD_CHANNELS = Object.freeze([
  'cloud:grading-list-submissions',
  'cloud:grading-get-submission-detail',
  'cloud:grading-load-submission-code',
  'cloud:grading-grade-submission',
  'cloud:grading-grade-batch',
  'cloud:grading-cancel-batch',
  'cloud:grading-record-manual-grade',
  'cloud:grading-add-feedback',
  'cloud:grading-request-resubmission',
  'cloud:grading-close-resubmission',
  'cloud:grading-get-gradebook',
  // Local addition: writes the online gradebook through a native save dialog (same as teacher:export-csv).
  'cloud:grading-export-gradebook-csv',
  'cloud:grading-list-announcements',
  'cloud:grading-create-announcement',
  'cloud:grading-update-announcement',
  'cloud:grading-withdraw-announcement',
  // 실시간 학습 현황(docs/backend/LIVE_LEARNING_MONITOR.md): 조회와 추후 채점 문제 결과 기록만 한다.
  'cloud:grading-live-overview',
  'cloud:grading-live-student',
  'cloud:grading-live-draft-code',
  'cloud:grading-live-grades',
  'cloud:grading-live-record-grade'
]);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const plainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;

function payloadOf(payload, allowed) {
  if (!plainObject(payload)) throw new CloudError('invalid_request');
  if (Object.keys(payload).some(key => !allowed.includes(key))) throw new CloudError('invalid_request');
  return payload;
}
function uuid(value) {
  if (typeof value !== 'string' || !UUID.test(value)) throw new CloudError('invalid_request');
  return value;
}
const optionalUuid = value => (value === undefined || value === null || value === '' ? undefined : uuid(value));
function optionalBool(value, fallback) {
  if (value === undefined) return fallback;
  if (typeof value !== 'boolean') throw new CloudError('invalid_request');
  return value;
}
function requiredText(value, max, message) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) throw new CloudError('invalid_request', { message });
  if (text.length > max) throw new CloudError('invalid_request', { message: `${max}자 이하로 입력하세요.` });
  return text;
}
function optionalLine(value) {
  if (value === undefined || value === null) return undefined;
  if (!Number.isInteger(value) || value < 1 || value > 1_000_000) throw new CloudError('invalid_request', { message: '줄 번호가 올바르지 않습니다.' });
  return value;
}
function futureIso(value) {
  if (value === undefined || value === null || value === '') return undefined;
  const ms = typeof value === 'string' ? Date.parse(value) : NaN;
  if (!Number.isFinite(ms)) throw new CloudError('invalid_request', { message: '만료 시각이 올바르지 않습니다.' });
  if (ms <= Date.now()) throw new CloudError('invalid_request', { message: '만료 시각은 지금 이후여야 합니다.' });
  return new Date(ms).toISOString();
}

function failure(error) {
  if (error instanceof CloudError) {
    const pub = toPublicError(error);
    const issue = extractIssue(error);
    if (issue) pub.issue = issue;
    return { ok: false, error: pub };
  }
  return { ok: false, error: toPublicError(error) };
}

function registerCloudGradingHandlers(ipc, { service = null, onEvent = () => {}, ...deps } = {}) {
  const svc = service || createCloudGradingService({ ...deps, onEvent });
  const handle = (channel, keys, run) => ipc.handle(channel, async (_event, payload) => {
    const generation = deps.auth?.getLoginGeneration?.();
    try {
      const result = await run(payloadOf(payload, keys));
      if (deps.auth?.getLoginGeneration?.() !== generation) throw new CloudError('sync_cancelled');
      return { ok: true, ...result };
    }
    catch (error) { return failure(error); }
  });

  handle('cloud:grading-list-submissions',
    ['cloudWorkspaceId', 'problemId', 'enrollmentId', 'status', 'search', 'sort', 'cursor', 'limit'], p => {
      if (p.status !== undefined && p.status !== null && p.status !== '' && !SUBMISSION_STATUSES.includes(p.status)) throw new CloudError('invalid_request');
      if (p.sort !== undefined && p.sort !== null && p.sort !== '' && !SUBMISSION_SORTS.includes(p.sort)) throw new CloudError('invalid_request');
      if (p.search !== undefined && p.search !== null && (typeof p.search !== 'string' || p.search.length > 100)) throw new CloudError('invalid_request');
      if (p.cursor !== undefined && p.cursor !== null && (typeof p.cursor !== 'string' || p.cursor.length > 500)) throw new CloudError('invalid_request');
      if (p.limit !== undefined && p.limit !== null && (!Number.isInteger(p.limit) || p.limit < 1 || p.limit > 200)) throw new CloudError('invalid_request');
      return svc.listSubmissions({
        cloudWorkspaceId: uuid(p.cloudWorkspaceId), problemId: optionalUuid(p.problemId), enrollmentId: optionalUuid(p.enrollmentId),
        status: p.status || undefined, search: p.search || undefined, sort: p.sort || undefined, cursor: p.cursor || undefined, limit: p.limit ?? undefined
      });
    });

  handle('cloud:grading-get-submission-detail', ['cloudWorkspaceId', 'submissionId'], p =>
    svc.getSubmissionDetail({ cloudWorkspaceId: uuid(p.cloudWorkspaceId), submissionId: uuid(p.submissionId) }));

  handle('cloud:grading-load-submission-code', ['cloudWorkspaceId', 'submissionId'], p =>
    svc.loadSubmissionCode({ cloudWorkspaceId: uuid(p.cloudWorkspaceId), submissionId: uuid(p.submissionId) }));

  handle('cloud:grading-grade-submission', ['cloudWorkspaceId', 'submissionId', 'recordAsOfficialGrade', 'confirmLimitedExternal', 'expectedRevision'], p => {
    if (p.expectedRevision !== undefined && !gradeRevision(p.expectedRevision)) throw new CloudError('invalid_request');
    return svc.gradeSubmission({
      cloudWorkspaceId: uuid(p.cloudWorkspaceId), submissionId: uuid(p.submissionId),
      recordAsOfficialGrade: optionalBool(p.recordAsOfficialGrade, true), confirmLimitedExternal: optionalBool(p.confirmLimitedExternal, false),
      ...(p.expectedRevision === undefined ? {} : { expectedRevision: p.expectedRevision })
    });
  });

  handle('cloud:grading-grade-batch', ['cloudWorkspaceId', 'submissionIds', 'recordAsOfficialGrade', 'confirmLimitedExternal'], p => {
    if (!Array.isArray(p.submissionIds) || !p.submissionIds.length || p.submissionIds.length > 1000) throw new CloudError('invalid_request');
    return svc.gradeBatch({
      cloudWorkspaceId: uuid(p.cloudWorkspaceId), submissionIds: p.submissionIds.map(uuid),
      recordAsOfficialGrade: optionalBool(p.recordAsOfficialGrade, true), confirmLimitedExternal: optionalBool(p.confirmLimitedExternal, false)
    });
  });

  handle('cloud:grading-cancel-batch', ['jobId'], p => svc.cancelBatch({ jobId: uuid(p.jobId) }));

  handle('cloud:grading-record-manual-grade', ['cloudWorkspaceId', 'submissionId', 'score', 'passed', 'reason', 'expectedRevision'], p => {
    if (p.expectedRevision !== undefined && !gradeRevision(p.expectedRevision)) throw new CloudError('invalid_request');
    if (typeof p.score !== 'number' || !Number.isFinite(p.score) || p.score < 0 || p.score > 100_000) throw new CloudError('invalid_request', { message: '점수가 올바르지 않습니다.' });
    if (typeof p.passed !== 'boolean') throw new CloudError('invalid_request');
    return svc.recordManualGrade({
      cloudWorkspaceId: uuid(p.cloudWorkspaceId), submissionId: uuid(p.submissionId),
      score: Math.round(p.score * 100) / 100, passed: p.passed, reason: requiredText(p.reason, 500, '성적을 수정하는 사유를 입력하세요.'),
      ...(p.expectedRevision === undefined ? {} : { expectedRevision: p.expectedRevision })
    });
  });

  handle('cloud:grading-add-feedback', ['cloudWorkspaceId', 'submissionId', 'body', 'filePath', 'lineStart', 'lineEnd'], p => {
    const lineStart = optionalLine(p.lineStart), lineEnd = optionalLine(p.lineEnd);
    let filePath;
    if (p.filePath !== undefined && p.filePath !== null && p.filePath !== '') {
      if (typeof p.filePath !== 'string' || p.filePath.length > 260 || /[\u0000-\u001f]/.test(p.filePath)) throw new CloudError('invalid_request');
      filePath = p.filePath;
    }
    if ((lineStart !== undefined || lineEnd !== undefined) && !filePath) throw new CloudError('invalid_request', { message: '줄 피드백에는 파일이 필요합니다.' });
    if (lineEnd !== undefined && (lineStart === undefined || lineEnd < lineStart)) throw new CloudError('invalid_request', { message: '줄 범위가 올바르지 않습니다.' });
    return svc.addFeedback({
      cloudWorkspaceId: uuid(p.cloudWorkspaceId), submissionId: uuid(p.submissionId),
      body: requiredText(p.body, 5000, '피드백 내용을 입력하세요.'), filePath, lineStart, lineEnd: lineEnd ?? lineStart
    });
  });

  handle('cloud:grading-request-resubmission', ['cloudWorkspaceId', 'submissionId', 'message', 'expiresAt'], p =>
    svc.requestResubmission({
      cloudWorkspaceId: uuid(p.cloudWorkspaceId), submissionId: uuid(p.submissionId),
      message: requiredText(p.message, 1000, '재제출을 요청하는 사유를 입력하세요.'), expiresAt: futureIso(p.expiresAt)
    }));

  handle('cloud:grading-close-resubmission', ['cloudWorkspaceId', 'submissionId', 'requestId'], p =>
    svc.closeResubmission({ cloudWorkspaceId: uuid(p.cloudWorkspaceId), submissionId: uuid(p.submissionId), requestId: uuid(p.requestId) }));

  handle('cloud:grading-get-gradebook', ['cloudWorkspaceId'], p => svc.getGradebook({ cloudWorkspaceId: uuid(p.cloudWorkspaceId) }));

  handle('cloud:grading-export-gradebook-csv', ['cloudWorkspaceId'], p => svc.exportGradebookCsv({ cloudWorkspaceId: uuid(p.cloudWorkspaceId) }));

  handle('cloud:grading-list-announcements', ['cloudWorkspaceId', 'cursor', 'limit'], p => {
    if (p.cursor !== undefined && p.cursor !== null && (typeof p.cursor !== 'string' || p.cursor.length > 500)) throw new CloudError('invalid_request');
    if (p.limit !== undefined && p.limit !== null && (!Number.isInteger(p.limit) || p.limit < 1 || p.limit > 100)) throw new CloudError('invalid_request');
    return svc.listAnnouncements({ cloudWorkspaceId: uuid(p.cloudWorkspaceId), cursor: p.cursor || undefined, limit: p.limit ?? undefined });
  });

  handle('cloud:grading-create-announcement', ['cloudWorkspaceId', 'title', 'body'], p =>
    svc.createAnnouncement({
      cloudWorkspaceId: uuid(p.cloudWorkspaceId),
      title: requiredText(p.title, 200, '공지 제목을 입력하세요.'),
      body: requiredText(p.body, 5000, '공지 내용을 입력하세요.')
    }));

  handle('cloud:grading-update-announcement', ['cloudWorkspaceId', 'announcementId', 'title', 'body'], p =>
    svc.updateAnnouncement({
      cloudWorkspaceId: uuid(p.cloudWorkspaceId),
      announcementId: uuid(p.announcementId),
      title: requiredText(p.title, 200, '공지 제목을 입력하세요.'),
      body: requiredText(p.body, 5000, '공지 내용을 입력하세요.')
    }));

  handle('cloud:grading-withdraw-announcement', ['cloudWorkspaceId', 'announcementId'], p =>
    svc.withdrawAnnouncement({ cloudWorkspaceId: uuid(p.cloudWorkspaceId), announcementId: uuid(p.announcementId) }));

  handle('cloud:grading-live-overview', ['cloudWorkspaceId'], p => svc.getLiveOverview({ cloudWorkspaceId: uuid(p.cloudWorkspaceId) }));

  handle('cloud:grading-live-student', ['cloudWorkspaceId', 'enrollmentId'], p =>
    svc.getLiveStudentDetail({ cloudWorkspaceId: uuid(p.cloudWorkspaceId), enrollmentId: uuid(p.enrollmentId) }));

  handle('cloud:grading-live-draft-code', ['cloudWorkspaceId', 'draftObjectId', 'draftSha256'], p => {
    if (typeof p.draftObjectId !== 'string' || typeof p.draftSha256 !== 'string') throw new CloudError('invalid_request');
    return svc.loadLiveDraftCode({ cloudWorkspaceId: uuid(p.cloudWorkspaceId), draftObjectId: p.draftObjectId, draftSha256: p.draftSha256 });
  });

  handle('cloud:grading-live-grades', ['cloudWorkspaceId', 'enrollmentId', 'problemId'], p =>
    svc.listLiveGrades({ cloudWorkspaceId: uuid(p.cloudWorkspaceId), enrollmentId: uuid(p.enrollmentId), problemId: uuid(p.problemId) }));

  handle('cloud:grading-live-record-grade',
    ['cloudWorkspaceId', 'enrollmentId', 'problemId', 'expectedDraftRevision', 'expectedPreviousGradeId', 'passed', 'score', 'reason', 'feedback'], p => {
      if (!Number.isInteger(p.expectedDraftRevision) || p.expectedDraftRevision < 1) throw new CloudError('invalid_request');
      const previous = p.expectedPreviousGradeId ?? null;
      if (previous !== null && (typeof previous !== 'string' || !/^[1-9][0-9]{0,18}$/.test(previous))) throw new CloudError('invalid_request');
      if (typeof p.passed !== 'boolean') throw new CloudError('invalid_request', { message: '정답 또는 오답을 선택하세요.' });
      const score = p.score ?? null;
      if (score !== null && (typeof score !== 'number' || !Number.isFinite(score) || score < 0 || score > 10_000)) throw new CloudError('invalid_request', { message: '점수가 올바르지 않습니다.' });
      const optionalText = (value, max) => {
        if (value === undefined || value === null) return '';
        if (typeof value !== 'string' || value.length > max) throw new CloudError('invalid_request', { message: `${max}자 이하로 입력하세요.` });
        return value.trim();
      };
      return svc.recordLiveGrade({
        cloudWorkspaceId: uuid(p.cloudWorkspaceId), enrollmentId: uuid(p.enrollmentId), problemId: uuid(p.problemId),
        expectedDraftRevision: p.expectedDraftRevision, expectedPreviousGradeId: previous, passed: p.passed,
        score: score === null ? null : Math.round(score * 100) / 100,
        reason: optionalText(p.reason, 2000), feedback: optionalText(p.feedback, 20000)
      });
    });

  return { service: svc };
}

module.exports = { GRADING_CLOUD_CHANNELS, registerCloudGradingHandlers };
