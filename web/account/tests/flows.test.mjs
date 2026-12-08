import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveConfig } from '../assets/js/config.mjs';
import { createMockAuth, createMockDeletionApi, WEAK_PASSWORDS, SAME_PASSWORD } from '../assets/js/mock-auth.mjs';
import { createSupabaseAdapter } from '../assets/js/auth-client.mjs';
import {
  submitSignup, resendSignupEmail, requestPasswordReset, handleConfirmLink, submitNewPassword, submitDeletionRequest,
} from '../assets/js/flows.mjs';

const config = resolveConfig({}, { siteRoot: 'http://127.0.0.1:4178/' });
const deletionConfig = resolveConfig({ features: { accountDeletion: 'mock' } }, { siteRoot: 'http://127.0.0.1:4178/' });
const PASSWORD = 'Correct-Horse-42';
const signupInput = (over = {}) => ({
  email: 'student@school.kr', password: PASSWORD, passwordConfirm: PASSWORD, consents: { terms: true, privacy: true }, ...over,
});
const newAuth = () => createMockAuth({ delayMs: 0 });
const link = search => ({ search, hash: '' });

test('회원가입 성공: 확인 메일 안내로 가고 emailRedirectTo는 /auth/confirm/', async () => {
  const auth = newAuth();
  const result = await submitSignup({ auth, config, input: signupInput({ email: '  student@school.kr ' }) });
  assert.deepEqual(result, { view: 'check-email', email: 'student@school.kr' });
  assert.equal(auth.calls[0].redirectTo, 'http://127.0.0.1:4178/auth/confirm/');
});

test('회원가입 입력 오류: 서버를 부르지 않고 칸별 한국어 오류', async () => {
  const auth = newAuth();
  const result = await submitSignup({
    auth, config,
    input: signupInput({ email: 'bad', password: 'short', consents: { terms: false, privacy: false } }),
  });
  assert.equal(result.view, 'form');
  assert.match(result.fieldErrors.email, /형식/);
  assert.match(result.fieldErrors.password, /10자 이상/);
  assert.match(result.fieldErrors.consentTerms, /이용약관/);
  assert.match(result.fieldErrors.consentPrivacy, /개인정보/);
  assert.equal(auth.calls.length, 0);

  const mismatch = await submitSignup({ auth, config, input: signupInput({ passwordConfirm: 'Different-Pass-1' }) });
  assert.match(mismatch.fieldErrors.passwordConfirm, /같지 않습니다/);
  const sameAsEmail = await submitSignup({ auth, config, input: signupInput({ email: 'abcdefghij@x.kr', password: 'abcdefghij@x.kr', passwordConfirm: 'abcdefghij@x.kr' }) });
  assert.match(sameAsEmail.fieldErrors.password, /이메일 주소를 비밀번호로/);
});

test('회원가입 서버 오류: 쉬운 비밀번호·요청 제한·연결 실패·가입 중지', async () => {
  const auth = newAuth();
  const weak = await submitSignup({ auth, config, input: signupInput({ password: WEAK_PASSWORDS[0], passwordConfirm: WEAK_PASSWORDS[0] }) });
  assert.match(weak.fieldErrors.password, /유출/);
  const limited = await submitSignup({ auth, config, input: signupInput({ email: 'ratelimit@school.kr' }) });
  assert.equal(limited.error.code, 'over_email_send_rate_limit');
  assert.match(limited.error.message, /1분/);
  const offline = await submitSignup({ auth, config, input: signupInput({ email: 'offline@school.kr' }) });
  assert.equal(offline.error.code, 'network_error');
  assert.match(offline.error.message, /인터넷 연결/);
  const blocked = await submitSignup({ auth, config, input: signupInput({ email: 'blocked@school.kr' }) });
  assert.equal(blocked.error.code, 'signup_disabled');
});

test('정책 미확정 live 설정에서는 가입 요청을 보내지 않는다', async () => {
  const auth = newAuth();
  const live = resolveConfig({ supabaseUrl: 'https://example.supabase.co', supabasePublishableKey: ['sb', 'publishable', 'TESTONLY'].join('_') }, { siteRoot: 'https://a.example/' });
  const result = await submitSignup({ auth, config: live, input: signupInput() });
  assert.equal(result.blocked, true);
  assert.equal(auth.calls.length, 0);
});

