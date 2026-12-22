const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SITE = path.join(__dirname, '..', 'site');
const read = rel => fs.readFileSync(path.join(SITE, rel), 'utf8');

function loadStatusHelpers() {
  const sandbox = { globalThis: {} };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(read('assets/status.js'), sandbox);
  return sandbox.ClassTimeStatus;
}

test('status page shows the newest incident update, not the oldest', () => {
  const { latestUpdate } = loadStatusHelpers();
  // GET /v1/service-status lists updates oldest first (created_at.asc).
  const updates = [
    { body: '원인 확인 중', createdAt: '2026-12-20T01:00:00.000Z' },
    { body: '복구 완료, 모니터링 중', createdAt: '2026-12-20T03:00:00.000Z' },
    { body: '원인 확인됨', createdAt: '2026-12-20T02:00:00.000Z' },
  ];
  assert.equal(latestUpdate(updates).body, '복구 완료, 모니터링 중');
  assert.equal(latestUpdate([]), null);
  assert.equal(latestUpdate(undefined), null);
  assert.equal(latestUpdate([{ body: 'x', createdAt: 'not a date' }]), null);
});

test('status page explains rate limits and server errors instead of blaming the network', () => {
  const { failureText } = loadStatusHelpers();
  assert.match(failureText(429, '60'), /60초 뒤/);
  assert.match(failureText(429, null), /잠시 뒤/);
  assert.match(failureText(503), /서버가 응답하지 않습니다/);
  assert.match(failureText(0), /인터넷 연결/);
});

test('status page clears stale component states on failure and refreshes a returning tab', () => {
  const js = read('assets/status.js');
  assert.match(js, /function showFailure/);
  assert.match(js, /item\.dataset\.state = 'unknown'/);
  assert.match(js, /visibilitychange/);
});

test('download page gives install verification and the current online policy', () => {
  const html = read('download/index.html');
  assert.match(html, /id="verify"/);
  assert.match(html, /SHA256SUMS\.txt/);
  assert.match(html, /Get-FileHash/);
  assert.match(html, /SmartScreen/);
  assert.match(html, /선생님의 승인/);
  // The online client already ships; the page must not call it a future plan.
  assert.doesNotMatch(html, /제공할 예정입니다/);
  assert.doesNotMatch(html, /설치본 검증 후/);
});

test('account links go straight to the account pages, without a redirect hop', () => {
  for (const page of ['index.html', 'student/index.html']) {
    const html = read(page);
    assert.doesNotMatch(html, /account-dev\.class-time\.app\/signup\//, page);
  }
});

test('account menu adds the account stylesheet only after the account config loaded', () => {
  const js = read('assets/account-menu.mjs');
  const config = js.indexOf('await loadScript(`${root}assets/config.js`)');
  const css = js.indexOf("css.href = `${root}assets/site-account.css`");
  assert.ok(config > 0 && css > config, 'config.js must load before the stylesheet is added');
  assert.match(js, /css\?\.remove\(\)/);
});
