'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises'), fsSync = require('node:fs'), path = require('node:path'), os = require('node:os');
const { createHash } = require('node:crypto');
const { createCatalog, validateCatalog, compareVersions, satisfies } = require('../core/toolchain/catalog.cjs');
const { createDetector, parseRegistry, parsePyLauncher } = require('../core/toolchain/detector.cjs');
const { download, validateArchivePaths, importFilter } = require('../core/toolchain/installer.cjs');
const { ToolchainStore, createProtector } = require('../core/toolchain/store.cjs');
const { ToolchainManager } = require('../core/toolchain/manager.cjs');
const { toolchainEnv } = require('../core/toolchain/layout.cjs');
const { registerToolchainHandlers } = require('../electron/toolchain-ipc.cjs');

async function tempDir(t, prefix = 'ct-toolchain-') {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(async () => { assert.ok(path.resolve(dir).startsWith(path.resolve(os.tmpdir()) + path.sep)); await fs.rm(dir, { recursive: true, force: true }); });
  return dir;
}
async function write(file, content = 'x') { await fs.mkdir(path.dirname(file), { recursive: true }); await fs.writeFile(file, content); }
// Fake installations with Windows file names (the detector is told platform = win32).
async function fakeJdk(root, version, { jre = false } = {}) {
  await write(path.join(root, 'release'), `IMPLEMENTOR="Test Vendor"\nJAVA_VERSION="${version}"\n`);
  await write(path.join(root, 'bin', 'java.exe')); await write(path.join(root, 'lib', 'modules'));
  if (!jre) await write(path.join(root, 'bin', 'javac.exe'));
}
async function fakePython(root, version, { tk = false, sitePackages = false } = {}) {
  await write(path.join(root, 'python.exe')); await write(path.join(root, 'Lib', 'encodings', '__init__.py'));
  await write(path.join(root, 'include', 'patchlevel.h'), `#define PY_VERSION "${version}"\n`);
  await write(path.join(root, 'Lib', '__pycache__', 'os.cpython.pyc'));
  if (tk) { await write(path.join(root, 'Lib', 'tkinter', '__init__.py')); await write(path.join(root, 'DLLs', '_tkinter.pyd')); }
  if (sitePackages) await write(path.join(root, 'Lib', 'site-packages', 'requests', '__init__.py'));
}
async function fakeDotnet(root, sdk, runtime) {
  await write(path.join(root, 'dotnet.exe')); await write(path.join(root, 'host', 'fxr', runtime, 'hostfxr.dll'));
  await write(path.join(root, 'sdk', sdk, 'dotnet.dll'));
  await write(path.join(root, 'sdk', sdk, 'dotnet.runtimeconfig.json'), JSON.stringify({ runtimeOptions: { framework: { name: 'Microsoft.NETCore.App', version: runtime } } }));
  await write(path.join(root, 'shared', 'Microsoft.NETCore.App', runtime, 'System.Runtime.dll'));
  await write(path.join(root, 'packs', 'Microsoft.NETCore.App.Ref', runtime, 'ref.dll'));
  await write(path.join(root, 'shared', 'Microsoft.AspNetCore.App', runtime, 'big.dll')); // not needed → not imported
}

test('고정 카탈로그는 공식 호스트·해시 형식을 지키고 잘못된 항목을 거부한다', () => {
  const catalog = createCatalog(undefined, 'win32-x64');
  assert.ok(catalog.forLanguage('java').length >= 3 && catalog.forLanguage('python').length >= 3 && catalog.forLanguage('csharp').length >= 1);
  for (const entry of catalog.entries) assert.ok(catalog.hosts.includes(new URL(entry.url).hostname));
  assert.deepEqual(createCatalog(undefined, 'linux-x64').entries, [], '다른 플랫폼에는 Windows 배포본을 제안하지 않는다');
  const raw = require('../core/toolchain/catalog.json');
  const bad = structuredClone(raw); bad.entries[0].url = 'https://evil.example.com/jdk.zip';
  assert.throws(() => validateCatalog(bad), /URL/);
  const badHash = structuredClone(raw); badHash.entries[0].hash.value = 'abc';
  assert.throws(() => validateCatalog(badHash), /해시/);
  assert.equal(compareVersions('21.0.13.1', '21.0.9'), 1);
  assert.ok(satisfies('17.0.21.1', '>=17') && !satisfies('3.12.10', '>=3.13') && satisfies('3.14.10', '=3.14'));
});

