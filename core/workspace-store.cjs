'use strict';
const { APPLICATION_ID, openWorkspaceDatabase, openGradebookDatabase, snapshotWorkspaceDatabase } = require('./workspace-database.cjs');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { normalizeWorkspace } = require('./workspace.cjs');
const { validateStoredRecords } = require('./workspace-integrity.cjs');
const { publishNewFile } = require('./publish-new-file.cjs');
const { backupPath, findIdenticalAutomaticBackup, pruneAutomaticBackups } = require('./workspace-files.cjs');
// SQLite aborts the transaction itself on errors such as a full disk, and a ROLLBACK
// after that throws over the real cause. Roll back only when one is still open.
function rollback(db) { try { db.exec('ROLLBACK'); } catch { /* already rolled back */ } }

const KEEP_REVISIONS = 80;
// Keep recent edits, intentional checkpoints, and spaced historical samples within the old cap.
function retainedRevisions(rows, current) {
  const keep = new Set([current]);
  const select = (candidates, max, key = row => row.revision) => {
    const buckets = new Set(); let added = 0;
    for (const row of candidates) {
      const bucket = key(row);
      if (buckets.has(bucket)) continue;
      buckets.add(bucket);
      if (keep.has(row.revision)) continue;
      if (added >= max || keep.size >= KEEP_REVISIONS) break;
      keep.add(row.revision); added++;
    }
  };
  select(rows, 39);
  select(rows.filter(row => !['autosave', 'save'].includes(row.reason)), 24);
  select(rows, 8, row => row.created_at.slice(0, 13));
  select(rows, 8, row => row.created_at.slice(0, 10));
  select(rows, KEEP_REVISIONS);
  return keep;
}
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
  constructor(filename, { create = false, readOnly = !create, keyring = null } = {}) {
    this.filename = filename;
    this.keyring = keyring;
    this.db = openWorkspaceDatabase(filename, { create, readOnly });
    try {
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
          ![1, 2, 3, 4, 5].includes(version)) throw new Error('지원하지 않는 워크스페이스 DB 버전');
      if (!readOnly && this.needsMigration()) this.migrate(version, create);
    } catch (error) { this.db.close(); throw error; }
  }
  close() { this.db.close(); }
  hasTable(name) {
    return !!this.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
  }
  pendingLegacyGrades() {
    return fs.existsSync(this.filename + '.grades.sqlite') &&
      (!this.hasTable('imports') || !this.db.prepare('SELECT source FROM imports WHERE source = ?').get('legacy-gradebook'));
  }
  needsMigration() {
    return this.db.prepare('PRAGMA user_version').get().user_version < 5 ||
      !this.db.prepare("SELECT 1 FROM pragma_table_info('revisions') WHERE name = 'outline'").get() ||
      !this.hasTable('cloud_link') ||
      this.pendingLegacyGrades();
  }
  migrate(version, creating) {
    // All schema changes and legacy imports commit together. Never write to the legacy DB.
    if (!creating) this.validateIntegrity();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      // Re-read after acquiring the write lock to avoid racing a cooperating older process.
      version = this.db.prepare('PRAGMA user_version').get().user_version;
      if (version === 1) this.db.exec(`CREATE TABLE deployments (
        id TEXT PRIMARY KEY, content_hash TEXT NOT NULL, document TEXT NOT NULL, digest TEXT NOT NULL,
        manifest TEXT NOT NULL, created_at TEXT NOT NULL
      ) STRICT;`);
      if (version < 3) this.db.exec(`
        CREATE TABLE students(id TEXT PRIMARY KEY, document TEXT NOT NULL, status TEXT NOT NULL) STRICT;
        CREATE TABLE submissions(id TEXT PRIMARY KEY, profile_id TEXT NOT NULL, student_id TEXT, workspace_id TEXT NOT NULL, document TEXT NOT NULL, manifest TEXT NOT NULL, received_at TEXT NOT NULL, score REAL, status TEXT NOT NULL) STRICT;
        CREATE TABLE verifications(id TEXT PRIMARY KEY, submission_id TEXT NOT NULL, document TEXT NOT NULL, created_at TEXT NOT NULL) STRICT;
        CREATE TABLE approvals(id TEXT PRIMARY KEY, profile_id TEXT NOT NULL, target_id TEXT NOT NULL, action TEXT NOT NULL, created_at TEXT NOT NULL) STRICT;
        CREATE TABLE imports(source TEXT PRIMARY KEY) STRICT;`);
      if (!this.db.prepare("SELECT 1 FROM pragma_table_info('revisions') WHERE name = 'outline'").get()) {
        this.db.exec("ALTER TABLE revisions ADD COLUMN outline TEXT NOT NULL DEFAULT ''");
        const rows = this.db.prepare('SELECT revision, document FROM revisions').all();
        const fill = this.db.prepare('UPDATE revisions SET outline = ? WHERE revision = ?');
        for (const row of rows) fill.run(JSON.stringify(outlineFromDocument(row.document)), row.revision);
      }
      if (this.pendingLegacyGrades()) {
        if (creating) throw new Error('새 파일 옆에 이전 성적 DB가 있습니다. 다른 저장 위치를 선택하세요.');
        this.importLegacyGrades();
      }
      if (version < 5 || !this.hasTable('cloud_link')) {
        this.db.exec(`CREATE TABLE IF NOT EXISTS cloud_link (
          singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
          cloud_workspace_id TEXT NOT NULL,
          account_id_hash TEXT NOT NULL,
          last_synced_revision INTEGER NOT NULL,
          last_synced_digest TEXT NOT NULL,
          last_synced_at TEXT NOT NULL,
          remote_etag TEXT,
          meta TEXT NOT NULL DEFAULT '{}'
        ) STRICT;`);
      }
      this.db.exec('PRAGMA user_version = 5');
      if (!creating) this.validateIntegrity();
      this.db.exec('COMMIT');
    } catch (error) { rollback(this.db); throw error; }
  }
  importLegacyGrades() {
    const filename = this.filename + '.grades.sqlite';
    const stat = fs.lstatSync(filename);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('이전 성적 DB가 일반 파일이 아닙니다.');
    const legacy = openGradebookDatabase(filename, { readOnly: true });
    try {
      legacy.exec('BEGIN');
      const version = legacy.prepare('PRAGMA user_version').get().user_version;
      const check = legacy.prepare('PRAGMA quick_check').all();
      if (![1, 2].includes(version) || check.length !== 1 || check[0].quick_check !== 'ok') throw new Error('이전 성적 DB 형식 또는 무결성 오류');
      const workspaceId = this.load().workspace.id;
      if (legacy.prepare('SELECT 1 FROM submissions WHERE workspace_id <> ? LIMIT 1').get(workspaceId)) throw new Error('다른 워크스페이스의 이전 성적 DB입니다. 원본을 보존했습니다.');
      const columns = {
        students: ['id', 'document', 'status'],
        submissions: ['id', 'profile_id', 'student_id', 'workspace_id', 'document', 'manifest', 'received_at', 'score', 'status'],
        verifications: ['id', 'submission_id', 'document', 'created_at'],
        approvals: ['id', 'profile_id', 'target_id', 'action', 'created_at']
      };
      for (const [table, fields] of Object.entries(columns)) {
        if (table === 'approvals' && version === 1 && !legacy.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table)) continue;
        if (this.db.prepare(`SELECT 1 FROM ${table} LIMIT 1`).get()) throw new Error('기존 성적 DB의 수동 병합이 필요합니다. 원본은 보존했습니다.');
        const allFields = ['rowid', ...fields];
        const insert = this.db.prepare(`INSERT INTO ${table}(${allFields.join(',')}) VALUES (${allFields.map(() => '?').join(',')})`);
        for (const row of legacy.prepare(`SELECT ${allFields.join(',')} FROM ${table} ORDER BY rowid`).iterate()) {
          // Parse stored JSON without altering historical scores, statuses or signature policy.
          if (fields.includes('document')) JSON.parse(row.document);
          if (fields.includes('manifest')) JSON.parse(row.manifest);
          insert.run(...allFields.map(field => row[field]));
        }
        const count = legacy.prepare(`SELECT count(*) AS n FROM ${table}`).get().n;
        if (this.db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n !== count) throw new Error('이전 성적 DB 이관 검증 실패');
      }
      this.db.prepare('INSERT INTO imports VALUES(?)').run('legacy-gradebook');
      legacy.exec('COMMIT');
    } finally { legacy.close(); }
  }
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
        // Freeze the current autosave before exposing its revision as an AI rollback point.
        if (['manual', 'ai-checkpoint'].includes(reason) && ['autosave', 'save'].includes(current.reason)) this.db.prepare('UPDATE revisions SET reason = ? WHERE revision = ?').run(reason, current.revision);
        this.db.exec('COMMIT'); return this.decode(current);
      }
      const digest = hash(document);
      const outline = JSON.stringify(outlineFromDocument(document));
      // Revision doubles as the optimistic concurrency token: never reuse it for changed bytes.
      const inserted = this.db.prepare('INSERT INTO revisions(workspace_id, document, digest, created_at, reason, outline) VALUES (?, ?, ?, ?, ?, ?)')
        .run(workspace.id, document, digest, new Date().toISOString(), reason, outline);
      const revision = Number(inserted.lastInsertRowid);
      this.db.prepare('INSERT INTO current VALUES(1, ?) ON CONFLICT(singleton) DO UPDATE SET revision = excluded.revision').run(revision);
      this.db.exec('COMMIT');
      try {
        this.pruneRevisions();
      } catch { /* a committed save stays committed if old revisions cannot be pruned */ }
      return { workspace: JSON.parse(document), revision };
    } catch (error) { rollback(this.db); throw error; }
  }
  pruneRevisions() {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const current = this.db.prepare('SELECT revision FROM current WHERE singleton = 1').get()?.revision;
      const rows = this.db.prepare('SELECT revision, reason, created_at FROM revisions ORDER BY revision DESC').all();
      if (rows.length > KEEP_REVISIONS) {
        const keep = retainedRevisions(rows, current);
        const remove = this.db.prepare('DELETE FROM revisions WHERE revision = ? AND revision <> ?');
        for (const row of rows) if (!keep.has(row.revision)) remove.run(row.revision, current);
      }
      this.db.exec('COMMIT');
    } catch (error) { rollback(this.db); throw error; }
  }
  restore(revision, expectedRevision) {
    if (!Number.isSafeInteger(revision) || revision < 1) throw new Error('복원 버전 오류');
    const previous = this.decode(this.db.prepare('SELECT * FROM revisions WHERE revision = ?').get(revision));
    return this.save(previous.workspace, expectedRevision, `restore:${revision}`);
  }
  validateIntegrity() {
    const problems = this.db.prepare('PRAGMA quick_check').all();
    if (problems.length !== 1 || problems[0].quick_check !== 'ok' || this.db.prepare('PRAGMA foreign_key_check').all().length) {
      throw new Error('워크스페이스 DB 무결성 검사 실패');
    }
    const { workspace } = this.load();
    for (const row of this.db.prepare('SELECT revision, document, digest FROM revisions').iterate()) {
      if (hash(row.document) !== row.digest) throw new Error('워크스페이스 이력이 손상되었습니다.');
    }
    if (this.db.prepare("SELECT name FROM sqlite_master WHERE name = 'deployments' AND type = 'table'").get()) {
      for (const row of this.db.prepare('SELECT document, digest FROM deployments').iterate()) {
        if (hash(row.document) !== row.digest) throw new Error('워크스페이스 배포 이력이 손상되었습니다.');
      }
    }
    validateStoredRecords(this.db, workspace.id);
    return true;
  }
  backup(directory, { automatic = false } = {}) {
    if (this.pendingLegacyGrades()) throw new Error('아직 이관되지 않은 이전 성적 DB가 있습니다. 교사 프로그램에서 워크스페이스를 열어 이관한 뒤 백업하세요.');
    const { workspace } = this.load();
    const destination = backupPath(this.filename, directory, { automatic, workspaceId: workspace.id });
    const staging = fs.mkdtempSync(path.join(path.dirname(destination), '.ct-backup-'));
    const temporary = path.join(staging, 'snapshot.partial');
    try {
      snapshotWorkspaceDatabase(this.db, temporary);
      const copy = new WorkspaceStore(temporary);
      try { copy.validateIntegrity(); } finally { copy.close(); }
      const fd = fs.openSync(temporary, 'r+');
      try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      if (automatic) {
        const identical = findIdenticalAutomaticBackup(temporary, workspace.id, path.dirname(destination));
        if (identical) return identical;
      }
      publishNewFile(temporary, destination);
      if (automatic) {
        // Cleanup is best-effort and must never turn a successful backup into a reported failure.
        try { pruneAutomaticBackups(destination, workspace.id); } catch {}
      }
      return destination;
    } finally { fs.rmSync(staging, { recursive: true, force: true }); }
  }
  recordDeployment(manifest) {
    const current = this.load(), document = JSON.stringify(current.workspace);
    if (manifest.kind !== 'classtime.distribution' || manifest.metadata.workspaceId !== current.workspace.id) throw new Error('배포 식별 정보 오류');
    this.db.prepare('INSERT INTO deployments VALUES (?, ?, ?, ?, ?, ?)').run(manifest.id, manifest.contentHash, document, hash(document), JSON.stringify(manifest), manifest.createdAt);
  }
  removeDeployment(manifest) {
    this.db.prepare('DELETE FROM deployments WHERE id = ? AND content_hash = ?').run(manifest.id, manifest.contentHash);
  }
  /**
   * The recovery key pair (docs/FILE_FORMAT.md): its public key goes into every distributed .classtime, so the
   * teacher can reset a student's forgotten password. The private key is the one secret that opens every student
   * file, so it is encrypted with the OS protected store (DPAPI on Windows) when one is available. The public key
   * stays readable: publishing, and moving the database to another PC, still work; only password reset needs the
   * original PC and Windows account.
   */
  encodeRecoveryKey(pair) {
    if (!this.keyring?.available?.()) return JSON.stringify({ ...pair, protected: false });
    const cipher = this.keyring.encrypt(Buffer.from(pair.privateKey, 'utf8'));
    return JSON.stringify({ ...pair, privateKey: Buffer.from(cipher).toString('base64'), protected: true });
  }
  decodeRecoveryKey(document) {
    const pair = JSON.parse(document);
    if (!pair?.protected) return pair;
    if (!this.keyring?.available?.()) {
      throw new Error('복구 키가 이 PC의 보호 저장소에 묶여 있어 지금 열 수 없습니다. 복구 키를 만든 Windows 계정으로 로그인했는지 확인하세요.');
    }
    try { return { ...pair, privateKey: this.keyring.decrypt(Buffer.from(pair.privateKey, 'base64')).toString('utf8') }; }
    catch { throw new Error('복구 키를 이 PC의 보호 저장소로 풀 수 없습니다. 복구 키를 만든 Windows 계정으로 로그인했는지 확인하세요.'); }
  }
  /** The stored record, creating the pair on first use. Never decrypts the private key. */
  readRecoveryRecord() {
    if (!this.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'secrets'").get()) {
      this.db.exec('CREATE TABLE IF NOT EXISTS secrets(name TEXT PRIMARY KEY, document TEXT NOT NULL) STRICT');
    }
    const row = this.db.prepare("SELECT document FROM secrets WHERE name = 'recovery'").get();
    if (row) {
      let stored = JSON.parse(row.document);
      // Upgrade a plaintext key made by an older build the first time this PC can protect it.
      if (!stored.protected && this.keyring?.available?.()) {
        const document = this.encodeRecoveryKey(stored);
        this.db.prepare("UPDATE secrets SET document = ? WHERE name = 'recovery'").run(document);
        stored = JSON.parse(document);
      }
      return stored;
    }
    const pair = { ...require('./classtime-file.cjs').createRecoveryKeyPair(), createdAt: new Date().toISOString() };
    const stored = JSON.parse(this.encodeRecoveryKey(pair));
    this.db.prepare("INSERT INTO secrets VALUES('recovery', ?)").run(JSON.stringify(stored));
    return stored;
  }
  /** Publishing needs only the public key, so a database moved to another PC can still be published from. */
  recoveryPublicKey() {
    const stored = this.readRecoveryRecord();
    return { publicKey: stored.publicKey, createdAt: stored.createdAt, protected: !!stored.protected };
  }
  /** The full pair, decrypting the private key. Password reset uses this. */
  recoveryKey() {
    return this.decodeRecoveryKey(JSON.stringify(this.readRecoveryRecord()));
  }
  /** The recovery key if one was made (read-only stores do not create one). */
  existingRecoveryKey() {
    if (!this.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'secrets'").get()) return null;
    const row = this.db.prepare("SELECT document FROM secrets WHERE name = 'recovery'").get();
    return row ? this.decodeRecoveryKey(row.document) : null;
  }
  /** Encrypt a plaintext recovery key made by an older build, when this PC has a protected store. */
  protectRecoveryKey() {
    if (!this.keyring?.available?.()) return false;
    if (!this.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'secrets'").get()) return false;
    const row = this.db.prepare("SELECT document FROM secrets WHERE name = 'recovery'").get();
    if (!row) return false;
    const stored = JSON.parse(row.document);
    if (stored?.protected) return false;
    this.db.prepare("UPDATE secrets SET document = ? WHERE name = 'recovery'").run(this.encodeRecoveryKey(stored));
    return true;
  }
  deployment(id, contentHash) {
    if (this.db.prepare('PRAGMA user_version').get().user_version === 1) return null;
    const row = this.db.prepare('SELECT * FROM deployments WHERE id = ? AND content_hash = ?').get(id, contentHash);
    if (!row) return null;
    return { ...this.decode({ ...row, revision: 0 }), manifest: JSON.parse(row.manifest) };
  }
  getCloudLink() {
    if (!this.hasTable('cloud_link')) return null;
    const row = this.db.prepare('SELECT cloud_workspace_id, account_id_hash, last_synced_revision, last_synced_digest, last_synced_at, remote_etag, meta FROM cloud_link WHERE singleton = 1').get();
    if (!row) return null;
    let meta = {};
    try { meta = JSON.parse(row.meta || '{}'); } catch { meta = {}; }
    return {
      cloudWorkspaceId: row.cloud_workspace_id,
      accountIdHash: row.account_id_hash,
      lastSyncedRevision: row.last_synced_revision,
      lastSyncedDigest: row.last_synced_digest,
      lastSyncedAt: row.last_synced_at,
      remoteEtag: row.remote_etag ?? null,
      meta: meta && typeof meta === 'object' && !Array.isArray(meta) ? meta : {}
    };
  }
  setCloudLink(link) {
    if (!link || typeof link !== 'object' || Array.isArray(link)) throw new Error('클라우드 연결 정보 형식이 올바르지 않습니다.');
    const cloudWorkspaceId = String(link.cloudWorkspaceId || '');
    const accountIdHash = String(link.accountIdHash || '');
    const lastSyncedRevision = link.lastSyncedRevision;
    const lastSyncedDigest = String(link.lastSyncedDigest || '');
    const lastSyncedAt = String(link.lastSyncedAt || '');
    const remoteEtag = link.remoteEtag === undefined || link.remoteEtag === null ? null : String(link.remoteEtag).slice(0, 200);
    const metaObj = link.meta === undefined ? {} : link.meta;
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(cloudWorkspaceId)) throw new Error('클라우드 워크스페이스 ID 형식이 올바르지 않습니다.');
    if (!/^[a-f0-9]{64}$/.test(accountIdHash)) throw new Error('계정 식별 해시 형식이 올바르지 않습니다.');
    if (!Number.isSafeInteger(lastSyncedRevision) || lastSyncedRevision < 0) throw new Error('동기화 리비전 값이 올바르지 않습니다.');
    if (!/^[a-f0-9]{64}$/.test(lastSyncedDigest)) throw new Error('동기화 다이제스트 형식이 올바르지 않습니다.');
    if (!lastSyncedAt || Number.isNaN(Date.parse(lastSyncedAt))) throw new Error('동기화 시각 형식이 올바르지 않습니다.');
    if (!metaObj || typeof metaObj !== 'object' || Array.isArray(metaObj)) throw new Error('클라우드 메타데이터 형식이 올바르지 않습니다.');
    const meta = JSON.stringify(metaObj);
    if (Buffer.byteLength(meta) > 16384) throw new Error('클라우드 메타데이터 크기가 너무 큽니다.');
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare(`INSERT INTO cloud_link(singleton, cloud_workspace_id, account_id_hash, last_synced_revision, last_synced_digest, last_synced_at, remote_etag, meta)
        VALUES (1, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(singleton) DO UPDATE SET
          cloud_workspace_id = excluded.cloud_workspace_id,
          account_id_hash = excluded.account_id_hash,
          last_synced_revision = excluded.last_synced_revision,
          last_synced_digest = excluded.last_synced_digest,
          last_synced_at = excluded.last_synced_at,
          remote_etag = excluded.remote_etag,
          meta = excluded.meta`)
        .run(cloudWorkspaceId, accountIdHash, lastSyncedRevision, lastSyncedDigest, lastSyncedAt, remoteEtag, meta);
      this.db.exec('COMMIT');
      return this.getCloudLink();
    } catch (error) { rollback(this.db); throw error; }
  }
  clearCloudLink() {
    if (!this.hasTable('cloud_link')) return false;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const info = this.db.prepare('DELETE FROM cloud_link WHERE singleton = 1').run();
      this.db.exec('COMMIT');
      return info.changes > 0;
    } catch (error) { rollback(this.db); throw error; }
  }
}

// Read-only validation comes before reopening for writes, so a failed open changes nothing.
function openWorkspace(filename, options = {}) {
  const store = new WorkspaceStore(filename, options);
  try { return store.load(); } finally { store.close(); }
}
function updateWorkspace(filename, operation, options = {}) {
  openWorkspace(filename, options);
  const store = new WorkspaceStore(filename, { ...options, readOnly: false });
  try { return operation(store); } finally { store.close(); }
}
module.exports = { WorkspaceStore, openWorkspace, updateWorkspace };
