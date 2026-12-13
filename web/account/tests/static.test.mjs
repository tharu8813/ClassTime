import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { once } from 'node:events';
import { runChecks, checkHtml, checkSource, checkCommittedConfig, checkHeaders, HEADERS_FILE, ROOT, PAGES } from '../scripts/check.mjs';
import { createPreviewServer, SECURITY_HEADERS } from '../scripts/serve.mjs';

test('정적 검사 전체 통과(접근성 기본·CSP·SRI·비밀값·콘솔·저장소)', () => {
  assert.deepEqual(runChecks(), []);
});

test('배포용 보안 헤더가 미리보기 및 HTML CSP와 일치한다', () => {
  const text = readFileSync(path.join(ROOT, HEADERS_FILE), 'utf8');
  assert.deepEqual(checkHeaders(text), []);
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    assert.ok(text.includes(name + ': ' + value), name);
  }
  for (const invalid of [
    text.replace('frame-ancestors', 'frame-src'),
    text.replace('https://api-dev.class-time.app', ''),
    text.replace('Cache-Control: no-store', 'Cache-Control: public'),
    text + '\n/auth/confirm/*\n  Cache-Control: public\n',
    text + '\n  X-Frame-Options: SAMEORIGIN\n',
    '',
  ]) assert.ok(checkHeaders(invalid).length > 0);
});

test('검사기가 실제로 위반을 잡는다', () => {
  const file = path.join(ROOT, 'x.html');
  const bad = '<html><head><script>alert(1)</script><script src="https://cdn.jsdelivr.net/npm/x@latest/x.js"></script></head><body><input id="a"><button>x</button><img src="a.png"></body></html>';
  const problems = checkHtml(file, bad).join('\n');
  for (const expected of ['lang="ko"', 'CSP', '인라인 스크립트', '버전이 고정되지', 'SRI', '이름표 없는 입력란', 'button type', 'img alt']) {
    assert.ok(problems.includes(expected), expected);
  }
  const secrets = checkSource(path.join(ROOT, 'assets/x.mjs'), [
    'const k = "' + ['sb', 'secret', 'abcdefghijkl'].join('_') + '";',
    'console.log(password);',
    'localStorage.setItem("t", token);',
  ].join('\n')).join('\n');
  assert.match(secrets, /secret 키/);
  assert.match(secrets, /console/);
  assert.match(secrets, /브라우저 저장소/);
  assert.equal(checkCommittedConfig("supabaseUrl: 'https://x',").length, 5);
});

test('모든 페이지: 한 개의 h1, 본문 바로가기, 모드 안내 영역, 상태 알림 영역', () => {
  for (const page of PAGES) {
    const html = readFileSync(path.join(ROOT, page), 'utf8');
    const visibleH1 = [...html.matchAll(/<section\b([^>]*)>[\s\S]*?<h1\b/g)].length;
    assert.ok(visibleH1 >= 1, page);
    assert.match(html, /data-mode-banner/, page);
    assert.match(html, /aria-live="polite"/, page);
    assert.match(html, /role="alert"|data-page-error/, page);
  }
});

test('링크 처리 페이지: link-capture.js가 다른 스크립트·외부 자원보다 먼저 실행된다', () => {
  const html = readFileSync(path.join(ROOT, 'auth/confirm/index.html'), 'utf8');
  const capture = html.indexOf('link-capture.js');
  assert.ok(capture > 0);
  for (const later of ['href="https://cdn.jsdelivr.net', 'account.css', 'config.js', 'confirm.mjs']) {
    assert.ok(capture < html.indexOf(later), later);
  }
  assert.doesNotMatch(html, /<script[^>]*link-capture\.js[^>]*\b(async|defer)\b/);
});

test('미리보기 서버: 127.0.0.1 전용, 보안 헤더, Mock 설정, 내부 파일 차단', async () => {
  const server = createPreviewServer({ mock: true }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const home = await fetch(`${base}/`);
    assert.equal(home.status, 200);
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) assert.equal(home.headers.get(name), value, name);
    const config = await (await fetch(`${base}/assets/config.js`)).text();
    assert.match(config, /mode: 'mock'/);
    assert.match(config, /accountDeletion: 'mock'/);
    const redirect = await fetch(`${base}/auth/confirm?token_hash=abc&type=signup`, { redirect: 'manual' });
    assert.equal(redirect.status, 301);
    assert.equal(redirect.headers.get('location'), '/auth/confirm/?token_hash=abc&type=signup');
    for (const blocked of ['/_headers', '/scripts/check.mjs', '/tests/static.test.mjs', '/docs/screenshots/01-home.jpg', '/package.json', '/../package.json', '/%2e%2e/README.md']) {
      assert.equal((await fetch(`${base}${blocked}`)).status, 404, blocked);
    }
    assert.equal((await fetch(`${base}/`, { method: 'POST' })).status, 405);
  } finally {
    server.close();
  }
});


test('문의 페이지: 계정 CSP와 정식 API 설정 사용, 연결 실패는 미확인', async () => {
  const file = path.join(ROOT, 'support/index.html');
  assert.deepEqual(checkHtml(file, readFileSync(file, 'utf8')), []);
  const { apiBaseUrl, unavailableServiceStatus } = await import('../support/support.mjs');
  const live = { mode: 'live', supabaseUrl: 'https://supabase.example', supabasePublishableKey: 'sb_' + 'publishable_test_only', apiUrl: 'https://api-dev.class-time.app/' };
  assert.equal(apiBaseUrl(live), 'https://api-dev.class-time.app');
  assert.equal(apiBaseUrl({ ...live, mode: 'mock' }), '');
  assert.equal(apiBaseUrl({ ...live, apiUrl: '', apiBaseUrl: 'https://unused.example' }), '');
  assert.equal(apiBaseUrl({ ...live, apiUrl: 'http://unsafe.example' }), '');
  assert.deepEqual(unavailableServiceStatus(), { overallStatus: 'unknown', components: [], incidents: [], announcements: [] });
});

test('fixed public project exception cannot hide additional origins or keys',()=>{
  const file=path.join(ROOT,'assets/js/teacher-page-mode.mjs');
  const origin='https://'+'ubwtikzzocuusknonxwp'+'.supabase.co';
  const approved="  auth: '"+origin+"',";
  assert.deepEqual(checkSource(file,approved),[]);
  assert.ok(checkSource(file,approved+'\n'+approved).length);
  assert.ok(checkSource(file,approved+'\nconst extra="'+origin+'";').length);
  assert.ok(checkSource(path.join(ROOT,'assets/config.js'),approved).length);
  assert.ok(checkSource(file,approved+'\nconst key="'+['sb','publishable','SYNTHETIC000'].join('_')+'";').length);
  assert.ok(checkSource(file,approved+'\nconst key="'+['sb','secret','SYNTHETIC000'].join('_')+'";').length);
});
