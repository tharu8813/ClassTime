'use strict';
// Logical checks complement SQLite quick_check. This is not a signature or a proof of authenticity.
const crypto = require('node:crypto');
function object(text, label) {
  let value;
  try { value = JSON.parse(text); } catch { throw new Error(label + ' JSON이 손상되었습니다.'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(label + ' 데이터 형식이 손상되었습니다.');
  return value;
}
function matches(value, expected, label) {
  // Older records may omit fields; don't invent values or rewrite history during backup validation.
  if (value !== undefined && value !== expected) throw new Error(label + ' 식별 정보가 일치하지 않습니다.');
}
function recoveryRecord(document) {
  const pair = object(document, '복구 키');
  try {
    if (typeof pair.publicKey !== 'string' || pair.publicKey.length > 512 ||
        typeof pair.privateKey !== 'string' || !pair.privateKey || pair.privateKey.length > 16384 ||
        (pair.protected !== undefined && typeof pair.protected !== 'boolean') ||
        !/^[A-Za-z0-9+/]+={0,2}$/.test(pair.privateKey)) throw new Error();
    const publicKey = crypto.createPublicKey({ key: Buffer.from(pair.publicKey, 'base64'), format: 'der', type: 'spki' });
    if (publicKey.asymmetricKeyType !== 'x25519') throw new Error();
    // DPAPI-wrapped private keys need the original account to authenticate. Normal backups
    // must remain readable without that account; portable backup verifies the decrypted pair.
    if (!pair.protected) {
      const privateKey = crypto.createPrivateKey({ key: Buffer.from(pair.privateKey, 'base64'), format: 'der', type: 'pkcs8' });
      if (privateKey.asymmetricKeyType !== 'x25519' || !crypto.createPublicKey(privateKey).export({ format: 'der', type: 'spki' })
        .equals(publicKey.export({ format: 'der', type: 'spki' }))) throw new Error();
    }
  } catch { throw new Error('복구 키 형식 또는 키 쌍이 손상되었습니다.'); }
}
function validateStoredRecords(db, workspaceId) {
  const has = name => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
  for (const row of db.prepare('SELECT workspace_id, document FROM revisions').iterate()) {
    matches(row.workspace_id, workspaceId, '저장 이력');
    matches(object(row.document, '저장 이력').id, workspaceId, '저장 이력');
  }
  if (has('deployments')) for (const row of db.prepare('SELECT id, content_hash, document, manifest FROM deployments').iterate()) {
    const manifest = object(row.manifest, '배포 기록');
    matches(object(row.document, '배포 원본').id, workspaceId, '배포 원본');
    matches(manifest.id, row.id, '배포 기록');
    matches(manifest.contentHash, row.content_hash, '배포 기록');
    matches(manifest.metadata?.workspaceId, workspaceId, '배포 기록');
  }
  if (has('students')) for (const row of db.prepare('SELECT id, document FROM students').iterate()) {
    matches(object(row.document, '학생 기록').id, row.id, '학생 기록');
  }
  if (has('submissions')) for (const row of db.prepare('SELECT id, profile_id, workspace_id, document, manifest, score FROM submissions').iterate()) {
    const session = object(row.document, '제출 기록'), manifest = object(row.manifest, '제출 목록');
    matches(row.workspace_id, workspaceId, '제출 기록');
    matches(session.profile?.id, row.profile_id, '제출 학생');
    matches(session.workspace?.id, workspaceId, '제출 수업');
    matches(manifest.id, row.id, '제출 목록');
    matches(manifest.metadata?.workspaceId, workspaceId, '제출 목록');
    if (row.score !== null && !Number.isFinite(row.score)) throw new Error('저장된 성적이 손상되었습니다.');
  }
  if (has('verifications')) for (const row of db.prepare('SELECT document FROM verifications').iterate()) {
    const result = object(row.document, '채점 이력');
    if (result.problems !== undefined && !Array.isArray(result.problems)) throw new Error('채점 이력 데이터 형식이 손상되었습니다.');
    if (result.score !== undefined && result.score !== null && !Number.isFinite(result.score)) throw new Error('채점 이력 성적이 손상되었습니다.');
  }
  if (has('secrets')) for (const row of db.prepare('SELECT name, document FROM secrets').iterate()) {
    if (row.name === 'recovery') recoveryRecord(row.document);
    if (row.name === 'editor-password') {
      const record = object(row.document, '교사 비밀번호');
      if (record.version !== 1 || typeof record.salt !== 'string' || !/^[a-f0-9]{32}$/.test(record.salt) ||
          typeof record.digest !== 'string' || !/^[a-f0-9]{64}$/.test(record.digest)) throw new Error('교사 비밀번호 보호 정보가 손상되었습니다.');
    }
  }
  if (has('cloud_link')) for (const row of db.prepare('SELECT singleton, cloud_workspace_id, account_id_hash, last_synced_revision, last_synced_digest, last_synced_at, meta FROM cloud_link').iterate()) {
    if (row.singleton !== 1 || typeof row.cloud_workspace_id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(row.cloud_workspace_id) ||
        typeof row.account_id_hash !== 'string' || !/^[a-f0-9]{64}$/.test(row.account_id_hash) ||
        !Number.isSafeInteger(row.last_synced_revision) || row.last_synced_revision < 0 ||
        typeof row.last_synced_digest !== 'string' || !/^[a-f0-9]{64}$/.test(row.last_synced_digest) ||
        typeof row.last_synced_at !== 'string' || !row.last_synced_at) {
      throw new Error('클라우드 연결 정보가 손상되었습니다.');
    }
    object(row.meta, '클라우드 연결 정보');
  }
  return true;
}
module.exports = { validateStoredRecords };
