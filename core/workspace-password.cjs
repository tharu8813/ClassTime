'use strict';
// Optional application-level gate. This does NOT encrypt the SQLite database.
const { randomBytes, scrypt, timingSafeEqual } = require('node:crypto');
const { promisify } = require('node:util');
const { WorkspaceStore, updateWorkspace } = require('./workspace-store.cjs');
const derive = promisify(scrypt);
const options = Object.freeze({ N: 1 << 17, r: 8, p: 1, maxmem: 192 * 1024 * 1024 });
const NAME = 'editor-password';
function validPassword(value) {
  return typeof value === 'string' && value.length >= 12 && value.length <= 128 && value.trim().length > 0 && !value.includes('\0');
}
function readRecord(store) {
  if (!store.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'secrets'").get()) return null;
  const row = store.db.prepare('SELECT document FROM secrets WHERE name = ?').get(NAME);
  if (!row) return null;
  let record = null;
  try { record = JSON.parse(row.document); } catch { /* reported as damaged below */ }
  if (record?.version !== 1 || !/^[a-f0-9]{32}$/.test(record.salt || '') || !/^[a-f0-9]{64}$/.test(record.digest || '')) {
    throw new Error('교사 비밀번호 보호 정보가 손상되었습니다.');
  }
  return row.document;
}
function passwordRecord(filename) {
  const store = new WorkspaceStore(filename);
  try { return readRecord(store); } finally { store.close(); }
}
async function verifyPassword(record, password) {
  if (!record) return true;
  if (!validPassword(password)) return false;
  const parsed = JSON.parse(record);
  const key = await derive(password, Buffer.from(parsed.salt, 'hex'), 32, options);
  try { return timingSafeEqual(key, Buffer.from(parsed.digest, 'hex')); } finally { key.fill(0); }
}
async function makeRecord(password) {
  if (!validPassword(password)) throw new Error('교사 비밀번호는 12~128자로 설정하세요.');
  const salt = randomBytes(16);
  const key = await derive(password, salt, 32, options);
  try { return JSON.stringify({ version: 1, salt: salt.toString('hex'), digest: key.toString('hex') }); } finally { key.fill(0); }
}
async function changeWorkspacePassword(filename, { workspaceId, currentPassword, nextPassword, remove = false }, assertOwned = () => {}) {
  const before = passwordRecord(filename);
  if (remove && !before) return false;
  if (!await verifyPassword(before, currentPassword)) throw new Error('현재 교사 비밀번호가 맞지 않습니다.');
  const next = remove ? null : await makeRecord(nextPassword);
  assertOwned();
  return updateWorkspace(filename, store => {
    store.db.exec('BEGIN IMMEDIATE');
    try {
      if (store.load().workspace.id !== workspaceId || readRecord(store) !== before) throw new Error('워크스페이스 또는 보호 설정이 변경되었습니다.');
      if (next) {
        store.db.exec('CREATE TABLE IF NOT EXISTS secrets(name TEXT PRIMARY KEY, document TEXT NOT NULL) STRICT');
        store.db.prepare('INSERT INTO secrets(name, document) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET document = excluded.document').run(NAME, next);
      } else store.db.prepare('DELETE FROM secrets WHERE name = ?').run(NAME);
      store.db.exec('COMMIT');
      return !!next;
    } catch (error) { try { store.db.exec('ROLLBACK'); } catch {} throw error; }
  });
}
module.exports = { passwordRecord, verifyPassword, changeWorkspacePassword, validPassword };
