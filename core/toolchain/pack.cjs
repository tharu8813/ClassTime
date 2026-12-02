'use strict';
// R6 (docs/RUNTIME_DESIGN.md §4.3 path 3, §4.5): offline runtime packs for computer rooms without
// internet. A teacher makes a .ctpack from the toolchains installed in ClassTime; students (or the
// school IT admin, from the command line) install it without a network.
//
// Format — a plain tar archive (Windows' built-in tar.exe reads and writes it):
//   ctpack.json                      manifest (below)
//   archives/<catalogId>.zip         official archive of a catalog toolchain, byte-for-byte as published
//   folders/<id>.tar.gz              a toolchain folder that has no official archive (copied from a PC)
//   folders/<id>.sha256              "<sha256>  <path>" for every file in that folder
//
// Trust: a pack runs code on the student PC (the post-install smoke test, then lessons), so
//   - catalog entries are verified against the hash pinned in THIS app's catalog — a pack cannot bring
//     its own "official" binaries;
//   - folder entries can only be checked for corruption (manifest → list → every file). Their origin
//     cannot be verified, so installing them needs an explicit confirmation (UI) or --allow-unverified.
// The whole pack stays below 4 GiB so it fits a FAT32 USB stick.
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');
const { download, hashFile, runTar, validateArchivePaths, walk, BASE } = require('./installer.cjs');
const { LANGUAGE_INFO } = require('./catalog.cjs');

const KIND = 'classtime.runtime-pack', VERSION = 1;
const LIMITS = Object.freeze({ packBytes: 4_294_967_295, folderFiles: 300_000, folderBytes: 8_000_000_000, members: 20 });
const SKIP = new Set(['toolchain.json', '.ready']);
const ID = /^[\w.-]{1,120}$/;
const canceled = signal => { if (signal?.aborted) { const error = new Error('취소했습니다.'); error.code = 'CANCELED'; throw error; } };

function packName(date = new Date()) {
  return `ClassTime-Runtime-${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}.ctpack`;
}

/** Validate a manifest read from a pack (untrusted). */
function checkManifest(raw) {
  const ok = (value, message) => { if (!value) throw new Error(`실행 환경 팩 형식 오류: ${message}`); };
  ok(raw && raw.kind === KIND && raw.version === VERSION, '종류·버전');
  ok(Array.isArray(raw.toolchains) && raw.toolchains.length > 0 && raw.toolchains.length <= LIMITS.members, '항목 수');
  const files = new Set();
  const toolchains = raw.toolchains.map(m => {
    ok(m && LANGUAGE_INFO[m.language] && typeof m.version === 'string' && m.version.length <= 40, '언어·버전');
    ok(/^[a-f0-9]{64}$/.test(m.sha256), '해시');
    if (m.kind === 'catalog') {
      ok(ID.test(m.catalogId) && m.file === `archives/${m.catalogId}.zip`, '공식 배포 항목');
      ok(Number.isSafeInteger(m.size) && m.size > 0, '크기');
    } else {
      ok(m.kind === 'folder' && ID.test(m.id) && m.file === `folders/${m.id}.tar.gz` && m.list === `folders/${m.id}.sha256`, '폴더 항목');
      ok(/^[a-f0-9]{64}$/.test(m.listSha256) && Number.isSafeInteger(m.files) && m.files > 0 && m.files <= LIMITS.folderFiles && Number.isSafeInteger(m.bytes) && m.bytes <= LIMITS.folderBytes, '폴더 크기');
    }
    ok(!files.has(m.file), '중복 항목'); files.add(m.file);
    return { kind: m.kind, language: m.language, version: m.version, vendor: typeof m.vendor === 'string' ? m.vendor.slice(0, 120) : '', file: m.file, sha256: m.sha256,
      ...(m.kind === 'catalog' ? { catalogId: m.catalogId, size: m.size } : { id: m.id, list: m.list, listSha256: m.listSha256, files: m.files, bytes: m.bytes }) };
  });
  return { kind: KIND, version: VERSION, createdAt: typeof raw.createdAt === 'string' ? raw.createdAt.slice(0, 40) : null,
    app: typeof raw.app === 'string' ? raw.app.slice(0, 80) : null, toolchains };
}

/** Hash every file of a toolchain folder (the list is what a student PC verifies after extraction). */
async function hashTree(root, { signal, onProgress } = {}) {
  const lines = []; let bytes = 0;
  await walk(root, async (rel, entry) => {
    canceled(signal);
    if (!entry.isFile()) return true;
    const posix = rel.split(path.sep).join('/');
    if (SKIP.has(posix)) return;
    const file = path.join(root, rel);
    lines.push(`${await hashFile(file)}  ${posix}`);
    bytes += (await fs.stat(file)).size;
    if (lines.length % 500 === 0) onProgress?.({ phase: 'pack-hash', done: lines.length, total: 0 });
  });
  lines.sort((a, b) => a.slice(66) < b.slice(66) ? -1 : 1);
  return { text: lines.join('\n') + '\n', files: lines.length, bytes };
}