test('확인 메일 다시 보내기', async () => {
  const auth = newAuth();
  assert.deepEqual(await resendSignupEmail({ auth, config, email: 'student@school.kr' }), { ok: true });
  assert.equal((await resendSignupEmail({ auth, config, email: 'ratelimit@school.kr' })).error.code, 'over_email_send_rate_limit');
  assert.ok((await resendSignupEmail({ auth, config, email: '' })).fieldError);
});

test('가입 확인 링크: 성공하면 웹 세션을 바로 끝낸다', async () => {
  const auth = newAuth();
  const result = await handleConfirmLink({ auth, raw: link('?token_hash=mock-valid-signup&type=signup') });
  assert.deepEqual(result, { view: 'signup-done', linkType: 'signup' });
  assert.deepEqual(auth.calls.map(c => c.method), ['verifyOtp', 'signOut']);
  assert.equal(auth.hasSession(), false);
});

test('이메일 변경 확인 링크', async () => {
  const auth = newAuth();
  assert.equal((await handleConfirmLink({ auth, raw: link('?token_hash=mock-valid-change&type=email_change') })).view, 'email-changed');
});

test('만료·이미 사용한 링크는 expired, 형식이 틀린 링크는 서버를 부르지 않고 invalid', async () => {
  const auth = newAuth();
  assert.deepEqual(await handleConfirmLink({ auth, raw: link('?token_hash=mock-expired-0001&type=signup') }), { view: 'expired', linkType: 'signup' });
  assert.deepEqual(await handleConfirmLink({ auth, raw: link('?token_hash=mock-expired-0002&type=recovery') }), { view: 'expired', linkType: 'recovery' });
  const callsBefore = auth.calls.length;
  assert.equal((await handleConfirmLink({ auth, raw: link('?token_hash=bad%20token!&type=signup') })).reason, 'malformed_token');
  assert.equal((await handleConfirmLink({ auth, raw: link('') })).reason, 'missing_token');
  assert.equal((await handleConfirmLink({ auth, raw: link('?token_hash=mock-valid-x&type=invite') })).reason, 'unsupported_type');
  assert.equal((await handleConfirmLink({ auth, raw: { search: '', hash: '#error=access_denied&error_code=otp_expired' } })).view, 'expired');
  assert.equal(auth.calls.length, callsBefore);
});

test('연결 실패는 다시 시도할 수 있다(주소창 없이 메모리의 링크로)', async () => {
  const auth = newAuth();
  const result = await handleConfirmLink({ auth, raw: link('?token_hash=mock-offline-0001&type=signup') });
  assert.equal(result.view, 'error');
  assert.equal(result.error.code, 'network_error');
  assert.equal(typeof result.retry, 'function');
  assert.equal((await result.retry()).view, 'error');
});

test('비밀번호 재설정: 링크 확인 → 새 비밀번호 → 웹 로그아웃', async () => {
  const auth = newAuth();
  assert.deepEqual(await handleConfirmLink({ auth, raw: link('?token_hash=mock-valid-recovery&type=recovery') }), { view: 'new-password', linkType: 'recovery' });
  assert.equal(auth.hasSession(), true);

  const invalid = await submitNewPassword({ auth, config, input: { password: 'short', passwordConfirm: 'short' } });
  assert.match(invalid.fieldErrors.password, /10자 이상/);
  const same = await submitNewPassword({ auth, config, input: { password: SAME_PASSWORD, passwordConfirm: SAME_PASSWORD } });
  assert.match(same.fieldErrors.password, /다른 새 비밀번호/);
  const weak = await submitNewPassword({ auth, config, input: { password: WEAK_PASSWORDS[1], passwordConfirm: WEAK_PASSWORDS[1] } });
  assert.match(weak.fieldErrors.password, /유출/);

  const done = await submitNewPassword({ auth, config, input: { password: PASSWORD, passwordConfirm: PASSWORD } });
  assert.deepEqual(done, { view: 'password-updated' });
  assert.equal(auth.hasSession(), false);
  assert.equal(auth.calls.at(-1).method, 'signOut');
});

test('재설정 세션이 없으면(새로 고침 등) 만료 안내로 보낸다', async () => {
  const auth = newAuth();
  assert.deepEqual(await submitNewPassword({ auth, config, input: { password: PASSWORD, passwordConfirm: PASSWORD } }), { view: 'expired', linkType: 'recovery' });
});

