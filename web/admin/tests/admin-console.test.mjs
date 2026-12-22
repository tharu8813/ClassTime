import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { environmentLabel, formatDateTime, label, PRIVACY_NEXT, tone } from '../assets/admin.mjs';
import { allowedApiOrigins, buildPages, renderConfig, validateApiBaseUrl } from '../scripts/build-pages.mjs';
import { EXPECTED_CSP, EXPECTED_HEADERS, parseHeadersFile, ROOT } from '../scripts/check.mjs';

test('status labels are Korean and unknown values fall back to the raw code', () => {
  assert.equal(label('ticketStatus', 'waiting_user'), '답변 대기');
  assert.equal(label('privacyKind', 'deletion'), '삭제(탈퇴)');
  assert.equal(label('componentStatus', 'outage'), '중단');
  assert.equal(label('ticketStatus', 'new_future_status'), 'new_future_status');
  assert.equal(tone('budgetStatus', 'exceeded'), 'err');
  assert.equal(tone('budgetStatus', 'no_data'), '');
});

test('privacy requests only advance to verified or processing from the console', () => {
  assert.deepEqual(
    Object.values(PRIVACY_NEXT).map((n) => n.status),
    ['verified', 'processing'],
  );
  for (const terminal of ['processing', 'completed', 'denied', 'withdrawn']) assert.equal(PRIVACY_NEXT[terminal], undefined);
});

test('dates render in Asia/Seoul and bad values render a dash', () => {
  assert.equal(formatDateTime('2026-12-14T00:30:00Z'), '2026. 12. 14. 09:30');
  assert.equal(formatDateTime(null), '-');
  assert.equal(formatDateTime('not-a-date'), '-');
});

test('environment label marks the dev API host', () => {
  assert.equal(environmentLabel(''), 'API 미설정');
  assert.equal(environmentLabel('https://api-dev.class-time.app'), '개발 환경 · api-dev.class-time.app');
  assert.equal(environmentLabel('nope'), 'API 주소 오류');
});

test('Pages _headers match the page CSP and lock framing, caching and indexing', () => {
  const headers = parseHeadersFile(readFileSync(path.join(ROOT, '_headers'), 'utf8'));
  for (const [name, value] of Object.entries(EXPECTED_HEADERS)) assert.equal(headers[name], value, name);
  assert.ok(headers['Content-Security-Policy'].startsWith(EXPECTED_CSP));
  assert.doesNotMatch(EXPECTED_CSP, /\*/, 'connect-src must name exact origins, no wildcards');
});

test('build accepts only the CSP-allowed https API origin', () => {
  assert.deepEqual(allowedApiOrigins(), ['https://api-dev.class-time.app', 'https://ubwtikzzocuusknonxwp.supabase.co']);
  assert.equal(validateApiBaseUrl('https://api-dev.class-time.app/'), 'https://api-dev.class-time.app');
  for (const bad of [
    '',
    'http://api-dev.class-time.app',
    'https://evil.example',
    'https://api-dev.class-time.app/v1',
    'https://user:pw@api-dev.class-time.app',
    'https://classtime-api-dev.example.workers.dev',
  ]) {
    assert.throws(() => validateApiBaseUrl(bad), undefined, bad);
  }
  const cfg = renderConfig('https://api-dev.class-time.app');
  assert.match(cfg, /apiBaseUrl: "https:\/\/api-dev\.class-time\.app"/);
  assert.match(cfg, /teacherReview: 'disabled'/);
  assert.match(cfg, /publishableKey: ""/);
});

const AUTH = {
  apiBaseUrl: 'https://api-dev.class-time.app',
  authBaseUrl: 'https://ubwtikzzocuusknonxwp.supabase.co',
  publishableKey: 'sb_publishable_testkey123',
  passwordResetUrl: 'https://account-dev.class-time.app/recover/',
};