/**
 * Make a .ctpack from installed toolchains.
 * @param items  store records (manager.store.list())
 * @param fetchImpl  used only when a catalog toolchain's official archive is not cached any more
 */
async function createPack({ store, catalog, items, destination, appVersion = null, fetchImpl, signal, onProgress } = {}) {
  if (!items?.length) throw new Error('팩에 넣을 실행 환경을 고르세요.');
  const staging = await store.stagingDir('pack-create');
  const notes = [];
  try {
    const members = [];
    for (const item of items) {
      canceled(signal);
      const entry = item.source?.catalogId ? catalog.get(item.source.catalogId) : null;
      if (entry) {
        // The official archive: from the download cache, else downloaded again (teacher PC, usually online).
        try {
          onProgress?.({ phase: 'pack-archive', language: item.language, done: 0, total: entry.size });
          const archive = await download(entry, { directory: store.dir('downloads'), hosts: catalog.hosts, fetchImpl, signal, onProgress });
          const target = path.join(staging, 'archives', `${entry.id}.zip`);
          await fs.mkdir(path.dirname(target), { recursive: true });
          await fs.copyFile(archive, target);
          members.push({ kind: 'catalog', catalogId: entry.id, language: item.language, version: item.version, vendor: entry.vendor, file: `archives/${entry.id}.zip`, size: entry.size, sha256: entry.hash.value });
          continue;
        } catch (error) {
          if (error.code === 'CANCELED') throw error;
          notes.push(`${LANGUAGE_INFO[item.language].label} ${item.version}: 공식 배포 파일을 받지 못해 설치 폴더로 넣었습니다(학생 PC에서 출처 확인 불가). ${error.message}`);
        }
      }
      // A toolchain copied from a PC (or no official archive available): the folder itself.
      const id = item.id.replace(/[^\w.-]/g, '_').slice(0, 100);
      onProgress?.({ phase: 'pack-hash', language: item.language, done: 0, total: 0 });
      const tree = await hashTree(item.root, { signal, onProgress });
      if (tree.files > LIMITS.folderFiles || tree.bytes > LIMITS.folderBytes) throw new Error(`${item.id}: 폴더가 너무 큽니다.`);
      const list = path.join(staging, 'folders', `${id}.sha256`);
      await fs.mkdir(path.dirname(list), { recursive: true });
      await fs.writeFile(list, tree.text, 'utf8');
      const tgz = path.join(staging, 'folders', `${id}.tar.gz`);
      onProgress?.({ phase: 'pack-compress', language: item.language, done: 0, total: 1 });
      await runTar(['-czf', tgz, '--exclude', './toolchain.json', '--exclude', './.ready', '-C', item.root, '.']);
      members.push({ kind: 'folder', id, language: item.language, version: item.version, vendor: item.vendor || '', file: `folders/${id}.tar.gz`, list: `folders/${id}.sha256`,
        sha256: await hashFile(tgz), listSha256: createHash('sha256').update(tree.text).digest('hex'), files: tree.files, bytes: tree.bytes });
    }
    const manifest = { kind: KIND, version: VERSION, createdAt: new Date().toISOString(), app: appVersion, toolchains: members };
    checkManifest(JSON.parse(JSON.stringify(manifest)));
    await fs.writeFile(path.join(staging, 'ctpack.json'), JSON.stringify(manifest, null, 2), 'utf8');
    onProgress?.({ phase: 'pack-write', done: 0, total: 1 });
    const partial = `${destination}.part`;
    const parts = ['ctpack.json', ...['archives', 'folders'].filter(dir => fsSync.existsSync(path.join(staging, dir)))];
    await runTar(['-cf', partial, '-C', staging, ...parts]);
    const size = (await fs.stat(partial)).size;
    if (size > LIMITS.packBytes) { await fs.rm(partial, { force: true }); throw new Error(`팩이 ${Math.ceil(size / 1e9)}GB로 4GB(USB FAT32 한계)를 넘습니다. 언어를 나누어 여러 팩으로 만드세요.`); }
    await fs.rm(destination, { force: true });
    await fs.rename(partial, destination);
    onProgress?.({ phase: 'pack-write', done: 1, total: 1 });
    return { path: destination, size, manifest, notes };
  } finally {
    await fs.rm(staging, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  }
}

/** Read and check a pack's manifest without extracting the payload. */
async function readPack(file, { catalog } = {}) {
  const stat = await fs.stat(file);
  if (!stat.isFile() || stat.size > LIMITS.packBytes) throw new Error('실행 환경 팩 파일이 아니거나 너무 큽니다.');
  const names = validateArchivePaths((await runTar(['-tf', file])).split(/\r?\n/).filter(Boolean));
  if (!names.includes('ctpack.json')) throw new Error('ClassTime 실행 환경 팩(.ctpack)이 아닙니다.');
  const allowed = name => name === 'ctpack.json' || /^(archives|folders)\/?$/.test(name) || /^archives\/[\w.-]+\.zip$/.test(name) || /^folders\/[\w.-]+\.(tar\.gz|sha256)$/.test(name);
  const odd = names.find(name => !allowed(name));
  if (odd) throw new Error(`실행 환경 팩에 예상하지 못한 항목이 있습니다: ${odd}`);
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'ct-pack-'));
  try {
    await runTar(['-xf', file, '-C', temp, 'ctpack.json']);
    const text = await fs.readFile(path.join(temp, 'ctpack.json'), 'utf8');
    if (text.length > 1_000_000) throw new Error('실행 환경 팩 목록이 너무 큽니다.');
    const manifest = checkManifest(JSON.parse(text));
    for (const m of manifest.toolchains) if (!names.includes(m.file) || (m.list && !names.includes(m.list))) throw new Error(`팩에 ${m.file} 파일이 없습니다.`);
    // Verified = the archive is one this app's catalog pins (checked again byte-for-byte at install).
    for (const m of manifest.toolchains) m.verified = m.kind === 'catalog' && catalog?.get(m.catalogId)?.hash.value === m.sha256;
    return { manifest, size: stat.size };
  } finally { await fs.rm(temp, { recursive: true, force: true }).catch(() => {}); }
}

