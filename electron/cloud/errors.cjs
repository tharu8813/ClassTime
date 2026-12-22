'use strict';
// Error codes the desktop cloud layer hands to the renderer. Server codes follow
// docs/backend/API_CONTRACT.md 1.5 and AUTH_ARCHITECTURE.md 9. Codes marked "local" never come from
// the server: they describe the network, the configuration or the local session.
const MESSAGES = Object.freeze({
  // Server (API_CONTRACT 1.5)
  invalid_request: '요청 형식이 올바르지 않습니다.',
  unauthorized: '로그인이 필요합니다.',
  token_expired: '로그인이 만료되었습니다. 다시 로그인하세요.',
  session_revoked: '다른 기기에서 로그아웃했거나 비밀번호·계정 상태가 바뀌어 이 PC의 로그인이 끝났습니다. 다시 로그인하세요.',
  forbidden: '이 작업을 할 권한이 없습니다.',
  role_required: '교사 계정에서만 사용할 수 있습니다.',
  plan_required: '현재 요금제에서는 사용할 수 없습니다.',
  read_only_account: '결제 계정이 읽기 전용 상태입니다.',
  payment_disabled: '지금은 결제를 진행할 수 없습니다.',
  trial_disabled_during_free_launch: '현재 무료 교육 정책에서는 Pro 체험을 신청할 수 없습니다.',
  not_found: '찾을 수 없습니다.',
  conflict: '다른 곳에서 먼저 바뀌었습니다. 새로 고친 뒤 다시 시도하세요.',
  revision_conflict: '다른 곳에서 먼저 바뀌었습니다. 새로 고친 뒤 다시 시도하세요.',
  idempotency_conflict: '같은 요청이 다른 내용으로 이미 처리되었습니다.',
  state_conflict: '지금 상태에서는 할 수 없는 작업입니다.',
  gone: '더 이상 사용할 수 없습니다.',
  precondition_failed: '변경 기준 정보가 없습니다. 새로 고친 뒤 다시 시도하세요.',
  payload_too_large: '보내는 내용이 너무 큽니다.',
  unsupported_media_type: '지원하지 않는 형식입니다.',
  quota_exceeded: '저장 용량 한도를 넘었습니다.',
  limit_exceeded: '사용 한도를 넘었습니다.',
  client_upgrade_required: '온라인 기능을 쓰려면 ClassTime을 최신 버전으로 업데이트하세요. 오프라인 기능은 계속 사용할 수 있습니다.',
  rate_limited: '요청이 너무 많습니다. 잠시 후 다시 시도하세요.',
  internal: '서버에서 문제가 생겼습니다. 잠시 후 다시 시도하세요.',
  upstream_unavailable: '온라인 서비스에 잠시 연결할 수 없습니다. 잠시 후 다시 시도하세요.',
  maintenance: '온라인 서비스 점검 중입니다. 오프라인 기능은 계속 사용할 수 있습니다.',
  upstream_timeout: '서버 응답이 늦습니다. 잠시 후 다시 시도하세요.',
  // Auth (AUTH_ARCHITECTURE 9)
  invalid_credentials: '이메일 또는 비밀번호가 올바르지 않습니다.',
  email_not_confirmed: '메일함에서 가입 확인을 먼저 완료하세요.',
  account_unavailable: '이 계정은 지금 로그인할 수 없습니다. 관리자에게 문의하세요.',
  // Local
  network_unavailable: '인터넷에 연결할 수 없습니다. 오프라인 기능은 계속 사용할 수 있습니다.',
  network_timeout: '서버 응답 시간이 초과되었습니다. 인터넷 연결을 확인하세요.',
  not_configured: '이 버전에서는 아직 온라인 계정을 사용할 수 없습니다.',
  invalid_response: '서버 응답을 해석할 수 없습니다.',
  session_expired: '로그인이 만료되었거나 다른 기기에서 비밀번호가 바뀌었습니다. 다시 로그인하세요.',
  busy: '다른 계정 작업을 처리하고 있습니다. 잠시 후 다시 시도하세요.',
  auth_failed: '로그인하지 못했습니다. 잠시 후 다시 시도하세요.',
  sync_cancelled: '작업을 취소했습니다.',
  account_mismatch: '다른 계정의 온라인 강의입니다. 그 계정으로 로그인한 뒤 다시 여세요.',
  integrity_mismatch: '파일을 온전히 주고받지 못했습니다. 다시 시도하세요.',
  file_too_large: '파일 크기가 허용 한도를 초과했습니다.',
  workspace_not_linked: '온라인 강의가 아닌 파일입니다.',
  conflict_unresolved: '다른 곳에서 고친 내용이 있습니다. 먼저 어느 내용을 쓸지 고르세요.',
  workspace_locked: '이 강의를 다른 교사 프로그램 창에서 열고 있거나, 이전에 프로그램이 비정상 종료되어 편집 잠금이 남아 있습니다. 다른 창을 닫은 뒤 다시 여세요.'
});
const LOCAL_CODES = Object.freeze(['network_unavailable', 'network_timeout', 'not_configured', 'invalid_response', 'session_expired', 'busy', 'auth_failed', 'sync_cancelled', 'account_mismatch', 'integrity_mismatch', 'file_too_large', 'workspace_not_linked', 'conflict_unresolved', 'workspace_locked']);
const STATUS_CODES = Object.freeze({ 400: 'invalid_request', 401: 'unauthorized', 403: 'forbidden', 404: 'not_found', 409: 'conflict', 410: 'gone',
  412: 'precondition_failed', 413: 'payload_too_large', 415: 'unsupported_media_type', 422: 'limit_exceeded', 426: 'client_upgrade_required',
  429: 'rate_limited', 500: 'internal', 502: 'upstream_unavailable', 503: 'upstream_unavailable', 504: 'upstream_timeout' });

class CloudError extends Error {
  constructor(code, { status = 0, message, requestId = null, details = null, retryAfterMs = null } = {}) {
    const known = Object.hasOwn(MESSAGES, code) ? code : (status >= 500 ? 'internal' : 'invalid_response');
    super(message || MESSAGES[known] || MESSAGES[code] || MESSAGES.internal);
    this.name = 'CloudError';
    this.code = typeof code === 'string' && /^[a-z_]{1,64}$/.test(code) ? code : known;
    this.status = status;
    this.requestId = requestId;
    this.details = details;
    this.retryAfterMs = retryAfterMs;
  }
}
// A server message is shown only when it is a short plain sentence (no stack, SQL or markup).
function safeServerMessage(value) {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (!text || text.length > 200 || /[\u0000-\u001f<>]/.test(text)) return null;
  return text;
}
function messageFor(code) { return MESSAGES[code] || MESSAGES.internal; }
// The renderer receives only this shape: never the raw error, stack or response body.
function toPublicError(error) {
  if (error instanceof CloudError) return { code: error.code, message: error.message, ...(error.requestId ? { requestId: error.requestId } : {}) };
  return { code: 'internal', message: MESSAGES.internal };
}
module.exports = { CloudError, MESSAGES, LOCAL_CODES, STATUS_CODES, safeServerMessage, messageFor, toPublicError };
