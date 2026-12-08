// 로컬 미리보기·테스트용 가짜 인증. 네트워크를 쓰지 않고 메일도 보내지 않는다.
// 시나리오는 입력값으로 고른다(README "Mock 시나리오" 표).
//   이메일 앞부분: ratelimit → 메일 요청 제한, offline → 연결 실패, blocked → 가입 중지,
//                 wrong → 로그인 실패, unconfirmed → 메일 미확인
//   token_hash  : mock-valid… → 성공, mock-offline… → 연결 실패, 그 밖 → 만료·사용됨(otp_expired)
//   비밀번호    : WEAK_PASSWORDS → 쉬운 비밀번호, mock-same-password → 이전과 같음
// 호출 기록에는 비밀번호·토큰을 남기지 않는다.

export const WEAK_PASSWORDS = Object.freeze(['password1234', '1234567890', 'qwerty123456']);
export const SAME_PASSWORD = 'mock-same-password';

const fail = (code, status = 400) => ({ ok: false, error: { code, status } });
const ok = () => ({ ok: true });

function emailScenario(email) {
  const local = String(email || '').split('@')[0].toLowerCase();
  if (local.startsWith('offline')) return fail('network_error', 0);
  if (local.startsWith('ratelimit')) return fail('over_email_send_rate_limit', 429);
  return null;
}

function passwordScenario(password) {
  if (WEAK_PASSWORDS.includes(password)) return fail('weak_password', 422);
  return null;
}

export function createMockAuth({ delayMs = 250 } = {}) {
  const calls = [];
  let session = null; // 'recovery' | 'user' | null
  const wait = () => (delayMs > 0 ? new Promise(resolve => setTimeout(resolve, delayMs)) : Promise.resolve());
  const record = entry => calls.push(Object.freeze(entry));

  return Object.freeze({
    kind: 'mock',
    calls,
    hasSession: () => session !== null,
    async signUp({ email, password, redirectTo }) {
      record({ method: 'signUp', redirectTo });
      await wait();
      const local = String(email || '').split('@')[0].toLowerCase();
      if (local.startsWith('blocked')) return fail('signup_disabled', 422);
      // 이미 가입된 주소도 성공처럼 응답한다(Supabase의 이메일 확인 켜짐 동작과 같다).
      return emailScenario(email) || passwordScenario(password) || ok();
    },
    async resend({ email, redirectTo }) {
      record({ method: 'resend', redirectTo });
      await wait();
      return emailScenario(email) || ok();
    },
    async verifyOtp({ tokenHash, type }) {
      record({ method: 'verifyOtp', type });
      await wait();
      const token = String(tokenHash || '');
      if (token.startsWith('mock-offline')) return fail('network_error', 0);
      if (!token.startsWith('mock-valid')) return fail('otp_expired', 403);
      session = type === 'recovery' ? 'recovery' : 'user';
      return ok();
    },
    async resetPasswordForEmail({ email, redirectTo }) {
      record({ method: 'resetPasswordForEmail', redirectTo });
      await wait();
      // 없는 주소도 성공처럼 응답한다(계정 존재 여부를 드러내지 않음).
      return emailScenario(email) || ok();
    },
    async updatePassword({ password }) {
      record({ method: 'updatePassword' });
      await wait();
      if (!session) return fail('session_not_found', 401);
      if (password === SAME_PASSWORD) return fail('same_password', 422);
      return passwordScenario(password) || ok();
    },
    async signInWithPassword({ email }) {
      record({ method: 'signInWithPassword' });
      await wait();
      const local = String(email || '').split('@')[0].toLowerCase();
      if (local.startsWith('wrong')) return fail('invalid_credentials', 400);
      if (local.startsWith('unconfirmed')) return fail('email_not_confirmed', 400);
      const scenario = emailScenario(email);
      if (scenario) return scenario;
      session = 'user';
      return ok();
    },
    async signOut() {
      record({ method: 'signOut' });
      session = null;
      return ok();
    },
  });
}

/**
 * 계정 삭제 요청 Mock. 실제 API(POST /v1/me/deletion-request)는 Phase 9 [계획]이다.
 * 요청을 보관하지 않는다.
 */
export function createMockDeletionApi({ delayMs = 250 } = {}) {
  return Object.freeze({
    kind: 'mock',
    async requestDeletion({ signedIn }) {
      if (delayMs > 0) await new Promise(resolve => setTimeout(resolve, delayMs));
      if (!signedIn) return fail('unauthorized', 401);
      return { ok: true, status: 'received' };
    },
  });
}