test('build rejects secret keys and unsafe auth settings', () => {
  const out = mkdtempSync(path.join(os.tmpdir(), 'ct-admin-pages-'));
  try {
    for (const bad of [
      { publishableKey: ['sb', 'secret', 'abcdefgh1234'].join('_') },
      { publishableKey: '' },
      { authBaseUrl: 'https://evil.supabase.co' },
      { authBaseUrl: AUTH.apiBaseUrl },
      { passwordResetUrl: 'http://account-dev.class-time.app/recover/' },
      { passwordResetUrl: 'https://account-dev.class-time.app/recover/?next=x' },
    ]) {
      assert.throws(() => buildPages({ ...AUTH, ...bad, outDir: out }), undefined, JSON.stringify(bad));
    }
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

test('build output holds only the operator console with injected config', () => {
  const out = mkdtempSync(path.join(os.tmpdir(), 'ct-admin-pages-'));
  try {
    buildPages({ ...AUTH, outDir: out });
    for (const rel of ['index.html', '_headers', 'assets/admin.css', 'assets/admin.mjs', 'assets/admin-auth.mjs', 'assets/classtime.svg', 'assets/config.js']) {
      assert.ok(existsSync(path.join(out, rel)), rel);
    }
    for (const rel of ['teacher-review', 'teacher-local', 'tests', 'scripts', 'assets/teacher-admin-page.mjs', 'README.md']) {
      assert.equal(existsSync(path.join(out, rel)), false, rel);
    }
    const cfg = readFileSync(path.join(out, 'assets/config.js'), 'utf8');
    assert.match(cfg, /apiBaseUrl: "https:\/\/api-dev\.class-time\.app"/);
    assert.match(cfg, /authBaseUrl: "https:\/\/ubwtikzzocuusknonxwp\.supabase\.co"/);
    assert.match(cfg, /publishableKey: "sb_publishable_testkey123"/);
    assert.match(cfg, /passwordResetUrl: "https:\/\/account-dev\.class-time\.app\/recover\/"/);
    assert.match(cfg, /teacherReview: 'disabled'/);
    // The repository config stays empty.
    assert.match(readFileSync(path.join(ROOT, 'assets/config.js'), 'utf8'), /apiBaseUrl: ''/);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
  assert.throws(() => buildPages({ ...AUTH, outDir: ROOT }));
});

test('account list query carries role, search and the next-page cursor', async () => {
  const { usersQuery } = await import('../assets/admin.mjs');
  assert.equal(usersQuery({ role: '', q: '', cursor: null }), '?limit=50');
  assert.equal(usersQuery({ role: 'teacher', q: '김 교사', cursor: 'eyJvZmZzZXQiOjUwfQ' }), '?limit=50&role=teacher&q=%EA%B9%80+%EA%B5%90%EC%82%AC&cursor=eyJvZmZzZXQiOjUwfQ');
});

test('restricted accounts are hidden by default, counted in the summary, and unknown states stay visible', async () => {
  const { filterUsers, usersSummary, state } = await import('../assets/admin.mjs');
  assert.equal(state.users.status, 'active');
  const items = [{ id: 'a', suspended: false }, { id: 'b', suspended: true }, { id: 'c', suspended: true }, { id: 'd' }];
  const ids = (status) => filterUsers(items, status).map((user) => user.id);
  assert.deepEqual(ids('active'), ['a', 'd']);
  assert.deepEqual(ids('suspended'), ['b', 'c', 'd']);
  assert.deepEqual(ids('all'), ['a', 'b', 'c', 'd']);
  const summary = (patch, more = false) => usersSummary({ role: '', status: 'active', q: '', ...patch }, items, more);
  assert.equal(summary({}), '이용 중: 2명 · 이용 제한 2명 숨김');
  assert.equal(summary({ role: 'teacher', q: '김' }, true), '교사 · 이용 중 · "김" 검색: 2명 표시 (더 있음) · 이용 제한 2명 숨김');
  assert.equal(summary({ status: 'all' }), '전체: 4명');
  const html = readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  assert.match(html, /data-status="active" aria-pressed="true"/);
});

test('the account list keeps reading pages until the filter fills one screen, up to a limit', async () => {
  const { collectUsers, filterUsers } = await import('../assets/admin.mjs');
  const server = (total, isSuspended) => {
    const calls = [];
    return { calls, fetchPage: async (cursor) => {
      calls.push(cursor);
      const start = Number(cursor || 0), end = Math.min(start + 50, total);
      return { data: Array.from({ length: end - start }, (_, i) => ({ id: start + i, suspended: isSuspended(start + i) })), page: { nextCursor: end < total ? String(end) : null } };
    } };
  };
  // Newest 60 accounts are restricted: the first page alone would look empty.
  const hidden = server(67, (i) => i < 60);
  const first = await collectUsers(hidden.fetchPage, { status: 'active' });
  assert.equal(filterUsers(first.items, 'active').length, 7);
  assert.deepEqual([hidden.calls.length, first.cursor], [2, null]);
  // Without a filter one request is enough, and [더 보기] adds one more page after it.
  const all = server(200, () => false);
  const page1 = await collectUsers(all.fetchPage, { status: 'all' });
  assert.deepEqual([page1.items.length, page1.cursor, all.calls.length], [50, '50', 1]);
  const page2 = await collectUsers(all.fetchPage, { ...page1, status: 'all' });
  assert.deepEqual([page2.items.length, page2.cursor, all.calls.length], [100, '100', 2]);
  // A long run of restricted accounts stops at the limit and leaves a cursor for [더 보기].
  const long = server(1000, () => true);
  const capped = await collectUsers(long.fetchPage, { status: 'active' });
  assert.deepEqual([long.calls.length, capped.cursor], [5, '250']);
  // A newer request stops the older one after the page in flight.
  const stale = server(1000, () => true);
  await collectUsers(stale.fetchPage, { status: 'active', isCurrent: () => false });
  assert.equal(stale.calls.length, 1);
});

test('account status shows suspension first, then unconfirmed email, and a dash when Auth was not read', async () => {
  const { userStatus, label } = await import('../assets/admin.mjs');
  assert.deepEqual(userStatus({ suspended: true, emailConfirmed: false }), { text: '이용 제한', tone: 'err' });
  assert.deepEqual(userStatus({ suspended: false, emailConfirmed: false }), { text: '메일 미확인', tone: 'warn' });
  assert.deepEqual(userStatus({ suspended: false, emailConfirmed: true }), { text: '정상', tone: 'ok' });
  assert.deepEqual(userStatus({}), { text: '-', tone: '' });
  assert.equal(label('role', 'none'), '역할 없음');
});

test('table cells stay table cells: flex layout goes on a box inside the cell', () => {
  // A <td> with display:flex drops out of the table row, so its height and borders stop lining up.
  const css = readFileSync(path.join(ROOT, 'assets', 'admin.css'), 'utf8');
  const tdClasses = [...readFileSync(path.join(ROOT, 'assets', 'admin.mjs'), 'utf8').matchAll(/el\('td', '([^']+)'/g)]
    .flatMap((m) => m[1].split(/\s+/));
  for (const cls of new Set(tdClasses)) {
    for (const rule of css.matchAll(new RegExp(`\\.${cls}\\s*\\{([^}]*)\\}`, 'g'))) {
      assert.doesNotMatch(rule[1], /display\s*:\s*(inline-)?flex|display\s*:\s*grid/, `.${cls} is used on <td>`);
    }
  }
});
