const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const file = require('../core/classtime-file.cjs');
const { createStudentFiles } = require('../core/student-files.cjs');
const { createWorkspace } = require('../core/workspace.cjs');

const FAST = { N: 1 << 14, r: 8, p: 1 };
const identity = { name: '홍길동', grade: '2', className: '3', number: '7' };
// A fake Windows protected store: the "machine secret" stands for the DPAPI key of this Windows account.
function keyring(secret = crypto.randomBytes(32)) {
  return { available: () => true,
    encrypt: buf => { const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', secret, iv); const d = Buffer.concat([c.update(buf), c.final()]); return Buffer.concat([iv, c.getAuthTag(), d]); },
    decrypt: buf => { const d = crypto.createDecipheriv('aes-256-gcm', secret, buf.subarray(0, 12)); d.setAuthTag(buf.subarray(12, 28)); return Buffer.concat([d.update(buf.subarray(28)), d.final()]); } };
}
function setupDirs() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-files-'));
  const workspace = createWorkspace('저장 수업');
  workspace.lessons = [{ id: 'l1', title: '1교시', settings: {}, problems: [{ id: 'p1', title: '더하기', description: '', type: 'console', points: 10, settings: { language: 'python' },
    files: [{ id: 'f1', path: 'main.py', readOnly: false, content: 'print(1)\n' }], tests: [] }] }];
  const lessonFile = path.join(root, 'lesson.classtime');
  fs.writeFileSync(lessonFile, file.encodeFresh({ workspace, distribution: { id: crypto.randomUUID(), contentHash: 'a'.repeat(64), metadata: { workspaceId: workspace.id, contentVersion: 1 } } }));
  return { root, lessonFile, workspace };
}

test('학생 파일: 처음 열면 설정, 이후 같은 파일에 코드·기록이 저장되고 다시 로그인하면 이어짐', async t => {
  const { root, lessonFile } = setupDirs(); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const files = createStudentFiles({ userData: path.join(root, 'pc1'), keyring: keyring(), kdf: FAST });
  const before = await files.inspect(lessonFile);
  assert.equal(before.state, 'fresh'); assert.equal(before.title, '저장 수업');
  await assert.rejects(files.setup(lessonFile, { identity: { ...identity, grade: '' }, password: '123456' }), /학년/);

  const doc = await files.setup(lessonFile, { identity, password: '123456' });
  assert.equal(doc.profile.name, '홍길동');
  doc.mutate(doc.profile.id, doc.workspaceId, s => { s.codes.f1 = 'print(42)\n'; });
  doc.addTimeline(doc.profile.id, doc.workspaceId, 'p1', { kind: 'code', title: '자동 저장', code: 'print(42)\n' }, { mergeWithinMs: 60_000 });
  doc.addTimeline(doc.profile.id, doc.workspaceId, 'p1', { kind: 'code', title: '자동 저장', code: 'print(43)\n' }, { mergeWithinMs: 60_000 });
  doc.addTimeline(doc.profile.id, doc.workspaceId, 'p1', { kind: 'run', title: '실행', code: 'print(43)\n' });
  await doc.close();

  const after = await files.inspect(lessonFile);
  assert.equal(after.state, 'locked'); assert.equal(after.remembered, false, '기본값은 로그인 저장 안 함');
  assert.ok(!fs.readFileSync(lessonFile).includes(Buffer.from('print(42)')));
  assert.deepEqual(files.recent().map(e => e.title), ['저장 수업']);

  await assert.rejects(files.login(lessonFile, { name: '홍길동', password: 'nope' }), err => err.code === 'CLASSTIME_AUTH');
  const again = await files.login(lessonFile, { name: '홍길동', password: '123456' });
  assert.equal(again.get(again.profile.id, again.workspaceId).codes.f1, 'print(42)\n');
  const timeline = again.timeline(again.profile.id, again.workspaceId, 'p1');
  assert.deepEqual(timeline.map(e => e.kind), ['code', 'run'], '1분 안의 자동 저장은 합쳐짐');
  assert.equal(timeline[0].code, 'print(43)\n');
  await again.close();
});