test('재설정 메일 요청: 계정 존재 여부와 관계없이 같은 결과', async () => {
  const auth = newAuth();
  const known = await requestPasswordReset({ auth, config, email: 'student@school.kr' });
  const unknown = await requestPasswordReset({ auth, config, email: 'nobody@school.kr' });
  assert.equal(known.view, 'sent');
  assert.equal(unknown.view, 'sent');
  assert.equal(auth.calls[0].redirectTo, 'http://127.0.0.1:4178/auth/confirm/');
  assert.match((await requestPasswordReset({ auth, config, email: 'x' })).fieldErrors.email, /형식/);
  assert.equal((await requestPasswordReset({ auth, config, email: 'ratelimit@school.kr' })).error.code, 'over_email_send_rate_limit');
});

test('계정 삭제 요청: 기본은 비활성, Mock에서만 본인 확인 후 접수', async () => {
  const auth = newAuth();
  const input = { email: 'student@school.kr', password: PASSWORD, acknowledge: true };
  const disabled = await submitDeletionRequest({ auth, config, deletionApi: createMockDeletionApi({ delayMs: 0 }), input });
  assert.equal(disabled.error.code, 'feature_disabled');
  assert.equal(auth.calls.length, 0);

  const deletionApi = createMockDeletionApi({ delayMs: 0 });
  const missing = await submitDeletionRequest({ auth, config: deletionConfig, deletionApi, input: { email: '', password: '', acknowledge: false } });
  assert.ok(missing.fieldErrors.email && missing.fieldErrors.password && missing.fieldErrors.acknowledge);
  const wrong = await submitDeletionRequest({ auth, config: deletionConfig, deletionApi, input: { ...input, email: 'wrong@school.kr' } });
  assert.equal(wrong.error.code, 'invalid_credentials');
  const ok = await submitDeletionRequest({ auth, config: deletionConfig, deletionApi, input });
  assert.deepEqual(ok, { view: 'received' });
  assert.equal(auth.hasSession(), false);
});

test('Mock 호출 기록에 비밀번호·토큰·이메일을 남기지 않는다', async () => {
  const auth = newAuth();
  await submitSignup({ auth, config, input: signupInput() });
  await handleConfirmLink({ auth, raw: link('?token_hash=mock-valid-recovery&type=recovery') });
  await submitNewPassword({ auth, config, input: { password: PASSWORD, passwordConfirm: PASSWORD } });
  const text = JSON.stringify(auth.calls);
  assert.equal(text.includes(PASSWORD), false);
  assert.equal(text.includes('mock-valid-recovery'), false);
  assert.equal(text.includes('student@school.kr'), false);
});

test('supabase 어댑터: 올바른 인자로 부르고 토큰·세션을 밖으로 내보내지 않는다', async () => {
  const seen = [];
  const fakeAuth = new Proxy({}, {
    get: (_, method) => async (...args) => {
      seen.push({ method, args });
      if (method === 'verifyOtp') return { data: { session: { access_token: 'AT', refresh_token: 'RT' }, user: {} }, error: null };
      if (method === 'resetPasswordForEmail') return { data: null, error: { name: 'AuthApiError', code: 'over_email_send_rate_limit', status: 429, message: 'For security purposes, you can only request this after 60 seconds.' } };
      if (method === 'signUp') throw new TypeError('Failed to fetch');
      return { data: {}, error: null };
    },
  });
  const adapter = createSupabaseAdapter({ auth: fakeAuth });
  const verified = await adapter.verifyOtp({ tokenHash: 'h'.repeat(56), type: 'recovery' });
  assert.deepEqual(verified, { ok: true });
  assert.deepEqual(seen[0], { method: 'verifyOtp', args: [{ token_hash: 'h'.repeat(56), type: 'recovery' }] });

  const reset = await adapter.resetPasswordForEmail({ email: 'a@b.kr', redirectTo: 'https://x/auth/confirm/' });
  assert.deepEqual(reset, { ok: false, error: { code: 'over_email_send_rate_limit', status: 429 } });
  assert.deepEqual(seen[1].args, ['a@b.kr', { redirectTo: 'https://x/auth/confirm/' }]);

  assert.deepEqual(await adapter.signUp({ email: 'a@b.kr', password: 'p', redirectTo: 'https://x/auth/confirm/' }), { ok: false, error: { code: 'network_error', status: 0 } });
  assert.deepEqual(seen[2].args[0].options, { emailRedirectTo: 'https://x/auth/confirm/' });

  await adapter.signOut();
  assert.deepEqual(seen.at(-1).args, [{ scope: 'local' }]);
});
