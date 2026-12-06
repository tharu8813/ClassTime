'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { withOfficialGrading, isOfficialGrading, assertOfficialIsolation, assertOfficialRuntime, assertExternalAllowed, withExternalGrading, withSandboxHelper, assertHostProcess } = require('../core/official-security.cjs');
const { judgeExternal } = require('../core/external-ide/judge.cjs');
const { judge } = require('../core/runtime/judge.cjs');
const { runBinary } = require('../core/multi-runner.cjs');
const { guardTeacherIpc } = require('../electron/ipc-security.cjs');

test('공식 채점은 병렬 연습 실행과 분리되며 비격리 및 약한 격리를 거부', async () => {
  let release;
  const held = new Promise(resolve => { release = resolve; });
  const official = withOfficialGrading(async () => {
    await held;
    assert.equal(isOfficialGrading(), true);
    for (const mode of ['job', 'lowintegrity', 'none']) assert.throws(() => assertOfficialIsolation(mode), /공식 채점 보안 정책/);
    assert.doesNotThrow(() => assertOfficialIsolation('appcontainer'));
    assert.throws(() => assertOfficialRuntime({}, 'java'), /AppContainer/);
    assert.throws(() => runBinary('must-not-start', [], '.'), /호스트 프로세스/);
    assert.throws(() => assertExternalAllowed(), /외부 IDE/);
    withSandboxHelper('trusted-helper', () => {
      assert.doesNotThrow(() => assertHostProcess('trusted-helper'));
      assert.throws(() => assertHostProcess('other'), /호스트 프로세스/);
    });
    assert.throws(() => assertHostProcess('trusted-helper'), /호스트 프로세스/);
  });
  assert.equal(isOfficialGrading(), false);
  assert.doesNotThrow(() => assertOfficialIsolation('job'));
  assert.doesNotThrow(() => assertExternalAllowed());
  release(); await official;
  assert.equal(isOfficialGrading(), false);
});
test('외부 IDE 공식 채점은 프로젝트 준비, DB 초기화, 실행 전에 중단', async () => {
  let called = false;
  await assert.rejects(withOfficialGrading(() => judgeExternal({
    db: { reset() { called = true; } }, tools: { run() { called = true; } }
  })), /공식 채점 보안 정책/);
  assert.equal(called, false);
});
test('공식 일반 코드 채점은 도우미 부재를 오답이 아닌 오류로 반환하는 경로 사용', async () => {
  await assert.rejects(withOfficialGrading(() => judge({ problem: {}, settings: { language: 'java' },
    tests: [{ type: 'console' }], toolchains: {} })), /AppContainer/);
});
test('교사 IPC는 등록된 교사 최상위 문서에서만 실행', async () => {
  const handlers = new Map(), ipc = { handle: (channel, handler) => handlers.set(channel, handler) };
  const mainFrame = { url: 'classtime://app/src/teacher.html#review=123' };
  const teacher = { mainFrame }, preview = { mainFrame: { url: 'classtime://app/src/student.html' } };
  const trusted = new WeakSet([teacher]);
  const guarded = guardTeacherIpc(ipc, 'teacher', trusted);
  for (const name of ['teacher:gradebook', 'workspace:save', 'db:provision', 'ai:agent-send', 'run:start', 'run:input', 'run:stop']) {
    guarded.handle(name, () => 'allowed');
    const invoke = handlers.get(name);
    assert.equal(invoke({ sender: teacher, senderFrame: mainFrame }), 'allowed');
    assert.throws(() => invoke({ sender: preview, senderFrame: preview.mainFrame }), /승인된 창/);
    assert.throws(() => invoke({ sender: teacher, senderFrame: { url: mainFrame.url } }), /승인된 창/);
    mainFrame.url = 'classtime://app/src/student.html';
    assert.throws(() => invoke({ sender: teacher, senderFrame: mainFrame }), /승인된 페이지/);
    mainFrame.url = 'classtime://app/src/teacher.html#review=123';
  }
  guardTeacherIpc(ipc, 'student', trusted).handle('teacher:gradebook', () => 'bad');
  assert.throws(() => handlers.get('teacher:gradebook')({ sender: teacher, senderFrame: mainFrame }), /승인된 창/);
  guardTeacherIpc(ipc, 'student', trusted).handle('run:start', () => 'student run');
  assert.equal(handlers.get('run:start')({ sender: preview, senderFrame: preview.mainFrame }), 'student run');
  guarded.handle('preview:check', () => 'preview');
  assert.equal(handlers.get('preview:check')({ sender: preview, senderFrame: preview.mainFrame }), 'preview');
});

test('교육용 외부 채점 정책은 DB 및 비격리 우회를 거부하고 기본 콘솔 실행은 승인 없이 허용하는 정책을 사용',async()=>{
  let asked=0;
  await withOfficialGrading(async()=>{
    await assert.rejects(withExternalGrading({kind:'eclipse',engine:'mysql',gui:true,toolchains:{}},()=>{throw Error('must not run')}),/별도 실습 PC/);
    await assert.rejects(withExternalGrading({kind:'visualstudio',engine:'mssql',toolchains:{}},()=>{throw Error('must not run')}),/별도 실습 PC/);
    await assert.rejects(withExternalGrading({kind:'eclipse',injected:true,toolchains:{}},()=>{throw Error('must not run')}),/네이티브 보호/);
    await assert.rejects(withExternalGrading({kind:'eclipse',gui:false,toolchains:{}},()=>{throw Error('must not run')}),/AppContainer/);
    assert.throws(()=>assertOfficialIsolation('lowintegrity'),/공식 채점 보안 정책/);
  },{confirmLimitedExternal:async()=>{asked++;return true;}});
  assert.equal(asked,0);
});
test('Windows 공식 외부 경로의 제한 승인은 범위 내에서만 유효하며 Job-only와 호스트 실행은 차단', {skip:process.platform!=='win32'},async()=>{
  const helper=require('../scripts/build-sandbox.cjs').buildSandbox();
  const toolchains={sandboxHelper:helper,sandboxRoot:require('node:os').tmpdir()};
  let asked=0;
  await withOfficialGrading(async()=>{
    await withExternalGrading({kind:'eclipse',gui:false,toolchains},()=>{
      assertExternalAllowed();assertOfficialIsolation('appcontainer');
      assert.throws(()=>assertOfficialIsolation('lowintegrity'),/공식 채점 보안 정책/);
    });
    await withExternalGrading({kind:'visualstudio',gui:true,toolchains},()=>{
      assertExternalAllowed();assertOfficialIsolation('lowintegrity');assertOfficialIsolation('appcontainer');
      assert.throws(()=>assertOfficialIsolation('job'),/공식 채점 보안 정책/);
      assert.throws(()=>assertHostProcess('msbuild.exe'),/호스트 프로세스/);
      withSandboxHelper(helper,()=>assertHostProcess(helper));
    });
    assert.throws(()=>assertOfficialIsolation('lowintegrity'),/공식 채점 보안 정책/);
  },{confirmLimitedExternal:async()=>{asked++;return true;}});
  assert.equal(asked,1);
  await assert.rejects(withOfficialGrading(()=>withExternalGrading({kind:'visualstudio',toolchains},()=>{throw Error('must not run')})),/승인하지/);
});
