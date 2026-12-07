'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { CSharpCompletionServer, frameworkReferenceFiles, WARM_REQUEST_TIMEOUT_MS, COLD_REQUEST_TIMEOUT_MS } = require('../core/csharp-completion.cjs');

test('대상 프레임워크 참조 팩은 mscorlib와 실제 DLL만 선택한다', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'classtime-framework-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const env = { 'ProgramFiles(x86)': root };
  const directory = path.join(root, 'Reference Assemblies', 'Microsoft', 'Framework', '.NETFramework', 'v4.7.2');
  await fs.mkdir(directory, { recursive: true });
  assert.deepEqual(frameworkReferenceFiles('v4.7.2', env), []);
  for (const name of ['mscorlib.dll', 'System.Windows.Forms.dll', 'README.txt']) await fs.writeFile(path.join(directory, name), '');
  assert.deepEqual(frameworkReferenceFiles('v4.7.2', env).map(file => path.basename(file)).sort(), ['System.Windows.Forms.dll', 'mscorlib.dll']);
  assert.deepEqual(frameworkReferenceFiles('v4.8', env), []);
});

test('첫 응답 전에는 콜드 스타트 제한을, 응답 뒤에는 짧은 제한을 쓴다', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const server = new CSharpCompletionServer({ userData: os.tmpdir(), getToolchains: () => ({}) });
  const written = [];
  server.process = { exitCode: null, stdin: { write: line => written.push(JSON.parse(line)) } };
  assert.ok(COLD_REQUEST_TIMEOUT_MS > WARM_REQUEST_TIMEOUT_MS);
  let coldError = null;
  const cold = server.complete({ source: 'a', offset: 0 }).catch(error => { coldError = error; });
  t.mock.timers.tick(WARM_REQUEST_TIMEOUT_MS + 1);
  await Promise.resolve();
  assert.equal(coldError, null, '도우미가 아직 한 번도 응답하지 않았으면 평소 제한으로 끊지 않는다');
  t.mock.timers.tick(COLD_REQUEST_TIMEOUT_MS);
  await cold;
  assert.match(coldError?.message ?? '', /시간 제한 초과/);
  server.warm = true;
  let warmError = null;
  const warm = server.complete({ source: 'a', offset: 0 }).catch(error => { warmError = error; });
  t.mock.timers.tick(WARM_REQUEST_TIMEOUT_MS + 1);
  await warm;
  assert.match(warmError?.message ?? '', /시간 제한 초과/);
  assert.equal(written.length, 2);
});

test('실제 Roslyn이 partial 클래스의 다른 파일과 프레임워크 정의를 찾는다', { skip: process.platform !== 'win32', timeout: 180000 }, async t => {
  const sdk = spawnSync('dotnet', ['--version'], { encoding: 'utf8', windowsHide: true });
  if (sdk.status !== 0 || Number(sdk.stdout.trim().split('.')[0]) < 8) return t.skip('.NET SDK 8+ 필요');
  const userData = await fs.mkdtemp(path.join(os.tmpdir(), 'classtime-roslyn-def-'));
  const server = new CSharpCompletionServer({ userData, getToolchains: () => ({}) });
  t.after(async () => {
    const child = server.process;
    const closed = child && new Promise(resolve => child.once('close', resolve));
    server.close();
    if (closed) await closed;
    await fs.rm(userData, { recursive: true, force: true, maxRetries: 5 });
  });
  const source = 'namespace 새_문제 { public partial class Form1 : System.Windows.Forms.Form { public Form1() { InitializeComponent(); } } }';
  const designer = 'namespace 새_문제 { partial class Form1 { private void InitializeComponent() {} } }';
  const hasPack = frameworkReferenceFiles('v4.7.2').length > 0;
  const status = await server.open({ libraries: [], nugetPackages: [], ...(hasPack ? { targetFramework: 'v4.7.2' } : {}) });
  assert.equal(status.ready, true);
  const definition = await server.definition({ source, sources: [designer], offset: source.indexOf('InitializeComponent') + 2 });
  assert.equal(definition?.sourceIndex, 1);
  assert.equal(definition.range.startColumn, designer.indexOf('InitializeComponent') + 1);
  if (hasPack) {
    const form = await server.definition({ source, sources: [designer], offset: source.indexOf('.Form {') + 2 });
    assert.equal(form?.name, 'Form.cs');
    assert.match(form.content, /System.Windows.Forms/);
  }
});
