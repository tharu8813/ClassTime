'use strict';
// 명세 16장의 추가 시나리오: 악성·변조 JAR(워크스페이스 검증·배포 해시·실행 직전 무결성)과
// 저장 공간 부족.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { deflateRawSync } = require('node:zlib');
const { createWorkspace, normalizeWorkspace } = require('../core/workspace.cjs');
const { createDistribution, readDistribution, encodePackage } = require('../core/package-engine.cjs');
const { judgeJava } = require('../core/java-engine.cjs');

// Smallest thing that still looks like a ZIP to the workspace check: a local file header.
function fakeJar(marker = 'ok') {
  const body = deflateRawSync(Buffer.from(marker));
  const header = Buffer.alloc(30);
  header.writeUInt32LE(0x04034b50, 0);
  header.writeUInt16LE(8, 8);
  header.writeUInt32LE(body.length, 18);
  header.writeUInt32LE(marker.length, 22);
  header.writeUInt16LE(9, 26);
  return Buffer.concat([header, Buffer.from('lib.class'), body]);
}
function withLibrary(library) {
  const workspace = createWorkspace('JAR 수업');
  workspace.libraries = [library];
  workspace.lessons.push({ id: 'l', title: '수업', settings: {}, problems: [{
    id: 'p', title: '문제', type: 'console', description: '', points: 10, settings: {}, libraryIds: [library.id],
    files: [{ id: 'f', path: 'Main.java', content: 'public class Main {}', readOnly: false }],
    tests: [{ id: 't', type: 'console', visibility: 'public', input: '', expectedOutput: '', weight: 1, required: true }] }] });
  return workspace;
}
const bytes = fakeJar();
const good = { id: 'lib', name: 'tool.jar', purpose: 'library', sha256: createHash('sha256').update(bytes).digest('hex'), data: bytes.toString('base64') };

test('워크스페이스는 JAR 형식·이름·해시·연결 대상을 검증한다', () => {
  assert.equal(normalizeWorkspace(withLibrary(good)).libraries.length, 1);
  const reject = (change, pattern) => assert.throws(() => normalizeWorkspace(withLibrary({ ...good, ...change })), pattern);
  // Anything that is not a ZIP is refused before it can ever reach a classpath.
  const script = Buffer.from('@echo off\r\ndel /q C:\\\\*');
  reject({ data: script.toString('base64'), sha256: createHash('sha256').update(script).digest('hex') }, /형식/);
  reject({ data: 'not base64 ***' }, /데이터/);
  reject({ name: '../escape.jar' }, /파일명/);
  reject({ name: 'nested/tool.jar' }, /파일명/);
  reject({ name: 'tool.exe' }, /파일명/);
  // The hash is derived from the bytes, never taken from the file, so a forged value is replaced.
  const forged = normalizeWorkspace(withLibrary({ ...good, sha256: 'f'.repeat(64) }));
  assert.equal(forged.libraries[0].sha256, good.sha256);
  // A problem may only reference a library the workspace actually carries.
  const orphan = withLibrary(good);
  orphan.lessons[0].problems[0].libraryIds = ['missing'];
  assert.throws(() => normalizeWorkspace(orphan), /JAR/);
});

test('배포 패키지는 변조된 JAR을 해시로 걸러 낸다', async () => {
  const workspace = normalizeWorkspace(withLibrary(good));
  const distribution = await createDistribution(workspace);
  const restored = await readDistribution(distribution.buffer);
  assert.equal(restored.workspace.libraries.length, 1);
  assert.equal(restored.workspace.libraries[0].sha256, good.sha256);
  // Same package, but the archived JAR was swapped for other bytes after the fact.
  const swapped = fakeJar('evil');
  const problem = workspace.lessons[0].problems[0];
  const tampered = await encodePackage('classtime.distribution', [
    { path: 'workspace/workspace.json', data: JSON.stringify(workspace) },
    { path: `source/${problem.files[0].id}.java`, data: problem.files[0].content },
    { path: 'libraries/lib.jar', data: swapped }
  ], { workspaceId: workspace.id, contentVersion: 1 });
  await assert.rejects(readDistribution(tampered.buffer), /JAR 해시 불일치/);
  // An extra JAR nobody declared is refused as well.
  const extra = await encodePackage('classtime.distribution', [
    { path: 'workspace/workspace.json', data: JSON.stringify(workspace) },
    { path: `source/${problem.files[0].id}.java`, data: problem.files[0].content },
    { path: 'libraries/lib.jar', data: Buffer.from(good.data, 'base64') },
    { path: 'libraries/sneaky.jar', data: swapped }
  ], { workspaceId: workspace.id, contentVersion: 1 });
  await assert.rejects(readDistribution(extra.buffer), /예상하지 못한/);
});

