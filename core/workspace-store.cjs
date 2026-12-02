'use strict';
const { DatabaseSync } = require('node:sqlite');
const { createHash } = require('node:crypto');
const { normalizeWorkspace } = require('./workspace.cjs');
const { materialize, backupPath } = require('./workspace-files.cjs');
// SQLite aborts the transaction itself on errors such as a full disk, and a ROLLBACK
// after that throws over the real cause. Roll back only when one is still open.
function rollback(db) { try { db.exec('ROLLBACK'); } catch { /* already rolled back */ } }

const APPLICATION_ID = 0x43545753; // CTWS, a teacher's local database, never a student package.
const hash = text => createHash('sha256').update(text).digest('hex');
// Drop JAR payloads before parsing so a history view does not materialize multi-megabyte libraries.
function outlineFromDocument(document) {
  try {
    const workspace = JSON.parse(String(document).replace(/"data"\s*:\s*"[A-Za-z0-9+/=]*"/g, '"data":""'));
    const lessons = Array.isArray(workspace?.lessons) ? workspace.lessons : [];
    return {
      title: typeof workspace?.title === 'string' ? workspace.title : '',
      lessons: lessons.map(lesson => ({
        title: typeof lesson?.title === 'string' ? lesson.title : '',
        problems: (Array.isArray(lesson?.problems) ? lesson.problems : []).map(problem => typeof problem?.title === 'string' ? problem.title : '')
      }))
    };
  } catch { return null; }
}

