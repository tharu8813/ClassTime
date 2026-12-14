// Phase 6C: Editor online submission/grading IPC client, status descriptors and Korean guidance.
// Pure helpers are exported separately so they can be tested without a DOM.
import { api } from './dom.mjs';

const stripIpcPrefix = message => String(message || '').replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

export const SUBMISSION_STATUS_META = Object.freeze({
  not_submitted: { label: '미제출', tone: '' },
  submitted: { label: '제출 완료', tone: 'info' },
  pending: { label: '채점 대기', tone: 'warn' },
  graded: { label: '채점 완료', tone: 'ok' }
});

export const STATUS_FILTERS = Object.freeze([
  ['', '전체 상태'],
  ['not_submitted', '미제출'],
  ['submitted', '제출 완료'],
  ['pending', '채점 대기'],
  ['graded', '채점 완료']
]);

export const SORT_OPTIONS = Object.freeze([
  ['submitted_desc', '최근 제출 순'],
  ['submitted_asc', '오래된 제출 순'],
  ['student', '학생 이름 순'],
  ['problem', '문제 순'],
  ['score_desc', '점수 높은 순'],
  ['score_asc', '점수 낮은 순']
]);

export function describeSubmissionStatus(status) {
  return SUBMISSION_STATUS_META[status] || { label: String(status || '알 수 없음'), tone: '' };
}

export function formatScore(score, maxPoints) {
  if (!Number.isFinite(score)) return '—';
  return Number.isFinite(maxPoints) ? `${score} / ${maxPoints}` : String(score);
}

export function describeTestOutcome(result) {
  const labels = { passed: '통과', failed: '실패', skipped: '건너뜀', error: '오류' };
  return {
    label: labels[result?.outcome] || '오류',
    tone: result?.outcome === 'passed' ? 'ok' : result?.outcome === 'skipped' ? '' : 'err',
    visibility: result?.visibility === 'hidden' ? '비공개 테스트' : '공개 테스트'
  };
}

export function feedbackLocation(feedback) {
  if (!feedback?.filePath) return '제출 전체';
  if (!Number.isInteger(feedback.lineStart)) return feedback.filePath;
  return feedback.lineEnd && feedback.lineEnd !== feedback.lineStart
    ? `${feedback.filePath} ${feedback.lineStart}–${feedback.lineEnd}줄`
    : `${feedback.filePath} ${feedback.lineStart}줄`;
}

