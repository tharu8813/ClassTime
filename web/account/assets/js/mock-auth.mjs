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

// 미리보기에서도 페이지를 옮겨 다닐 때 로그인 상태가 이어지게 이 탭의 sessionStorage에 이메일만 둔다.
const MOCK_SESSION_KEY = 'classtime-web-auth-mock';
const mockStore = () => { try { return globalThis.sessionStorage || null; } catch { return null; } };

export function createMockAuth({ delayMs = 250, persist = false } = {}) {
  const calls = [];
  const store = persist ? mockStore() : null;
  let sessionEmail = store?.getItem(MOCK_SESSION_KEY) || '';
  let session = sessionEmail ? 'user' : null; // 'recovery' | 'user' | null
  const remember = email => { sessionEmail = email; try { if (email) store?.setItem(MOCK_SESSION_KEY, email); else store?.removeItem(MOCK_SESSION_KEY); } catch { /* optional */ } };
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
    async updateEmail({ email, redirectTo }) {
      record({ method: 'updateEmail', redirectTo });
      await wait();
      if (!session) return fail('session_not_found', 401);
      return emailScenario(email) || ok();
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
      remember(String(email || ''));
      return ok();
    },
    async signOut() {
      record({ method: 'signOut' });
      session = null;
      remember('');
      return ok();
    },
    async getSessionInfo() {
      return session === 'user' ? { signedIn: true, email: sessionEmail } : { signedIn: false, email: '' };
    },
    onSessionChange() {
      return () => {};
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

/**
 * 프로필·세션·개인정보 요청·내보내기 Mock API.
 * 실제 Worker API 계약을 흉내 내며 브라우저 저장소에 아무것도 남기지 않는다.
 */
export function createMockAccountApi({ delayMs = 150, auth } = {}) {
  const wait = () => (delayMs > 0 ? new Promise(resolve => setTimeout(resolve, delayMs)) : Promise.resolve());
  let me = {
    id: '00000000-0000-4000-8000-000000000001',
    displayName: '홍길동(미리보기)',
    avatarUrl: null,
    locale: 'ko-KR',
    roles: ['student'],
    revision: 1001,
    schoolName: null,
    gradeLevel: null,
    className: null,
    studentNumber: null,
    subject: null,
    bio: null,
  };
  const ROLE_FIELDS = ['schoolName', 'gradeLevel', 'className', 'studentNumber', 'subject', 'bio'];
  let sessions = [
    { id: '10000000-0000-4000-8000-000000000001', createdAt: '2026-12-09T09:00:00.000Z', userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) ClassTime-Preview', current: true },
    { id: '10000000-0000-4000-8000-000000000002', createdAt: '2026-12-08T14:30:00.000Z', userAgent: 'ClassTime Desktop / Windows 11', current: false },
  ];
  const privacyRequests = [];
  const usedIdempotencyKeys = new Map();

  const ensureAuth = () => {
    if (auth && typeof auth.hasSession === 'function' && !auth.hasSession()) {
      return { ok: false, error: { code: 'unauthorized', status: 401 } };
    }
    return null;
  };

  return Object.freeze({
    kind: 'mock',
    async getMe() {
      await wait();
      // 미리보기: 이메일에 teacher가 들어 있으면 교사 계정 화면을 보여 준다.
      const email = (await auth?.getSessionInfo?.())?.email || '';
      if (/teacher/i.test(email.split('@')[0]) && !me.roles.includes('teacher')) me = { ...me, roles: ['student', 'teacher'] };
      return ensureAuth() || { ok: true, data: { ...me, roles: [...me.roles] } };
    },
    async updateProfile({ displayName, locale, revision, ...roleFields }) {
      await wait();
      const unauth = ensureAuth();
      if (unauth) return unauth;
      if (revision !== me.revision) {
        return { ok: false, error: { code: 'revision_conflict', status: 409 } };
      }
      me = {
        ...me,
        displayName: displayName !== undefined ? displayName.trim() : me.displayName,
        locale: locale !== undefined ? locale : me.locale,
        ...Object.fromEntries(ROLE_FIELDS.filter(key => roleFields[key] !== undefined).map(key => [key, roleFields[key]])),
        revision: me.revision + 1,
      };
      return { ok: true, data: { ...me, roles: [...me.roles] } };
    },
    async listSessions() {
      await wait();
      return ensureAuth() || { ok: true, data: sessions.map(s => ({ ...s })) };
    },
    async revokeAllSessions() {
      await wait();
      const unauth = ensureAuth();
      if (unauth) return unauth;
      sessions = [];
      if (auth) await auth.signOut();
      return { ok: true };
    },
    async listPrivacyRequests() {
      await wait();
      return ensureAuth() || { ok: true, data: { items: privacyRequests.map(r => ({ ...r })) } };
    },
    async requestDeletion({ idempotencyKey, acknowledge }) {
      await wait();
      const unauth = ensureAuth();
      if (unauth) return unauth;
      if (!acknowledge) return { ok: false, error: { code: 'invalid_request', status: 400 } };
      if (idempotencyKey && usedIdempotencyKeys.has(idempotencyKey)) {
        return { ok: true, replayed: true, data: { ...usedIdempotencyKeys.get(idempotencyKey) } };
      }
      if (privacyRequests.some(r => r.kind === 'deletion' && ['received', 'verified', 'processing'].includes(r.status))) {
        return { ok: false, error: { code: 'conflict', status: 409 } };
      }
      const now = new Date().toISOString();
      const created = {
        id: '20000000-0000-4000-8000-000000000001',
        kind: 'deletion',
        status: 'received',
        resolutionCode: null,
        createdAt: now,
        updatedAt: now,
        resolvedAt: null,
      };
      privacyRequests.unshift(created);
      if (idempotencyKey) usedIdempotencyKeys.set(idempotencyKey, created);
      return { ok: true, replayed: false, data: { ...created } };
    },
    async exportMyData() {
      await wait();
      const unauth = ensureAuth();
      if (unauth) return unauth;
      return {
        ok: true,
        data: {
          exportedAt: new Date().toISOString(),
          account: { ...me, roles: [...me.roles] },
          sessions: sessions.map(s => ({ ...s })),
          privacyRequests: privacyRequests.map(r => ({ ...r })),
          dataSummary: {
            ownedWorkspaceCount: 0,
            enrollmentCount: 1,
            submissionCount: 3,
            storageObjectCount: 2,
            storageTotalBytes: 2048,
            openPrivacyRequestCount: privacyRequests.filter(r => ['received', 'verified', 'processing'].includes(r.status)).length,
          },
          localDataNotice: '내 PC에 저장된 수업 파일(.classtime), 워크스페이스(.classworkspace), 제출 파일(.classresult)은 온라인 계정과 별도이며 탈퇴 요청 시에도 삭제되지 않습니다.',
        },
      };
    },
  });
}
