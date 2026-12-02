'use strict';
// R6 (docs/RUNTIME_DESIGN.md §4.3, §4.5): offline runtime packs (.ctpack).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { checkManifest, readPack, installPack, packName } = require('../core/toolchain/pack.cjs');
const { runTar } = require('../core/toolchain/installer.cjs');
const { ToolchainStore } = require('../core/toolchain/store.cjs');

const win = process.platform === 'win32';
const temp = (t, prefix) => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix)); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; };
const sha = data => createHash('sha256').update(data).digest('hex');
const noNetwork = async () => { throw new Error('네트워크 차단(테스트)'); };

test('팩 목록 검사: 형식·항목 이름·해시 형식, 파일 이름', () => {
  assert.match(packName(new Date(2026, 11, 2)), /^ClassTime-Runtime-2026-12\.ctpack$/);
  const good = { kind: 'classtime.runtime-pack', version: 1, toolchains: [{ kind: 'catalog', catalogId: 'cpython-3.14.10', language: 'python', version: '3.14.10', file: 'archives/cpython-3.14.10.zip', size: 10, sha256: 'a'.repeat(64) }] };
  assert.equal(checkManifest(good).toolchains[0].catalogId, 'cpython-3.14.10');
  for (const bad of [
    { ...good, kind: 'other' },
    { ...good, toolchains: [] },
    { ...good, toolchains: [{ ...good.toolchains[0], file: '../evil.zip' }] },
    { ...good, toolchains: [{ ...good.toolchains[0], language: 'ruby' }] },
    { ...good, toolchains: [{ ...good.toolchains[0], sha256: 'x' }] },
    { ...good, toolchains: [{ kind: 'folder', id: 'p', language: 'python', version: '3', file: 'folders/p.tar.gz', list: 'folders/p.sha256', sha256: 'a'.repeat(64), listSha256: 'b'.repeat(64), files: 0, bytes: 1 }] }
  ]) assert.throws(() => checkManifest(bad), /실행 환경 팩 형식 오류/);
});

test('팩 열기: 예상하지 못한 항목·경로가 있으면 거부, 공식 배포 항목은 이 앱의 카탈로그 해시와 비교', { skip: !win }, async t => {
  const dir = temp(t, 'ct-pack-unit-');
  const stage = path.join(dir, 'stage'); fs.mkdirSync(path.join(stage, 'archives'), { recursive: true });
  const zip = Buffer.from('not really a zip');
  fs.writeFileSync(path.join(stage, 'archives', 'fake-1.zip'), zip);
  const manifest = { kind: 'classtime.runtime-pack', version: 1, toolchains: [{ kind: 'catalog', catalogId: 'fake-1', language: 'python', version: '3.14.10', file: 'archives/fake-1.zip', size: zip.length, sha256: sha(zip) }] };
  fs.writeFileSync(path.join(stage, 'ctpack.json'), JSON.stringify(manifest));
  const pack = path.join(dir, 'a.ctpack');
  await runTar(['-cf', pack, '-C', stage, 'ctpack.json', 'archives']);
  const catalog = hash => ({ get: id => id === 'fake-1' ? { id, hash: { algorithm: 'sha256', value: hash }, size: zip.length } : null, hosts: [] });
  assert.equal((await readPack(pack, { catalog: catalog(sha(zip)) })).manifest.toolchains[0].verified, true);
  assert.equal((await readPack(pack, { catalog: catalog('b'.repeat(64)) })).manifest.toolchains[0].verified, false, '카탈로그와 다른 해시는 확인되지 않음');

  // A catalog member is installed only through installArchive, and only when this app's catalog pins it.
  const store = await new ToolchainStore(path.join(dir, 'store')).init();
  const calls = [];
  const installer = { installArchive: async (id, file) => { calls.push([id, fs.readFileSync(file).length]); return { id: 'python-x' }; } };
  const ok = await installPack(pack, { store, catalog: catalog(sha(zip)), installer });
  assert.deepEqual([ok.results[0].status, calls], ['installed', [['fake-1', zip.length]]]);
  const refused = await installPack(pack, { store, catalog: catalog('b'.repeat(64)), installer });
  assert.equal(refused.results[0].status, 'failed');
  assert.match(refused.results[0].error, /카탈로그에 없는 공식 배포 파일/);

  fs.writeFileSync(path.join(stage, 'extra.exe'), 'x');
  const odd = path.join(dir, 'b.ctpack');
  await runTar(['-cf', odd, '-C', stage, 'ctpack.json', 'archives', 'extra.exe']);
  await assert.rejects(readPack(odd, { catalog: catalog(sha(zip)) }), /예상하지 못한 항목/);
  fs.writeFileSync(path.join(dir, 'c.ctpack'), 'plain text');
  await assert.rejects(readPack(path.join(dir, 'c.ctpack'), {}), /압축 해제 실패|팩/);
});

