// 계정 웹 사용 흐름 점검(2026-12-22) 회귀 테스트.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createPendingRequest, incidentText, supportErrorMessage, TICKET_CATEGORY_LABELS,
} from '../support/support.mjs';
import { SIGNED_OUT_NOTICES, profileLoadFailedMessage } from '../assets/js/pages/profile.mjs';
import { offersConfirmResend } from '../assets/js/pages/login.mjs';
import { sessionKey } from '../assets/js/site-account.mjs';
import { signInAccount } from '../assets/js/flows.mjs';
import { createMockAuth } from '../assets/js/mock-auth.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = rel => readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');

// --- 고객지원 ---

test('고객지원: 같은 문의를 다시 보내면 같은 Idempotency-Key, 처리 중에는 다시 보내지 않는다', () => {
  let n = 0;
  const req = createPendingRequest(() => `k${++n}`);
  assert.equal(req.begin('A'), 'k1');
  assert.equal(req.begin('A'), null, '처리 중 두 번째 클릭은 무시');
  req.fail();
  assert.equal(req.begin('A'), 'k1', '실패 후 같은 내용 재시도는 같은 키');
  req.fail();
  assert.equal(req.begin('B'), 'k2', '내용이 바뀌면 새 키(서버의 idempotency_conflict 방지)');
  req.succeed();
  assert.equal(req.begin('B'), 'k3', '성공 뒤에는 새 요청');
});

test('고객지원: 서버 message 원문 대신 코드별 한국어 안내를 보여 준다', () => {
  assert.match(supportErrorMessage({ code: 'feature_disabled' }), /미리보기/);
  assert.match(supportErrorMessage({ code: 'network_error' }), /인터넷 연결/);
  assert.match(supportErrorMessage({ code: 'not_found' }), /문의를 찾을 수 없습니다/);
  assert.doesNotMatch(supportErrorMessage({ code: 'conflict' }), /탈퇴/, '탈퇴 문구가 문의 화면에 나오지 않게');
  const src = read('support/support.mjs');
  assert.doesNotMatch(src, /error\?\.message/, '서버 message를 화면에 쓰지 않는다');
  assert.doesNotMatch(src, /API 엔드포인트/);
});

test('고객지원: 장애 등급·상태와 문의 분류를 영어 코드 대신 한국어로 보여 준다', () => {
  assert.deepEqual(incidentText({ severity: 'major', status: 'investigating', title: '로그인 지연' }), {
    title: '[장애 · 주요] 로그인 지연',
    meta: '상태: 원인 조사 중',
  });
  assert.equal(incidentText({ severity: 'weird', status: 'weird', title: 'x' }).meta, '상태: 기타');
  for (const value of ['bug', 'question', 'account', 'feature', 'security', 'other']) {
    assert.ok(TICKET_CATEGORY_LABELS[value], value);
    assert.match(read('support/index.html'), new RegExp(`<option value="${value}">`), `${value} 선택지`);
  }
});