export function splitCodeLines(content) {
  const text = String(content ?? '').replace(/\r\n?/g, '\n');
  const lines = text.split('\n');
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

// A click picks one line; a shift-click extends the range from the previous anchor.
export function nextLineSelection(current, line, extend = false) {
  if (!Number.isInteger(line) || line < 1) return null;
  if (extend && current && Number.isInteger(current.anchor)) {
    return { anchor: current.anchor, start: Math.min(current.anchor, line), end: Math.max(current.anchor, line) };
  }
  if (current && current.start === line && current.end === line) return null;
  return { anchor: line, start: line, end: line };
}

export function describeBatchProgress(event) {
  if (!event) return '';
  const total = Number(event.total) || 0, done = Number(event.completed) || 0, failed = Number(event.failed) || 0;
  const tail = failed ? ` · 실패 ${failed}건` : '';
  switch (event.phase) {
    case 'started': return `제출 ${total}건 채점을 준비하고 있습니다.`;
    case 'uploading': return `채점 결과를 저장하고 있습니다 (${done}/${total})${tail}`;
    case 'done': return `일괄 채점을 마쳤습니다 (${done}/${total})${tail}`;
    case 'cancelled': return `일괄 채점을 취소했습니다. 채점 실행 ${done}건${Number.isFinite(event.uploaded) ? ` · 결과 저장 ${event.uploaded}건` : ''}${tail}`;
    default: return `공식 채점 중 (${done}/${total})${tail}`;
  }
}

export function batchPercent(event) {
  const total = Number(event?.total) || 0;
  if (!total) return 0;
  return Math.min(100, Math.round(((Number(event.completed) || 0) + (Number(event.skipped) || 0)) / total * 100));
}

export function limitedConfirmDetail(problems = []) {
  const kinds = problems.map(p => p?.engine ? `${p.title} (DB ${p.engine === 'mysql' ? 'MySQL' : 'SQL Server'})`
    : p?.gui ? `${p.title} (화면 앱)` : `${p?.title || '문제'} (C# 외부 프로젝트)`);
  return [
    '다음 문제는 Windows AppContainer 대신 제한 격리(Low Integrity + Job Object)로만 실행할 수 있습니다.',
    ...kinds.slice(0, 10).map(k => `• ${k}`),
    kinds.length > 10 ? `외 ${kinds.length - 10}개` : '',
    '파일 읽기와 네트워크까지 막지는 못하므로 신뢰할 수 있는 실습 PC에서만 진행하세요. 계속하면 한 번 더 시스템 확인 창이 열립니다.'
  ].filter(Boolean).join('\n');
}

export function describeGradingError(error) {
  const code = error?.code || 'internal';
  const issue = error?.issue || null;
  const map = {
    workspace_not_linked: ['연결된 워크스페이스가 필요합니다', '공식 채점은 이 온라인 수업에 연결된 워크스페이스를 Editor에서 연 상태에서만 할 수 있습니다.'],
    integrity_mismatch: ['제출 파일 무결성 확인 실패', '내려받은 제출 파일의 SHA-256이 기록과 다릅니다. 이 제출은 열거나 채점하지 않았습니다.'],
    workspace_permission_required: ['채점 권한이 없습니다', '이 수업의 소유자·편집자·채점자만 제출을 보고 채점할 수 있습니다.'],
    forbidden: ['채점 권한이 없습니다', '이 수업의 소유자·편집자·채점자만 제출을 보고 채점할 수 있습니다.'],
    resubmission_already_open: ['이미 열린 재제출 요청이 있습니다', '기존 재제출 요청을 종료한 뒤 새로 만드세요.'],
    revision_conflict: ['성적 변경 충돌', '다른 교사가 성적을 변경했습니다. 최신 점수를 확인하고 다시 채점하세요.'],
    busy: ['다른 채점이 진행 중입니다', error?.message || '진행 중인 채점이 끝난 뒤 다시 시도하세요.'],
    sync_cancelled: ['채점을 취소했습니다', '끝난 제출의 결과만 저장했습니다.'],
    network_unavailable: ['인터넷 연결을 확인하세요', '오프라인에서는 온라인 제출을 볼 수 없습니다. 파일로 받은 제출(.classresult)은 성적표에서 계속 채점할 수 있습니다.'],
    network_timeout: ['인터넷 연결을 확인하세요', '서버 응답이 늦습니다. 잠시 후 다시 시도하세요.'],
    not_configured: ['온라인 기능을 쓸 수 없습니다', '이 버전에서는 아직 온라인 계정을 사용할 수 없습니다.'],
    unauthorized: ['로그인이 필요합니다', '교사 계정으로 로그인한 뒤 다시 시도하세요.'],
    not_ready: ['준비되지 않았습니다', error?.message || '온라인 채점 기능을 사용할 수 없는 환경입니다.']
  };
  const key = map[issue] ? issue : code;
  const [title, message] = map[key] || ['온라인 채점 작업 실패', error?.message || '요청을 처리하지 못했습니다. 잠시 후 다시 시도하세요.'];
  return { title, message, code, issue };
}

export function createCloudGradingClient({
  invoke = (...args) => api.invoke?.(...args),
  onCloudGradingEvent = cb => (typeof api.onCloudGradingEvent === 'function' ? api.onCloudGradingEvent(cb) : () => {})
} = {}) {
  const call = async (channel, payload) => {
    if (typeof invoke !== 'function') return { ok: false, error: { code: 'not_ready', message: '온라인 채점 기능을 사용할 수 없는 환경입니다.' } };
    try {
      const result = await invoke(channel, payload);
      return result === undefined ? { ok: true } : result;
    } catch (error) {
      const raw = stripIpcPrefix(error?.message);
      if (/No handler registered/i.test(raw)) return { ok: false, error: { code: 'not_ready', message: '온라인 채점 기능이 아직 준비되지 않았습니다.' } };
      return { ok: false, error: { code: error?.code || 'internal', message: raw || '요청을 처리하지 못했습니다.' } };
    }
  };
  return {
    listSubmissions: payload => call('cloud:grading-list-submissions', payload),
    getSubmissionDetail: payload => call('cloud:grading-get-submission-detail', payload),
    loadSubmissionCode: payload => call('cloud:grading-load-submission-code', payload),
    gradeSubmission: payload => call('cloud:grading-grade-submission', payload),
    gradeBatch: payload => call('cloud:grading-grade-batch', payload),
    cancelBatch: jobId => call('cloud:grading-cancel-batch', { jobId }),
    recordManualGrade: payload => call('cloud:grading-record-manual-grade', payload),
    addFeedback: payload => call('cloud:grading-add-feedback', payload),
    requestResubmission: payload => call('cloud:grading-request-resubmission', payload),
    closeResubmission: payload => call('cloud:grading-close-resubmission', payload),
    getGradebook: cloudWorkspaceId => call('cloud:grading-get-gradebook', { cloudWorkspaceId }),
    exportGradebookCsv: cloudWorkspaceId => call('cloud:grading-export-gradebook-csv', { cloudWorkspaceId }),
    listAnnouncements: payload => call('cloud:grading-list-announcements', typeof payload === 'string' ? { cloudWorkspaceId: payload } : payload),
    createAnnouncement: payload => call('cloud:grading-create-announcement', payload),
    updateAnnouncement: payload => call('cloud:grading-update-announcement', payload),
    withdrawAnnouncement: payload => call('cloud:grading-withdraw-announcement', payload),
    getLiveOverview: cloudWorkspaceId => call('cloud:grading-live-overview', { cloudWorkspaceId }),
    getLiveStudent: payload => call('cloud:grading-live-student', payload),
    loadLiveDraftCode: payload => call('cloud:grading-live-draft-code', payload),
    listLiveGrades: payload => call('cloud:grading-live-grades', payload),
    recordLiveGrade: payload => call('cloud:grading-live-record-grade', payload),
    subscribe(callback) { return onCloudGradingEvent(payload => callback?.(payload)); }
  };
}