/**
 * Install a pack. Every member is installed independently; already installed versions are skipped.
 * @returns { results: [{ language, version, kind, verified, status: 'installed'|'already'|'skipped'|'failed', id?, error? }] }
 */
async function installPack(file, { store, catalog, installer, allowUnverified = false, signal, onProgress } = {}) {
  const { manifest } = await readPack(file, { catalog });
  const installed = await store.list();
  const staging = await store.stagingDir('pack-install');
  const results = [];
  try {
    onProgress?.({ phase: 'pack-extract', done: 0, total: 1 });
    await runTar(['-xf', file, '-C', staging]);
    for (const m of manifest.toolchains) {
      canceled(signal);
      const result = { language: m.language, version: m.version, kind: m.kind, verified: m.verified };
      results.push(result);
      const existing = installed.find(item => item.language === m.language && item.version === m.version && item.healthy);
      if (existing) { Object.assign(result, { status: 'already', id: existing.id }); continue; }
      try {
        const payload = path.join(staging, ...m.file.split('/'));
        if (await hashFile(payload) !== m.sha256) throw new Error('팩 안의 파일이 손상되었습니다(해시 불일치).');
        if (m.kind === 'catalog') {
          if (!m.verified) throw new Error('이 앱의 카탈로그에 없는 공식 배포 파일입니다. 앱을 업데이트하거나 교사 PC와 같은 버전의 ClassTime을 쓰세요.');
          const record = await installer.installArchive(m.catalogId, payload, { signal, onProgress, source: { kind: 'pack', catalogId: m.catalogId, hash: catalog.get(m.catalogId).hash, pack: path.basename(file) } });
          Object.assign(result, { status: 'installed', id: record.id });
          continue;
        }
        if (!allowUnverified) { Object.assign(result, { status: 'skipped', error: '출처를 확인할 수 없는 항목입니다(교사 PC에서 복사한 실행 환경). 설치하려면 확인이 필요합니다.' }); continue; }
        const list = await fs.readFile(path.join(staging, ...m.list.split('/')), 'utf8');
        if (createHash('sha256').update(list).digest('hex') !== m.listSha256) throw new Error('팩의 파일 목록이 손상되었습니다.');
        const content = path.join(staging, 'content', m.id);
        await fs.mkdir(content, { recursive: true });
        const names = validateArchivePaths((await runTar(['-tzf', payload])).split(/\r?\n/).filter(Boolean));
        if (names.length > LIMITS.folderFiles * 2) throw new Error('팩 항목이 너무 많습니다.');
        onProgress?.({ phase: 'extract', done: 0, total: 1 });
        await runTar(['-xzf', payload, '-C', content]);
        // Every file must match the list, and nothing may be added.
        const expected = new Map(list.split('\n').filter(Boolean).map(line => [line.slice(66), line.slice(0, 64)]));
        if (expected.size !== m.files) throw new Error('팩의 파일 목록 수가 맞지 않습니다.');
        let seen = 0;
        await walk(content, async (rel, entry) => {
          if (!entry.isFile()) return true;
          const posix = rel.split(path.sep).join('/');
          const want = expected.get(posix);
          if (!want || await hashFile(path.join(content, rel)) !== want) throw new Error(`팩의 파일이 손상되었거나 목록에 없습니다: ${posix}`);
          if (++seen % 500 === 0) onProgress?.({ phase: 'verify', done: seen, total: m.files });
        });
        if (seen !== m.files) throw new Error('팩에서 빠진 파일이 있습니다.');
        const record = await installer.installContent(m.language, content, { version: m.version, signal, onProgress,
          source: { kind: 'pack-folder', pack: path.basename(file), verified: false }, base: `${BASE[m.language]}-${m.version}-pack` });
        Object.assign(result, { status: 'installed', id: record.id });
      } catch (error) {
        if (error.code === 'CANCELED') throw error;
        Object.assign(result, { status: 'failed', error: error.message });
      }
    }
    return { results, manifest };
  } finally {
    await fs.rm(staging, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  }
}

module.exports = { createPack, readPack, installPack, checkManifest, packName, LIMITS, KIND };
