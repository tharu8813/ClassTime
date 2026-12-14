// 메일 링크(/auth/confirm) 해석. 순수 함수만 둔다.
// 링크의 token_hash·오류 매개변수는 읽은 즉시 주소창에서 지운다(link-capture.js).

/**
 * 이 페이지가 처리하는 verifyOtp type. invite는 ClassTime이 쓰지 않는다.
 * magiclink는 메일이 아니라 ClassTime 프로그램이 서버(POST /v1/me/web-sign-in-link)에서 받아 여는 일회용 웹 로그인이다.
 */
export const SUPPORTED_TYPES = Object.freeze(['signup', 'email', 'recovery', 'email_change', 'magiclink']);

/** 일회용 웹 로그인 뒤 갈 수 있는 페이지(정해진 이름만, 임의 주소 금지). */
export const WEB_SIGN_IN_NEXT = Object.freeze({ profile: '../../profile/', support: '../../support/' });

const TOKEN_HASH_PATTERN = /^(?:pkce_)?[A-Za-z0-9_-]{8,256}$/;
const ERROR_CODE_PATTERN = /^[a-z0-9_]{1,64}$/;
const IMPLICIT_KEYS = ['access_token', 'refresh_token', 'provider_token', 'provider_refresh_token'];

function toParams(part, marker) {
  const text = typeof part === 'string' ? part : '';
  return new URLSearchParams(text.startsWith(marker) ? text.slice(1) : text);
}

/**
 * @param {{ search?: string, hash?: string }} raw location.search·location.hash 원문
 */
export function readAuthLink(raw) {
  const query = toParams(raw?.search, '?');
  const fragment = toParams(raw?.hash, '#');
  const pick = name => query.get(name) ?? fragment.get(name);
  const errorCode = pick('error_code') || (pick('error') ? String(pick('error')) : '');
  return {
    tokenHash: query.get('token_hash') || '',
    type: query.get('type') || '',
    errorCode: ERROR_CODE_PATTERN.test(errorCode) ? errorCode : (errorCode ? 'unknown_error' : ''),
    hasImplicitTokens: IMPLICIT_KEYS.some(key => fragment.has(key) || query.has(key)),
    hasCode: query.has('code'),
    next: Object.hasOwn(WEB_SIGN_IN_NEXT, query.get('next') || '') ? query.get('next') : '',
  };
}

/** 같은 표기로 맞춘다: 'email'은 새 가입 확인 type 이름. */
export function normalizeType(type) {
  return type === 'email' ? 'signup' : type;
}

/**
 * @returns {{ kind: 'verify', tokenHash: string, type: string, linkType: string }
 *   | { kind: 'expired', linkType: string }
 *   | { kind: 'invalid', reason: string, linkType: string }}
 */
export function classifyLink(parsed) {
  const linkType = SUPPORTED_TYPES.includes(parsed.type) ? normalizeType(parsed.type) : '';
  if (parsed.errorCode) {
    return parsed.errorCode === 'otp_expired' || parsed.errorCode === 'flow_state_expired'
      ? { kind: 'expired', linkType }
      : { kind: 'invalid', reason: 'provider_error', linkType };
  }
  if (!parsed.tokenHash) {
    if (parsed.hasImplicitTokens) return { kind: 'invalid', reason: 'unsupported_link', linkType };
    if (parsed.hasCode) return { kind: 'invalid', reason: 'unsupported_link', linkType };
    return { kind: 'invalid', reason: 'missing_token', linkType };
  }
  if (!TOKEN_HASH_PATTERN.test(parsed.tokenHash)) return { kind: 'invalid', reason: 'malformed_token', linkType };
  if (!linkType) return { kind: 'invalid', reason: 'unsupported_type', linkType: '' };
  const verify = { kind: 'verify', tokenHash: parsed.tokenHash, type: parsed.type, linkType };
  return linkType === 'magiclink' ? { ...verify, next: parsed.next || '' } : verify;
}

/** #조각에 메일 링크·인증 관련 값이 있는지(본문 바로가기 #main 같은 일반 조각과 구분). */
export function isAuthFragment(hash) {
  const params = new URLSearchParams(String(hash || '').replace(/^#/, ''));
  return ['error', 'error_code', 'error_description', 'token_hash', 'type', 'code', ...IMPLICIT_KEYS].some(key => params.has(key));
}
