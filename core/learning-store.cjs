'use strict';
const { DatabaseSync } = require('node:sqlite');
const { randomUUID } = require('node:crypto');
const { profile, recoverPending } = require('./learning.cjs');
const { backupPath } = require('./workspace-files.cjs');
const TIMELINE_LIMIT = 60, TIMELINE_MERGE_MS = 60_000;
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
    this.db.exec(`CREATE TABLE IF NOT EXISTS timeline(
      id INTEGER PRIMARY KEY, profile_id TEXT NOT NULL, workspace_id TEXT NOT NULL, problem_id TEXT NOT NULL,
      created_at TEXT NOT NULL, document TEXT NOT NULL) STRICT;
      CREATE INDEX IF NOT EXISTS timeline_by_problem ON timeline(profile_id, workspace_id, problem_id, id);`);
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
      this.db.prepare('DELETE FROM timeline WHERE profile_id = ?').run(profileId);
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
  // Timeline (student "학습 기록"): code, run and check entries per problem, at most TIMELINE_LIMIT each.
  // Autosave runs after every typing pause, so a code entry absorbs later saves of the same file for
  // `mergeWithinMs` (counted from the entry's start) unless something else came in between or it was sealed
  // (Ctrl+S). Playback then steps through minutes of work instead of keystrokes.
  lastTimeline(profileId, workspaceId, problemId) {
    const row = this.db.prepare('SELECT id, created_at, document FROM timeline WHERE profile_id = ? AND workspace_id = ? AND problem_id = ? ORDER BY id DESC LIMIT 1')
      .get(profileId, workspaceId, problemId);
    return row ? { id: row.id, createdAt: row.created_at, entry: JSON.parse(row.document) } : null;
  }
  addTimeline(profileId, workspaceId, problemId, entry, { mergeWithinMs = 0 } = {}) {
    const last = mergeWithinMs && entry.kind === 'code' ? this.lastTimeline(profileId, workspaceId, problemId) : null;
    if (last && last.entry.kind === 'code' && last.entry.title === entry.title && !last.entry.sealed && Date.now() - Date.parse(last.createdAt) < mergeWithinMs) {
      this.db.prepare('UPDATE timeline SET document = ? WHERE id = ?').run(JSON.stringify(entry), last.id);
      return;
    }
    this.db.prepare('INSERT INTO timeline(profile_id, workspace_id, problem_id, created_at, document) VALUES(?, ?, ?, ?, ?)')
      .run(profileId, workspaceId, problemId, new Date().toISOString(), JSON.stringify(entry));
    this.db.prepare(`DELETE FROM timeline WHERE id IN (
      SELECT id FROM timeline WHERE profile_id = ? AND workspace_id = ? AND problem_id = ? ORDER BY id DESC LIMIT -1 OFFSET ${TIMELINE_LIMIT})`)
      .run(profileId, workspaceId, problemId);
  }
  /** Ctrl+S: the current code entry stays as it is; the next edit starts a new one. */
  sealTimeline(profileId, workspaceId, problemId) {
    const last = this.lastTimeline(profileId, workspaceId, problemId);
    if (last?.entry.kind === 'code' && !last.entry.sealed)
      this.db.prepare('UPDATE timeline SET document = ? WHERE id = ?').run(JSON.stringify({ ...last.entry, sealed: true }), last.id);
  }
  timeline(profileId, workspaceId, problemId) {
    return this.db.prepare(`SELECT id, created_at AS createdAt, document FROM timeline
      WHERE profile_id = ? AND workspace_id = ? AND problem_id = ? ORDER BY id DESC LIMIT ${TIMELINE_LIMIT}`)
      .all(profileId, workspaceId, problemId).reverse().map(({ document, ...row }) => ({ ...JSON.parse(document), ...row }));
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
module.exports = { TIMELINE_LIMIT, TIMELINE_MERGE_MS, LearningStore, validateLearningDatabase };