test('추천은 이 PC의 기본 런타임과 같은 계열 → 가장 가까운 계열 → 기본 LTS 순서다', () => {
  const catalog = createCatalog(undefined, 'win32-x64');
  const rec = (language, versions, requirement) => catalog.recommend(language, { detected: versions.map((version, i) => ({ version, complete: true, primary: i === 0 })), requirement });
  assert.deepEqual([rec('java', ['21.0.12.1']).entry.series, rec('java', ['21.0.12.1']).reason], ['21', 'same-series']);
  assert.deepEqual([rec('java', ['27.0.1']).entry.series, rec('java', ['27.0.1']).reason], ['25', 'nearest-series']);
  assert.equal(rec('java', ['24.0.2']).entry.series, '25', '24는 21보다 25에 가깝다');
  assert.equal(rec('java', ['11.0.2']).entry.series, '17');
  assert.equal(rec('python', ['3.15.2']).entry.series, '3.15');
  assert.equal(rec('python', ['3.11.9']).entry.series, '3.12');
  assert.equal(rec('python', []).reason, 'default');
  assert.equal(rec('python', []).entry.id, 'cpython-3.14.10');
  assert.equal(rec('java', ['17.0.1'], '>=21').entry.series, '21', '문제 요구 버전을 만족해야 한다');
  assert.equal(rec('csharp', ['8.0.400']).entry.series, '10.0');
});

test('레지스트리·py 런처 출력을 지역화된 기본값 이름과 함께 해석한다', () => {
  const rows = parseRegistry('\r\nHKEY_CURRENT_USER\\SOFTWARE\\Python\\PythonCore\\3.14\\InstallPath\r\n    (기본값)    REG_SZ    C:\\Users\\학생\\Python314\\\r\n\r\nHKEY_LOCAL_MACHINE\\SOFTWARE\\JavaSoft\\JDK\\21.0.1\r\n    JavaHome    REG_SZ    C:\\Program Files\\Java\\jdk-21\r\n');
  assert.deepEqual(rows.map(r => [r.name, r.value]), [['(기본값)', 'C:\\Users\\학생\\Python314\\'], ['JavaHome', 'C:\\Program Files\\Java\\jdk-21']]);
  assert.deepEqual(parsePyLauncher(' -V:3.15[-64] *   C:\\Py\\3.15\\python.exe\n -V:3.14[-64]     C:\\Py\\3.14\\python.exe\n'),
    [{ tag: '3.15[-64]', primary: true, executable: 'C:\\Py\\3.15\\python.exe' }, { tag: '3.14[-64]', primary: false, executable: 'C:\\Py\\3.14\\python.exe' }]);
});

