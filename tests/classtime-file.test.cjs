const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const file = require('../core/classtime-file.cjs');
const { createWorkspace } = require('../core/workspace.cjs');
const { newSession } = require('../core/learning.cjs');

const FAST = { N: 1 << 14, r: 8, p: 1 };
function lesson({ teacherNotes = '' } = {}) {
  const workspace = createWorkspace('파일 형식 수업');
  workspace.lessons = [{ id: 'l1', title: '1교시', settings: {}, problems: [{ id: 'p1', title: '더하기', description: '', teacherNotes, type: 'console', points: 10, settings: { language: 'python' },
    files: [{ id: 'f1', path: 'main.py', readOnly: false, content: 'print(1)\n' }],
    tests: [{ id: 't1', type: 'console', weight: 1, required: true, input: '', expectedOutput: '1' }] }] }];
  return { workspace, distribution: { id: crypto.randomUUID(), contentHash: 'a'.repeat(64), metadata: { workspaceId: workspace.id, contentVersion: 1 } } };
}
const identity = { name: '홍길동', grade: '2', className: '3', number: '7' };
const session = (profile, l) => newSession(profile, l.workspace, l.distribution);

test('.classtime: 배포 파일은 헤더로 확인하고, 교사 메모가 있으면 만들지 않음', () => {
  const l = lesson(), buffer = file.encodeFresh(l);
  assert.ok(file.isClassTimeFile(buffer));
  const parsed = file.parse(buffer);
  assert.equal(parsed.header.state, 'fresh'); assert.equal(parsed.header.title, '파일 형식 수업'); assert.equal(parsed.header.workspaceId, l.workspace.id);
  assert.deepEqual(file.readFresh(parsed).workspace.lessons[0].problems[0].files[0].content, 'print(1)\n');
  assert.throws(() => file.encodeFresh(lesson({ teacherNotes: '교사만 보는 메모' })), /교사 전용/);
  const damaged = Buffer.from(buffer); damaged[damaged.length - 5] ^= 0xff;
  assert.throws(() => file.parse(damaged), /손상/);
  const newer = Buffer.from(buffer); newer[9] = 4;
  assert.throws(() => file.parse(newer), /새로운 ClassTime/);
  assert.throws(() => file.parse(Buffer.from('not a file')), /\.classtime/);
});

test('.classtime: 처음 열 때 잠그고, 이름과 비밀번호가 모두 맞아야 열림', async () => {
  const fresh = file.parse(file.encodeFresh(lesson()));
  const locked = await file.lockFresh(fresh, { identity, password: '123456', session, kdf: FAST });
  const parsed = file.parse(locked.buffer);
  assert.equal(parsed.header.state, 'locked');
  assert.ok(!locked.buffer.includes(Buffer.from('홍길동')), '이름은 평문으로 남지 않음');
  assert.ok(!locked.buffer.includes(Buffer.from('print(1)')), '코드는 평문으로 남지 않음');
  const dek = await file.unlockWithPassword(parsed, ' 홍길동 ', '123456');
  const data = file.decrypt(parsed, dek);
  assert.equal(data.profile.name, '홍길동'); assert.equal(data.profile.grade, '2'); assert.equal(data.profile.id, parsed.header.student.id);
  assert.equal(data.session.codes.f1, 'print(1)\n');
  await assert.rejects(file.unlockWithPassword(parsed, '홍길동', 'wrong'), err => err.code === 'CLASSTIME_AUTH');
  await assert.rejects(file.unlockWithPassword(parsed, '김철수', '123456'), err => err.code === 'CLASSTIME_AUTH' && !/비밀번호만|이름만/.test(err.message));
  await assert.rejects(file.lockFresh(fresh, { identity, password: '12', session, kdf: FAST }), /숫자 6자리/);
});

