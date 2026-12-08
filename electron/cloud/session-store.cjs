'use strict';
// Remembered online-account session (docs/backend/adr/0004-desktop-auth.md 3, AUTH_ARCHITECTURE.md 4).
// Only the refresh token (and the account e-mail for display) is kept, encrypted with Electron safeStorage
// (Windows DPAPI) in <userData>/cloud-session.json, written atomically. The access token is never written.
// When the OS protected store is unavailable nothing is written and any old file is removed: no plain text.
const fs = require('node:fs/promises');
const path = require('node:path');
const { writeAtomic } = require('../../core/atomic-file.cjs');

const FILE_NAME = 'cloud-session.json';
const FORMAT = 'classtime-cloud-session';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function createSessionStore({ userData, safeStorage, write = writeAtomic, log = () => {} } = {}) {
  const file = path.join(userData, FILE_NAME);
  const canPersist = () => { try { return safeStorage?.isEncryptionAvailable?.() === true; } catch { return false; } };
  async function clear() {
    try { await fs.rm(file, { force: true }); } catch (error) { log(`저장된 계정 세션을 지우지 못했습니다: ${error.code || error.name}`); }
  }
  async function load() {
    let text;
    try { text = await fs.readFile(file, 'utf8'); } catch (error) { if (error.code !== 'ENOENT') log(`저장된 계정 세션을 읽지 못했습니다: ${error.code || error.name}`); return null; }
    if (!canPersist()) return null;
    try {
      const record = JSON.parse(text);
      if (record?.format !== FORMAT || record.version !== 1 || typeof record.secret !== 'string' || !UUID.test(record.userId || '')) throw new Error('format');
      const secret = JSON.parse(safeStorage.decryptString(Buffer.from(record.secret, 'base64')));
      if (typeof secret?.refreshToken !== 'string' || !secret.refreshToken || secret.refreshToken.length > 4096) throw new Error('secret');
      return { userId: record.userId, refreshToken: secret.refreshToken, email: typeof secret.email === 'string' ? secret.email : '' };
    } catch {
      // Damaged, copied from another PC/Windows account, or written by a newer format: sign in again.
      log('저장된 계정 세션을 사용할 수 없어 지웠습니다.');
      await clear();
      return null;
    }
  }
  // Returns whether the session will survive an app restart.
  async function save({ userId, refreshToken, email = '' }) {
    if (!canPersist()) { await clear(); return false; }
    if (!UUID.test(userId || '') || typeof refreshToken !== 'string' || !refreshToken) throw new TypeError('세션 정보가 올바르지 않습니다.');
    const secret = safeStorage.encryptString(JSON.stringify({ refreshToken, email: String(email || '').slice(0, 254) })).toString('base64');
    await write(file, JSON.stringify({ format: FORMAT, version: 1, userId, savedAt: new Date().toISOString(), secret }));
    return true;
  }
  return { file, canPersist, load, save, clear };
}

module.exports = { createSessionStore, FILE_NAME };
