// Supabase Auth 오류 코드 → 사용자 안내(한국어). 계정 존재 여부를 드러내지 않는다.
// 서버가 준 message 원문은 화면·로그에 쓰지 않는다(코드만 쓴다).

const MESSAGES = Object.freeze({
  network_error: '서버에 연결하지 못했습니다. 인터넷 연결을 확인한 뒤 다시 시도하세요.',
  over_email_send_rate_limit: '메일을 너무 자주 요청했습니다. 1분쯤 기다린 뒤 다시 시도하세요.',
  over_request_rate_limit: '요청이 너무 많습니다. 잠시 후 다시 시도하세요.',
  otp_expired: '링크가 만료되었거나 이미 사용되었습니다. 메일을 다시 요청하세요.',
  flow_state_expired: '인증 링크의 유효 시간이 지났습니다. 메일을 다시 요청하세요.',
  otp_disabled: '이메일 인증 링크 로그인은 사용할 수 없습니다. 메일 확인 또는 비밀번호 재설정을 이용하세요.',
  email_provider_disabled: '이메일 인증 기능이 일시적으로 비활성화되어 있습니다. 잠시 후 다시 시도하세요.',
  user_banned: '이 계정은 일시적으로 제한되어 있습니다. 관리자에게 문의하세요.',
  reauthentication_needed: '보안을 위해 다시 로그인한 뒤 진행해 주세요.',
  unexpected_failure: '인증 서버에서 일시적인 오류가 발생했습니다. 잠시 후 다시 시도하세요.',
  weak_password: '너무 쉽거나 유출된 적이 있는 비밀번호입니다. 다른 비밀번호를 사용하세요.',
  same_password: '지금 쓰는 비밀번호와 다른 새 비밀번호를 입력하세요.',
  email_address_invalid: '이메일 주소를 확인하세요. 받을 수 있는 실제 메일 주소여야 합니다.',
  validation_failed: '입력한 내용을 확인하세요.',
  signup_disabled: '지금은 새 계정을 만들 수 없습니다. 나중에 다시 시도하세요.',
  email_exists: '이미 가입된 이메일일 수 있습니다. ClassTime 프로그램에서 로그인하거나 비밀번호 재설정을 이용하세요.',
  user_already_exists: '이미 가입된 이메일일 수 있습니다. ClassTime 프로그램에서 로그인하거나 비밀번호 재설정을 이용하세요.',
  invalid_credentials: '이메일 또는 비밀번호가 올바르지 않습니다.',
  email_not_confirmed: '메일함에서 가입 확인을 먼저 완료하세요.',
  session_not_found: '확인 시간이 지났습니다. 재설정 메일을 다시 요청하세요.',
  session_expired: '확인 시간이 지났습니다. 재설정 메일을 다시 요청하세요.',
  session_revoked: '다른 기기에서 로그아웃되었거나 계정이 제한되었습니다. 다시 로그인하세요.',
  unauthorized: '로그인이 필요하거나 인증이 만료되었습니다. 다시 로그인하세요.',
  forbidden: '이 작업을 수행할 권한이 없습니다.',
  not_found: '요청한 계정 정보를 찾을 수 없습니다.',
  conflict: '이미 처리 중인 회원 탈퇴 요청이 있습니다.',
  revision_conflict: '다른 곳에서 먼저 프로필을 수정했습니다. 최신 정보를 불러온 뒤 다시 시도하세요.',
  idempotency_conflict: '같은 요청 키로 다른 요청을 보냈습니다. 페이지를 새로 고친 뒤 다시 시도하세요.',
  precondition_failed: '최신 프로필 버전 정보가 필요합니다. 새로 고친 뒤 다시 시도하세요.',
  rate_limited: '요청이 너무 많습니다. 잠시 후 다시 시도하세요.',
  upstream_unavailable: '서버에 일시적으로 연결할 수 없습니다. 잠시 후 다시 시도하세요.',
  upstream_timeout: '서버 응답이 늦어지고 있습니다. 잠시 후 다시 시도하세요.',
  feature_disabled: '아직 온라인으로 처리할 수 없는 요청입니다.',
  config_error: '페이지 설정에 문제가 있습니다. 관리자에게 알려 주세요.',
  sdk_load_failed: '로그인 구성 요소를 불러오지 못했습니다. 인터넷 연결을 확인하고 페이지를 새로 고치세요.',
});

const FALLBACK = '요청을 처리하지 못했습니다. 잠시 후 다시 시도하세요.';
const RETRYABLE = new Set(['network_error', 'over_request_rate_limit', 'rate_limited', 'upstream_unavailable', 'upstream_timeout', 'sdk_load_failed', 'unexpected_failure']);
const SAFE_CODE = /^[a-z0-9_]{1,64}$/;

/** supabase-js 오류·예외를 { code, status }로 줄인다. message·이메일 등 원문은 버린다. */
export function normalizeError(error) {
  if (!error) return { code: 'unknown', status: 0 };
  const name = typeof error.name === 'string' ? error.name : '';
  const status = Number.isInteger(error.status) ? error.status : 0;
  if (name === 'AuthRetryableFetchError' || name === 'TypeError') {
    return { code: 'network_error', status: 0 };
  }
  let code = typeof error.code === 'string' && SAFE_CODE.test(error.code) ? error.code : '';
  if (!code && name === 'AuthWeakPasswordError') code = 'weak_password';
  if (!code && status === 429) code = 'over_request_rate_limit';
  if (!code && name === 'AuthSessionMissingError') code = 'session_not_found';
  return { code: code || 'unknown', status };
}

/** @returns {{ code: string, message: string, retryable: boolean }} */
export function describeError(error) {
  const { code } = normalizeError(error);
  return {
    code,
    message: MESSAGES[code] || `${FALLBACK} 문제가 계속되면 오류 코드(${code})를 알려 주세요.`,
    retryable: RETRYABLE.has(code) || code === 'unknown',
  };
}

export function messageFor(code) {
  return MESSAGES[code] || FALLBACK;
}
