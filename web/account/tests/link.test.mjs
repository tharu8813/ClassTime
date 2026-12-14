import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { readAuthLink, classifyLink, normalizeType } from '../assets/js/link.mjs';

const classify = (search, hash = '') => classifyLink(readAuthLink({ search, hash }));
const VALID_HASH = 'a'.repeat(56);

test('가입·재설정·이메일 변경 링크는 verify로 분류한다', () => {
  assert.deepEqual(classify(`?token_hash=${VALID_HASH}&type=signup`), { kind: 'verify', tokenHash: VALID_HASH, type: 'signup', linkType: 'signup' });
  assert.equal(classify(`?token_hash=${VALID_HASH}&type=email`).linkType, 'signup');
  assert.equal(classify(`?token_hash=${VALID_HASH}&type=recovery`).linkType, 'recovery');
  assert.equal(classify(`?token_hash=${VALID_HASH}&type=email_change`).linkType, 'email_change');
  assert.equal(classify(`?token_hash=pkce_${VALID_HASH}&type=recovery`).kind, 'verify');
  assert.equal(normalizeType('email'), 'signup');
});

test('잘못된 링크는 이유와 함께 invalid로 분류한다', () => {
  assert.deepEqual(classify(''), { kind: 'invalid', reason: 'missing_token', linkType: '' });
  assert.equal(classify('?type=signup').reason, 'missing_token');
  assert.equal(classify('?token_hash=bad%20token!&type=signup').reason, 'malformed_token');
  assert.equal(classify('?token_hash=short&type=signup').reason, 'malformed_token');
  assert.equal(classify(`?token_hash=${'x'.repeat(300)}&type=signup`).reason, 'malformed_token');
  assert.equal(classify(`?token_hash=${VALID_HASH}&type=invite`).reason, 'unsupported_type');
  // magiclink: 프로그램이 여는 일회용 웹 로그인(next는 정해진 이름만).
  assert.deepEqual(classify(`?token_hash=${VALID_HASH}&type=magiclink&next=support`), { kind: 'verify', tokenHash: VALID_HASH, type: 'magiclink', linkType: 'magiclink', next: 'support' });
  assert.equal(classify(`?token_hash=${VALID_HASH}&type=magiclink&next=https://evil.example`).next, '');
  assert.equal(classify(`?token_hash=${VALID_HASH}`).reason, 'unsupported_type');
  assert.equal(classify('?code=abc').reason, 'unsupported_link');
  assert.equal(classify('', '#access_token=x&refresh_token=y&type=recovery').reason, 'unsupported_link');
});

test('Supabase 오류 리디렉션: otp_expired·flow_state_expired는 만료, 그 밖은 invalid', () => {
  assert.deepEqual(classify('', '#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid'), { kind: 'expired', linkType: '' });
  assert.deepEqual(classify('?error=access_denied&error_code=flow_state_expired&type=recovery'), { kind: 'expired', linkType: 'recovery' });
  assert.equal(classify('?error=access_denied&error_code=otp_expired&type=recovery').linkType, 'recovery');
  assert.deepEqual(classify('?error=server_error'), { kind: 'invalid', reason: 'provider_error', linkType: '' });
  // 오류 코드에 이상한 문자가 있으면 그대로 쓰지 않는다.
  assert.equal(readAuthLink({ search: '?error_code=<script>' }).errorCode, 'unknown_error');
});

test('next·redirect_to 같은 이동 매개변수는 결과에 포함하지 않는다(열린 리디렉션 방지)', () => {
  const parsed = readAuthLink({ search: `?token_hash=${VALID_HASH}&type=signup&next=https://evil.example&redirect_to=https://evil.example` });
  assert.equal(JSON.stringify(parsed).includes('evil'), false);
});

function runCapture({ search, hash, replaceThrows = false }) {
  const calls = [];
  const win = {
    location: { pathname: '/auth/confirm/', search, hash },
    history: {
      replaceState(state, title, url) {
        if (replaceThrows) throw new Error('blocked');
        calls.push(url);
        win.location.search = '';
        win.location.hash = '';
      },
    },
  };
  const code = readFileSync(new URL('../assets/link-capture.js', import.meta.url), 'utf8');
  vm.runInNewContext(code, { window: win });
  return { win, calls };
}

test('link-capture.js는 주소창의 token_hash를 즉시 지우고 값은 한 번만 꺼낸다', () => {
  const { win, calls } = runCapture({ search: `?token_hash=${VALID_HASH}&type=recovery`, hash: '#x=1' });
  assert.deepEqual(calls, ['/auth/confirm/']);
  assert.equal(win.location.search, '');
  assert.equal(win.location.hash, '');
  const first = win.ClassTimeAuthLink.take();
  assert.equal(first.search, `?token_hash=${VALID_HASH}&type=recovery`);
  assert.equal(first.hash, '#x=1');
  assert.deepEqual({ ...win.ClassTimeAuthLink.take() }, { search: "", hash: "" });
  assert.throws(() => { 'use strict'; win.ClassTimeAuthLink = null; });
});

test('link-capture.js: 매개변수가 없으면 주소를 건드리지 않는다', () => {
  const { win, calls } = runCapture({ search: '', hash: '' });
  assert.deepEqual(calls, []);
  assert.deepEqual({ ...win.ClassTimeAuthLink.take() }, { search: "", hash: "" });
});

test('link-capture.js: 주소를 지우지 못하면 링크를 처리하지 않는다', () => {
  const { win } = runCapture({ search: `?token_hash=${VALID_HASH}&type=signup`, hash: '', replaceThrows: true });
  const taken = win.ClassTimeAuthLink.take();
  assert.equal(taken.search, '');
  assert.equal(classifyLink(readAuthLink(taken)).reason, 'missing_token');
});

test('isAuthFragment: 인증 값이 있는 #조각만 다시 처리한다(#main은 무시)', async () => {
  const { isAuthFragment } = await import('../assets/js/link.mjs');
  assert.equal(isAuthFragment('#main'), false);
  assert.equal(isAuthFragment(''), false);
  assert.equal(isAuthFragment('#error=access_denied&error_code=otp_expired'), true);
  assert.equal(isAuthFragment('#access_token=x&refresh_token=y'), true);
});
