// Phase 6B: Student online learning IPC client and pure state/formatting helpers.
import { api } from './dom.mjs';

const ISSUE_MESSAGES = Object.freeze({
  deadline_passed: '제출 마감이 지났습니다. 선생님의 재제출 요청이 있을 때만 다시 제출할 수 있습니다.',
  attempt_limit: '정답 확인 횟수를 모두 사용했습니다.',
  revision_conflict: '다른 PC에서 먼저 저장한 답안이 있습니다. [답안 비교]에서 남길 코드를 고르세요.',
  resubmission_already_open: '이미 열린 재제출 요청이 있습니다.',
  storage_scope_violation: '이 강의의 파일이 아니어서 열 수 없습니다.',
  workspace_permission_required: '이 작업에 대한 권한이 없습니다.',
  plan_required: '이 강의에서는 사용할 수 없는 기능입니다. 선생님에게 문의하세요.',
  publication_offline: '선생님이 강의 게시를 멈췄습니다. 작성한 내용은 이 PC에 그대로 남아 있습니다.',
  enrollment_blocked: '이 강의의 참여가 제한되었습니다. 선생님에게 문의하세요.',
  enrollment_withdrawn: '참여를 취소한 강의입니다.',
  enrollment_pending: '선생님의 참여 승인을 기다리고 있습니다.'
});

const CODE_MESSAGES = Object.freeze({
  deadline_passed: ISSUE_MESSAGES.deadline_passed,
  attempt_limit: ISSUE_MESSAGES.attempt_limit,
  revision_conflict: ISSUE_MESSAGES.revision_conflict,
  quota_exceeded: '강의의 저장 공간이 가득 찼습니다. 선생님에게 알려 주세요.',
  unauthorized: 'ClassTime 계정으로 먼저 로그인하세요.',
  session_expired: '로그인이 만료되었습니다. 다시 로그인하세요.',
  network_unavailable: '인터넷에 연결할 수 없습니다. 이 PC에 보관했다가 연결되면 다시 보냅니다.',
  network_timeout: '서버 응답 시간이 초과되었습니다. 잠시 후 다시 시도하세요.',
  upstream_unavailable: '서버 연결이 일시적으로 원활하지 않습니다. 이 PC에 보관했다가 자동으로 다시 보냅니다.',
  upstream_timeout: '서버 응답이 지연되고 있습니다. 잠시 후 자동으로 다시 시도합니다.',
  rate_limited: '요청이 많아 잠시 대기 중입니다. 곧 자동으로 다시 전송됩니다.',
  maintenance: '온라인 서비스 점검 중입니다. 문제는 계속 풀 수 있고, 점검이 끝나면 보냅니다.',
  idempotency_conflict: '이미 처리된 요청과 다른 내용입니다. 새로 고친 뒤 다시 시도하세요.',
  gone: '강의가 종료되었거나 더 이상 열 수 없습니다. 작성한 내용은 이 PC에 그대로 남아 있습니다.',
  forbidden: '이 강의의 접근 권한이 바뀌었습니다. 선생님에게 참여 상태를 확인하세요.',
  not_found: '강의 또는 문제를 찾을 수 없습니다. [최신 내용 받기]를 눌러 보세요.',
  state_conflict: '지금은 이 작업을 할 수 없습니다. [최신 내용 받기]를 누른 뒤 다시 시도하세요.'
});

export function formatLearningError(error) {
  if (!error) return '요청을 처리하지 못했습니다.';
  if (typeof error === 'string') return error;
  if (error.issue && ISSUE_MESSAGES[error.issue]) return ISSUE_MESSAGES[error.issue];
  if (error.code && CODE_MESSAGES[error.code]) return CODE_MESSAGES[error.code];
  return error.message || '요청을 처리하지 못했습니다.';
}

/** Why the last online save failed and that the answer is safe here; '' while there is nothing to explain. */
export function describeAutosaveProblem({ status = 'idle', code = null } = {}) {
  if (status !== 'error' && status !== 'access_changed') return '';
  const reason = CODE_MESSAGES[code] || (status === 'error' ? '온라인에 저장하지 못했습니다. 잠시 후 [다시 저장]을 누르세요.' : '강의 상태가 바뀌었습니다. 선생님에게 확인하세요.');
  return reason.includes('이 PC') ? reason : `${reason} 작성한 내용은 이 PC에 그대로 남아 있습니다.`;
}

export function describeAutosaveState({ status = 'idle', pending = 0, draftRevision = null, conflictCount = 0 } = {}) {
  if (conflictCount > 0 || status === 'conflict') {
    return { label: conflictCount > 1 ? `다른 PC와 답안이 다름 (${conflictCount}문제)` : '다른 PC와 답안이 다름', tone: 'warn' };
  }
  if (status === 'access_changed') {
    return { label: '강의 상태가 바뀜', tone: 'warn' };
  }
  if (status === 'offline') {
    return { label: pending > 0 ? `오프라인 · 보낼 기록 ${pending}건` : '오프라인 · 이 PC에 저장됨', tone: 'warn' };
  }
  if (pending > 0) {
    return { label: `보낼 기록 ${pending}건`, tone: 'warn' };
  }
  if (status === 'saving') {
    return { label: '저장하는 중…', tone: 'info' };
  }
  if (status === 'error') {
    return { label: '온라인 저장 실패', tone: 'err' };
  }
  if (status === 'saved' || Number.isSafeInteger(draftRevision)) {
    return { label: '온라인에 저장됨', tone: 'success' };
  }
  return { label: '저장 준비됨', tone: '' };
}

