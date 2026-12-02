'use strict';
const { DatabaseSync } = require('node:sqlite');
const { randomUUID } = require('node:crypto');
const { profile, recoverPending } = require('./learning.cjs');
const { backupPath } = require('./workspace-files.cjs');
// SQLite aborts the transaction itself on errors such as a full disk, and a ROLLBACK
// after that throws over the real cause. Roll back only when one is still open.
function rollback(db) { try { db.exec('ROLLBACK'); } catch { /* already rolled back */ } }
function validateLearningDatabase(filename) {
  const db = new DatabaseSync(filename, { readOnly: true });
  try {
    if (db.prepare('PRAGMA user_version').get().user_version !== 1 || db.prepare('PRAGMA quick_check').get().quick_check !== 'ok') throw new Error('학생 저장소가 손상되었거나 지원하지 않는 버전입니다.');
    db.prepare('SELECT profile_id, workspace_id, document FROM sessions LIMIT 1').all();
    for (const row of db.prepare('SELECT document FROM profiles').all()) profile(JSON.parse(row.document));
    for (const row of db.prepare('SELECT document FROM sessions').all()) {
      const session = JSON.parse(row.document); profile(session.profile); require('./workspace.cjs').normalizeWorkspace(session.workspace); recoverPending(session);
    }
  } finally { db.close(); }
}
class LearningStore {
  constructor(filename) {
    this.filename = filename;
    this.db = new DatabaseSync(filename);
    this.db.exec('PRAGMA synchronous = FULL; PRAGMA busy_timeout = 3000; PRAGMA trusted_schema = OFF;');
    const version = this.db.prepare('PRAGMA user_version').get().user_version;
    if (version === 0) this.db.exec(`BEGIN IMMEDIATE;
      CREATE TABLE profiles(id TEXT PRIMARY KEY, document TEXT NOT NULL) STRICT;
      CREATE TABLE sessions(profile_id TEXT NOT NULL, workspace_id TEXT NOT NULL, document TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY(profile_id, workspace_id)) STRICT;
      CREATE TABLE snapshots(id TEXT PRIMARY KEY, profile_id TEXT NOT NULL, workspace_id TEXT NOT NULL, document TEXT NOT NULL, reason TEXT NOT NULL, created_at TEXT NOT NULL) STRICT;
      PRAGMA user_version = 1; COMMIT;`);
    else if (version !== 1) { this.db.close(); throw new Error('지원하지 않는 학생 저장소 버전'); }
  }
  close() { this.db.close(); }
  profiles() { return this.db.prepare('SELECT document FROM profiles ORDER BY rowid').all().map(r => profile(JSON.parse(r.document))); }
  addProfile(raw) {
    const student = profile({ ...raw, id: randomUUID() });
    this.db.prepare('INSERT INTO profiles VALUES(?, ?)').run(student.id, JSON.stringify(student)); return student;
  }
  deleteProfile(profileId) {
    if (!this.profiles().some(p => p.id === profileId)) throw new Error('학생 프로필이 없습니다.');
    this.db.exec('PRAGMA secure_delete = ON; BEGIN IMMEDIATE');
    try {
      this.db.prepare('DELETE FROM sessions WHERE profile_id = ?').run(profileId);
      this.db.prepare('DELETE FROM snapshots WHERE profile_id = ?').run(profileId);
      this.db.prepare('DELETE FROM profiles WHERE id = ?').run(profileId);
      this.db.exec('COMMIT');
    } catch (error) { rollback(this.db); throw error; }
  }
  list(profileId) { return this.db.prepare('SELECT workspace_id AS id, document, updated_at AS updatedAt FROM sessions WHERE profile_id = ? ORDER BY updated_at DESC').all(profileId).map(r => ({ id: r.id, title: JSON.parse(r.document).workspace.title, updatedAt: r.updatedAt })); }
  localWorkspaces(workspaceId = null) {
    return this.db.prepare(`SELECT profile_id AS ownerId, workspace_id AS id, document, updated_at AS updatedAt
      FROM sessions WHERE (? IS NULL OR workspace_id = ?) ORDER BY updated_at DESC, rowid DESC`).all(workspaceId, workspaceId).map(({ document, ...row }) => {
      const { profile: student, workspace } = JSON.parse(document);
      return { ...row, title: workspace.title, name: student.name };
    });
  }
  get(profileId, workspaceId) {
    const row = this.db.prepare('SELECT document FROM sessions WHERE profile_id = ? AND workspace_id = ?').get(profileId, workspaceId);
    return row ? JSON.parse(row.document) : null;
  }
  put(session) {
    const document = JSON.stringify(session);
    this.db.prepare('INSERT INTO sessions VALUES(?, ?, ?, ?) ON CONFLICT(profile_id, workspace_id) DO UPDATE SET document = excluded.document, updated_at = excluded.updated_at')
      .run(session.profile.id, session.workspace.id, document, new Date().toISOString());
  }
  snapshot(session, reason) {
    this.db.prepare('INSERT INTO snapshots VALUES(?, ?, ?, ?, ?, ?)').run(randomUUID(), session.profile.id, session.workspace.id, JSON.stringify(session), reason, new Date().toISOString());
  }
  replace(session, reason) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const previous = this.get(session.profile.id, session.workspace.id);
      if (previous) this.snapshot(previous, reason);
      this.put(session); this.db.exec('COMMIT'); return session;
    } catch (error) { rollback(this.db); throw error; }
  }
  history(profileId, workspaceId) { return this.db.prepare('SELECT id, reason, created_at AS createdAt FROM snapshots WHERE profile_id = ? AND workspace_id = ? ORDER BY rowid DESC').all(profileId, workspaceId); }
  snapshotSession(id, profileId, workspaceId) {
    const row = this.db.prepare('SELECT document FROM snapshots WHERE id = ? AND profile_id = ? AND workspace_id = ?').get(id, profileId, workspaceId);
    if (!row) throw new Error('복원 지점이 없습니다.'); return JSON.parse(row.document);
  }
  mutate(profileId, workspaceId, callback) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const session = this.get(profileId, workspaceId); if (!session) throw new Error('저장된 학습 공간이 없습니다.');
      const result = callback(session); this.put(session); this.db.exec('COMMIT'); return result ?? session;
    } catch (error) { rollback(this.db); throw error; }
  }
  recover() {
    for (const row of this.db.prepare('SELECT profile_id, workspace_id, document FROM sessions').all()) {
      const session = JSON.parse(row.document);
      if (Object.values(session.progress).some(p => p.attempts.some(a => a.status === 'pending'))) this.mutate(row.profile_id, row.workspace_id, recoverPending);
    }
  }
  backup(directory) { const destination = backupPath(this.filename, directory); this.db.prepare('VACUUM INTO ?').run(destination); return destination; }
}
module.exports = { LearningStore, validateLearningDatabase };
