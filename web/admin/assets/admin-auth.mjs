// 운영자 콘솔 로그인: 기존 Supabase Auth의 이메일·비밀번호 로그인.
// - 액세스 토큰은 이 모듈의 메모리에만 둔다(저장소·쿠키·로그 없음). 새 탭·새로 고침이면 다시 로그인한다.
// - 리프레시 토큰은 보관하지 않는다. 액세스 토큰이 만료되면 세션이 끝난다.
// - 운영자 여부는 여기서 판단하지 않는다. Worker가 /v1/admin/*에서 소유자·운영자 권한과 활성 세션을 검사한다.

const PUBLISHABLE_KEY = /^sb_publishable_[A-Za-z0-9_-]{8,200}$/;

function httpsOrigin(value) {
  try {
    const u = new URL(String(value || ''));
    if (u.protocol !== 'https:' || u.username || u.password || u.search || u.hash || (u.pathname !== '/' && u.pathname !== '')) return null;
    return u.origin;
  } catch {
    return null;
  }
}

// Supabase Auth 오류를 화면 안내 코드로 바꾼다. 계정 존재 여부를 드러내지 않는다.
export function classifyAuthError(status, body) {
  const code = String(body?.error_code || body?.code || body?.error || '');
  const message = String(body?.msg || body?.message || body?.error_description || '');
  if (status === 429 || code === 'over_request_rate_limit') return 'rate_limited';
  if (code === 'email_not_confirmed' || /email not confirmed/i.test(message)) return 'email_not_confirmed';
  if (status === 400 || status === 401 || status === 422) return 'invalid_credentials';
  return 'unavailable';
}

export const AUTH_MESSAGES = {
  invalid_request: '이메일과 비밀번호를 확인하세요.',
  invalid_credentials: '이메일 또는 비밀번호가 맞지 않습니다.',
  email_not_confirmed: '이메일 인증을 마치지 않은 계정입니다. 받은 인증 메일을 먼저 확인하세요.',
  rate_limited: '로그인 시도가 너무 많습니다. 잠시 후 다시 시도하세요.',
  unavailable: '로그인 서버에 연결하지 못했습니다. 잠시 후 다시 시도하세요.',
  invalid_response: '로그인 응답이 올바르지 않습니다. 잠시 후 다시 시도하세요.',
  busy: '로그인을 처리하고 있습니다.',
  not_configured: '로그인 설정이 비어 있습니다. 배포 설정(config.js)을 확인하세요.',
};

export function createAdminAuth({ config, fetchImpl = globalThis.fetch, now = Date.now } = {}) {
  const base = httpsOrigin(config?.authBaseUrl);
  const key = config?.publishableKey;
  if (!base || typeof key !== 'string' || !PUBLISHABLE_KEY.test(key) || typeof fetchImpl !== 'function') return null;

  let token = null;
  let expiresAt = 0;
  let email = '';
  let epoch = 0;
  let signing = false;

  const clear = () => {
    epoch += 1;
    token = null;
    expiresAt = 0;
    email = '';
  };
  const fail = (code) => ({ ok: false, code });
  const post = (path, body, bearer) =>
    fetchImpl(`${base}/auth/v1/${path}`, {
      method: 'POST',
      headers: { apikey: key, 'Content-Type': 'application/json', ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) },
      body: JSON.stringify(body),
      cache: 'no-store',
      credentials: 'omit',
      redirect: 'error',
    });

  return Object.freeze({
    async signIn(input = {}) {
      const address = typeof input.email === 'string' ? input.email.trim() : '';
      const password = typeof input.password === 'string' ? input.password : '';
      if (signing) return fail('busy');
      if (!address || address.length > 254 || !address.includes('@') || !password || password.length > 1024) return fail('invalid_request');
      clear();
      const generation = epoch;
      const started = now();
      signing = true;
      try {
        const res = await post('token?grant_type=password', { email: address, password });
        const body = await res.json().catch(() => null);
        if (!res.ok) return fail(classifyAuthError(res.status, body));
        if (generation !== epoch) return fail('invalid_credentials');
        const accessToken = body?.access_token;
        const expiresIn = body?.expires_in;
        if (typeof accessToken !== 'string' || !accessToken || accessToken.length > 16384 || !Number.isFinite(expiresIn) || expiresIn <= 0 || expiresIn > 86400) {
          return fail('invalid_response');
        }
        if (!body?.user?.email_confirmed_at) {
          // 인증하지 않은 이메일의 세션은 바로 끝낸다.
          await post('logout?scope=local', {}, accessToken).catch(() => undefined);
          return fail('email_not_confirmed');
        }
        token = accessToken;
        expiresAt = started + expiresIn * 1000;
        email = typeof body.user.email === 'string' ? body.user.email : address;
        return { ok: true, expiresAt, email };
      } catch {
        return fail('unavailable');
      } finally {
        signing = false;
      }
    },
    // 만료된 토큰은 돌려주지 않고 세션을 지운다.
    getToken() {
      if (token && expiresAt > now()) return token;
      if (token) clear();
      return null;
    },
    session() {
      return token && expiresAt > now() ? { email, expiresAt } : null;
    },
    clear,
    async signOut() {
      const old = token;
      clear();
      if (!old) return { ok: true };
      try {
        const res = await post('logout?scope=local', {}, old);
        return res.ok || res.status === 401 ? { ok: true } : fail('unavailable');
      } catch {
        return fail('unavailable');
      }
    },
  });
}
