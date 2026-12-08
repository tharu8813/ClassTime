// Phase 5C: Pure student enrollment state/formatting helpers and IPC wrapper.
import { api } from './dom.mjs';

const JOIN_CODE_PATTERN = /^[0-9]{6}$/;

const STATUS_DESCRIPTORS = Object.freeze({
  active: { label: '참여 중', tone: 'success', canOpen: true, canWithdraw: true },
  pending: { label: '승인 대기', tone: 'warn', canOpen: false, canWithdraw: true },
  rejected: { label: '거절됨', tone: 'err', canOpen: false, canWithdraw: false },
  blocked: { label: '차단됨', tone: 'err', canOpen: false, canWithdraw: false },
  withdrawn: { label: '참여 취소', tone: '', canOpen: false, canWithdraw: false }
});

const ISSUE_MESSAGES = Object.freeze({
  join_code_not_found: '입장 코드를 찾을 수 없습니다. 코드가 만료되었거나 수업이 아직 게시되지 않았을 수 있습니다.',
  join_code_locked: '입장 코드 입력 시도가 너무 많습니다. 잠시 후 다시 시도하세요.',
  student_limit: '이 수업의 참여 가능 인원이 가득 찼습니다. 선생님께 문의하세요.',
  enrollment_blocked: '이 수업에 참여할 수 없는 상태(차단됨)입니다. 선생님께 문의하세요.',
  joining_disabled: '현재 이 수업은 새 참여를 받지 않고 있습니다.'
});

const CODE_MESSAGES = Object.freeze({
  not_found: '입장 코드 또는 수업을 찾을 수 없습니다.',
  rate_limited: '요청이 너무 많습니다. 잠시 후 다시 시도하세요.',
  limit_exceeded: '이 수업의 참여 가능 인원이 가득 찼습니다.',
  unauthorized: 'ClassTime 계정으로 먼저 로그인하세요.',
  session_expired: '로그인이 만료되었습니다. 다시 로그인하세요.',
  network_unavailable: '인터넷에 연결할 수 없습니다. 오프라인 캐시된 수업은 계속 열 수 있습니다.',
  network_timeout: '서버 응답 시간이 초과되었습니다. 인터넷 연결을 확인하세요.'
});

export function normalizeJoinCode(value) {
  const digits = String(value ?? '').replace(/\s+/g, '');
  return JOIN_CODE_PATTERN.test(digits) ? digits : null;
}

export function describeEnrollmentStatus(item) {
  const status = String(item?.status || 'pending');
  if (status === 'active' && item?.isLive === false) {
    return {
      label: item?.offlineCached ? '게시 종료 · 캐시됨' : '게시 종료',
      tone: 'warn',
      canOpen: Boolean(item?.offlineCached),
      canWithdraw: true
    };
  }
  return STATUS_DESCRIPTORS[status] || STATUS_DESCRIPTORS.pending;
}

export function formatEnrollmentError(error) {
  if (!error) return '요청을 처리하지 못했습니다.';
  if (typeof error === 'string') return error;
  if (error.issue && ISSUE_MESSAGES[error.issue]) return ISSUE_MESSAGES[error.issue];
  if (error.code && CODE_MESSAGES[error.code]) return CODE_MESSAGES[error.code];
  return error.message || '요청을 처리하지 못했습니다.';
}

export function sortEnrollments(items) {
  const rank = { active: 0, pending: 1, rejected: 2, blocked: 3, withdrawn: 4 };
  return [...(Array.isArray(items) ? items : [])]
    .filter(item => item && item.status !== 'withdrawn')
    .sort((a, b) => {
      const ra = rank[a.status] ?? 9;
      const rb = rank[b.status] ?? 9;
      if (ra !== rb) return ra - rb;
      const ta = Date.parse(b.lastOpenedAt || b.updatedAt || b.approvedAt || b.requestedAt || '') || 0;
      const tb = Date.parse(a.lastOpenedAt || a.updatedAt || a.approvedAt || a.requestedAt || '') || 0;
      return ta - tb;
    });
}

export function createCloudEnrollmentClient(ipc = api) {
  const invoke = (channel, payload) => {
    if (typeof ipc?.invoke !== 'function') {
      return Promise.resolve({ ok: false, error: { code: 'not_configured', message: 'ClassTime 온라인 기능을 사용할 수 없습니다.' } });
    }
    return ipc.invoke(channel, payload);
  };

  return {
    join: code => invoke('cloud:enrollment-join', { code }),
    list: (options = {}) => invoke('cloud:enrollment-list', options),
    withdraw: enrollmentId => invoke('cloud:enrollment-withdraw', { enrollmentId }),
    open: (enrollmentId, credentials = {}) => invoke('cloud:enrollment-open', { enrollmentId, ...credentials }),
    sync: (enrollmentId, credentials = {}) => invoke('cloud:enrollment-sync', { enrollmentId, ...credentials }),
    status: () => invoke('cloud:enrollment-status', {}),
    onEvent: callback => (typeof ipc?.onCloudEnrollmentEvent === 'function' ? ipc.onCloudEnrollmentEvent(callback) : () => {}),
    onCloudChange: callback => (typeof ipc?.onCloudChange === 'function' ? ipc.onCloudChange(callback) : () => {})
  };
}