// Real toolchain: this PC's Python copied into store A → folder pack → store B with no network.
test('실제: PC에서 가져온 Python을 팩으로 만들어 네트워크 없이 다른 저장소에 설치(확인 필요), 손상된 팩 거부', { skip: !win, timeout: 600_000 }, async t => {
  const { ToolchainManager } = require('../core/toolchain/manager.cjs');
  // Installed toolchains are write-protected: remove them through the store before deleting the folder.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-pack-real-'));
  const managers = [];
  t.after(async () => { for (const m of managers) for (const item of await m.store.list()) await m.remove(item.id).catch(() => {}); fs.rmSync(dir, { recursive: true, force: true }); });
  const source = await new ToolchainManager({ root: path.join(dir, 'a') }).init();
  const overview = await source.overview({ refresh: true });
  const python = overview.languages.find(l => l.language === 'python').detected.find(item => item.complete);
  if (!python) { t.skip('이 PC에 Python이 없습니다.'); return; }
  managers.push(source);
  const record = await source.importDetected('python', python.root, python.version);

  const pack = path.join(dir, 'python.ctpack');
  const made = await source.createPack([record.id], pack, { appVersion: 'test', fetchImpl: noNetwork });
  assert.equal(made.manifest.toolchains[0].kind, 'folder', 'PC에서 가져온 실행 환경은 폴더 항목');
  assert.ok(fs.statSync(pack).size > 1_000_000);

  const target = await new ToolchainManager({ root: path.join(dir, 'b') }).init(); managers.push(target);
  const opened = await target.inspectPack(pack);
  assert.deepEqual(opened.manifest.toolchains.map(m => [m.language, m.version, m.verified]), [['python', python.version, false]]);
  const skipped = await target.installPack(pack, { allowUnverified: false });
  assert.equal(skipped.results[0].status, 'skipped', '출처 확인이 안 되는 항목은 확인 없이 설치하지 않음');
  const installed = await target.installPack(pack, { allowUnverified: true });
  assert.equal(installed.results[0].status, 'installed', JSON.stringify(installed.results));
  const resolved = target.resolve('python');
  assert.equal(resolved.version, python.version);
  assert.equal((await target.verify(resolved.id)).ok, true, '설치 후 전체 검사(파일 수·크기·실행 확인) 통과');
  assert.equal((await target.store.get(resolved.id)).source.kind, 'pack-folder');
  assert.equal((await target.installPack(pack, { allowUnverified: true })).results[0].status, 'already');

  // Tampering: one changed byte inside the packed folder archive.
  const unpack = path.join(dir, 'unpack'); fs.mkdirSync(unpack);
  await runTar(['-xf', pack, '-C', unpack]);
  const tgz = path.join(unpack, made.manifest.toolchains[0].file.split('/').join(path.sep));
  const bytes = fs.readFileSync(tgz); bytes[bytes.length - 100] ^= 0xff; fs.writeFileSync(tgz, bytes);
  const tampered = path.join(dir, 'tampered.ctpack');
  await runTar(['-cf', tampered, '-C', unpack, 'ctpack.json', 'folders']);
  const fresh = await new ToolchainManager({ root: path.join(dir, 'c') }).init(); managers.push(fresh);
  const rejected = await fresh.installPack(tampered, { allowUnverified: true });
  assert.equal(rejected.results[0].status, 'failed');
  assert.match(rejected.results[0].error, /손상/);
  assert.equal(fresh.resolve('python'), null);
});
