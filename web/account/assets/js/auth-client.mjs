// 인증 어댑터. 페이지 코드는 이 인터페이스만 쓴다.
//   signUp, resend, verifyOtp, resetPasswordForEmail, updatePassword, signInWithPassword, signOut
// 모든 메서드는 { ok: true } 또는 { ok: false, error: { code, status } }를 돌려준다.
// 세션은 ClassTime 웹사이트 전체에서 로그인 상태를 이어가도록 이 사이트의 localStorage(WEB_SESSION_KEY)에 둔다.
// 토큰은 어댑터 밖으로 내보내지 않는다. 페이지는 getSessionInfo()로 로그인 여부와 이메일만 읽는다.

import { SUPABASE_JS } from './config.mjs';
import { normalizeError } from './errors.mjs';
import { createMockAuth } from './mock-auth.mjs';

/** ClassTime 웹사이트 로그인 세션의 localStorage 키(같은 사이트 안에서만 공유). */
export const WEB_SESSION_KEY = 'classtime-web-auth';

async function call(run) {
  try {
    const result = await run();
    if (result && result.error) return { ok: false, error: normalizeError(result.error) };
    return { ok: true };
  } catch (error) {
    return { ok: false, error: normalizeError(error) };
  }
}

/** @param {any} client supabase-js 클라이언트 */
export function createSupabaseAdapter(client, fetchImpl = globalThis.fetch) {
  const auth = client.auth;
  return Object.freeze({
    kind: 'live',
    signUp: ({ email, password, redirectTo }) => call(() => auth.signUp({ email, password, options: { emailRedirectTo: redirectTo } })),
    resend: ({ email, redirectTo }) => call(() => auth.resend({ type: 'signup', email, options: { emailRedirectTo: redirectTo } })),
    verifyOtp: ({ tokenHash, type }) => call(() => auth.verifyOtp({ token_hash: tokenHash, type })),
    resetPasswordForEmail: ({ email, redirectTo }) => call(() => auth.resetPasswordForEmail(email, { redirectTo })),
    updatePassword: ({ password }) => call(() => auth.updateUser({ password })),
    updateEmail: ({ email, redirectTo }) => call(() => auth.updateUser({ email }, { emailRedirectTo: redirectTo })),
    signInWithPassword: ({ email, password }) => call(() => auth.signInWithPassword({ email, password })),
    signOut: () => call(() => auth.signOut({ scope: 'local' })),
    /** 로그인 여부와 이메일만. 토큰은 돌려주지 않는다. */
    async getSessionInfo() {
      try {
        const result = await auth.getSession();
        const session = result?.data?.session;
        return session ? { signedIn: true, email: session.user?.email || '' } : { signedIn: false, email: '' };
      } catch {
        return { signedIn: false, email: '' };
      }
    },
    /** 다른 탭·페이지의 로그인·로그아웃을 알린다. 해제 함수를 돌려준다. */
    onSessionChange(callback) {
      const { data } = auth.onAuthStateChange((_event, session) => {
        callback(session ? { signedIn: true, email: session.user?.email || '' } : { signedIn: false, email: '' });
      });
      return () => data?.subscription?.unsubscribe();
    },
    // 토큰 문자열은 어댑터 클로저 안에서만 읽고 외부로 반환하지 않는다.
    async authorizedFetch(url, options = {}) {
      const result = await auth.getSession();
      const token = result?.data?.session?.access_token;
      if (!token) {
        return new Response(JSON.stringify({ error: { code: 'unauthorized' } }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      const headers = new Headers(options.headers || {});
      headers.set('Authorization', `Bearer ${token}`);
      return fetchImpl(url, { ...options, headers });
    },
  });
}

/** supabase-js UMD를 고정 버전·SRI로 한 번만 불러온다. */
function loadSupabaseScript(doc, win) {
  if (win.supabase && typeof win.supabase.createClient === 'function') return Promise.resolve(win.supabase);
  return new Promise((resolve, reject) => {
    const script = doc.createElement('script');
    script.src = SUPABASE_JS.src;
    script.integrity = SUPABASE_JS.integrity;
    script.crossOrigin = 'anonymous';
    script.referrerPolicy = 'no-referrer';
    script.async = true;
    script.onload = () => (win.supabase && typeof win.supabase.createClient === 'function'
      ? resolve(win.supabase)
      : reject(new Error('sdk_load_failed')));
    script.onerror = () => reject(new Error('sdk_load_failed'));
    doc.head.append(script);
  });
}

/**
 * @param {ReturnType<import('./config.mjs').resolveConfig>} config
 * @returns {Promise<{ ok: true, auth: object } | { ok: false, error: { code: string } }>}
 */
export async function createAuth(config, { doc = globalThis.document, win = globalThis.window } = {}) {
  if (config.mode === 'mock') return { ok: true, auth: createMockAuth({ persist: true }) };
  if (config.mode !== 'live') return { ok: false, error: { code: 'config_error', status: 0 } };
  try {
    const sdk = await loadSupabaseScript(doc, win);
    const client = sdk.createClient(config.supabaseUrl, config.publishableKey, {
      auth: {
        // 웹사이트 어느 페이지에서나 로그인 상태가 이어지도록 이 사이트의 localStorage에만 둔다. 앱으로 넘기지 않는다.
        persistSession: true,
        autoRefreshToken: true,
        storageKey: WEB_SESSION_KEY,
        storage: win.localStorage,
        detectSessionInUrl: false,
        // 메일 링크는 token_hash + verifyOtp로 처리한다. 링크를 다른 기기·브라우저에서 열어도
        // 동작해야 하므로 PKCE code_verifier에 묶지 않는다(AUTH_ARCHITECTURE.md 3.7).
        flowType: 'implicit',
      },
    });
    return { ok: true, auth: createSupabaseAdapter(client) };
  } catch {
    return { ok: false, error: { code: 'sdk_load_failed', status: 0 } };
  }
}