test('감지기는 시스템을 바꾸지 않고 완전한 설치와 JRE·불완전한 설치를 구분한다', async t => {
  const root = await tempDir(t);
  const programFiles = path.join(root, 'Program Files'), local = path.join(root, 'Local');
  await fakeJdk(path.join(programFiles, 'Java', 'jdk-21.0.4'), '21.0.4');
  await fakeJdk(path.join(programFiles, 'Java', 'jdk-17.0.2'), '17.0.2');
  await fakeJdk(path.join(programFiles, 'Zulu', 'zulu-11-jre'), '11.0.20', { jre: true });
  await fakePython(path.join(local, 'Python', 'pythoncore-3.13-64'), '3.13.5', { tk: true });
  await fakePython(path.join(local, 'Python', 'pythoncore-3.14-64'), '3.14.1');
  await fakeDotnet(path.join(programFiles, 'dotnet'), '10.0.100', '10.0.0');
  const registry = `HKEY_LOCAL_MACHINE\\SOFTWARE\\JavaSoft\\JDK\\17.0.2\n    JavaHome    REG_SZ    ${path.join(programFiles, 'Java', 'jdk-17.0.2')}\n`;
  const exec = (file, args) => {
    if (/reg\.exe$/i.test(file) && args.includes('CurrentVersion')) return 'HKEY_LOCAL_MACHINE\\SOFTWARE\\JavaSoft\\JDK\n    CurrentVersion    REG_SZ    17.0.2\n';
    if (/reg\.exe$/i.test(file) && args[1] === 'HKLM\\SOFTWARE\\JavaSoft\\JDK') return registry;
    if (file === 'py') return ` -V:3.13[-64] *   ${path.join(local, 'Python', 'pythoncore-3.13-64', 'python.exe')}\n`;
    return '';
  };
  const detector = createDetector({ platform: 'win32', env: { ProgramFiles: programFiles, LOCALAPPDATA: local, PATH: '', SystemRoot: 'C:\\Windows' }, exec });
  const java = detector.detect('java');
  assert.deepEqual(java.map(j => [j.version, j.complete, j.primary]), [['17.0.2', true, true], ['21.0.4', true, false], ['11.0.20', false, false]], '레지스트리 CurrentVersion이 기본, JRE는 사용 불가로 표시');
  assert.match(java[2].missing.join(), /javac/);
  const python = detector.detect('python');
  assert.deepEqual(python.map(p => [p.version, p.primary, p.features.tkinter]), [['3.13.5', true, true], ['3.14.1', false, false]]);
  const dotnet = detector.detect('csharp');
  assert.deepEqual(dotnet.map(d => [d.version, d.complete, d.features.runtimeVersion]), [['10.0.100', true, '10.0.0']]);
  assert.throws(() => detector.inspectFolder('java', path.join(root, 'missing')), /찾을 수 없습니다/);
});

test('압축 경로 검사는 상위 폴더 이동·절대 경로·드라이브 경로를 거부한다', () => {
  assert.doesNotThrow(() => validateArchivePaths(['jdk-21/', 'jdk-21/bin/java.exe', 'tools/Lib/os.py']));
  for (const bad of ['../evil.dll', 'jdk/../../x', '/etc/passwd', 'C:/Windows/x', 'a\\..\\b']) assert.throws(() => validateArchivePaths([bad]), /허용되지 않는 경로/, bad);
});

function fakeResponse(status, { body, headers = {} } = {}) {
  return { status, headers: { get: key => headers[key.toLowerCase()] ?? null }, body: body ? (async function* () { yield body; })() : (async function* () {})() };
}
test('다운로드는 허용 호스트로만 리디렉션하고 크기·해시가 고정값과 같을 때만 받아들이며 이어받는다', async t => {
  const dir = await tempDir(t);
  const data = Buffer.from('ClassTime toolchain archive bytes '.repeat(50));
  const entry = { url: 'https://github.com/a/b.zip', size: data.length, hash: { algorithm: 'sha512', value: createHash('sha512').update(data).digest('hex') } };
  const hosts = ['github.com', 'release-assets.githubusercontent.com'];

  const evil = async () => fakeResponse(302, { headers: { location: 'https://evil.example.com/b.zip' } });
  await assert.rejects(download(entry, { directory: dir, hosts, fetchImpl: evil }), /허용되지 않은 다운로드 주소/);

  const tampered = Buffer.from(data); tampered[0] ^= 1;
  await assert.rejects(download(entry, { directory: dir, hosts, fetchImpl: async () => fakeResponse(200, { body: tampered }) }), /해시/);
  assert.deepEqual((await fs.readdir(dir)).filter(n => n.endsWith('.part')), [], '해시가 다른 파일은 폐기한다');

  await assert.rejects(download(entry, { directory: dir, hosts, fetchImpl: async () => fakeResponse(200, { body: Buffer.concat([data, Buffer.from('x')]) }) }), /크기/);

  // Interrupted download: the first half is on disk, the server answers the Range request with 206.
  for (const name of await fs.readdir(dir)) await fs.rm(path.join(dir, name));
  const part = path.join(dir, `${entry.hash.value.slice(0, 24)}.zip.part`);
  await fs.writeFile(part, data.subarray(0, 600));
  const requests = [], progress = [];
  const resume = async (url, options) => {
    requests.push({ url, range: options.headers.Range });
    if (url.startsWith('https://github.com/')) return fakeResponse(302, { headers: { location: 'https://release-assets.githubusercontent.com/b.zip' } });
    return fakeResponse(206, { body: data.subarray(600) });
  };
  const file = await download(entry, { directory: dir, hosts, fetchImpl: resume, onProgress: p => progress.push(p) });
  assert.deepEqual(requests.map(r => r.range), ['bytes=600-', 'bytes=600-']);
  assert.deepEqual(await fs.readFile(file), data);
  assert.equal(progress.at(-1).phase, 'verify-download');
  // Already verified → no network at all.
  assert.equal(await download(entry, { directory: dir, hosts, fetchImpl: async () => { throw new Error('network'); } }), file);
});

