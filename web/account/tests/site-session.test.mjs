// 웹사이트 로그인·상단 계정 메뉴·역할별 프로필(2026-12-15).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { nextTarget, NEXT_PAGES } from '../assets/js/pages/login.mjs';
import { roleProfileChanges, submitProfileUpdate } from '../assets/js/flows.mjs';
import { roleLabel, displayNameFor } from '../assets/js/site-account.mjs';
import { createMockAuth, createMockAccountApi } from '../assets/js/mock-auth.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = rel => readFileSync(path.join(ROOT, rel), 'utf8');

test('로그인 뒤 이동은 정해진 페이지 이름만 따른다(임의 주소로 보내지 않음)', () => {
  assert.equal(nextTarget('?next=support'), NEXT_PAGES.support);
  assert.equal(nextTarget('?next=home'), '../../');
  for (const bad of ['?next=https://evil.example', '?next=//evil.example', '?next=../../x', '?next=__proto__', '', '?next=']) {
    assert.equal(nextTarget(bad), null, bad);
  }
});

test('상단 메뉴: 가장 높은 역할 하나와 이름(없으면 이메일 앞부분)을 보여 준다', () => {
  assert.equal(roleLabel(['student', 'teacher']), '교사');
  assert.equal(roleLabel(['student']), '학생');
  assert.equal(roleLabel(['admin', 'student']), '운영자');
  assert.equal(roleLabel(null), '');
  assert.equal(displayNameFor({ displayName: '  홍길동 ' }, 'a@b.test'), '홍길동');
  assert.equal(displayNameFor({ displayName: '' }, 'kim@b.test'), 'kim');
});

test('역할별 프로필: 학생은 학년·반·번호, 교사는 담당 과목·소개만 보내고 빈칸은 지운다', () => {
  const student = roleProfileChanges('student', { schoolName: ' 한빛고 ', gradeLevel: '2', className: '3', studentNumber: '', subject: '정보' });
  assert.deepEqual(student.changes, { schoolName: '한빛고', gradeLevel: 2, className: '3', studentNumber: null });
  assert.deepEqual(student.fieldErrors, {});
  const teacher = roleProfileChanges('teacher', { schoolName: '', subject: '정보', bio: '줄1\n줄2', gradeLevel: '3' });
  assert.deepEqual(teacher.changes, { schoolName: null, subject: '정보', bio: '줄1\n줄2' });
  assert.deepEqual(roleProfileChanges(null, { schoolName: 'x' }).changes, {}, '서버가 준비되지 않았으면 보내지 않는다');
  const bad = roleProfileChanges('student', { gradeLevel: '13', studentNumber: '1.5', className: 'x'.repeat(21) });
  assert.deepEqual(Object.keys(bad.fieldErrors).sort(), ['className', 'gradeLevel', 'studentNumber']);
  assert.ok(roleProfileChanges('teacher', { bio: 'a\u0007b' }).fieldErrors.bio);
});

test('Mock: 교사 계정은 교사 정보를 저장하고 다시 읽을 수 있다', async () => {
  const auth = createMockAuth({ delayMs: 0 });
  await auth.signInWithPassword({ email: 'teacher.preview@example.test', password: 'x' });
  const api = createMockAccountApi({ delayMs: 0, auth });
  const me = await api.getMe();
  assert.deepEqual(me.data.roles, ['student', 'teacher']);
  const saved = await submitProfileUpdate({
    accountApi: api,
    revision: me.data.revision,
    input: { displayName: '김선생', locale: 'ko-KR', role: 'teacher', schoolName: '한빛고', subject: '정보', bio: '안녕하세요' },
  });
  assert.equal(saved.ok, true);
  assert.equal(saved.data.subject, '정보');
  assert.equal(saved.data.gradeLevel, null);
});

test('세션 정보는 로그인 여부와 이메일만 돌려준다(토큰 없음)', async () => {
  const auth = createMockAuth({ delayMs: 0 });
  assert.deepEqual(await auth.getSessionInfo(), { signedIn: false, email: '' });
  await auth.signInWithPassword({ email: 'kim@example.test', password: 'x' });
  assert.deepEqual(await auth.getSessionInfo(), { signedIn: true, email: 'kim@example.test' });
  await auth.signOut();
  assert.equal((await auth.getSessionInfo()).signedIn, false);
});

test('계정 페이지 머리글에 상단 계정 메뉴 자리가 있고, 고객지원은 토큰 입력 칸 없이 로그인 계정을 쓴다', () => {
  for (const page of ['index.html', 'login/index.html', 'profile/index.html', 'support/index.html', 'signup/index.html']) {
    const html = read(page);
    assert.match(html, /data-site-account/, page);
    assert.match(html, /site-account\.css/, page);
  }
  const support = read('support/index.html');
  assert.doesNotMatch(support, /support-token|액세스 토큰/);
  const supportJs = read('support/support.mjs');
  assert.match(supportJs, /authorizedFetch/);
  assert.doesNotMatch(supportJs, /Bearer \$\{/);
});

test('프로그램이 연 일회용 웹 로그인은 세션을 유지하고 고객지원·계정 관리로만 보낸다', async () => {
  const { handleConfirmLink } = await import('../assets/js/flows.mjs');
  const auth = createMockAuth({ delayMs: 0 });
  const result = await handleConfirmLink({ auth, raw: { search: '?token_hash=mock-valid-web123&type=magiclink&next=support', hash: '' } });
  assert.deepEqual(result, { view: 'web-signed-in', linkType: 'magiclink', next: 'support' });
  assert.equal(auth.calls.some(c => c.method === 'signOut'), false, '로그인을 끝내지 않는다');
  const fallback = await handleConfirmLink({ auth, raw: { search: '?token_hash=mock-valid-web456&type=magiclink&next=//evil', hash: '' } });
  assert.equal(fallback.next, 'profile');
  const used = await handleConfirmLink({ auth, raw: { search: '?token_hash=used-token-xx&type=magiclink', hash: '' } });
  assert.equal(used.view, 'expired');
  const html = read('auth/confirm/index.html');
  assert.match(html, /data-view="web-signed-in"/);
});
