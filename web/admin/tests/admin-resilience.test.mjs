// 운영자 콘솔 회귀 테스트(2026-12-22 사용 흐름 점검).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { AdminApiError, summarizePanelLoads, userLabel } from '../assets/admin.mjs';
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
  assert.match(block, /pendingReply = \{ fingerprint: '', key: '' \};\n\s+form\.reset\(\);/);
  assert.doesNotMatch(block, /const idempotencyKey = crypto\.randomUUID\(\)/);
});