test('Python 가져오기는 사용자 pip 패키지·캐시를 제외하고 .NET은 필요한 SDK 구성만 복사한다', async t => {
  const root = await tempDir(t);
  const py = path.join(root, 'py'); await fakePython(py, '3.13.5', { sitePackages: true });
  const include = importFilter('python', { root: py });
  assert.equal(include(path.join('Lib', 'site-packages', 'requests')), false);
  assert.equal(include(path.join('Lib', 'site-packages')), true);
  assert.equal(include(path.join('Lib', '__pycache__')), false);
  assert.equal(include(path.join('Scripts', 'pip.exe')), false);
  assert.equal(include(path.join('Lib', 'encodings', '__init__.py')), true);
  const dn = path.join(root, 'dotnet'); await fakeDotnet(dn, '10.0.100', '10.0.0');
  const filter = importFilter('csharp', { root: dn, version: '10.0.100', features: { runtimeVersion: '10.0.0', refPack: '10.0.0' } });
  assert.equal(filter(path.join('shared', 'Microsoft.AspNetCore.App')), false);
  assert.equal(filter(path.join('shared', 'Microsoft.NETCore.App', '10.0.0', 'System.Runtime.dll')), true);
  assert.equal(filter('shared'), true);
  assert.equal(filter(path.join('sdk', '9.0.100')), false);
});