test('학생 파일: 로그인 저장은 이 PC(보안 저장소)에서만, 다른 PC·비밀번호 변경 후에는 다시 인증', async t => {
  const { root, lessonFile } = setupDirs(); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const pc1 = createStudentFiles({ userData: path.join(root, 'pc1'), keyring: keyring(), kdf: FAST });
  const doc = await pc1.setup(lessonFile, { identity, password: '123456', remember: true });
  await doc.close();
  const stored = fs.readFileSync(path.join(root, 'pc1', 'login-keys.json'), 'utf8');
  assert.ok(!stored.includes('123456') && !stored.includes('홍길동'));

  assert.equal((await pc1.inspect(lessonFile)).remembered, true);
  const reopened = await pc1.openRemembered(lessonFile);
  assert.equal(reopened.profile.name, '홍길동');

  // Same file copied to another PC: the stored key is not there, and pc1's store would not open there anyway.
  const pc2 = createStudentFiles({ userData: path.join(root, 'pc2'), keyring: keyring(), kdf: FAST });
  assert.equal(await pc2.openRemembered(lessonFile), null);
  fs.cpSync(path.join(root, 'pc1', 'login-keys.json'), path.join(root, 'pc2', 'login-keys.json'));
  assert.equal(await pc2.openRemembered(lessonFile), null, '다른 PC의 보안 저장소로는 풀리지 않음');

  // A new password comes with a new data key: the old remembered key no longer opens the file.
  const oldKeyId = reopened.header.student.keyId;
  await reopened.changePassword('654321');
  assert.notEqual(reopened.header.student.keyId, oldKeyId);
  await reopened.close();
  assert.equal((await pc1.inspect(lessonFile)).remembered, false);
  assert.equal(await pc1.openRemembered(lessonFile), null);
  await assert.rejects(pc2.login(lessonFile, { name: '홍길동', password: '123456' }), err => err.code === 'CLASSTIME_AUTH');
  const moved = await pc2.login(lessonFile, { name: '홍길동', password: '654321' });
  await moved.close();

  await pc1.logout(moved.profile.id);
  assert.equal((await pc1.inspect(lessonFile)).remembered, false);
});

test('학생 파일: 로그인 실패가 반복되면 잠시 막음', async t => {
  const { root, lessonFile } = setupDirs(); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let clock = 1_000_000;
  const files = createStudentFiles({ userData: path.join(root, 'pc'), kdf: FAST, now: () => clock });
  await (await files.setup(lessonFile, { identity, password: '123456' })).close();
  for (let i = 0; i < 5; i++) await assert.rejects(files.login(lessonFile, { name: '홍길동', password: 'x' + i }), err => err.code === 'CLASSTIME_AUTH');
  await assert.rejects(files.login(lessonFile, { name: '홍길동', password: '123456' }), /초 뒤에 다시/);
  clock += 31_000;
  await (await files.login(lessonFile, { name: '홍길동', password: '123456' })).close();
});

test('학생 파일: 로그인 잠금은 앱을 다시 시작해도 유지됨', async t => {
  const { root, lessonFile } = setupDirs(); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let clock = 2_000_000;
  const userData = path.join(root, 'pc');
  const first = createStudentFiles({ userData, kdf: FAST, now: () => clock });
  await (await first.setup(lessonFile, { identity, password: '123456' })).close();
  for (let i = 0; i < 5; i++) await assert.rejects(first.login(lessonFile, { name: '홍길동', password: 'x' + i }), err => err.code === 'CLASSTIME_AUTH');

  const restarted = createStudentFiles({ userData, kdf: FAST, now: () => clock });
  await assert.rejects(restarted.login(lessonFile, { name: '홍길동', password: '123456' }), /초 뒤에 다시/);
  clock += 31_000;
  await (await restarted.login(lessonFile, { name: '홍길동', password: '123456' })).close();
});

test('학생 파일: 원래 파일에 쓸 수 없으면 복구 사본에 저장하고, 다음에 열 때 고를 수 있음', async t => {
  const { root, lessonFile } = setupDirs(); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let broken = false;
  const write = async (target, data) => { if (broken && target === path.resolve(lessonFile)) throw new Error('USB 제거'); fs.writeFileSync(target, data); };
  const files = createStudentFiles({ userData: path.join(root, 'pc'), kdf: FAST, write });
  const doc = await files.setup(lessonFile, { identity, password: '123456' });
  broken = true;
  doc.mutate(doc.profile.id, doc.workspaceId, s => { s.codes.f1 = 'print("rescued")\n'; });
  const result = await doc.flush();
  assert.equal(result.saved, false); assert.ok(result.recovery);
  await doc.close();

  const info = await files.inspect(lessonFile);
  assert.ok(info.recovery, '더 최신 복구 사본을 알려 줌');
  const plain = await files.login(lessonFile, { name: '홍길동', password: '123456' });
  assert.equal(plain.get(plain.profile.id, plain.workspaceId).codes.f1, 'print(1)\n');
  plain.closed = true;
  broken = false;
  const rescued = await files.login(lessonFile, { name: '홍길동', password: '123456', useRecovery: true });
  assert.equal(rescued.get(rescued.profile.id, rescued.workspaceId).codes.f1, 'print("rescued")\n');
  rescued.mutate(rescued.profile.id, rescued.workspaceId, () => {});
  await rescued.close();
  const final = await files.login(lessonFile, { name: '홍길동', password: '123456' });
  assert.equal(final.get(final.profile.id, final.workspaceId).codes.f1, 'print("rescued")\n', '복구 사본을 고르면 원래 파일에 다시 씀');
  await final.close();
});

