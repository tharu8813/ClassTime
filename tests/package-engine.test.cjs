'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createWorkspace } = require('../core/workspace.cjs');
const { createDistribution, readDistribution, encodePackage, decodePackage, LIMITS } = require('../core/package-engine.cjs');

test('배포 파일은 교사 메모만 제거하고 모든 채점 테스트와 다중 소스를 보존', async () => {
  const w = createWorkspace('수업');
  w.lessons.push({ id: 'l', title: '기초', settings: {}, problems: [{ id: 'p', title: '문제', description: '설명', teacherNotes: '비밀 메모',
    type: 'console', points: 10, settings: {}, files: [{ id: 'f', path: 'Main.java', content: 'class Main {}', readOnly: false }],
    tests: ['', '두 번째 정답'].map((expectedOutput, i) => ({ id: `t${i}`, type: 'console', visibility: i ? 'private' : 'public', weight: 1, required: true, input: '', expectedOutput })) }] });
  Object.assign(w.lessons[0].problems[0], { learningObjectives: '출력 연습', difficulty: 'beginner', examples: [{ input: '1', output: '2' }] });
  const encoded = await createDistribution(w, 2), decoded = await readDistribution(encoded.buffer);
  assert.deepEqual(decoded.workspace.lessons[0].problems[0].examples, [{ input: '1', output: '2' }]);
  assert.equal(decoded.workspace.lessons[0].problems[0].learningObjectives, '출력 연습');
  assert.equal(decoded.workspace.lessons[0].problems[0].difficulty, 'beginner');
  assert.deepEqual(decoded.workspace.lessons[0].problems[0].tests.map(t => [t.id, t.expectedOutput, 'visibility' in t]), [['t0', '', false], ['t1', '두 번째 정답', false]], '예전 공개 설정은 읽을 때 사라짐');
  assert.equal(decoded.workspace.lessons[0].problems[0].files[0].content, 'class Main {}');
  assert.equal(decoded.distribution.metadata.contentVersion, 2);
  const archive = await decodePackage(encoded.buffer, 'classtime.distribution');
  assert.equal(Buffer.concat([...archive.entries.values()]).includes(Buffer.from('비밀')), false);
  assert.equal(w.lessons[0].problems[0].tests.length, 2);
});
test('경로 이탈·대소문자 중복·실행 파일·제출 JAR 거부', async () => {
  for (const entries of [[{ path: '../bad.json', data: '{}' }], [{ path: 'a.json', data: '' }, { path: 'A.json', data: '' }], [{ path: 'run.exe', data: '' }]]) {
    await assert.rejects(encodePackage('classtime.distribution', entries), /경로/);
  }
  await assert.rejects(encodePackage('classtime.submission', [{ path: 'evil.jar', data: '' }]), /JAR/);
});
test('손상 압축, 잘못된 종류, 크기 초과, 예상 밖 파일 거부', async () => {
  await assert.rejects(decodePackage(Buffer.from('broken'), 'classtime.distribution'), /압축/);
  await assert.rejects(decodePackage(Buffer.alloc(LIMITS.compressed + 1), 'classtime.distribution'), /크기/);
  const encoded = await encodePackage('classtime.submission', [{ path: 'profile.json', data: '{}' }]);
  await assert.rejects(decodePackage(encoded.buffer, 'classtime.distribution'), /버전\/종류/);
  const unknown = await encodePackage('classtime.distribution', [{ path: 'workspace/workspace.json', data: JSON.stringify(createWorkspace()) }, { path: 'unexpected.json', data: '{}' }], { workspaceId: 'wrong' });
  await assert.rejects(readDistribution(unknown.buffer), /ID/);
});
test('수신 아카이브의 경로 이탈·심볼릭 링크·중복 항목은 추출 전에 거부', async () => {
  const { Header } = require('tar'), { gzipSync } = require('node:zlib');
  function archive(list) {
    const chunks = [];
    for (const item of list) { const header = new Header({ path: item.path, type: item.type || 'File', linkpath: item.linkpath || '', size: item.type ? 0 : 2, mode: 420 }); header.encode(); chunks.push(header.block); if (!item.type) chunks.push(Buffer.concat([Buffer.from('{}'), Buffer.alloc(510)])); }
    return gzipSync(Buffer.concat([...chunks, Buffer.alloc(1024)]));
  }
  await assert.rejects(decodePackage(archive([{ path: '../outside.json' }]), 'classtime.distribution'), /경로|TAR_ABORT/);
  await assert.rejects(decodePackage(archive([{ path: 'link.json', type: 'SymbolicLink', linkpath: '/etc/passwd' }]), 'classtime.distribution'), /링크|TAR_ABORT/);
  await assert.rejects(decodePackage(archive([{ path: 'a.json' }, { path: 'a.json' }]), 'classtime.distribution'), /중복|TAR_ABORT/);
});