test('관리자는 PC 런타임을 전용 저장소로 가져와 검증·활성화·제거하고 실패한 설치는 흔적을 남기지 않는다', async t => {
  const root = await tempDir(t);
  const source = path.join(root, 'system', 'Python313'); await fakePython(source, '3.13.5', { sitePackages: true });
  const calls = [];
  const protector = { protect: async dir => { calls.push(['protect', dir]); return true; }, unprotect: async dir => { calls.push(['unprotect', dir]); return true; } };
  let smokeOk = true;
  const exec = async (file, args, opts) => {
    assert.equal(opts.env.PYTHONNOUSERSITE, '1'); assert.equal(opts.env.JAVA_HOME, undefined, '시스템 환경 변수를 물려받지 않는다');
    assert.ok(args.includes('-I'));
    return smokeOk ? { code: 0, stdout: 'ClassTime OK 3.13.5\n', stderr: '' } : { code: 1, stdout: '', stderr: 'boom' };
  };
  const store = new ToolchainStore(path.join(root, 'store'), { protector, platform: 'win32' });
  const { createInstaller } = require('../core/toolchain/installer.cjs');
  const catalog = createCatalog(undefined, 'win32-x64');
  const detector = createDetector({ platform: 'win32', env: { PATH: '' }, exec: () => '' });
  const manager = await new ToolchainManager({ catalog, detector, store, installer: createInstaller({ store, catalog, platform: 'win32', exec }), platform: 'win32' }).init();
  assert.equal(manager.resolve('python'), null, 'PATH의 Python을 몰래 쓰지 않는다');

  const progress = [];
  const record = await manager.importDetected('python', source, '3.13.5', { manual: true, onProgress: p => progress.push(p.phase) });
  assert.match(record.id, /^cpython-3\.13\.5-local-[0-9a-f]{8}$/);
  assert.ok(progress.includes('copy') && progress.includes('smoke'));
  assert.equal(record.protected, true); assert.deepEqual(calls[0], ['protect', record.root]);
  assert.equal(fsSync.existsSync(path.join(record.root, 'Lib', 'site-packages', 'requests')), false);
  assert.equal(fsSync.existsSync(path.join(record.root, 'Lib', 'site-packages')), true);
  assert.deepEqual(manager.resolve('python'), { id: record.id, root: record.root, version: '3.13.5', source: 'import' }, '첫 설치는 자동으로 사용');
  assert.deepEqual((await fs.readdir(store.dir('staging'))), []);
  assert.deepEqual(await fs.readdir(source).then(names => names.sort()), ['DLLs', 'Lib', 'include', 'python.exe'].filter(n => fsSync.existsSync(path.join(source, n))).sort(), '원본은 그대로');

  // Same folder again, including a different path to it → same build, no duplicate.
  assert.equal((await manager.importDetected('python', source, '3.13.5', { manual: true })).id, record.id);
  const alias = path.join(root, 'python-alias');
  await fs.symlink(source, alias, process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal((await manager.importDetected('python', alias, '3.13.5', { manual: true })).id, record.id);
  assert.throws(() => manager.importDetected('python', alias, '3.99.0', { manual: true }), /찾지 못했습니다/);
  assert.equal((await store.list()).length, 1);

  const verified = await manager.verify(record.id); assert.equal(verified.ok, true);
  await fs.rm(path.join(record.root, 'Lib', 'encodings', '__init__.py'));
  const broken = await manager.verify(record.id); assert.equal(broken.ok, false);
  assert.equal((await store.get(record.id)).healthy, false);
  await assert.rejects(manager.activate('python', record.id), /사용할 수 있는/);

  // Failed smoke test: nothing is registered and staging is cleaned.
  const other = path.join(root, 'system', 'Python314'); await fakePython(other, '3.14.2');
  smokeOk = false;
  await assert.rejects(manager.importDetected('python', other, '3.14.2', { manual: true }), /실행 확인 실패/);
  assert.equal((await store.list()).length, 1);
  assert.deepEqual(await fs.readdir(store.dir('staging')), []);
  assert.deepEqual(await fs.readdir(store.dir('locks')), [], '잠금을 해제한다');

  await manager.remove(record.id);
  assert.equal(fsSync.existsSync(record.root), false);
  assert.deepEqual(calls.at(-1), ['unprotect', record.root]);
  assert.equal(manager.resolve('python'), null);
});

test('저장소는 중단된 설치를 정리하고 동시 설치를 막는다', async t => {
  const root = await tempDir(t);
  const store = new ToolchainStore(root, { protector: { protect: async () => false, unprotect: async () => false } });
  await store.init();
  await write(path.join(root, 'staging', 'jdk-abc', 'bin', 'java.exe'));
  await write(path.join(root, 'java', 'jdk-21-half', 'release'), 'JAVA_VERSION="21"'); // no .ready marker
  await store.init();
  assert.deepEqual(await fs.readdir(path.join(root, 'staging')), []);
  assert.deepEqual(await fs.readdir(path.join(root, 'java')), []);
  const release = await store.lock('java');
  await assert.rejects(store.lock('java'), /설치하고 있습니다/);
  await release();
  await (await store.lock('java'))();
  assert.throws(() => new ToolchainStore('relative/path'), /절대 경로/);
});

test('격리 환경 변수는 시스템 값을 물려받지 않는다', () => {
  const env = toolchainEnv('csharp', 'C:\\ct\\dotnet', 'C:\\ct\\home', 'win32');
  assert.equal(env.DOTNET_ROOT, 'C:\\ct\\dotnet'); assert.equal(env.DOTNET_MULTILEVEL_LOOKUP, '0'); assert.equal(env.NUGET_PACKAGES, path.join('C:\\ct\\home', 'nuget'));
  assert.ok(env.PATH.startsWith('C:\\ct\\dotnet;'));
  assert.equal(Object.keys(env).some(key => ['JAVA_HOME', 'PYTHONPATH', 'USERNAME', 'ProgramFiles'].includes(key)), false);
  assert.equal(toolchainEnv('java', 'C:\\jdk', 'C:\\h', 'win32').PATH.split(';')[0], path.join('C:\\jdk', 'bin'));
});

test('Windows 쓰기 보호는 읽기를 막지 않고 쓰기·삭제만 막으며 해제할 수 있다', { skip: process.platform !== 'win32' }, async t => {
  const dir = await tempDir(t), target = path.join(dir, 'toolchain');
  await write(path.join(target, 'bin', 'tool.txt'), 'hello');
  const protector = createProtector();
  t.after(() => protector.unprotect(target).catch(() => {}));
  assert.equal(await protector.protect(target), true);
  assert.equal(await fs.readFile(path.join(target, 'bin', 'tool.txt'), 'utf8'), 'hello');
  assert.deepEqual(await fs.readdir(target), ['bin']);
  await assert.rejects(fs.writeFile(path.join(target, 'bin', 'tool.txt'), 'changed'), { code: 'EPERM' });
  await assert.rejects(fs.writeFile(path.join(target, 'new.txt'), 'x'), { code: 'EPERM' });
  await assert.rejects(fs.rm(path.join(target, 'bin', 'tool.txt')), { code: 'EPERM' });
  await protector.unprotect(target);
  await fs.writeFile(path.join(target, 'new.txt'), 'x');
  await fs.rm(target, { recursive: true });
});

test('실행 환경 IPC는 언어·경로를 검증하고 제거 전에 확인을 받는다', async t => {
  const handlers = new Map(), sent = [];
  const removed = [];
  const manager = {
    catalog: createCatalog(undefined, 'win32-x64'),
    overview: async ({ refresh }) => ({ refresh }),
    install: async (id, { onProgress }) => { onProgress({ phase: 'download', done: 1, total: 2 }); return { id }; },
    importDetected: async (language, root, version) => ({ language, root, version }),
    cancel: language => language === 'java',
    activate: async (language, id) => ({ language, id }),
    verify: async id => ({ id, ok: true }),
    remove: async id => { removed.push(id); },
    store: { get: async id => id === 'jdk-21-abc' ? { id, language: 'java', version: '21', root: 'C:\\store\\java\\jdk-21-abc' } : null },
    detector: { inspectFolder: () => [] }
  };
  let answer = 1;
  registerToolchainHandlers({ handle: (key, fn) => handlers.set(key, fn) }, {
    showMessageBox: async () => ({ response: answer }), showOpenDialog: async () => ({ canceled: false, filePaths: ['C:\\nothing'] })
  }, manager);
  const event = { sender: { send: (channel, payload) => sent.push([channel, payload]), isDestroyed: () => false } };
  const invoke = (key, payload) => handlers.get(key)(event, payload);
  assert.deepEqual(await invoke('toolchain:overview', { refresh: true }), { refresh: true });
  assert.deepEqual(await invoke('toolchain:install', { catalogId: 'cpython-3.14.10' }), { id: 'cpython-3.14.10' });
  assert.deepEqual(sent[0], ['toolchain:progress', { language: 'python', phase: 'download', done: 1, total: 2 }]);
  assert.throws(() => invoke('toolchain:install', { catalogId: 'https://evil' }), /카탈로그/);
  assert.throws(() => invoke('toolchain:import', { language: 'ruby', root: 'C:\\x' }), /지원하지 않는 언어/);
  await assert.rejects(invoke('toolchain:import-folder', { language: 'java' }), /JDK 폴더/);
  assert.equal(await invoke('toolchain:remove', { id: 'jdk-21-abc' }), false);
  assert.deepEqual(removed, [], '취소하면 제거하지 않는다');
  answer = 0; assert.equal(await invoke('toolchain:remove', { id: 'jdk-21-abc' }), true);
  assert.deepEqual(removed, ['jdk-21-abc']);
  await assert.rejects(invoke('toolchain:remove', { id: 'unknown' }), /설치된 실행 환경이 없습니다/);
});
