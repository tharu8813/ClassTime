'use strict';
const { DatabaseSync } = require('node:sqlite');
const { randomUUID } = require('node:crypto');
const { sha } = require('./package-engine.cjs');
const { sourceHash } = require('./java-engine.cjs');
const { judge: judgeProblem, supportsGrading } = require('./runtime/judge.cjs');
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
    const stored = student ? JSON.parse(student.document) : null;
    // The student's .classtime signing key (docs/FILE_FORMAT.md): the first key seen for a student ID is kept;
    // a submission signed with another key came from another file and waits for the teacher's approval.
    const signer = imported.signer || null;
    const signature = !signer ? 'unsigned' : !stored?.publicKey || stored.publicKey === signer.publicKey ? 'signed' : 'key-changed';
    const approved = student?.status === 'approved' && identity(stored) === identity(session.profile) && signature !== 'key-changed';
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (!student) this.db.prepare('INSERT INTO students VALUES(?, ?, ?)').run(session.profile.id, JSON.stringify({ ...session.profile, ...(signer ? { publicKey: signer.publicKey } : {}) }), 'pending');
      else if (signer && !stored.publicKey) this.db.prepare('UPDATE students SET document = ? WHERE id = ?').run(JSON.stringify({ ...stored, publicKey: signer.publicKey }), student.id);
      this.db.prepare('INSERT INTO submissions VALUES(?, ?, ?, ?, ?, ?, ?, NULL, ?)').run(manifest.id, session.profile.id,
        approved ? session.profile.id : null, workspaceId, JSON.stringify(session), JSON.stringify({ ...manifest, signature }), new Date().toISOString(), approved ? 'pending-verification' : 'pending-approval');
      this.db.exec('COMMIT');
    } catch (error) { rollback(this.db); throw error; }
    return { id: manifest.id, duplicate: false, signature };
  }
  submission(id) {
    const row = this.db.prepare('SELECT rowid AS sequence, * FROM submissions WHERE id = ?').get(id);
    if (!row) throw new Error('제출 기록이 없습니다.');
    return { ...row, session: JSON.parse(row.document), manifest: JSON.parse(row.manifest) };
  }
  students() { return this.db.prepare('SELECT * FROM students ORDER BY rowid').all().map(row => ({ ...JSON.parse(row.document), status: row.status })); }
  records() {
    return this.db.prepare('SELECT rowid AS sequence, id, profile_id AS profileId, student_id AS studentId, received_at AS receivedAt, score, status, document, manifest FROM submissions ORDER BY rowid DESC').all()
      .map(({ document, manifest, ...row }) => ({ ...row, profile: JSON.parse(document).profile, signature: JSON.parse(manifest).signature || 'unsigned' }));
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
    const previous = this.db.prepare('SELECT document FROM students WHERE id = ?').get(checked.id);
    const publicKey = previous ? JSON.parse(previous.document).publicKey : undefined;
    this.db.prepare('INSERT INTO students VALUES(?, ?, ?) ON CONFLICT(id) DO UPDATE SET document = excluded.document').run(checked.id, JSON.stringify({ ...checked, ...(publicKey ? { publicKey } : {}) }), 'approved');
    return checked;
  }
  approvalHistory() { return this.db.prepare('SELECT * FROM approvals ORDER BY rowid DESC').all(); }
  studentDeletionInfo(id) {
    const row = this.db.prepare('SELECT document FROM students WHERE id = ?').get(id);
    if (!row) throw new Error('학생 기록이 없습니다.');
    return { student: JSON.parse(row.document), submissions: this.db.prepare('SELECT count(*) AS n FROM submissions WHERE profile_id = ? OR student_id = ?').get(id, id).n };
  }
  deleteStudent(id) {
    this.studentDeletionInfo(id);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare('DELETE FROM verifications WHERE submission_id IN (SELECT id FROM submissions WHERE profile_id = ? OR student_id = ?)').run(id, id);
      this.db.prepare('DELETE FROM submissions WHERE profile_id = ? OR student_id = ?').run(id, id);
      this.db.prepare('DELETE FROM approvals WHERE profile_id = ? OR target_id = ?').run(id, id);
      this.db.prepare('DELETE FROM students WHERE id = ?').run(id);
      this.db.exec('COMMIT');
    } catch (error) { rollback(this.db); throw error; }
  }
  deleteSubmission(id) {
    this.submission(id);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare('DELETE FROM verifications WHERE submission_id = ?').run(id);
      this.db.prepare('DELETE FROM submissions WHERE id = ?').run(id);
      this.db.exec('COMMIT');
    } catch (error) { rollback(this.db); throw error; }
  }
  exportRows(scope = 'latest') {
    if (!['latest', 'all'].includes(scope)) throw new Error('성적표 내보내기 범위 오류');
    const students = this.students(), profiles = new Map(students.map(student => [student.id, student]));
    const records = this.records();
    const status = { verified: '검증 완료', unavailable: '검증 불가', 'pending-approval': '승인 대기', 'pending-verification': '검증 대기', rejected: '등록 거절' };
    const row = (student, record) => {
      const approved = student.status === 'approved' && record?.studentId === student.id;
      return [student.className, student.number, student.name, { approved: '승인', pending: '승인 대기', rejected: '거절' }[student.status] || '미등록',
        record?.sequence ?? '', record?.receivedAt ?? '', approved && Number.isFinite(record.score) ? record.score : '',
        record ? (record.status !== 'verified' && approved && Number.isFinite(record.score) ? '이전 공식 점수 유지 · ' : '') + (status[record.status] || '상태 확인 필요') : '제출 없음', record?.id ?? ''];
    };
    const rows = [['반', '번호', '이름', '학생 상태', '제출 순번', '접수일', '공식 점수', '검증 상태', '제출 ID']];
    if (scope === 'latest') {
      for (const student of students.filter(s => s.status === 'approved').sort((a, b) => a.className.localeCompare(b.className, 'ko', { numeric: true }) || a.number.localeCompare(b.number, 'ko', { numeric: true }))) {
        rows.push(row(student, records.find(record => record.studentId === student.id)));
      }
    } else for (const record of records) rows.push(row(profiles.get(record.studentId) || { ...record.profile,
      status: record.status === 'rejected' || profiles.get(record.profileId)?.status === 'rejected' ? 'rejected' : 'pending' }, record));
    return rows;
  }
  compare(firstId, secondId) {
    if (firstId === secondId) throw new Error('서로 다른 제출 두 개를 선택하세요.');
    const [first, second] = [this.submission(firstId), this.submission(secondId)].sort((a, b) => a.sequence - b.sequence);
    if (!first.student_id || first.student_id !== second.student_id) throw new Error('같은 승인 학생의 제출 두 개를 선택하세요.');
    const summary = submission => {
      const official = this.history(submission.id).find(v => v.status === 'verified' && Number.isFinite(v.score) && v.score === submission.score);
      return { id: submission.id, sequence: submission.sequence, receivedAt: submission.received_at,
        score: Number.isFinite(submission.score) ? submission.score : null, status: submission.status,
        criteriaHash: official?.criteriaHash || null, runtime: official?.runtime || null };
    };
    const before = summary(first), after = summary(second);
    const environments = runtime => runtime?.environments || [runtime || {}];
    const environment = runtime => JSON.stringify(environments(runtime).map(r => [r.language || 'java', r.javaVersion ?? r.version ?? null, r.toolchainId ?? null, r.isolated ?? null, r.platform ?? null]));
    let notice = '';
    if (before.score === null || after.score === null) notice = '공식 점수가 미확정인 제출이 있어 점수 차이를 계산하지 않습니다.';
    else if (!before.criteriaHash || !after.criteriaHash) notice = '채점 기준 기록이 없어 점수를 직접 비교할 수 없습니다.';
    else if (before.criteriaHash !== after.criteriaHash) notice = '채점 기준이 다릅니다. 같은 기준으로 재채점한 뒤 점수를 비교하세요.';
    else if ([before.runtime, after.runtime].some(runtime => environments(runtime).some(r => !(r.javaVersion || r.version) || (r.javaVersion || r.version) === 'unknown'
      || typeof r.isolated !== 'boolean' || !r.platform))) notice = '실행 환경 기록이 부족해 점수를 직접 비교할 수 없습니다.';
    else if (environment(before.runtime) !== environment(after.runtime)) notice = '실행 환경이 다릅니다. 같은 환경으로 재채점한 뒤 점수를 비교하세요.';
    const fileMap = submission => new Map(submission.session.workspace.lessons.flatMap(l => l.problems.flatMap(p => p.files.map(file => [file.id, file.path]))));
    const oldPaths = fileMap(first), newPaths = fileMap(second);
    const ids = new Set([...Object.keys(first.session.codes), ...Object.keys(second.session.codes)]);
    return { before, after, scoreChange: { delta: notice ? null : Math.round((after.score - before.score) * 100) / 100, notice },
      files: [...ids].map(id => ({ id, before: first.session.codes[id] ?? null, after: second.session.codes[id] ?? null,
        beforePath: oldPaths.get(id) || null, afterPath: newPaths.get(id) || null, path: newPaths.get(id) || oldPaths.get(id) || id })) };
  }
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
// External-IDE problems (C5) need a grader for real projects and, for DB problems, the problem
// database on this PC: judgeExternal(options) and databaseFor(problem) → { engine, reset, check } | null.
async function verifySubmission(submission, authority, { toolchains = {}, signal, judge = judgeProblem, judgeExternal = null, databaseFor = () => null } = {}) {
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
    const external = !!problem.externalIde?.enabled, snapshot = submission.session.projects?.[problem.id];
    const hashed = external && snapshot ? [...files, ...snapshot.files.map(f => ({ id: `project:${f.path}`, path: f.path, content: f.content, readOnly: false }))] : files;
    const record = { problemId: problem.id, gradingVersion: problem.gradingVersion, sourceHash: sourceHash(hashed), score: null };
    if (error || (!external && !supportsGrading(policy.language)) || (external && !judgeExternal)) record.error = error || '해당 언어의 공식 검증은 지원하지 않습니다.';
    else {
      let base = { problem, files, libraries: authority.libraries.filter(l => problem.libraryIds.includes(l.id)), settings: policy, toolchains, signal };
      let grade = judge;
      if (external) {
        const { gradingFiles } = require('./external-ide/project-sync.cjs');
        base = { workspace: authority, lesson, problem, settings: policy, toolchains, signal, db: databaseFor(problem),
          files: gradingFiles({ workspace: authority, lesson, problem, sources: files, snapshot }) };
        grade = judgeExternal;
      }
      const localTests = problem.tests.filter(t => t.visibility === 'public'), privateTests = problem.tests.filter(t => t.visibility === 'private');
      try {
        const previous = external ? null : submission.session.progress?.[problem.id]?.attempts?.findLast(attempt =>
          attempt.status === 'finished' && attempt.result?.runtime?.language === policy.language)?.result.runtime;
        if (previous && /^\d+/.test(previous.version) && toolchains.selectForGrading) {
          const selected = await toolchains.selectForGrading(policy.language, previous);
          if (!selected) throw new Error(`학생과 같은 주 버전의 실행 환경(${previous.version})을 앱 설정에서 준비하세요.`);
          const rootKey = policy.language === 'java' ? 'jdk' : policy.language;
          base.toolchains = { ...toolchains, [rootKey]: selected.root, selected: { ...toolchains.selected, [policy.language]: selected } };
        }
        if (policy.officialScore !== 'private' && localTests.length) record.local = await grade({ ...base, tests: localTests });
        if (policy.officialScore !== 'public' && privateTests.length) record.private = await grade({ ...base, tests: privateTests });
        record.score = officialScore(policy, record.local, record.private);
        const environment = record.private?.runtime || record.local?.runtime;
        if (environment) {
          record.runtime = environment;
          if (environment.javaVersion) verification.runtime.javaVersion = environment.javaVersion;
          verification.runtime.isolated = (verification.runtime.isolated ?? true) && environment.isolated;
          if (previous?.version && (previous.version !== environment.version || (previous.toolchainId && previous.toolchainId !== environment.toolchainId))) {
            record.environmentChanged = verification.runtime.environmentChanged = true;
          }
        }
        if (record.score === null) record.error = record.private?.error || record.local?.error || '테스트 세트·가중치·실행 환경을 확인하세요.';
      } catch (failure) { record.error = failure.message; }
    }
    if (record.score === null) { verification.status = 'unavailable'; verification.score = null; }
    else if (verification.score !== null) verification.score += record.score;
    verification.problems.push(record);
  }
  const environments = verification.problems.flatMap(record => record.runtime ? [record.runtime] : []);
  if (environments.some(runtime => runtime.language && runtime.language !== 'java')) verification.runtime.environments = environments;
  return verification;
}
module.exports = { Gradebook, officialScore, verifySubmission };
