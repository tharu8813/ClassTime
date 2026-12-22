import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = rel => readFileSync(path.join(root, rel), 'utf8');
// 계정 관리 화면(홈·내 계정·개인정보·탈퇴)은 같은 탭 줄을 쓰고, 계정 만들기는 탭에서 별도 페이지로 넘어간다.
const CONSOLE_PAGES = ['', 'profile/', 'privacy/'];
// 계정 만들기·로그인·재설정·삭제 요청·메일 링크는 탭 없는 단독 페이지다.
const AUTH_PAGES = ['signup/', 'login/', 'recover/', 'delete/', 'auth/confirm/'];

test('계정 관리 화면마다 같은 탭 줄이 있고 현재 페이지만 표시된다', () => {
  for (const page of CONSOLE_PAGES) {
    const html = read(path.join(page, 'index.html'));
    const nav = html.match(/<nav class="acct-tabs" aria-label="계정 서비스">([\s\S]*?)<\/nav>/);
    assert.ok(nav, `${page || '/'}: 탭 줄`);
    const up = page ? '../' : './';
    const links = [...nav[1].matchAll(/<a class="acct-tab" href="([^"]+)"( aria-current="page")?>/g)];
    assert.deepEqual(links.map(l => l[1]), CONSOLE_PAGES.map(p => up + p), `${page || '/'}: 탭 순서`);
    const current = links.filter(link => link[2]);
    assert.equal(current.length, 1, `${page || '/'}: 현재 탭 하나`);
    assert.equal(current[0][1], up + page, `${page || '/'}: 현재 탭이 이 페이지`);
    assert.match(nav[1], new RegExp(`<a class="acct-tab acct-tab-out" href="${up.replace(/\./g, '\\.')}signup/" data-separate-page>계정 만들기`), `${page || '/'}: 계정 만들기 탭`);
  }
});

test('계정 만들기 등 단독 페이지에는 탭 줄이 없고 계정 홈으로 돌아가는 링크가 있다', () => {
  for (const page of AUTH_PAGES) {
    const html = read(path.join(page, 'index.html'));
    assert.doesNotMatch(html, /class="acct-tabs"/, page);
    assert.match(html, /<body class="auth-page">/, page);
    const up = page.split('/').filter(Boolean).map(() => '../').join('');
    assert.ok(html.includes(`<a href="${up}">계정 홈</a>`), `${page}: 계정 홈 링크`);
  }
});

test('가입 화면은 학생·교사 계정을 고르게 하지만 역할을 서버로 보내지 않는다', () => {
  const html = read('signup/index.html');
  assert.match(html, /name="accountKind" value="student" checked/);
  assert.match(html, /name="accountKind" value="teacher"/);
  const flows = read('assets/js/flows.mjs');
  const signup = flows.slice(flows.indexOf('export async function submitSignup'), flows.indexOf('export async function resendSignupEmail'));
  assert.ok(signup.length > 100, 'submitSignup 본문을 찾았다');
  assert.doesNotMatch(signup, /accountKind|role/, '가입 요청에 역할 정보가 없다');
});

// 3.0.0까지의 앱은 /account/signup 같은 없는 경로를 열어 스타일이 깨진 화면이 나왔다.
test('예전 앱이 여는 /account/… 경로는 실제 페이지로 넘어간다', () => {
  const rules = read('_redirects').split(/\r?\n/).filter(line => line.trim() && !line.startsWith('#')).map(line => line.trim().split(/\s+/));
  const map = Object.fromEntries(rules.map(([from, to, code]) => [from, `${to} ${code}`]));
  assert.equal(map['/account/signup'], '/signup/ 301');
  assert.equal(map['/account/recover'], '/recover/ 301');
  assert.equal(map['/account'], '/ 301');
});

// 회귀: 로그인한 사용자가 계정 페이지를 열면 로그인 양식이 잠깐 보였다가 계정 화면으로 바뀌던 문제.
// 세션을 읽기 전에는 로딩 화면만 보이고, 로그인 양식은 처음부터 숨겨져 있어야 한다.
test('세션에 따라 달라지는 페이지는 로딩 화면으로 시작하고 로그인 양식을 숨겨 둔다', () => {
  for (const page of ['profile/', 'privacy/', 'login/']) {
    const html = read(path.join(page, 'index.html'));
    const views = [...html.matchAll(/<(?:section|div)\b[^>]*\sdata-view="([^"]+)"[^>]*>/g)];
    assert.equal(views[0][1], 'loading', `${page}: 첫 화면은 로딩`);
    assert.doesNotMatch(views[0][0], /\shidden\b/, `${page}: 로딩 화면은 보인다`);
    for (const [tag, name] of views.slice(1)) assert.match(tag, /\shidden\b/, `${page}: ${name} 화면은 처음에 숨김`);
  }
});

// 회귀: 탈퇴 기능이 꺼진 설정(accountDeletion: 'disabled')에서 개인정보·탈퇴가 로딩 화면에 멈췄다.
// 로딩 화면으로 시작하는 페이지는 설정과 관계없이 세션 확인까지 가야 한다: 그 전에 main()에서 빠져나가지 않는다.
test('로딩 화면으로 시작하는 페이지는 세션을 확인하기 전에 main()을 끝내지 않는다', () => {
  for (const page of ['profile', 'privacy', 'login']) {
    const src = read(`assets/js/pages/${page}.mjs`).replace(/\r\n/g, '\n');
    const body = src.slice(src.indexOf('async function main'));
    // 바깥 들여쓰기(2칸) 줄의 return: if (!page) return; 하나만 허용한다.
    const early = body.split('\n').filter(line => /^ {2}(if .*\)\s*)?return\b/.test(line));
    assert.deepEqual(early.map(l => l.trim()), ['if (!page) return;'], `${page}: main()의 이른 return`);
    // 바깥 if 블록 안의 return도 같다(예: if (!enabled) { …; return; }).
    let depth = 0; const blocks = [];
    for (const line of body.split('\n')) {
      if (/^ {2}if \(.*\) \{$/.test(line)) { depth = 1; blocks.push([]); continue; }
      if (depth && /^ {2}\}$/.test(line)) { depth = 0; continue; }
      if (depth) blocks.at(-1).push(line);
    }
    for (const block of blocks) assert.ok(!block.some(l => /^ {4}return\b/.test(l)), `${page}: 바깥 if 블록에서 return`);
  }
});

test('상단 계정 메뉴는 로그인 상태를 읽는 동안 로그인·회원가입 버튼을 그리지 않는다', async () => {
  const { renderPending } = await import('../assets/js/site-account.mjs');
  const made = [];
  const doc = { createElement: tag => { const el = { tag, className: '', attrs: {}, setAttribute(k, v) { this.attrs[k] = v; } }; made.push(el); return el; } };
  const slot = { dataset: {}, attrs: {}, children: [], setAttribute(k, v) { this.attrs[k] = v; }, replaceChildren(...c) { this.children = c; } };
  renderPending(slot, doc);
  assert.equal(slot.dataset.state, 'pending');
  assert.equal(slot.attrs['aria-busy'], 'true');
  assert.deepEqual(slot.children.map(c => c.className), ['sa-pending']);
  const menu = read('../../site/assets/account-menu.mjs');
  assert.match(menu, /if \(!sameSite\) \{ links\(root\); return; \}/, '같은 사이트에서는 링크를 먼저 그리지 않는다');
});