test('고객지원: 상태 미확인은 정상(초록)으로 칠하지 않는다', () => {
  const css = read('support/support.css');
  const base = css.match(/\.status-pill \{([^}]*)\}/)[1];
  assert.doesNotMatch(base, /#e8f5e9|#1b5e20/, '기본(미확인) 색은 중립');
  assert.match(css, /\.status-pill\[data-state="operational"\] \{[^}]*#e8f5e9/);
});

test('고객지원: 사라진 토큰 입력 안내가 남지 않고, 로그인 전에는 양식을 잠그고 이유를 보여 준다', () => {
  const html = read('support/index.html');
  const js = read('support/support.mjs');
  assert.doesNotMatch(html + js, /토큰/);
  assert.match(html, /id="ticket-signin-hint"[^>]*>문의를 등록하려면 먼저 <a href="\.\.\/login\/\?next=support">로그인<\/a>/);
  assert.match(js, /setFormEnabled\(signedIn\)/);
  assert.doesNotMatch(html, /class="btn (primary|secondary)"/, '디자인 시스템 버튼 클래스(btn-primary 등)를 쓴다');
  assert.match(html, /id="reply-feedback" role="status"/, '답변 실패 문구는 답변 양식 옆에');
});

// --- 내 계정 ---

test('내 계정: 비밀번호 변경·전체 로그아웃 뒤 로그인 화면에 이유를 보여 준다', () => {
  assert.match(SIGNED_OUT_NOTICES.password, /비밀번호를 변경했습니다/);
  assert.match(SIGNED_OUT_NOTICES.revoked, /모든 기기에서 로그아웃/);
  const html = read('profile/index.html');
  const signin = html.slice(html.indexOf('data-view="signin"'), html.indexOf('data-view="manage"'));
  assert.match(signin, /<p class="notice ok" role="status" data-signin-notice hidden><\/p>/);
  assert.doesNotMatch(html, /data-password-ok/, '숨겨진 화면 안의 성공 문구(보이지 않음)는 없앤다');
  const js = read('assets/js/pages/profile.mjs');
  assert.match(js, /backToSignin\('password'\)/);
  assert.match(js, /backToSignin\('revoked'\)/);
});

test('내 계정: 프로필을 읽지 못하면 저장을 잠그고 이유를 보여 준다(If-Match "null" 저장 방지)', () => {
  assert.match(profileLoadFailedMessage({ code: 'network_error' }), /^프로필을 불러오지 못해 저장할 수 없습니다\. 서버에 연결하지 못했습니다/);
  assert.match(profileLoadFailedMessage(undefined), /\[새로 고침\]/);
  const js = read('assets/js/pages/profile.mjs');
  assert.match(js, /\$\('button\[type="submit"\]', profileForm\)\.disabled = !loaded;/);
});

test('내 계정: 모든 기기 로그아웃은 한 번 더 확인한다', () => {
  const js = read('assets/js/pages/profile.mjs');
  const block = js.slice(js.indexOf("$('#revoke-all-btn').addEventListener"));
  assert.match(block.slice(0, 400), /globalThis\.confirm\(/);
});

// --- 로그인 ---

test('로그인: 가입 확인 전 계정이면 확인 메일 다시 보내기를 보여 준다', async () => {
  const auth = createMockAuth({ delayMs: 0 });
  const unconfirmed = await signInAccount({ auth, input: { email: 'unconfirmed@school.kr', password: 'x' } });
  assert.equal(offersConfirmResend(unconfirmed), true);
  const wrong = await signInAccount({ auth, input: { email: 'wrong@school.kr', password: 'x' } });
  assert.equal(offersConfirmResend(wrong), false, '비밀번호 오류에는 보여 주지 않는다');
  assert.equal(offersConfirmResend({ ok: true }), false);
  const html = read('login/index.html');
  assert.match(html, /data-unconfirmed hidden/);
  assert.match(html, /data-resend-confirm/);
});

// --- 상단 계정 메뉴 ---

test('상단 메뉴: 토큰 갱신처럼 같은 계정의 알림에는 다시 그리지 않는다', () => {
  assert.equal(sessionKey({ signedIn: true, email: 'A@b.kr' }), sessionKey({ signedIn: true, email: 'a@b.kr' }));
  assert.notEqual(sessionKey({ signedIn: true, email: 'a@b.kr' }), sessionKey({ signedIn: true, email: 'c@b.kr' }));
  assert.equal(sessionKey({ signedIn: false, email: 'a@b.kr' }), 'out');
  assert.equal(sessionKey(null), 'out');
});

// --- 약관 링크 ---

test('약관·개인정보 처리방침 링크는 초안 문서로 간다(빈 "준비 중" 자리로 보내지 않음)', () => {
  const pages = ['', 'signup/', 'login/', 'recover/', 'delete/', 'privacy/', 'profile/', 'teacher/', 'auth/confirm/'];
  for (const page of pages) {
    const html = read(path.join(page, 'index.html'));
    const up = page ? page.split('/').filter(Boolean).map(() => '../').join('') : './';
    assert.ok(html.includes(`<a href="${up}legal/">이용약관·개인정보 처리방침(초안)</a>`), `${page || '/'} 바닥글`);
    assert.doesNotMatch(html, /#policies">이용약관/, `${page || '/'}`);
  }
  assert.match(read('index.html'), /href="legal\/terms\/"/);
  assert.match(read('signup/index.html'), /href="\.\.\/legal\/privacy\/"/);
});

test('재설정 메일 다시 보내기가 실패하면 초록(성공) 상자에 오류를 쓰지 않는다', () => {
  const js = read('assets/js/pages/recover.mjs');
  assert.match(js, /status\.classList\.toggle\('err', result\.view !== 'sent'\)/);
});
