'use strict';
// Single storage-provider boundary for teacher workspace, shared gradebook and legacy migration.
// The only implemented provider is plaintext node:sqlite. Do not silently fall back from an
// encrypted/unknown file to it. A future encrypted provider must own opening AND snapshot creation.
const fs = require('node:fs');
const { DatabaseSync } = require('node:sqlite');
const SQLITE_MAGIC = Buffer.from('SQLite format 3\0', 'ascii');
const APPLICATION_ID = 0x43545753;
const connections = new WeakMap();
function inspectDatabase(filename, { create, allowExistingEmpty = create } = {}) {
  let handle;
  try { handle = fs.openSync(filename, 'r'); }
  catch (error) {
    if (error.code === 'ENOENT' && create) return 'missing';
    throw error;
  }
  try {
    const stat = fs.fstatSync(handle);
    if (!stat.isFile()) throw new Error('일반 데이터베이스 파일을 선택하세요.');
    if (stat.size === 0 && allowExistingEmpty) return 'empty';
    const magic = Buffer.alloc(SQLITE_MAGIC.length);
    const size = fs.readSync(handle, magic, 0, magic.length, 0);
    if (size !== magic.length || !magic.equals(SQLITE_MAGIC)) {
      throw new Error('지원하지 않는 워크스페이스 DB 형식 또는 암호화된 파일입니다. 호환 프로그램이나 백업 복원 기능을 사용하세요.');
    }
    return 'sqlite';
  } finally { fs.closeSync(handle); }
}
function connect(filename, { role, create = false, readOnly = false, foreignKeys = true }) {
  if (create && readOnly) throw new Error('읽기 전용 연결에서는 새 DB를 만들 수 없습니다.');
  if (typeof filename !== 'string' || !filename || filename.includes('\0')) throw new Error('DB 파일 경로 오류');
  // Only standalone legacy Gradebook historically supports creating its own database.
  const memory = filename === ':memory:';
  if (memory && !(role === 'legacy-gradebook' && create)) throw new Error('파일 기반 DB가 필요합니다.');
  const format = memory ? 'missing' : inspectDatabase(filename, { create });
  if (role === 'workspace' && create && format === 'sqlite') throw new Error('이미 존재하는 데이터베이스입니다.');
  let db;
  try {
    db = new DatabaseSync(filename, { readOnly, enableForeignKeyConstraints: foreignKeys });
    db.exec('PRAGMA busy_timeout = 3000; PRAGMA trusted_schema = OFF; PRAGMA synchronous = FULL;');
    connections.set(db, { role, format: 'sqlite-plaintext', readOnly });
    return db;
  } catch (error) {
    if (db) { try { db.close(); } catch {} }
    throw error;
  }
}
function openWorkspaceDatabase(filename, { create = false, readOnly = !create } = {}) {
  return connect(filename, { role: 'workspace', create, readOnly });
}
function openGradebookDatabase(filename, { shared = false, readOnly = false } = {}) {
  return connect(filename, { role: shared ? 'shared-gradebook' : 'legacy-gradebook',
    create: !shared && !readOnly, readOnly, foreignKeys: readOnly });
}
function snapshotWorkspaceDatabase(db, filename) {
  const connection = connections.get(db);
  if (connection?.role !== 'workspace' || connection.format !== 'sqlite-plaintext') throw new Error('워크스페이스 백업 연결 오류');
  // VACUUM INTO must not target an existing path, including an empty file or a symlink.
  try { fs.lstatSync(filename); throw new Error('이미 존재하는 백업 경로입니다.'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  db.prepare('VACUUM INTO ?').run(filename);
}
module.exports = { APPLICATION_ID, openWorkspaceDatabase, openGradebookDatabase, snapshotWorkspaceDatabase };