const OUTCOME_META = Object.freeze({ passed: ['통과', 'ok'], failed: ['실패', 'err'], skipped: ['실행 안 함', ''] });
/** 공개 테스트 결과를 학생에게 보일 말로 바꾼다. */
export function describeOutcome(outcome) {
  const [label, tone] = OUTCOME_META[outcome] || ['실행 오류', 'err'];
  return { label, tone };
}

export function describeSubmissionProblem(item) {
  if (!item || typeof item !== 'object') {
    return { statusLabel: '알 수 없음', tone: '', canSubmit: false };
  }
  if (item.visible === false) {
    return { statusLabel: '공개 전', tone: '', canSubmit: false };
  }
  if (item.hasOpenResubmission) {
    return { statusLabel: '재제출 요청', tone: 'warn', canSubmit: true };
  }
  if (item.isPastDue) {
    return { statusLabel: '마감 지남', tone: 'err', canSubmit: false };
  }
  if (item.hasSubmission && item.hasLocalChanges) {
    return { statusLabel: '제출 후 수정함', tone: 'info', canSubmit: true };
  }
  if (item.hasSubmission) {
    return { statusLabel: '제출 완료', tone: 'success', canSubmit: true };
  }
  return { statusLabel: '미제출', tone: '', canSubmit: true };
}

export function filterPublicTests(tests) {
  if (!Array.isArray(tests)) return [];
  return tests.filter(item => item && typeof item === 'object' && item.visibility !== 'hidden');
}

export function createCloudLearningClient(ipc = api) {
  const invoke = (channel, payload) => {
    if (typeof ipc?.invoke !== 'function') {
      return Promise.resolve({ ok: false, error: { code: 'not_configured', message: 'ClassTime 온라인 기능을 사용할 수 없습니다.' } });
    }
    return ipc.invoke(channel, payload);
  };

  return {
    syncProgress: (enrollmentId, problemId = null) =>
      invoke('cloud:learning-sync-progress', { enrollmentId, ...(problemId ? { problemId } : {}) }),
    saveDraft: (enrollmentId, problemId, { reason = 'manual', recordVersion = false } = {}) =>
      invoke('cloud:learning-save-draft', { enrollmentId, problemId, reason, recordVersion }),
    resolveConflict: (enrollmentId, problemId, resolution) =>
      invoke('cloud:learning-resolve-conflict', { enrollmentId, problemId, resolution }),
    compareConflict: (enrollmentId, problemId) =>
      invoke('cloud:learning-compare-conflict', { enrollmentId, problemId }),
    recordAttempt: (enrollmentId, { problemId, outcome, practice = false, reportedScore = null, durationMs = 0 }) =>
      invoke('cloud:learning-record-attempt', { enrollmentId, problemId, outcome, practice, reportedScore, durationMs }),
    prepareSubmit: (enrollmentId, problemIds = null) =>
      invoke('cloud:learning-prepare-submit', { enrollmentId, ...(problemIds ? { problemIds } : {}) }),
    submitProblem: (enrollmentId, problemId, { alsoSaveLocalResult = true } = {}) =>
      invoke('cloud:learning-submit-problem', { enrollmentId, problemId, alsoSaveLocalResult }),
    submitLesson: (enrollmentId, problemIds, { alsoSaveLocalResult = true } = {}) =>
      invoke('cloud:learning-submit-lesson', { enrollmentId, problemIds, alsoSaveLocalResult }),
    retryQueue: (enrollmentId = null) =>
      invoke('cloud:learning-retry-queue', enrollmentId ? { enrollmentId } : {}),
    listSubmissions: (enrollmentId, problemId = null) =>
      invoke('cloud:learning-list-submissions', { enrollmentId, ...(problemId ? { problemId } : {}) }),
    getSubmissionDetail: (enrollmentId, submissionId) =>
      invoke('cloud:learning-get-submission-detail', { enrollmentId, submissionId }),
    listAnnouncements: cloudWorkspaceId =>
      invoke('cloud:learning-list-announcements', { cloudWorkspaceId }),
    // 실시간 학습 현황: 접속 상태(수강·현재 문제만)와 본인 채점 결과
    updatePresence: (enrollmentId, problemId = null) =>
      invoke('cloud:learning-presence', { enrollmentId, problemId: problemId || null, active: true }),
    stopPresence: () => invoke('cloud:learning-presence', { active: false }),
    listLiveGrades: enrollmentId => invoke('cloud:learning-live-grades', { enrollmentId }),
    acknowledgeLiveGrade: (enrollmentId, problemId, gradeId) =>
      invoke('cloud:learning-ack-live-grade', { enrollmentId, problemId, gradeId }),
    onEvent: callback => (typeof ipc?.onCloudLearningEvent === 'function' ? ipc.onCloudLearningEvent(callback) : () => {})
  };
}
