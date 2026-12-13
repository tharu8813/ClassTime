// ClassTime 웹 계정 페이지 설정 해석.
// 브라우저에 들어가는 값은 모두 공개 값이다. 서버용 secret·service_role 키는 받지 않는다.

/** supabase-js UMD 빌드. 버전 고정 + SRI. 바꿀 때는 README의 절차로 해시를 다시 계산한다. */
export const SUPABASE_JS = Object.freeze({
  version: '2.120.0',
  src: 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.0/dist/umd/supabase.js',
  integrity: 'sha384-52qrr4g2otI6DO3GY9aVkrMvpcIQmZsUFXzMF3SqV/x7cWDxfdXmNBaNj1lio1MV',
});

export const DEFAULT_MIN_PASSWORD_LENGTH = 10;
const MAX_MIN_PASSWORD_LENGTH = 72;

function decodeJwtPayload(token) {
  const parts = String(token).split('.');
  if (parts.length !== 3) return null;
  try {
    const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
    const text = typeof atob === 'function'
      ? atob(padded)
      : Buffer.from(padded, 'base64').toString('binary');
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * 키 종류만 판별한다. 키 값 자체는 반환·기록하지 않는다.
 * @returns {'empty'|'publishable'|'anon-jwt'|'secret'|'service-role-jwt'|'unknown'}
 */
export function inspectKey(key) {
  const value = typeof key === 'string' ? key.trim() : '';
  if (!value) return 'empty';
  if (value.startsWith('sb_secret_')) return 'secret';
  if (value.startsWith('sb_publishable_')) return 'publishable';
  const payload = decodeJwtPayload(value);
  if (payload && typeof payload === 'object') {
    if (payload.role === 'anon') return 'anon-jwt';
    if (payload.role === 'service_role') return 'service-role-jwt';
  }
  return 'unknown';
}

function isLocalHost(hostname) {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]' || hostname.endsWith('.localhost');
}

function checkUrl(value, label, problems) {
  if (!value) return '';
  let url;
  try {
    url = new URL(value);
  } catch {
    problems.push(`${label} 주소 형식이 올바르지 않습니다.`);
    return '';
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLocalHost(url.hostname))) {
    problems.push(`${label} 주소는 https여야 합니다(로컬 개발 주소 제외).`);
    return '';
  }
  return url.href.replace(/\/+$/, '');
}

/**
 * @param {object} raw window.CLASSTIME_ACCOUNT_CONFIG
 * @param {{ siteRoot: string }} env siteRoot: 웹 계정 페이지 루트 URL(끝에 /)
 */
export function resolveConfig(raw, env) {
  const input = raw && typeof raw === 'object' ? raw : {};
  const problems = [];
  const supabaseUrl = checkUrl(typeof input.supabaseUrl === 'string' ? input.supabaseUrl.trim() : '', 'Supabase', problems);
  const keyKind = inspectKey(input.supabasePublishableKey);
  if (keyKind === 'secret' || keyKind === 'service-role-jwt') {
    problems.push('서버용 비밀 키가 설정되어 있습니다. 웹 페이지에는 공개(publishable) 키만 넣을 수 있습니다.');
  } else if (keyKind === 'unknown') {
    problems.push('Supabase 공개 키 형식을 알 수 없습니다. sb_publishable_ 로 시작하는 키를 넣으세요.');
  }

  const requested = ['auto', 'mock', 'live'].includes(input.mode) ? input.mode : 'auto';
  const hasLiveSettings = Boolean(supabaseUrl) && (keyKind === 'publishable' || keyKind === 'anon-jwt');
  let mode = requested === 'auto' ? (hasLiveSettings ? 'live' : 'mock') : requested;
  if (mode === 'live' && !hasLiveSettings && problems.length === 0) {
    problems.push('실제 모드에는 Supabase 주소와 공개 키가 모두 필요합니다.');
  }
  // 비밀 키가 들어 있으면 Mock이라도 페이지를 열지 않는다(배포 사고를 바로 드러내기 위해).
  if (problems.length > 0) mode = 'invalid';

  const siteRoot = checkUrl(typeof input.siteUrl === 'string' ? input.siteUrl.trim() : '', '사이트', problems) || String(env?.siteRoot || '').replace(/\/+$/, '');
  const apiUrl = checkUrl(typeof input.apiUrl === 'string' ? input.apiUrl.trim() : '', 'API', problems);
  if (problems.length > 0) mode = 'invalid';

  const minRaw = Number(input.minPasswordLength);
  const minPasswordLength = Number.isInteger(minRaw) && minRaw >= 6 && minRaw <= MAX_MIN_PASSWORD_LENGTH ? minRaw : DEFAULT_MIN_PASSWORD_LENGTH;
  let deletion = 'disabled';
  if (mode === 'mock' && input.features?.accountDeletion === 'mock') deletion = 'mock';
  else if (mode === 'live' && apiUrl && input.features?.accountDeletion !== 'disabled') deletion = 'live';

  return Object.freeze({
    mode,
    problems: Object.freeze(problems),
    supabaseUrl: mode === 'live' ? supabaseUrl : '',
    publishableKey: mode === 'live' ? String(input.supabasePublishableKey).trim() : '',
    apiUrl: mode === 'live' ? apiUrl : '',
    siteRoot,
    confirmUrl: `${siteRoot}/auth/confirm/`,
    minPasswordLength,
    policyReady: input.policyReady === true,
    downloadUrl: 'https://github.com/tharu8813/ClassTime/releases/latest',
    homeUrl: 'https://class-time.app/',
    features: Object.freeze({ accountDeletion: deletion, teacherReview: ['local', 'private-multi-teacher-v1'].includes(input.features?.teacherReview) ? input.features.teacherReview : 'disabled' }),
  });
}

/** 실제 모드에서 가입을 받아도 되는지. 약관·개인정보·연령 정책이 확정되기 전에는 막는다. */
export function signupAllowed(config) {
  if (config.mode === 'mock') return true;
  return config.mode === 'live' && config.policyReady;
}

/**
 * 이메일 인증/재설정 링크의 리디렉션 대상이 현재 계정 사이트의 `/auth/confirm/`인지 검증한다.
 * 열린 리디렉션(외부 호스트, 사용자 정보 포함 URL, 비-HTTPS)을 차단한다.
 */
export function isAllowedAuthRedirect(candidateUrl, siteRoot) {
  if (typeof candidateUrl !== 'string' || !candidateUrl.trim()) return false;
  if (typeof siteRoot !== 'string' || !siteRoot.trim()) return false;
  let target;
  let base;
  try {
    target = new URL(candidateUrl.trim());
    base = new URL(siteRoot.trim());
  } catch {
    return false;
  }
  if (target.username || target.password) return false;
  if (target.protocol !== 'https:' && !(target.protocol === 'http:' && isLocalHost(target.hostname))) {
    return false;
  }
  if (target.origin !== base.origin) return false;
  const basePath = base.pathname.replace(/\/+$/, '');
  const expectedPath = `${basePath}/auth/confirm/`;
  return target.pathname === expectedPath || target.pathname === `${basePath}/auth/confirm`;
}