test('학생 파일: 수업 업데이트 전 상태를 본문 안 복원 지점으로 남기고 최대 20개', async t => {
  const { root, lessonFile } = setupDirs(); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const files = createStudentFiles({ userData: path.join(root, 'pc'), kdf: FAST });
  const doc = await files.setup(lessonFile, { identity, password: '123456' });
  for (let i = 0; i < 22; i++) {
    const s = doc.get(doc.profile.id, doc.workspaceId); s.codes.f1 = `print(${i})\n`; doc.replace(s, `변경 ${i}`);
  }
  const history = doc.history(doc.profile.id, doc.workspaceId);
  assert.equal(history.length, 20); assert.equal(history[0].reason, '변경 21');
  assert.equal(doc.snapshotSession(history[0].id, doc.profile.id, doc.workspaceId).codes.f1, 'print(20)\n');
  assert.throws(() => doc.get('someone', doc.workspaceId) ?? doc.mutate('someone', doc.workspaceId, () => {}), /열린 학습 파일이 아닙니다/);
  await doc.close();
});

test('인코딩 실패는 닫기를 중단하고 작업을 다시 저장할 수 있게 한다', async t => {
  const { root, lessonFile } = setupDirs();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const files = createStudentFiles({ userData: path.join(root, 'pc'), kdf: FAST });
  const doc = await files.setup(lessonFile, { identity, password: '123456' });
  const encode = doc.encode;
  doc.encode = () => { throw new Error('인코딩 실패'); };
  doc.changed();
  await assert.rejects(doc.close(), /인코딩 실패/);
  assert.equal(doc.closed, false);
  doc.encode = encode;
  assert.equal((await doc.flush()).saved, true);
  await doc.close();
});

test('원본에 저장할 수 없으면 비밀번호 변경을 취소한다', async t => {
  const { root, lessonFile } = setupDirs();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let unavailable = false;
  const write = async (target, data) => {
    if (unavailable && target === lessonFile) throw new Error('USB 제거');
    fs.writeFileSync(target, data);
  };
  const files = createStudentFiles({ userData: path.join(root, 'pc'), keyring: keyring(), kdf: FAST, write });
  const doc = await files.setup(lessonFile, { identity, password: '123456', remember: true });
  const keyId = doc.header.student.keyId;
  unavailable = true;
  await assert.rejects(doc.changePassword('654321'), /USB 제거/);
  assert.equal(doc.header.student.keyId, keyId);
  assert.equal((await files.openRemembered(lessonFile)).header.student.keyId, keyId);
  await doc.close();
});

test('두 학생 세션의 동시 저장은 원본을 덮어쓰지 않고 복구 사본을 남긴다', async t => {
  const { root, lessonFile } = setupDirs(); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const files = createStudentFiles({ userData: path.join(root, 'pc'), kdf: FAST });
  const a = await files.setup(lessonFile, { identity, password: '123456' });
  const b = await files.login(lessonFile, { name: identity.name, password: '123456' });
  a.mutate(a.profile.id, a.workspaceId, s => { s.codes.f1 = 'print(100)'; });
  await a.close();
  b.mutate(b.profile.id, b.workspaceId, s => { s.codes.f1 = 'print(200)'; });
  const result = await b.flush();
  assert.equal(result.saved, false);
  assert.ok(result.recovery);
  assert.equal(fs.existsSync(lessonFile + '.ct-write-lock'), false);
  const current = await files.login(lessonFile, { name: identity.name, password: '123456' });
  assert.equal(current.get(current.profile.id, current.workspaceId).codes.f1, 'print(100)');
  const recovered = file.decrypt(file.parse(fs.readFileSync(result.recovery)), b.dek);
  assert.equal(recovered.session.codes.f1, 'print(200)');
  await assert.rejects(b.changePassword('654321'), /변경/);
  await current.close(); await b.close();
});

test('최근 수업 목록: 온라인 강의 저장 폴더의 파일만 online으로 구분하고, 목록 파일에는 남기지 않는다', async t => {
  const { root, lessonFile } = setupDirs(); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const userData = path.join(root, 'pc1'), files = createStudentFiles({ userData, kdf: FAST });
  const cached = path.join(userData, 'cloud-lessons', '0123456789abcdef', `${crypto.randomUUID()}.classtime`);
  const lookalike = path.join(userData, 'cloud-lessons-copy', 'lesson.classtime');
  for (const target of [cached, lookalike]) { fs.mkdirSync(path.dirname(target), { recursive: true }); fs.copyFileSync(lessonFile, target); }
  for (const target of [lessonFile, lookalike, cached]) await (await files.setup(target, { identity, password: '123456' })).close();
  assert.deepEqual(files.recent().map(e => [e.path, e.online]), [[cached, true], [lookalike, false], [lessonFile, false]]);
  await files.forgetRecent(lookalike);
  const stored = JSON.parse(fs.readFileSync(path.join(userData, 'recent-lessons.json'), 'utf8'));
  assert.deepEqual(stored.map(e => e.path), [cached, lessonFile]);
  assert.ok(stored.every(e => !('online' in e) && !('exists' in e)));
});
