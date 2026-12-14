import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = rel => readFileSync(path.join(root, rel), 'utf8');
const PAGES = ['', 'signup/', 'recover/', 'profile/', 'privacy/', 'delete/'];

test('계정 서비스 페이지마다 같은 탭 줄이 있고 현재 페이지만 표시된다', () => {
  for (const page of PAGES) {
    const html = read(path.join(page, 'index.html'));
    const nav = html.match(/<nav class="acct-tabs" aria-label="계정 서비스">([\s\S]*?)<\/nav>/);
    assert.ok(nav, `${page || '/'}: 탭 줄`);
    const links = [...nav[1].matchAll(/<a class="acct-tab" href="([^"]+)"( aria-current="page")?>/g)];
    assert.equal(links.length, PAGES.length, `${page || '/'}: 탭 개수`);
    const current = links.filter(link => link[2]);
    assert.equal(current.length, 1, `${page || '/'}: 현재 탭 하나`);
    const up = page ? '../' : './';
    assert.equal(current[0][1], up + page, `${page || '/'}: 현재 탭이 이 페이지`);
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