class WorkspaceStore {
  constructor(filename, { create = false, readOnly = !create } = {}) {
    this.filename = filename;
    this.db = new DatabaseSync(filename, { readOnly, enableForeignKeyConstraints: true });
    try {
      this.db.exec('PRAGMA busy_timeout = 3000; PRAGMA trusted_schema = OFF; PRAGMA synchronous = FULL;');
      if (create) {
        // create must target a fresh file; never initialize an unrelated or older database.
        const objects = this.db.prepare("SELECT name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'").all();
        if (objects.length || this.db.prepare('PRAGMA user_version').get().user_version !== 0) throw new Error('이미 존재하는 데이터베이스입니다.');
        this.db.exec(`BEGIN IMMEDIATE;
          PRAGMA application_id = ${APPLICATION_ID};
          CREATE TABLE revisions (
            revision INTEGER PRIMARY KEY, workspace_id TEXT NOT NULL, document TEXT NOT NULL,
            digest TEXT NOT NULL, created_at TEXT NOT NULL, reason TEXT NOT NULL
          ) STRICT;
          CREATE TABLE current (singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
            revision INTEGER NOT NULL REFERENCES revisions(revision)) STRICT;
          PRAGMA user_version = 1;
          COMMIT;`);
      }
      const version = this.db.prepare('PRAGMA user_version').get().user_version;
      if (this.db.prepare('PRAGMA application_id').get().application_id !== APPLICATION_ID ||
          ![1, 2, 3, 4].includes(version)) throw new Error('지원하지 않는 워크스페이스 DB 버전');
      if (!readOnly && version === 1) {
        this.db.exec(`BEGIN IMMEDIATE; CREATE TABLE deployments (
          id TEXT PRIMARY KEY, content_hash TEXT NOT NULL, document TEXT NOT NULL, digest TEXT NOT NULL,
          manifest TEXT NOT NULL, created_at TEXT NOT NULL
        ) STRICT; PRAGMA user_version = 2; COMMIT;`);
      }
      if (!readOnly && version < 3) {
        this.db.exec(`BEGIN IMMEDIATE;
          CREATE TABLE students(id TEXT PRIMARY KEY, document TEXT NOT NULL, status TEXT NOT NULL) STRICT;
          CREATE TABLE submissions(id TEXT PRIMARY KEY, profile_id TEXT NOT NULL, student_id TEXT, workspace_id TEXT NOT NULL, document TEXT NOT NULL, manifest TEXT NOT NULL, received_at TEXT NOT NULL, score REAL, status TEXT NOT NULL) STRICT;
          CREATE TABLE verifications(id TEXT PRIMARY KEY, submission_id TEXT NOT NULL, document TEXT NOT NULL, created_at TEXT NOT NULL) STRICT;
          CREATE TABLE approvals(id TEXT PRIMARY KEY, profile_id TEXT NOT NULL, target_id TEXT NOT NULL, action TEXT NOT NULL, created_at TEXT NOT NULL) STRICT;
          CREATE TABLE imports(source TEXT PRIMARY KEY) STRICT;
          PRAGMA user_version = 3; COMMIT;`);
      }
      if (!readOnly && !this.db.prepare("SELECT 1 FROM pragma_table_info('revisions') WHERE name = 'outline'").get()) {
        this.db.exec('BEGIN IMMEDIATE');
        try {
          this.db.exec("ALTER TABLE revisions ADD COLUMN outline TEXT NOT NULL DEFAULT ''");
          const rows = this.db.prepare('SELECT revision, document FROM revisions').all();
          const fill = this.db.prepare('UPDATE revisions SET outline = ? WHERE revision = ?');
          for (const row of rows) fill.run(JSON.stringify(outlineFromDocument(row.document)), row.revision);
          this.db.exec('PRAGMA user_version = 4; COMMIT');
        } catch (error) { rollback(this.db); throw error; }
      }
      if (!readOnly && require('node:fs').existsSync(`${filename}.grades.sqlite`) && !this.db.prepare('SELECT source FROM imports WHERE source = ?').get('legacy-gradebook')) {
        this.db.prepare('ATTACH DATABASE ? AS legacy_grades').run(`${filename}.grades.sqlite`);
        try {
          this.db.exec('BEGIN IMMEDIATE');
          if (this.db.prepare('SELECT count(*) AS n FROM submissions').get().n !== 0) throw new Error('기존 성적 DB의 수동 병합이 필요합니다. 원본은 보존했습니다.');
          for (const table of ['students', 'submissions', 'verifications', 'approvals']) {
            if (table === 'approvals' && !this.db.prepare("SELECT name FROM legacy_grades.sqlite_master WHERE name = 'approvals'").get()) continue;
            this.db.exec(`INSERT INTO ${table} SELECT * FROM legacy_grades.${table}`);
          }
          this.db.prepare('INSERT INTO imports VALUES(?)').run('legacy-gradebook'); this.db.exec('COMMIT');
        } catch (error) { rollback(this.db); throw error; }
        finally { this.db.exec('DETACH DATABASE legacy_grades'); }
      }
    } catch (error) { this.db.close(); throw error; }
  }
  close() { this.db.close(); }
  decode(row) {
    if (!row || hash(row.document) !== row.digest) throw new Error('워크스페이스 저장본이 손상되었습니다.');
    return { workspace: normalizeWorkspace(row.document), revision: row.revision };
  }
  load() {
    return this.decode(this.db.prepare('SELECT r.* FROM revisions r JOIN current c ON c.revision = r.revision WHERE c.singleton = 1').get());
  }
  history() {
    const hasOutline = this.db.prepare("SELECT 1 FROM pragma_table_info('revisions') WHERE name = 'outline'").get();
    if (!hasOutline) {
      return this.db.prepare('SELECT revision, created_at AS createdAt, reason, document FROM revisions ORDER BY revision DESC').all()
        .map(row => ({ revision: row.revision, createdAt: row.createdAt, reason: row.reason, outline: outlineFromDocument(row.document) }));
    }
    return this.db.prepare('SELECT revision, created_at AS createdAt, reason, outline FROM revisions ORDER BY revision DESC').all()
      .map(row => {
        let outline = null;
        if (row.outline) { try { outline = JSON.parse(row.outline); } catch { outline = null; } }
        else {
          const document = this.db.prepare('SELECT document FROM revisions WHERE revision = ?').get(row.revision)?.document;
          outline = outlineFromDocument(document);
        }
        return { revision: row.revision, createdAt: row.createdAt, reason: row.reason, outline };
      });
  }
  save(workspace, expectedRevision, reason = 'save') {
    // Validate and serialize everything before beginning a write transaction.
    const document = JSON.stringify(normalizeWorkspace(workspace));
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) throw new Error('저장 버전 오류');
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const current = this.db.prepare('SELECT r.* FROM revisions r JOIN current c ON c.revision = r.revision WHERE c.singleton = 1').get();
      if ((current?.revision || 0) !== expectedRevision) throw new Error('다른 창에서 변경되었습니다. 다시 열어 주세요.');
      if (current) {
        this.decode(current);
        if (current.workspace_id !== workspace.id) throw new Error('워크스페이스 ID는 변경할 수 없습니다.');
      }
      if (current?.document === document) {
        materialize(this.filename, workspace, current.revision, current.digest);
        this.db.exec('COMMIT'); return this.decode(current);
      }
      const inserted = this.db.prepare('INSERT INTO revisions(workspace_id, document, digest, created_at, reason, outline) VALUES (?, ?, ?, ?, ?, ?)')
        .run(workspace.id, document, hash(document), new Date().toISOString(), reason, JSON.stringify(outlineFromDocument(document)));
      const revision = Number(inserted.lastInsertRowid);
      // Publish source files before committing the pointer. An interrupted save can only
      // leave an unreferenced directory, never a committed document with missing sources.
      materialize(this.filename, workspace, revision, hash(document));
      this.db.prepare('INSERT INTO current VALUES(1, ?) ON CONFLICT(singleton) DO UPDATE SET revision = excluded.revision').run(revision);
      this.db.exec('COMMIT');
      return { workspace: JSON.parse(document), revision };
    } catch (error) { rollback(this.db); throw error; }
  }
  restore(revision, expectedRevision) {
    if (!Number.isSafeInteger(revision) || revision < 1) throw new Error('복원 버전 오류');
    const previous = this.decode(this.db.prepare('SELECT * FROM revisions WHERE revision = ?').get(revision));
    return this.save(previous.workspace, expectedRevision, `restore:${revision}`);
  }
  backup(directory) {
    this.load();
    const destination = backupPath(this.filename, directory);
    this.db.prepare('VACUUM INTO ?').run(destination);
    return destination;
  }
  recordDeployment(manifest) {
    const current = this.load(), document = JSON.stringify(current.workspace);
    if (manifest.kind !== 'classtime.distribution' || manifest.metadata.workspaceId !== current.workspace.id) throw new Error('배포 식별 정보 오류');
    this.db.prepare('INSERT INTO deployments VALUES (?, ?, ?, ?, ?, ?)').run(manifest.id, manifest.contentHash, document, hash(document), JSON.stringify(manifest), manifest.createdAt);
  }
  /**
   * The workspace's recovery key pair (docs/FILE_FORMAT.md): its public key goes into every distributed .classtime,
   * so the teacher can reset a student's forgotten password. Made on first use; the private key never leaves this file.
   */
  recoveryKey() {
    this.db.exec('CREATE TABLE IF NOT EXISTS secrets(name TEXT PRIMARY KEY, document TEXT NOT NULL) STRICT');
    const row = this.db.prepare("SELECT document FROM secrets WHERE name = 'recovery'").get();
    if (row) return JSON.parse(row.document);
    const pair = { ...require('./classtime-file.cjs').createRecoveryKeyPair(), createdAt: new Date().toISOString() };
    this.db.prepare("INSERT INTO secrets VALUES('recovery', ?)").run(JSON.stringify(pair));
    return pair;
  }
  /** The recovery key if one was made (read-only stores do not create one). */
  existingRecoveryKey() {
    if (!this.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'secrets'").get()) return null;
    const row = this.db.prepare("SELECT document FROM secrets WHERE name = 'recovery'").get();
    return row ? JSON.parse(row.document) : null;
  }
  deployment(id, contentHash) {
    if (this.db.prepare('PRAGMA user_version').get().user_version === 1) return null;
    const row = this.db.prepare('SELECT * FROM deployments WHERE id = ? AND content_hash = ?').get(id, contentHash);
    if (!row) return null;
    return { ...this.decode({ ...row, revision: 0 }), manifest: JSON.parse(row.manifest) };
  }
}

// Read-only validation comes before reopening for writes, so a failed open changes nothing.
function openWorkspace(filename) {
  const store = new WorkspaceStore(filename);
  try { return store.load(); } finally { store.close(); }
}
function updateWorkspace(filename, operation) {
  openWorkspace(filename);
  const store = new WorkspaceStore(filename, { readOnly: false });
  try { return operation(store); } finally { store.close(); }
}
module.exports = { WorkspaceStore, openWorkspace, updateWorkspace };