test('.classtime: 저장한 데이터는 다시 열리고, 본문을 바꾸거나 다른 파일 본문으로 바꿔치기하면 거부', async () => {
  const fresh = file.parse(file.encodeFresh(lesson()));
  const a = await file.lockFresh(fresh, { identity, password: '123456', session, kdf: FAST });
  a.data.session.codes.f1 = 'print(2)\n';
  const saved = file.encodeLocked(a.header, a.dek, a.data);
  assert.equal(file.decrypt(file.parse(saved), a.dek).session.codes.f1, 'print(2)\n');

  const mine = file.parse(saved);
  const tampered = Buffer.from(saved); tampered[tampered.length - mine.resetSource.length - 1] ^= 1;
  assert.throws(() => file.decrypt(file.parse(tampered), a.dek), /손상되었거나 변조/);

  // Another student's body under this header: authenticated data (student ID) does not match.
  const b = await file.lockFresh(fresh, { identity: { ...identity, name: '김철수' }, password: '123456', session, kdf: FAST });
  const other = file.parse(b.buffer);
  const swapped = Buffer.concat([saved.subarray(0, saved.length - mine.body.length - mine.resetSource.length), other.body, mine.resetSource]);
  assert.throws(() => file.decrypt(file.parse(swapped), a.dek), /손상되었거나 변조/);
});

test('.classtime: 교사 복구 키로 비밀번호를 다시 정할 수 있고, 다른 워크스페이스 키로는 안 됨', async () => {
  const recovery = file.createRecoveryKeyPair(), stranger = file.createRecoveryKeyPair();
  const fresh = file.parse(file.encodeFresh({ ...lesson(), recoveryKey: recovery.publicKey }));
  const locked = await file.lockFresh(fresh, { identity, password: '135790', session, kdf: FAST });
  const parsed = file.parse(locked.buffer);
  assert.throws(() => file.recoverKey(parsed, stranger.privateKey), /복구 키로 열 수 없는/);
  const dek = file.recoverKey(parsed, recovery.privateKey);
  const header = await file.rewrap(parsed.header, dek, '홍길동', '246802', FAST);
  const reset = file.parse(file.encodeLocked(header, dek, file.decrypt(parsed, dek)));
  await assert.rejects(file.unlockWithPassword(reset, '홍길동', '135790'), err => err.code === 'CLASSTIME_AUTH');
  assert.equal(file.decrypt(reset, await file.unlockWithPassword(reset, '홍길동', '246802')).profile.name, '홍길동');
});

test('.classtime: 학생 서명은 같은 내용·같은 학생일 때만 확인됨', async () => {
  const fresh = file.parse(file.encodeFresh(lesson()));
  const locked = await file.lockFresh(fresh, { identity, password: '123456', session, kdf: FAST });
  const fields = { contentHash: 'b'.repeat(64), workspaceId: locked.header.workspaceId, distributionId: locked.header.distributionId, studentId: locked.header.student.id };
  const signature = file.sign(locked.data, fields);
  assert.equal(file.verify(locked.header.student.publicKey, signature, fields), true);
  assert.equal(file.verify(locked.header.student.publicKey, signature, { ...fields, contentHash: 'c'.repeat(64) }), false);
  assert.equal(file.verify(locked.header.student.publicKey, signature, { ...fields, studentId: crypto.randomUUID() }), false);
});

test('PIN과 긴 비밀번호 선택, 기존 파일 및 재설정 호환', async () => {
  const ui = await import('../src/shared/student-auth.mjs');
  const accepted = ['123456', 'correct horse 123', '한글로 만든 긴 비밀번호 예시', '123456789012', ' a long password '];
  const rejected = ['12345', '1234567', 'short', ' '.repeat(12), 'x'.repeat(129), 'invalid\0password', 123456, null];
  for (const value of accepted) {
    assert.equal(file.validNewPassword(value), true); assert.equal(ui.validNewPassword(value), true);
    assert.equal(file.checkPassword(value), value);
  }
  for (const value of rejected) {
    assert.equal(file.validNewPassword(value), false); assert.equal(ui.validNewPassword(value), false);
    assert.throws(() => file.checkPassword(value), /숫자 6자리/);
  }
  const fresh = file.parse(file.encodeFresh(lesson()));
  const strong = 'correct horse 123';
  const locked = await file.lockFresh(fresh, { identity, password: strong, session, kdf: FAST });
  const parsed = file.parse(locked.buffer);
  assert.deepEqual(file.decrypt(parsed, await file.unlockWithPassword(parsed, identity.name, strong)).session.codes, locked.data.session.codes);
  const next = await file.rekey(parsed.header, identity.name, '123456', FAST);
  const rekeyed = file.parse(file.encodeLocked(next.header, next.dek, locked.data));
  await assert.rejects(file.unlockWithPassword(rekeyed, identity.name, strong), { code: 'CLASSTIME_AUTH' });
  assert.equal(file.decrypt(rekeyed, await file.unlockWithPassword(rekeyed, identity.name, '123456')).profile.name, identity.name);
});
