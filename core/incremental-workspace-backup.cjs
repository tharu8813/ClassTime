'use strict';
// Independently restorable manifests reference immutable SHA-256 blocks of a verified SQLite snapshot.
// This is local, plaintext backup storage; use portable encrypted backups to transfer recovery keys.
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { createHash, randomUUID } = require('node:crypto');
const { WorkspaceStore } = require('./workspace-store.cjs');
const { publishNewFile } = require('./publish-new-file.cjs');
const BLOCK = 64 * 1024, MAX_DB = 256 * 1024 * 1024, MAX_MANIFEST = 1024 * 1024;
const HEX = /^[a-f0-9]{64}$/;
const SNAPSHOT = /^snapshot-\d{13}-[a-f0-9-]{36}\.json$/;
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const repository = folder => path.join(path.resolve(folder), 'ClassTime-incremental');
async function directory(dir, create = false) {
  if (create) await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const stat = await fs.lstat(dir);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('증분 백업 폴더가 일반 디렉터리가 아닙니다.');
}
async function readRegular(file, max) {
  const stat = await fs.lstat(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size < 1 || stat.size > max) throw new Error('증분 백업 파일 크기 또는 형식 오류');
  const bytes = await fs.readFile(file);
  if (bytes.length !== stat.size) throw new Error('증분 백업 파일이 읽는 중 변경되었습니다.');
  return bytes;
}
async function publishNew(target, bytes) {
  const staged = target + '.' + randomUUID() + '.partial';
  try {
    const handle = await fs.open(staged, 'wx', 0o600);
    try { await handle.writeFile(bytes); await handle.sync(); } finally { await handle.close(); }
    publishNewFile(staged, target);
  } finally { await fs.rm(staged, { force: true }); }
}
async function owner(root) {
  const data = JSON.parse((await readRegular(path.join(root, 'owner.json'), 4096)).toString('utf8'));
  if (data?.format !== 1 || typeof data.workspaceId !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(data.workspaceId)) throw new Error('증분 백업 저장소 식별 정보 오류');
  return data.workspaceId;
}
async function bindOwner(root, workspaceId) {
  try { await publishNew(path.join(root, 'owner.json'), Buffer.from(JSON.stringify({ format: 1, workspaceId }))); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  if (await owner(root) !== workspaceId) throw new Error('다른 워크스페이스의 증분 백업 폴더입니다. 별도 폴더를 선택하세요.');
}
async function layout(folder, create = false) {
  const root = repository(folder);
  await directory(root, create);
  const blocks = path.join(root, 'blocks'), snapshots = path.join(root, 'snapshots');
  await directory(blocks, create); await directory(snapshots, create);
  return { root, blocks, snapshots };
}
async function readManifest(file, workspaceId) {
  const m = JSON.parse((await readRegular(file, MAX_MANIFEST)).toString('utf8'));
  if (m?.format !== 1 || m.workspaceId !== workspaceId || !Number.isSafeInteger(m.revision) || m.revision < 1 ||
      !Number.isSafeInteger(m.size) || m.size < 1 || m.size > MAX_DB || m.blockSize !== BLOCK ||
      typeof m.digest !== 'string' || !HEX.test(m.digest) || !Array.isArray(m.blocks) ||
      m.blocks.length !== Math.ceil(m.size / BLOCK) || m.blocks.some(x => typeof x !== 'string' || !HEX.test(x))) {
    throw new Error('증분 백업 목록이 손상되었습니다.');
  }
  return m;
}
async function snapshotNames(dir) {
  return (await fs.readdir(dir, { withFileTypes: true })).filter(e => e.isFile() && SNAPSHOT.test(e.name)).map(e => e.name).sort().reverse();
}
// Listing verifies manifest structure only. Full block and database verification occurs at restore.
async function listIncrementalBackups(folder) {
  const { root, snapshots } = await layout(folder);
  const workspaceId = await owner(root);
  const names = await snapshotNames(snapshots);
  const entries = [];
  for (const name of names.slice(0, 500)) {
    try {
      const manifest = await readManifest(path.join(snapshots, name), workspaceId);
      entries.push({ name, revision: manifest.revision, size: manifest.size,
        createdAt: new Date(Number(name.slice(9, 22))).toISOString(),
        fingerprint: sha(JSON.stringify(manifest)), valid: true });
    } catch {
      entries.push({ name, valid: false });
    }
  }
  return { entries, omitted: Math.max(0, names.length - entries.length) };
}
async function storeBlock(dir, bytes) {
  const digest = sha(bytes), target = path.join(dir, digest);
  const verifyExisting = async () => {
    const existing = await readRegular(target, BLOCK);
    if (existing.length !== bytes.length || sha(existing) !== digest) throw new Error('기존 증분 백업 블록이 손상되었습니다.');
    return { digest, reused: true };
  };
  // Avoid writing duplicate blocks to a slow USB drive. Race-safe exclusive publish still
  // handles another backup creating the same hash between the check and publication.
  try { return await verifyExisting(); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  try { await publishNew(target, bytes); return { digest, reused: false }; }
  catch (error) { if (error.code !== 'EEXIST') throw error; return verifyExisting(); }
}
async function createIncrementalBackup(source, folder, { scratch = os.tmpdir() } = {}) {
  const temporary = await fs.mkdtemp(path.join(scratch, '.ct-incremental-'));
  try {
    const original = new WorkspaceStore(source);
    let snapshot;
    try { snapshot = original.backup(temporary); } finally { original.close(); }
    const store = new WorkspaceStore(snapshot);
    let saved;
    try { store.validateIntegrity(); saved = store.load(); } finally { store.close(); }
    const stat = await fs.stat(snapshot);
    if (stat.size < 1 || stat.size > MAX_DB) throw new Error('증분 백업은 256MiB 이하 워크스페이스를 지원합니다.');
    const { root, blocks, snapshots } = await layout(folder, true);
    await bindOwner(root, saved.workspace.id);
    const manifest = { format: 1, workspaceId: saved.workspace.id, revision: saved.revision, size: stat.size,
      blockSize: BLOCK, digest: '', blocks: [], createdAt: new Date().toISOString() };
    const full = createHash('sha256');
    let reusedBlocks = 0, newBytes = 0;
    const input = await fs.open(snapshot, 'r');
    try {
      for (let offset = 0; offset < stat.size; offset += BLOCK) {
        const bytes = Buffer.alloc(Math.min(BLOCK, stat.size - offset));
        let read = 0;
        while (read < bytes.length) {
          const { bytesRead } = await input.read(bytes, read, bytes.length - read, offset + read);
          if (!bytesRead) throw new Error('백업 원본 읽기 오류');
          read += bytesRead;
        }
        full.update(bytes);
        const result = await storeBlock(blocks, bytes);
        manifest.blocks.push(result.digest);
        if (result.reused) reusedBlocks++; else newBytes += bytes.length;
      }
    } finally { await input.close(); }
    manifest.digest = full.digest('hex');
    // Every manifest contains the complete ordered block list; no dependency on a previous manifest.
    const name = 'snapshot-' + String(Date.now()).padStart(13, '0') + '-' + randomUUID() + '.json';
    const destination = path.join(snapshots, name);
    await publishNew(destination, Buffer.from(JSON.stringify(manifest)));
    return { folder: root, snapshot: name, revision: saved.revision, size: stat.size, newBytes, reusedBlocks, blocks: manifest.blocks.length };
  } finally { await fs.rm(temporary, { recursive: true, force: true }); }
}
async function restoreIncrementalBackup(folder, destination, { snapshot, expectedManifest } = {}) {
  const { root, blocks, snapshots } = await layout(folder);
  const workspaceId = await owner(root);
  const names = await snapshotNames(snapshots);
  const name = snapshot ?? names[0];
  if (!name || !SNAPSHOT.test(name) || !names.includes(name)) throw new Error('복원할 증분 백업 기록이 없습니다.');
  const manifest = await readManifest(path.join(snapshots, name), workspaceId);
  if (expectedManifest !== undefined && sha(JSON.stringify(manifest)) !== expectedManifest) throw new Error('선택한 백업 목록이 변경되었습니다. 다시 선택하세요.');
  const dir = await fs.mkdtemp(path.join(path.dirname(path.resolve(destination)), '.ct-restore-'));
  try {
    const staged = path.join(dir, 'restore.classworkspace');
    const handle = await fs.open(staged, 'wx', 0o600);
    const full = createHash('sha256');
    try {
      for (let i = 0; i < manifest.blocks.length; i++) {
        const digest = manifest.blocks[i], bytes = await readRegular(path.join(blocks, digest), BLOCK);
        const size = Math.min(BLOCK, manifest.size - i * BLOCK);
        if (bytes.length !== size || sha(bytes) !== digest) throw new Error('증분 백업 블록이 손상되었습니다.');
        full.update(bytes);
        let written = 0;
        while (written < bytes.length) {
          const result = await handle.write(bytes, written, bytes.length - written, i * BLOCK + written);
          if (!result.bytesWritten) throw new Error('복원 파일 쓰기 오류');
          written += result.bytesWritten;
        }
      }
      if (full.digest('hex') !== manifest.digest) throw new Error('증분 백업 전체 해시 불일치');
      await handle.sync();
    } finally { await handle.close(); }
    const copy = new WorkspaceStore(staged);
    try {
      copy.validateIntegrity();
      const saved = copy.load();
      if (saved.workspace.id !== workspaceId || saved.revision !== manifest.revision) throw new Error('복원된 워크스페이스 식별 정보 불일치');
    } finally { copy.close(); }
    // Never overwrite an existing original or backup.
    publishNewFile(staged, destination);
    return destination;
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
}
module.exports = { createIncrementalBackup, listIncrementalBackups, restoreIncrementalBackup, BLOCK };
