'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { WorkspaceStore } = require('../core/workspace-store.cjs');
const { createWorkspace } = require('../core/workspace.cjs');
const { exportPortableBackup, restorePortableBackup, isPortableBackup } = require('../core/portable-workspace-backup.cjs');
function keyring() {
  const key = crypto.randomBytes(32);
  return { available: () => true, encrypt(data) {
    const iv = crypto.randomBytes(12), cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const bytes = Buffer.concat([cipher.update(data), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), bytes]);
  }, decrypt(data) {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, data.subarray(0, 12));
    decipher.setAuthTag(data.subarray(12, 28));
    return Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]);
  } };
}
test('암호화 백업을 다른 보호 저장소로 복원하고 잘못된 암호·변조·덮어쓰기를 거부한다', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ct-portable-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const source = path.join(root, 'source.classworkspace');
  const encrypted = path.join(root, 'backup.classworkspace');
  const restored = path.join(root, 'restored.classworkspace');
  const invalid = path.join(root, 'invalid.classworkspace');
  const a = keyring(), b = keyring(), password = 'example-long-backup-passphrase';
  const original = new WorkspaceStore(source, { create: true, keyring: a });
  const saved = original.save(createWorkspace('private classroom title'), 0);
  const pair = original.recoveryKey(); original.close();
  const before = await fs.readFile(source);
  await exportPortableBackup(source, encrypted, password, { keyring: a, scratch: root });
  const bytes = await fs.readFile(encrypted);
  assert.ok(isPortableBackup(bytes));
  assert.equal(bytes.includes(Buffer.from('private classroom title')), false);
  assert.equal(bytes.includes(Buffer.from(pair.privateKey)), false);
  await assert.rejects(restorePortableBackup(encrypted, restored, 'incorrect-password', { keyring: b }), /암호/);
  await assert.rejects(fs.stat(restored), { code: 'ENOENT' });
  const tampered = Buffer.from(bytes); tampered[tampered.length - 1] ^= 1;
  await fs.writeFile(invalid, tampered);
  await assert.rejects(restorePortableBackup(invalid, restored, password, { keyring: b }), /손상/);
  await assert.rejects(restorePortableBackup(encrypted, restored, password), /보호 저장소/);
  await restorePortableBackup(encrypted, restored, password, { keyring: b });
  const copy = new WorkspaceStore(restored, { keyring: b });
  try {
    assert.deepEqual(copy.load(), saved);
    assert.equal(copy.existingRecoveryKey().privateKey, pair.privateKey);
    assert.equal(copy.existingRecoveryKey().publicKey, pair.publicKey);
    assert.equal(copy.validateIntegrity(), true);
  } finally { copy.close(); }
  const wrong = new WorkspaceStore(restored, { keyring: a });
  try { assert.throws(() => wrong.existingRecoveryKey(), /보호 저장소/); } finally { wrong.close(); }
  const restoredBefore = await fs.readFile(restored);
  await assert.rejects(restorePortableBackup(encrypted, restored, password, { keyring: b }), { code: 'EEXIST' });
  assert.deepEqual(await fs.readFile(restored), restoredBefore);
  assert.deepEqual(await fs.readFile(source), before);
  assert.deepEqual(await fs.readFile(encrypted), bytes);
  assert.ok((await fs.readdir(root)).every(name => !name.startsWith('.classtime-backup-')));
});
test('복구 키가 아직 없는 워크스페이스도 복원되며 기존 파일을 덮어쓰지 않는다', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ct-portable-empty-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const source = path.join(root, 'source.classworkspace'), target = path.join(root, 'backup.classworkspace');
  const restored = path.join(root, 'restored.classworkspace'), password = 'long-backup-passphrase';
  const store = new WorkspaceStore(source, { create: true });
  const saved = store.save(createWorkspace(), 0); store.close();
  await assert.rejects(exportPortableBackup(source, target, '123456', { scratch: root }), /12/);
  await exportPortableBackup(source, target, password, { scratch: root });
  await assert.rejects(exportPortableBackup(source, target, password, { scratch: root }), { code: 'EEXIST' });
  await restorePortableBackup(target, restored, password);
  const copy = new WorkspaceStore(restored);
  try { assert.deepEqual(copy.load(), saved); assert.equal(copy.existingRecoveryKey(), null); } finally { copy.close(); }
});

test('교사 비밀번호 검증자와 복구 키 손상 시 암호화 백업을 공개하지 않는다', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ct-portable-integrity-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const source = path.join(root, 'source.classworkspace'), target = path.join(root, 'backup.classworkspace');
  const store = new WorkspaceStore(source, { create: true });
  store.save(createWorkspace(), 0);
  store.recoveryKey();
  const original = store.db.prepare("SELECT document FROM secrets WHERE name = 'recovery'").get().document;
  store.db.prepare("UPDATE secrets SET document = ? WHERE name = 'recovery'").run(JSON.stringify({ ...JSON.parse(original), publicKey: 'wrong' }));
  store.close();
  await assert.rejects(exportPortableBackup(source, target, 'long-backup-passphrase', { scratch: root }), /복구 키/);
  await assert.rejects(fs.stat(target), { code: 'ENOENT' });
  const repaired = new WorkspaceStore(source, { readOnly: false });
  repaired.db.prepare("UPDATE secrets SET document = ? WHERE name = 'recovery'").run(original);
  repaired.db.prepare("INSERT INTO secrets VALUES ('editor-password', ?)").run('{"version":1,"salt":"wrong"}');
  repaired.close();
  await assert.rejects(exportPortableBackup(source, target, 'long-backup-passphrase', { scratch: root }), /교사 비밀번호/);
  await assert.rejects(fs.stat(target), { code: 'ENOENT' });
});