test('실행 준비는 해시가 다른 JAR을 컴파일 전에 거부한다', async () => {
  const workspace = normalizeWorkspace(withLibrary(good));
  const problem = workspace.lessons[0].problems[0];
  const options = {
    problem, files: problem.files, tests: problem.tests, settings: { language: 'java', mainClass: 'Main', timeLimitMs: 5000, memoryMb: 128, comparison: 'strict', passPercent: 100, partialCredit: false },
    libraries: [{ ...good, sha256: 'a'.repeat(64) }]
  };
  await assert.rejects(judgeJava(options), /무결성/);
  // An id that could escape the temporary directory is refused the same way.
  await assert.rejects(judgeJava({ ...options, libraries: [{ ...good, id: '../evil' }] }), /무결성/);
});

test('저장 공간이 가득 차면 학생의 마지막 저장본을 그대로 둔다', async t => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const { LearningStore } = require('../core/learning-store.cjs');
  const { newSession } = require('../core/learning.cjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-full-'));
  const store = new LearningStore(path.join(dir, 'student.db'));
  t.after(() => {
    store.close();
    assert.ok(path.resolve(dir).startsWith(path.resolve(os.tmpdir()) + path.sep));
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const workspace = normalizeWorkspace(withLibrary(good));
  const student = store.addProfile({ name: '학생', className: '1', number: '1' });
  const session = newSession(student, workspace, { id: 'd', contentHash: 'a'.repeat(64), metadata: { workspaceId: workspace.id, contentVersion: 1 } });
  session.codes.f = 'saved code';
  store.replace(session, 'first');
  // A full disk looks like this to SQLite: no more pages may be allocated.
  const pages = store.db.prepare('PRAGMA page_count').get().page_count;
  store.db.exec(`PRAGMA max_page_count = ${pages}`);
  const bigger = structuredClone(session);
  bigger.codes.f = 'x'.repeat(2_000_000);
  assert.throws(() => store.replace(bigger, 'full-disk'), /full|disk|디스크/i);
  store.db.exec('PRAGMA max_page_count = 1073741823');
  // The previous session survives untouched and no half-written snapshot is left behind.
  assert.equal(store.get(student.id, workspace.id).codes.f, 'saved code');
  assert.equal(store.history(student.id, workspace.id).length, 0, '실패한 저장은 복원 지점을 남기지 않는다');
  // Writing again works once there is room, and now keeps the earlier version.
  session.codes.f = 'next code';
  store.replace(session, 'after');
  assert.equal(store.get(student.id, workspace.id).codes.f, 'next code');
  assert.deepEqual(store.history(student.id, workspace.id).map(entry => entry.reason), ['after']);
});

test('검증 이력은 실행 환경을 함께 보여 주고 환경이 바뀐 기록을 표시한다', async () => {
  const { describeVerifications, runtimeSummary } = await import('../src/shared/verification-view.mjs');
  assert.equal(runtimeSummary({ runtime: { javaVersion: '21.0.1', isolated: true, platform: 'win32' } }), 'Java 21.0.1 · 격리 실행 · win32');
  assert.equal(runtimeSummary({ runtime: { javaVersion: 'unknown', isolated: false } }), 'Java 버전 미상 · 격리 없음');
  assert.equal(runtimeSummary({}), '실행 환경 기록 없음');
  // Newest first, as the history query returns them.
  const described = describeVerifications([
    { id: 'c', score: 10, runtime: { javaVersion: '21.0.1', isolated: true, platform: 'win32' } },
    { id: 'b', score: 10, runtime: { javaVersion: '21.0.1', isolated: true, platform: 'win32' } },
    { id: 'a', score: 8, runtime: { javaVersion: '17.0.9', isolated: true, platform: 'win32' } }
  ]);
  assert.deepEqual(described.map(entry => entry.changed), [false, false, true]);
  assert.match(described[2].runtimeLabel, /17\.0\.9/);
  // A verification that never ran has no environment to compare, so it is not flagged.
  const withUnavailable = describeVerifications([
    { id: 'b', score: 10, runtime: { javaVersion: '21.0.1', isolated: true } },
    { id: 'a', score: null, status: 'unavailable' }
  ]);
  assert.deepEqual(withUnavailable.map(entry => entry.changed), [false, false]);
  assert.equal(withUnavailable[1].runtimeLabel, '실행 환경 기록 없음');
  assert.deepEqual(describeVerifications().length, 0);
});
