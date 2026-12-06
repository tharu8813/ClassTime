'use strict';
// A password-protected snapshot, not a live SQLite database. Keep the existing extension and
// require explicit restore into a new file. Never write a decrypted recovery key to disk.
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { promisify } = require('node:util');
const { WorkspaceStore } = require('./workspace-store.cjs');
const { publishNewFile } = require('./publish-new-file.cjs');
const scrypt = promisify(crypto.scrypt);
const MAGIC = Buffer.from('CTWSBACKUP1\0', 'ascii');
const HEADER = MAGIC.length + 16 + 12;
const MAX_DB = 256 * 1024 * 1024, MAX_KEY = 8192;
const MAX_BACKUP = HEADER + 16 + 4 + MAX_KEY + MAX_DB;

function passwordBytes(password) {
  if (typeof password !== 'string' || password.length < 12 || password.length > 256 || !password.trim()) {
    throw new Error('백업 암호는 12~256자로 설정하세요. 길고 추측하기 어려운 암호를 사용하세요.');
  }
  return Buffer.from(password, 'utf8');
}
async function derive(password, salt) {
  const input = passwordBytes(password);
  try { return await scrypt(input, salt, 32, { N: 1 << 17, r: 8, p: 1, maxmem: 192 * 1024 * 1024 }); }
  finally { input.fill(0); }
}
function validPair(pair) {
  if (!pair || typeof pair.publicKey !== 'string' || typeof pair.privateKey !== 'string' ||
      pair.publicKey.length > 512 || pair.privateKey.length > 512) throw new Error('복구 키 형식 오류');
  const privateKey = crypto.createPrivateKey({ key: Buffer.from(pair.privateKey, 'base64'), format: 'der', type: 'pkcs8' });
  const publicKey = crypto.createPublicKey(privateKey);
  if (privateKey.asymmetricKeyType !== 'x25519' || publicKey.export({ format: 'der', type: 'spki' }).toString('base64') !== pair.publicKey) {
    throw new Error('복구 키 쌍이 일치하지 않습니다.');
  }
  return { publicKey: pair.publicKey, privateKey: pair.privateKey, createdAt: pair.createdAt };
}
async function boundedRead(filename, max) {
  const handle = await fs.open(filename, 'r');
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size < 1 || stat.size > max) throw new Error('지원하지 않는 백업 파일 크기입니다.');
    const buffer = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
      if (!bytesRead) throw new Error('백업 파일이 읽는 중 변경되었습니다.');
      offset += bytesRead;
    }
    if ((await handle.stat()).size !== stat.size) throw new Error('백업 파일이 읽는 중 변경되었습니다.');
    return buffer;
  } finally { await handle.close(); }
}
async function tempDir(parent, task) {
  const dir = await fs.mkdtemp(path.join(parent, '.classtime-backup-'));
  try { return await task(dir); }
  finally { await fs.rm(dir, { recursive: true, force: true }); }
}
function isPortableBackup(buffer) {
  return Buffer.isBuffer(buffer) && buffer.subarray(0, MAGIC.length).equals(MAGIC);
}
async function exportPortableBackup(source, destination, password, { keyring = null, scratch = os.tmpdir() } = {}) {
  passwordBytes(password).fill(0);
  return tempDir(scratch, async dir => {
    const original = new WorkspaceStore(source);
    let snapshot;
    try { snapshot = original.backup(dir); } finally { original.close(); }
    const copy = new WorkspaceStore(snapshot, { keyring });
    let pair;
    try {
      copy.validateIntegrity();
      const existing = copy.existingRecoveryKey();
      pair = existing ? validPair(existing) : null;
    } finally { copy.close(); }
    const keyJson = Buffer.from(JSON.stringify(pair));
    const db = await boundedRead(snapshot, MAX_DB);
    const salt = crypto.randomBytes(16), iv = crypto.randomBytes(12);
    const header = Buffer.concat([MAGIC, salt, iv]);
    const key = await derive(password, salt);
    try {
      const length = Buffer.alloc(4); length.writeUInt32BE(keyJson.length);
      const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
      cipher.setAAD(header);
      const encrypted = Buffer.concat([cipher.update(length), cipher.update(keyJson), cipher.update(db), cipher.final()]);
      return await tempDir(path.dirname(path.resolve(destination)), async out => {
        const staged = path.join(out, 'encrypted');
        await fs.writeFile(staged, Buffer.concat([header, cipher.getAuthTag(), encrypted]), { flag: 'wx', mode: 0o600 });
        publishNewFile(staged, destination);
        return destination;
      });
    } finally { key.fill(0); keyJson.fill(0); db.fill(0); }
  });
}
async function readPortableBackup(source, password, operation) {
  const input = await boundedRead(source, MAX_BACKUP);
  if (!isPortableBackup(input) || input.length <= HEADER + 16 + 4) throw new Error('암호화된 ClassTime 백업이 아닙니다.');
  const salt = input.subarray(MAGIC.length, MAGIC.length + 16);
  const iv = input.subarray(MAGIC.length + 16, HEADER);
  const key = await derive(password, salt);
  let clear;
  try {
    const cipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(input.subarray(0, HEADER));
    cipher.setAuthTag(input.subarray(HEADER, HEADER + 16));
    let chunk, tail;
    try {
      chunk = cipher.update(input.subarray(HEADER + 16));
      tail = cipher.final();
      clear = Buffer.concat([chunk, tail]);
    } catch { throw new Error('백업 암호가 잘못되었거나 파일이 손상되었습니다.'); }
    finally { chunk?.fill(0); tail?.fill(0); }
  } finally { key.fill(0); }
  try {
    if (clear.length < 5) throw new Error('백업 내용이 손상되었습니다.');
    const length = clear.readUInt32BE();
    if (length < 1 || length > MAX_KEY || clear.length <= 4 + length || clear.length - 4 - length > MAX_DB) throw new Error('백업 내용 크기 오류');
    const record = JSON.parse(clear.subarray(4, 4 + length).toString('utf8'));
    const pair = record === null ? null : validPair(record);
    return await operation(clear.subarray(4 + length), pair);
  } finally { clear.fill(0); }
}
function verifyRecoveryRecord(store, pair) {
  const exists = store.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'secrets'").get();
  const row = exists && store.db.prepare("SELECT document FROM secrets WHERE name = 'recovery'").get();
  if (Boolean(row) !== Boolean(pair) || (pair && JSON.parse(row.document).publicKey !== pair.publicKey)) {
    throw new Error('워크스페이스와 복구 키가 일치하지 않습니다.');
  }
}
async function inspectPortableBackup(source, password, { scratch = os.tmpdir(), keyring = null } = {}) {
  return readPortableBackup(source, password, (db, pair) => tempDir(scratch, async dir => {
    const staged = path.join(dir, 'inspect.classworkspace');
    await fs.writeFile(staged, db, { flag: 'wx', mode: 0o600 });
    const store = new WorkspaceStore(staged);
    try {
      store.validateIntegrity(); verifyRecoveryRecord(store, pair);
      const saved = store.load();
      const count = table => store.hasTable(table) ? store.db.prepare('SELECT count(*) AS n FROM ' + table).get().n : 0;
      return { title: saved.workspace.title, revision: saved.revision,
        lessons: saved.workspace.lessons.length, students: count('students'), submissions: count('submissions'),
        recoveryIncluded: !!pair, recoveryDestinationReady: !pair || !!keyring?.available?.() };
    } finally { store.close(); }
  }));
}
async function restorePortableBackup(source, destination, password, { keyring = null } = {}) {
  return readPortableBackup(source, password, async (db, pair) => {
    if (pair && !keyring?.available?.()) throw new Error('새 PC의 보호 저장소를 사용할 수 없어 복구 키를 안전하게 복원할 수 없습니다.');
    return tempDir(path.dirname(path.resolve(destination)), async dir => {
      const staged = path.join(dir, 'restore.classworkspace');
      await fs.writeFile(staged, db, { flag: 'wx', mode: 0o600 });
      const store = new WorkspaceStore(staged, { readOnly: false, keyring });
      try {
        store.validateIntegrity();
        verifyRecoveryRecord(store, pair);
        if (pair) {
          const encoded = store.encodeRecoveryKey(pair);
          if (!JSON.parse(encoded).protected) throw new Error('복구 키 보호에 실패했습니다.');
          store.db.prepare("UPDATE secrets SET document = ? WHERE name = 'recovery'").run(encoded);
          if (store.existingRecoveryKey().privateKey !== pair.privateKey) throw new Error('복구 키 검증에 실패했습니다.');
        }
        store.validateIntegrity();
      } finally { store.close(); }
      publishNewFile(staged, destination);
      return destination;
    });
  });
}
module.exports = { MAGIC, isPortableBackup, exportPortableBackup, inspectPortableBackup, restorePortableBackup };
