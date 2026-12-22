// 운영자 콘솔 회귀 테스트(2026-12-22 사용 흐름 점검).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { AdminApiError, state, summarizePanelLoads, switchReplyDraft, userLabel } from '../assets/admin.mjs';
import { ROOT } from '../scripts/check.mjs';

const ok = (value) => ({ status: 'fulfilled', value });
const no = (reason) => ({ status: 'rejected', reason });

// 회귀: 화면 하나(예: 오류 로그 500)만 실패해도 Promise.all이 로그인 전체를 실패시키고 서버 세션까지 끊었다.
test('one failing panel does not block sign-in; only the failed panels are named', () => {
  const outcome = summarizePanelLoads(
    [ok({}), no(new AdminApiError('요청 실패 (500)', 500)), ok({})],
    ['개요', '오류 로그', '계정'],
  );
  assert.equal(outcome.fatal, null);
  assert.deepEqual(outcome.failed, ['오류 로그']);
});

test('401/403 from any panel is fatal so the session ends (not a partial load)', () => {
  const forbidden = new AdminApiError('운영자 권한이 없는 계정입니다.', 403);
  const outcome = summarizePanelLoads([ok({}), no(new AdminApiError('x', 500)), no(forbidden)], ['a', 'b', 'c']);
  assert.equal(outcome.fatal, forbidden);
  const expired = new AdminApiError('세션이 만료되었습니다.', 401);
  assert.equal(summarizePanelLoads([no(expired), ok({})], ['a', 'b']).fatal, expired);
});

test('when every panel fails (API down), the first error is fatal', () => {
  const down = new Error('서버에 연결하지 못했습니다.');
  const outcome = summarizePanelLoads([no(down), no(new Error('later'))], ['a', 'b']);
  assert.equal(outcome.fatal, down);
});

// 회귀: 표시 이름이 없는 계정은 확인 창이 "undefined 계정의 이용을 제한합니다"로 보였다.
test('users without a display name get a readable label in confirms and notices', () => {
  assert.equal(userLabel({ id: '12345678-aaaa', displayName: '' }), '(이름 없음 · 12345678…)');
  assert.equal(userLabel({ id: 'u1' }), '(이름 없음 · u1)');
  assert.equal(userLabel({ id: 'u1', displayName: ' 홍길동 ' }), '홍길동');
  const src = readFileSync(path.join(ROOT, 'assets', 'admin.mjs'), 'utf8');
  assert.doesNotMatch(src, /\$\{user\.displayName\}/, 'messages must go through userLabel()');
});

test('a component status change that fails puts the select back to the saved value', () => {
  const src = readFileSync(path.join(ROOT, 'assets', 'admin.mjs'), 'utf8').replace(/\r\n/g, '\n');
  const block = src.slice(src.indexOf('function renderComponents'), src.indexOf('function renderIncidents'));
  assert.match(block, /onError: \(\) => \{ select\.value = comp\.status; \}/);
  assert.match(src, /onError\?\.\(err\)/, 'runAction calls onError on failure');
});

// 회귀: 답변을 보내다 연결이 끊겨 다시 누르면 새 Idempotency-Key로 같은 답변이 두 번 등록될 수 있었다.
test('retrying the same admin reply reuses its Idempotency-Key until it succeeds', () => {
  const src = readFileSync(path.join(ROOT, 'assets', 'admin.mjs'), 'utf8').replace(/\r\n/g, '\n');
  const block = src.slice(src.indexOf("getElementById('admin-reply-form')"));
  assert.match(block, /if \(pendingReply\.fingerprint !== fingerprint\) pendingReply = \{ fingerprint, key: crypto\.randomUUID\(\) \};/);
  assert.match(block, /pendingReply = \{ fingerprint: '', key: '' \};\n[\s\S]*?form\.reset\(\);/);
  assert.doesNotMatch(block, /const idempotencyKey = crypto\.randomUUID\(\)/);
});

// 회귀: 문의 A에 쓰던 답변이 문의 B를 열어도 칸에 남아 다른 사용자에게 보낼 수 있었다.
test('a reply draft stays with its ticket when another ticket is opened', () => {
  const fields = { 'admin-reply-body': { value: '' }, 'admin-reply-vis': { value: 'customer' } };
  const saved = globalThis.document;
  globalThis.document = { getElementById: (id) => fields[id] ?? null };
  try {
    state.activeTicketId = 'a';
    fields['admin-reply-body'].value = 'A에게 쓰던 메모';
    fields['admin-reply-vis'].value = 'internal';
    switchReplyDraft('b');
    state.activeTicketId = 'b';
    assert.deepEqual([fields['admin-reply-body'].value, fields['admin-reply-vis'].value], ['', 'customer']);
    switchReplyDraft('a');
    assert.deepEqual([fields['admin-reply-body'].value, fields['admin-reply-vis'].value], ['A에게 쓰던 메모', 'internal']);
  } finally {
    state.activeTicketId = null;
    globalThis.document = saved;
  }
});

const adminSource = () => readFileSync(path.join(ROOT, 'assets', 'admin.mjs'), 'utf8').replace(/\r\n/g, '\n');

// 회귀: 필터를 빠르게 바꾸면 늦게 온 이전 응답이 최신 목록을 덮었고, 로그아웃 뒤에 온 응답도 화면에 그려졌다.
test('late responses never replace a newer list or draw after sign-out', () => {
  const src = adminSource();
  for (const [fn, key] of [['loadUsers', 'users'], ['loadTickets', 'tickets'], ['loadAdminTicket', 'ticket']]) {
    const start = src.indexOf(`async function ${fn}(`);
    const block = src.slice(start, src.indexOf('\n}\n', start));
    assert.match(block, new RegExp(`if \\(seq !== requestSeq\\.${key}\\) return;`), fn);
  }
  assert.match(src, /if \(getToken\(\) !== token\) \{/);
  assert.match(src, /if \(err instanceof StaleSessionError\) return;/);
});

test('signing out removes the opened ticket and drafts from the page, not only from view', () => {
  const src = adminSource();
  const block = src.slice(src.indexOf('function resetPanels'), src.indexOf('function initTabs'));
  assert.match(block, /replyDrafts\.clear\(\)/);
  assert.match(block, /'admin-ticket-messages'\)\?\.replaceChildren\(\)/);
  assert.match(block, /'admin-reply-form'\)\?\.reset\(\)/);
});

test('a component that was never checked is not shown as 정상 in the select', () => {
  const src = adminSource();
  const block = src.slice(src.indexOf('function renderComponents'), src.indexOf('function renderIncidents'));
  assert.match(block, /if \(!choices\.includes\(comp\.status\)\)/);
});

test('loading placeholders are settled on failure and the console opens before the panels load', () => {
  const src = readFileSync(path.join(ROOT, 'assets', 'admin.mjs'), 'utf8').replace(/\r\n/g, '\n');
  const load = src.slice(src.indexOf('async function loadAllPanels'), src.indexOf('function partialLoadText'));
  assert.match(load, /settleSkeletons\(\);/);
  const signIn = src.slice(src.indexOf('async function signInAndLoad'), src.indexOf('function resetPanels'));
  assert.ok(signIn.indexOf('showPanelSkeletons()') < signIn.indexOf('await loadAllPanels()'));
  assert.match(signIn, /endSession\(\{ signOut: true \}\)/, '운영자가 아니면 열린 콘솔을 다시 닫는다');
});
