import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectKey, resolveConfig, signupAllowed, isAllowedAuthRedirect, SUPABASE_JS } from '../assets/js/config.mjs';

const jwt = payload => ['eyJhbGciOiJIUzI1NiJ9', Buffer.from(JSON.stringify(payload)).toString('base64url'), 'signature'].join('.');
const env = { siteRoot: 'http://127.0.0.1:4178/' };
// 테스트용 가짜 값. 실제 키가 아니다(형식만 같음).
const FAKE_PUBLISHABLE = ['sb', 'publishable', 'TESTONLY'].join('_');
const FAKE_SECRET = ['sb', 'secret', 'TESTONLY'].join('_');

test('키 종류 판별: 공개 키만 허용하고 secret·service_role을 구분한다', () => {
  assert.equal(inspectKey(''), 'empty');
  assert.equal(inspectKey(undefined), 'empty');
  assert.equal(inspectKey(FAKE_PUBLISHABLE), 'publishable');
  assert.equal(inspectKey(FAKE_SECRET), 'secret');
  assert.equal(inspectKey(jwt({ role: 'anon' })), 'anon-jwt');
  assert.equal(inspectKey(jwt({ role: 'service_role' })), 'service-role-jwt');
  assert.equal(inspectKey('not-a-key'), 'unknown');
});

test('설정이 비어 있으면 Mock 모드', () => {
  const config = resolveConfig({}, env);
  assert.equal(config.mode, 'mock');
  assert.equal(config.confirmUrl, 'http://127.0.0.1:4178/auth/confirm/');
  assert.equal(config.minPasswordLength, 10);
  assert.equal(config.features.accountDeletion, 'disabled');
  assert.equal(config.publishableKey, '');
});

test('주소와 공개 키가 있으면 live 모드', () => {
  const config = resolveConfig({ supabaseUrl: 'https://example.supabase.co/', supabasePublishableKey: FAKE_PUBLISHABLE, siteUrl: 'https://account.example.org/' }, env);
  assert.equal(config.mode, 'live');
  assert.equal(config.supabaseUrl, 'https://example.supabase.co');
  assert.equal(config.confirmUrl, 'https://account.example.org/auth/confirm/');
});

test('secret·service_role 키가 들어 있으면 Mock이어도 invalid로 멈춘다', () => {
  for (const key of [FAKE_SECRET, jwt({ role: 'service_role' })]) {
    for (const mode of ['auto', 'mock', 'live']) {
      const config = resolveConfig({ mode, supabaseUrl: 'https://example.supabase.co', supabasePublishableKey: key }, env);
      assert.equal(config.mode, 'invalid', `${mode}`);
      assert.equal(config.publishableKey, '');
      assert.match(config.problems.join(' '), /공개\(publishable\) 키만/);
      // 오류 문구에 키 값이 들어가지 않는다.
      assert.equal(config.problems.join(' ').includes(key), false);
    }
  }
});

test('https가 아닌 주소(로컬 제외)와 불완전한 live 설정은 invalid', () => {
  assert.equal(resolveConfig({ supabaseUrl: 'http://example.supabase.co', supabasePublishableKey: FAKE_PUBLISHABLE }, env).mode, 'invalid');
  assert.equal(resolveConfig({ supabaseUrl: 'http://127.0.0.1:54321', supabasePublishableKey: FAKE_PUBLISHABLE }, env).mode, 'live');
  assert.equal(resolveConfig({ mode: 'live' }, env).mode, 'invalid');
  assert.equal(resolveConfig({ siteUrl: 'http://account.example.org' }, env).mode, 'invalid');
  assert.equal(resolveConfig({ supabaseUrl: 'nope' }, env).mode, 'invalid');
});

test('계정 삭제 Mock은 Mock 모드에서만 켜지고, live에서는 apiUrl이 있을 때 켜진다', () => {
  assert.equal(resolveConfig({ features: { accountDeletion: 'mock' } }, env).features.accountDeletion, 'mock');
  const liveNoApi = resolveConfig({ supabaseUrl: 'https://example.supabase.co', supabasePublishableKey: FAKE_PUBLISHABLE, features: { accountDeletion: 'mock' } }, env);
  assert.equal(liveNoApi.features.accountDeletion, 'disabled');
  const liveWithApi = resolveConfig({ supabaseUrl: 'https://example.supabase.co', supabasePublishableKey: FAKE_PUBLISHABLE, apiUrl: 'https://api.example.workers.dev' }, env);
  assert.equal(liveWithApi.features.accountDeletion, 'live');
  assert.equal(liveWithApi.apiUrl, 'https://api.example.workers.dev');
});

test('정책 확정 전에는 실제 모드에서 가입을 막는다', () => {
  const base = { supabaseUrl: 'https://example.supabase.co', supabasePublishableKey: FAKE_PUBLISHABLE };
  assert.equal(signupAllowed(resolveConfig(base, env)), false);
  assert.equal(signupAllowed(resolveConfig({ ...base, policyReady: true }, env)), true);
  assert.equal(signupAllowed(resolveConfig({}, env)), true);
});

test('최소 비밀번호 길이는 범위 밖이면 기본값', () => {
  assert.equal(resolveConfig({ minPasswordLength: 12 }, env).minPasswordLength, 12);
  assert.equal(resolveConfig({ minPasswordLength: 3 }, env).minPasswordLength, 10);
  assert.equal(resolveConfig({ minPasswordLength: 'abc' }, env).minPasswordLength, 10);
  assert.equal(resolveConfig({ minPasswordLength: 100 }, env).minPasswordLength, 10);
});

test('supabase-js는 고정 버전과 SRI로 불러온다', () => {
  assert.match(SUPABASE_JS.version, /^\d+\.\d+\.\d+$/);
  assert.ok(SUPABASE_JS.src.startsWith('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@' + SUPABASE_JS.version + '/'));
  assert.match(SUPABASE_JS.integrity, /^sha384-[A-Za-z0-9+/]{64}$/);
});

test('isAllowedAuthRedirect: 동일 출처 /auth/confirm/만 허용하고 열린 리디렉션을 차단한다', () => {
  assert.equal(isAllowedAuthRedirect('https://account.classtime.kr/auth/confirm/', 'https://account.classtime.kr'), true);
  assert.equal(isAllowedAuthRedirect('http://127.0.0.1:4178/auth/confirm/', 'http://127.0.0.1:4178/'), true);
  assert.equal(isAllowedAuthRedirect('https://evil.example/auth/confirm/', 'https://account.classtime.kr'), false);
  assert.equal(isAllowedAuthRedirect('https://account.classtime.kr/recover/', 'https://account.classtime.kr'), false);
  assert.equal(isAllowedAuthRedirect('https://user:pass@account.classtime.kr/auth/confirm/', 'https://account.classtime.kr'), false);
  assert.equal(isAllowedAuthRedirect('http://account.classtime.kr/auth/confirm/', 'https://account.classtime.kr'), false);
});
