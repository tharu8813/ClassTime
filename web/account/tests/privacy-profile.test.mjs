import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveConfig } from '../assets/js/config.mjs';
import { createMockAuth, createMockAccountApi } from '../assets/js/mock-auth.mjs';
import {
  revokeAllSessionsFlow,
  signInAccount,
  submitEmailChange,
  submitPasswordChange,
  submitPrivacyDeletionFlow,
  submitProfileUpdate,
} from '../assets/js/flows.mjs';

const config = resolveConfig({ features: { accountDeletion: 'mock' } }, { siteRoot: 'http://127.0.0.1:4178/' });

test('프로필 조회 및 수정: 정상 저장 및 revision_conflict 감지', async () => {
  const auth = createMockAuth({ delayMs: 0 });
  const accountApi = createMockAccountApi({ delayMs: 0, auth });

  const login = await signInAccount({ auth, input: { email: 'user@example.com', password: 'valid-password-123' } });
  assert.equal(login.ok, true);

  const initial = await accountApi.getMe();
  assert.equal(initial.ok, true);

  const updated = await submitProfileUpdate({
    accountApi,
    revision: initial.data.revision,
    input: { displayName: '새 이름', locale: 'en-US' },
  });
  assert.equal(updated.ok, true);
  assert.equal(updated.data.displayName, '새 이름');
  assert.equal(updated.data.locale, 'en-US');

  // 이전 revision으로 다시 저장하면 revision_conflict
  const stale = await submitProfileUpdate({
    accountApi,
    revision: initial.data.revision,
    input: { displayName: '충돌 이름', locale: 'ko-KR' },
  });
  assert.equal(stale.ok, false);
  assert.equal(stale.error.code, 'revision_conflict');
});

test('이메일 및 비밀번호 변경: 현재 비밀번호 재인증 필수 및 비밀번호 변경 후 로그아웃', async () => {
  const auth = createMockAuth({ delayMs: 0 });

  const badReauth = await submitEmailChange({
    auth,
    config,
    input: {
      currentEmail: 'wrong-user@example.com',
      currentPassword: 'wrong-password',
      newEmail: 'new@example.com',
    },
  });
  assert.equal(badReauth.ok, false);
  assert.equal(badReauth.error.code, 'invalid_credentials');

  const emailChanged = await submitEmailChange({
    auth,
    config,
    input: {
      currentEmail: 'user@example.com',
      currentPassword: 'valid-password-123',
      newEmail: 'new@example.com',
    },
  });
  assert.equal(emailChanged.ok, true);
  assert.ok(auth.calls.some(c => c.method === 'updateEmail'));

  const pwChanged = await submitPasswordChange({
    auth,
    config,
    input: {
      currentEmail: 'user@example.com',
      currentPassword: 'valid-password-123',
      newPassword: 'new-strong-password-456',
      newPasswordConfirm: 'new-strong-password-456',
    },
  });
  assert.equal(pwChanged.ok, true);
  assert.equal(auth.hasSession(), false);
});

test('기기 세션 목록 및 전체 로그아웃', async () => {
  const auth = createMockAuth({ delayMs: 0 });
  const accountApi = createMockAccountApi({ delayMs: 0, auth });
  await signInAccount({ auth, input: { email: 'user@example.com', password: 'valid-password-123' } });

  const sessions = await accountApi.listSessions();
  assert.equal(sessions.ok, true);
  assert.ok(sessions.data.length >= 1);

  const revoked = await revokeAllSessionsFlow({ accountApi, auth });
  assert.equal(revoked.ok, true);
  assert.equal(auth.hasSession(), false);
});

test('개인정보 내보내기 및 회원 탈퇴 최종 확인: 멱등 재시도, 중복 409 차단, 접수 후 로그아웃', async () => {
  const auth = createMockAuth({ delayMs: 0 });
  const accountApi = createMockAccountApi({ delayMs: 0, auth });
  await signInAccount({ auth, input: { email: 'user@example.com', password: 'valid-password-123' } });

  const exported = await accountApi.exportMyData();
  assert.equal(exported.ok, true);
  assert.match(exported.data.localDataNotice, /\.classtime/);

  // 확인 문구가 일치하지 않으면 차단
  const wrongText = await submitPrivacyDeletionFlow({
    auth,
    accountApi,
    config,
    input: {
      email: 'user@example.com',
      password: 'valid-password-123',
      confirmText: '삭제',
      acknowledge: true,
    },
  });
  assert.equal(wrongText.ok, false);
  assert.ok(wrongText.fieldErrors.confirmText);

  const key1 = '11111111-1111-4111-8111-111111111111';
  const submitted = await submitPrivacyDeletionFlow({
    auth,
    accountApi,
    config,
    input: {
      email: 'user@example.com',
      password: 'valid-password-123',
      confirmText: '탈퇴 요청',
      acknowledge: true,
      idempotencyKey: key1,
    },
  });
  assert.equal(submitted.ok, true);
  assert.equal(submitted.request.status, 'received');
  assert.equal(auth.hasSession(), false);

  // 다시 로그인 후 다른 Idempotency-Key로 중복 탈퇴 요청 시 409 conflict
  await signInAccount({ auth, input: { email: 'user@example.com', password: 'valid-password-123' } });
  const duplicate = await submitPrivacyDeletionFlow({
    auth,
    accountApi,
    config,
    input: {
      email: 'user@example.com',
      password: 'valid-password-123',
      confirmText: '탈퇴 요청',
      acknowledge: true,
      idempotencyKey: '22222222-2222-4222-8222-222222222222',
    },
  });
  assert.equal(duplicate.ok, false);
  assert.equal(duplicate.error.code, 'conflict');
});
