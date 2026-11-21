'use strict';
const { DatabaseSync } = require('node:sqlite');
const { randomUUID } = require('node:crypto');
const { sha } = require('./package-engine.cjs');
const { sourceHash, judgeJava } = require('./java-engine.cjs');
const { resolveSettings } = require('./workspace.cjs');
// SQLite aborts the transaction itself on errors such as a full disk, and a ROLLBACK
// after that throws over the real cause. Roll back only when one is still open.
function rollback(db) { try { db.exec('ROLLBACK'); } catch { /* already rolled back */ } }
const identity = profile => JSON.stringify([profile.name, profile.className, profile.number]);

class Gradebook {
  constructor(filename, { shared = false } = {}) {
    this.db = new DatabaseSync(filename);
    this.db.exec('PRAGMA synchronous = FULL; PRAGMA busy_timeout = 3000; PRAGMA trusted_schema = OFF;');
    const version = this.db.prepare('PRAGMA user_version').get().user_version;
    if (shared) {
      if (version !== 3 || this.db.prepare('PRAGMA application_id').get().application_id !== 0x43545753) { this.db.close(); throw new Error('성적 관리용 워크스페이스 스키마를 먼저 갱신하세요.'); }
      return;
    }
    if (version === 0) this.db.exec(`BEGIN IMMEDIATE;
      CREATE TABLE students(id TEXT PRIMARY KEY, document TEXT NOT NULL, status TEXT NOT NULL) STRICT;
      CREATE TABLE submissions(id TEXT PRIMARY KEY, profile_id TEXT NOT NULL, student_id TEXT, workspace_id TEXT NOT NULL, document TEXT NOT NULL, manifest TEXT NOT NULL, received_at TEXT NOT NULL, score REAL, status TEXT NOT NULL) STRICT;
      CREATE TABLE verifications(id TEXT PRIMARY KEY, submission_id TEXT NOT NULL, document TEXT NOT NULL, created_at TEXT NOT NULL) STRICT;
      PRAGMA user_version = 1; COMMIT;`);
    else if (![1, 2].includes(version)) { this.db.close(); throw new Error('지원하지 않는 성적 저장소 버전'); }
    if (version < 2) this.db.exec(`BEGIN IMMEDIATE; CREATE TABLE approvals(id TEXT PRIMARY KEY, profile_id TEXT NOT NULL, target_id TEXT NOT NULL, action TEXT NOT NULL, created_at TEXT NOT NULL) STRICT; PRAGMA user_version = 2; COMMIT;`);
  }
  close() { this.db.close(); }
  add(imported, workspaceId) {
    const { session, manifest } = imported;
    if (session.workspace.id !== workspaceId) throw new Error('선택한 워크스페이스의 제출 파일이 아닙니다.');
    const duplicate = this.db.prepare('SELECT manifest FROM submissions WHERE id = ?').get(manifest.id);
    if (duplicate) {
      if (JSON.parse(duplicate.manifest).contentHash !== manifest.contentHash) throw new Error('동일 제출 ID의 내용이 다릅니다.');
      return { id: manifest.id, duplicate: true };
    }
    const student = this.db.prepare('SELECT * FROM students WHERE id = ?').get(session.profile.id);
    const approved = student?.status === 'approved' && identity(JSON.parse(student.document)) === identity(session.profile);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (!student) this.db.prepare('INSERT INTO students VALUES(?, ?, ?)').run(session.profile.id, JSON.stringify(session.profile), 'pending');
      this.db.prepare('INSERT INTO submissions VALUES(?, ?, ?, ?, ?, ?, ?, NULL, ?)').run(manifest.id, session.profile.id,
        approved ? session.profile.id : null, workspaceId, JSON.stringify(session), JSON.stringify(manifest), new Date().toISOString(), approved ? 'pending-verification' : 'pending-approval');
      this.db.exec('COMMIT');
    } catch (error) { rollback(this.db); throw error; }
    return { id: manifest.id, duplicate: false };
  }
  submission(id) {
    const row = this.db.prepare('SELECT * FROM submissions WHERE id = ?').get(id);
    if (!row) throw new Error('제출 기록이 없습니다.');
    return { ...row, session: JSON.parse(row.document), manifest: JSON.parse(row.manifest) };
  }
  students() { return this.db.prepare('SELECT * FROM students ORDER BY rowid').all().map(row => ({ ...JSON.parse(row.document), status: row.status })); }
  records() {
    return this.db.prepare('SELECT rowid AS sequence, id, profile_id AS profileId, student_id AS studentId, received_at AS receivedAt, score, status, document FROM submissions ORDER BY rowid DESC').all().map(({ document, ...row }) => ({ ...row, profile: JSON.parse(document).profile }));
  }
  approve(profileId, targetId = profileId, reject = false) {
    const student = this.db.prepare('SELECT * FROM students WHERE id = ?').get(targetId);
    if (!student) throw new Error('연결할 학생이 없습니다.');
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare('INSERT INTO approvals VALUES(?, ?, ?, ?, ?)').run(randomUUID(), profileId, targetId, reject ? 'reject' : 'approve', new Date().toISOString());
      if (reject) {
        this.db.prepare("UPDATE students SET status = 'rejected' WHERE id = ?").run(profileId);
        this.db.prepare("UPDATE submissions SET status = 'rejected' WHERE profile_id = ? AND student_id IS NULL").run(profileId);
      } else {
        this.db.prepare("UPDATE students SET status = 'approved' WHERE id = ?").run(targetId);
        this.db.prepare("UPDATE submissions SET student_id = ?, status = CASE WHEN score IS NULL THEN 'pending-verification' ELSE 'verified' END WHERE profile_id = ? AND student_id IS NULL").run(targetId, profileId);
      }
      this.db.exec('COMMIT');
    } catch (error) { rollback(this.db); throw error; }
  }
  editStudent(raw) {
    const checked = require('./learning.cjs').profile(raw);
    this.db.prepare('INSERT INTO students VALUES(?, ?, ?) ON CONFLICT(id) DO UPDATE SET document = excluded.document').run(checked.id, JSON.stringify(checked), 'approved');
    return checked;
  }
  approvalHistory() { return this.db.prepare('SELECT * FROM approvals ORDER BY rowid DESC').all(); }
  recordVerification(submissionId, verification) {
    const submission = this.submission(submissionId);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare('INSERT INTO verifications VALUES(?, ?, ?, ?)').run(verification.id || randomUUID(), submissionId, JSON.stringify(verification), new Date().toISOString());
      if (verification.status === 'verified' && Number.isFinite(verification.score)) {
        this.db.prepare('UPDATE submissions SET score = ?, status = ? WHERE id = ?').run(verification.score, submission.student_id ? 'verified' : 'pending-approval', submissionId);
      } else this.db.prepare('UPDATE submissions SET status = ? WHERE id = ?').run(submission.student_id ? verification.status : 'pending-approval', submissionId);
      this.db.exec('COMMIT');
    } catch (error) { rollback(this.db); throw error; }
  }
  history(submissionId) { return this.db.prepare('SELECT document, created_at AS createdAt FROM verifications WHERE submission_id = ? ORDER BY rowid DESC').all(submissionId).map(r => ({ ...JSON.parse(r.document), createdAt: r.createdAt })); }
}
function officialScore(policy, local, privateResult) {
  if (policy.officialScore === 'public') return local?.available ? local.score : null;
  if (policy.officialScore === 'private') return privateResult?.available ? privateResult.score : null;
  if (!Number.isFinite(policy.localWeight) || !local?.available || !privateResult?.available) return null;
  return Math.round((local.score * policy.localWeight + privateResult.score * (1 - policy.localWeight)) * 100) / 100;
}
async function verifySubmission(submission, authority, { toolchains = {}, signal, judge = judgeJava } = {}) {
  const verification = { id: randomUUID(), submissionId: submission.id, status: 'verified', score: 0,
    distributionId: submission.manifest.metadata.distributionId, criteriaHash: authority ? sha(JSON.stringify(authority)) : null,
    runtime: { platform: process.platform, node: process.versions.node, jdk: toolchains.jdk || 'system' }, problems: [] };
  if (!authority) return { ...verification, status: 'unavailable', score: null, error: '이 배포 버전의 교사 테스트가 없습니다.' };
  for (const lesson of authority.lessons) for (const problem of lesson.problems) {
    const policy = resolveSettings(authority, lesson, problem), files = [];
    let error;
    for (const file of problem.files) {
      const content = submission.session.codes[file.id];
      if (typeof content !== 'string' || (file.readOnly && content !== file.content)) { error = '제출 소스 누락 또는 읽기 전용 파일 변경'; break; }
      files.push({ ...file, content });
    }
    const record = { problemId: problem.id, gradingVersion: problem.gradingVersion, sourceHash: sourceHash(files), score: null };
    if (error || policy.language !== 'java') record.error = error || '해당 언어의 공식 검증은 지원하지 않습니다.';
    else {
      const base = { problem, files, libraries: authority.libraries.filter(l => problem.libraryIds.includes(l.id)), settings: policy, toolchains, signal };
      const localTests = problem.tests.filter(t => t.visibility === 'public'), privateTests = problem.tests.filter(t => t.visibility === 'private');
      try {
        if (policy.officialScore !== 'private' && localTests.length) record.local = await judge({ ...base, tests: localTests });
        if (policy.officialScore !== 'public' && privateTests.length) record.private = await judge({ ...base, tests: privateTests });
        record.score = officialScore(policy, record.local, record.private);
        const environment = record.private?.runtime || record.local?.runtime;
        if (environment) { record.runtime = environment; verification.runtime.javaVersion = environment.javaVersion; verification.runtime.isolated = environment.isolated; }
        if (record.score === null) record.error = '테스트 세트·가중치·실행 환경을 확인하세요.';
      } catch (failure) { record.error = failure.message; }
    }
    if (record.score === null) { verification.status = 'unavailable'; verification.score = null; }
    else if (verification.score !== null) verification.score += record.score;
    verification.problems.push(record);
  }
  return verification;
}
module.exports = { Gradebook, officialScore, verifySubmission };
