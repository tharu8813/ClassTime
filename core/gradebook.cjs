'use strict';
const { APPLICATION_ID, openGradebookDatabase } = require('./workspace-database.cjs');
const { randomUUID } = require('node:crypto');
const { sha } = require('./package-engine.cjs');
const { sourceHash } = require('./java-engine.cjs');
const { judge: judgeProblem, supportsGrading } = require('./runtime/judge.cjs');
const { resolveSettings } = require('./workspace.cjs');
const { requiresIdentityConfirmation } = require('./assessment-policy.cjs');
const { isQuiz, problemFiles, gradeQuiz } = require('./quiz.cjs');
const { scanSubmission } = require('./ai-guard.cjs');
// Text aimed at an AI grader/reviewer, or hidden control characters, in what the student wrote (core/ai-guard.cjs).
// Found once at import and kept with the manifest; submissions imported before this check are scanned when read.
const promptGuard = (manifest, session) => Array.isArray(manifest.promptGuard) ? manifest.promptGuard : scanSubmission(session);
// SQLite aborts the transaction itself on errors such as a full disk, and a ROLLBACK
// after that throws over the real cause. Roll back only when one is still open.
function rollback(db) { try { db.exec('ROLLBACK'); } catch { /* already rolled back */ } }
const TEST_NAME = { console: '콘솔 테스트', gui: '화면 테스트', junit: 'JUnit 테스트', unittest: 'unittest', method: '메서드 테스트' };
/** "콘솔 테스트 2": a test has no name of its own, and its id means nothing to the teacher. */
function testName(problem, detail, index) {
  const at = (problem.tests || []).findIndex(test => test.id === detail.id);
  return `${TEST_NAME[problem.tests?.[at]?.type] || '테스트'} ${(at < 0 ? index : at) + 1}`;
}
/** Local "2026-12-15 13:37", as the app shows it; the stored UTC time reads nine hours early in a spreadsheet. */
function localMinute(value) {
  const date = new Date(value ?? NaN);
  if (Number.isNaN(date.getTime())) return value ?? '';
  const two = number => String(number).padStart(2, '0');
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())} ${two(date.getHours())}:${two(date.getMinutes())}`;
}
const identity = profile => JSON.stringify([profile.name, profile.grade || '', profile.className, profile.number]);
const keyHistory = student => Array.isArray(student?.keyHistory) ? student.keyHistory : [];
const keyEvent = (student, action, publicKey) => [...keyHistory(student), { action, publicKey, at: new Date().toISOString() }];
const revokedKey = (student, key) => keyHistory(student).some(event => event.action === 'revoked' && event.publicKey === key);
const identityConfirmed = student => !!student?.publicKey && student.identityConfirmation?.publicKey === student.publicKey && student.identityConfirmation?.profile === identity(student);
function submissionIdentity(student, stored, profile) {
  const key = stored.signingPublicKey ?? stored.metadata?.student?.publicKey;
  const signature = key ? (student?.publicKey === key && !revokedKey(student,key) ? 'signed' : 'key-changed')
    : stored.signature === 'signed' && keyHistory(student).some(event=>event.action==='revoked') ? 'key-changed' : stored.signature || 'unsigned';
  const confirmed = signature === 'signed' && !!key && identityConfirmed(student) && identity(profile) === identity(student);
  const identityPending = stored.requiresIdentityConfirmation === true && !confirmed;
  const scoreEligible = !!student && !identityPending && signature !== 'key-changed' &&
    (signature === 'signed' || (!student.publicKey && !keyHistory(student).some(event=>event.action==='revoked')));
  return {signature,identityPending,identityConfirmed:confirmed,scoreEligible};
}

class Gradebook {
  constructor(filename, { shared = false } = {}) {
    this.db = openGradebookDatabase(filename, { shared });
    try {
      const version = this.db.prepare('PRAGMA user_version').get().user_version;
      if (shared) {
        if (![3, 4, 5].includes(version) || this.db.prepare('PRAGMA application_id').get().application_id !== APPLICATION_ID) { throw new Error('성적 관리용 워크스페이스 스키마를 먼저 갱신하세요.'); }
        this.registerWaiting();
        return;
      }
      if (version === 0) this.db.exec(`BEGIN IMMEDIATE;
        CREATE TABLE students(id TEXT PRIMARY KEY, document TEXT NOT NULL, status TEXT NOT NULL) STRICT;
        CREATE TABLE submissions(id TEXT PRIMARY KEY, profile_id TEXT NOT NULL, student_id TEXT, workspace_id TEXT NOT NULL, document TEXT NOT NULL, manifest TEXT NOT NULL, received_at TEXT NOT NULL, score REAL, status TEXT NOT NULL) STRICT;
        CREATE TABLE verifications(id TEXT PRIMARY KEY, submission_id TEXT NOT NULL, document TEXT NOT NULL, created_at TEXT NOT NULL) STRICT;
        PRAGMA user_version = 1; COMMIT;`);
      else if (![1, 2].includes(version)) { throw new Error('지원하지 않는 성적 저장소 버전'); }
      if (version < 2) this.db.exec(`BEGIN IMMEDIATE; CREATE TABLE approvals(id TEXT PRIMARY KEY, profile_id TEXT NOT NULL, target_id TEXT NOT NULL, action TEXT NOT NULL, created_at TEXT NOT NULL) STRICT; PRAGMA user_version = 2; COMMIT;`);
      this.registerWaiting();
    } catch (error) { this.db.close(); throw error; }
  }
  close() { this.db.close(); }
  /** Students and submissions left waiting by the old approval step are registered as they are. */
  registerWaiting() {
    if (!this.db.prepare("SELECT 1 FROM students WHERE status != 'approved' UNION ALL SELECT 1 FROM submissions WHERE student_id IS NULL LIMIT 1").get()) return;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.exec(`UPDATE students SET status = 'approved' WHERE status != 'approved';
        UPDATE submissions SET student_id = profile_id, status = CASE WHEN score IS NULL THEN 'pending-verification' ELSE 'verified' END WHERE student_id IS NULL;`);
      this.db.exec('COMMIT');
    } catch (error) { rollback(this.db); throw error; }
  }
  add(imported, workspaceId, { requiresIdentityConfirmation = false } = {}) {
    const { session, manifest } = imported;
    if (session.workspace.id !== workspaceId) throw new Error('선택한 워크스페이스의 제출 파일이 아닙니다.');
    const duplicate = this.db.prepare('SELECT manifest FROM submissions WHERE id = ?').get(manifest.id);
    if (duplicate) {
      if (JSON.parse(duplicate.manifest).contentHash !== manifest.contentHash) throw new Error('동일 제출 ID의 내용이 다릅니다.');
      return { id: manifest.id, duplicate: true };
    }
    const student = this.db.prepare('SELECT * FROM students WHERE id = ?').get(session.profile.id);
    const stored = student ? JSON.parse(student.document) : null;
    // A student the teacher registered by hand has an ID the student app never knew. The first submission
    // with exactly that name·반·번호 (and 학년, when both have one) takes over the entry instead of adding a twin.
    const placeholder = student ? null : this.placeholderFor(session.profile);
    // The student's .classtime signing key (docs/FILE_FORMAT.md): the first key seen for a student ID is kept;
    // a submission signed with another key is still recorded, and marked so the teacher can see it.
    const signer = imported.signer || null;
    const signature = !signer ? 'unsigned' : revokedKey(stored, signer.publicKey) || (stored?.publicKey && stored.publicKey !== signer.publicKey) ? 'key-changed' : 'signed';
    // New students are registered as soon as their first submission arrives; there is no approval step.
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (placeholder) this.db.prepare('DELETE FROM students WHERE id = ?').run(placeholder.id);
      if (!student) this.db.prepare('INSERT INTO students VALUES(?, ?, ?)').run(session.profile.id, JSON.stringify({ ...(placeholder?.grade && !session.profile.grade ? { grade: placeholder.grade } : {}), ...session.profile, ...(signer ? { publicKey: signer.publicKey, keyHistory: keyEvent(null, 'registered', signer.publicKey) } : {}) }), 'approved');
      else {
        const document = signer && signature === 'signed' && !stored.publicKey ? JSON.stringify({ ...stored, publicKey: signer.publicKey, keyHistory: keyEvent(stored, 'registered', signer.publicKey) }) : student.document;
        this.db.prepare("UPDATE students SET document = ?, status = 'approved' WHERE id = ?").run(document, student.id);
      }
      this.db.prepare('INSERT INTO submissions VALUES(?, ?, ?, ?, ?, ?, ?, NULL, ?)').run(manifest.id, session.profile.id,
        session.profile.id, workspaceId, JSON.stringify(session), JSON.stringify({ ...manifest, signature, signingPublicKey: signer?.publicKey || null, requiresIdentityConfirmation: requiresIdentityConfirmation === true, promptGuard: scanSubmission(session) }), new Date().toISOString(), 'pending-verification');
      this.db.exec('COMMIT');
    } catch (error) { rollback(this.db); throw error; }
    return { id: manifest.id, duplicate: false, signature, ...(placeholder ? { linkedStudent: placeholder.id } : {}) };
  }
  /** The one hand-registered entry (no submission, no key yet) with this student's identity, or null. */
  placeholderFor(profile) {
    const same = (a, b) => String(a ?? '').trim() === String(b ?? '').trim();
    const candidates = this.students().filter(student => !student.publicKey && !keyHistory(student).length
      && same(student.name, profile.name) && same(student.className, profile.className) && same(student.number, profile.number)
      && (!student.grade || !profile.grade || same(student.grade, profile.grade))
      && !this.db.prepare('SELECT 1 FROM submissions WHERE profile_id = ? OR student_id = ? LIMIT 1').get(student.id, student.id));
    return candidates.length === 1 ? candidates[0] : null;
  }
  submission(id) {
    const row = this.db.prepare('SELECT rowid AS sequence, * FROM submissions WHERE id = ?').get(id);
    if (!row) throw new Error('제출 기록이 없습니다.');
    return { ...row, session: JSON.parse(row.document), manifest: JSON.parse(row.manifest) };
  }
  students() { return this.db.prepare('SELECT * FROM students ORDER BY rowid').all().map(row => ({ ...JSON.parse(row.document), status: row.status })); }
  /**
   * Submissions, newest first. `official` marks the one that counts for each student: the newest submission signed
   * with the student's registered .classtime key. Unsigned submissions and ones signed with another key (anyone can
   * write another student's ID into a file) count only while the student has no signed submission at all.
   */
  records() {
    const students = new Map(this.students().map(student => [student.id, student]));
    const records = this.db.prepare('SELECT rowid AS sequence, id, profile_id AS profileId, student_id AS studentId, received_at AS receivedAt, score, status, document, manifest FROM submissions ORDER BY rowid DESC').all()
      .map(({ document, manifest, ...row }) => {
        const latest = this.latestVerification(row.id);
        const session = JSON.parse(document), stored = JSON.parse(manifest);
        const student = students.get(row.studentId);
        return { ...row, profile: session.profile, ...submissionIdentity(student,stored,session.profile), promptGuard: promptGuard(stored, session).length, summary: latest?.summary || null,
          criteria: latest?.criteria || null, previousScore: latest?.previousScore ?? null, scoreBreakdown: latest?.scoreBreakdown || null,
          problems: (latest?.problems || []).map(({ problemId, state, score, maxScore, error }) => ({ problemId, state: state || null, score, maxScore: maxScore ?? null, error: error || null })) };
      });
    const official = new Map();
    for (const record of records) {
      if (!record.studentId || !record.scoreEligible) continue;
      const chosen = official.get(record.studentId);
      if (!chosen || (chosen.signature !== 'signed' && record.signature === 'signed')) official.set(record.studentId, record);
    }
    for (const record of records) record.official = official.get(record.studentId) === record;
    return records;
  }
  latestVerification(id) {
    const row = this.db.prepare('SELECT document FROM verifications WHERE submission_id = ? ORDER BY rowid DESC LIMIT 1').get(id);
    return row ? JSON.parse(row.document) : null;
  }
  /** Everything the teacher needs to look at one submission: the code per problem, the official result and the student's checks. */
  detail(id) {
    const submission = this.submission(id), verification = this.latestVerification(id), session = submission.session;
    const student = this.students().find(item=>item.id===submission.student_id);
    const eligibility = submissionIdentity(student,submission.manifest,session.profile);
    const results = new Map((verification?.problems || []).map(record => [record.problemId, record]));
    const lessons = session.workspace.lessons.map(lesson => ({ id: lesson.id, title: lesson.title, problems: lesson.problems.map(problem => {
      const record = results.get(problem.id), progress = session.progress?.[problem.id];
      return { id: problem.id, title: problem.title, type: problem.type, points: problem.points,
        files: [...problemFiles(problem), ...require('./learning.cjs').projectAdditions(session, problem).files].map(file => ({ id: file.id, path: file.path, starter: file.content, content: session.codes[file.id] ?? null, readOnly: !!file.readOnly })),
        project: session.projects?.[problem.id] ? session.projects[problem.id].files.map(f => ({ path: f.path, content: f.content })) : null,
        result: record ? { state: record.state || null, score: record.score, maxScore: record.maxScore ?? problem.points, error: record.error || null,
          details: (record.result?.details || []).map((d, index) => ({ name: d.label || d.name || d.title || testName(problem, d, index), passed: !!d.passed, message: d.message || d.error || '' })) } : null,
        attempts: (progress?.attempts || []).map(attempt => ({ id: attempt.id, startedAt: attempt.startedAt, status: attempt.status,
          score: attempt.result?.score ?? null, passed: !!attempt.result?.passed, files: attempt.files })) };
    }) }));
    return { id: submission.id, sequence: submission.sequence, receivedAt: submission.received_at, score: Number.isFinite(submission.score) ? submission.score : null,
      status: submission.status, profile: session.profile, ...eligibility, summary: verification?.summary || null, scoreBreakdown: verification?.scoreBreakdown || null, promptGuard: promptGuard(submission.manifest, session), lessons };
  }
  editStudent(raw) {
    const checked = require('./learning.cjs').profile(raw);
    const previous = this.db.prepare('SELECT document FROM students WHERE id = ?').get(checked.id);
    const stored = previous ? JSON.parse(previous.document) : {};
    const next = { ...stored, ...checked };
    if (!checked.grade) delete next.grade;
    if (identity(stored) !== identity(next)) delete next.identityConfirmation;
    this.db.prepare('INSERT INTO students VALUES(?, ?, ?) ON CONFLICT(id) DO UPDATE SET document = excluded.document').run(checked.id, JSON.stringify(next), 'approved');
    return checked;
  }
  /**
   * Forget the pinned submission key after the teacher has confirmed the student's new .classtime file
   * (a lost or replaced file makes a new key). The next signed submission sets the key again; older
   * submissions signed with the previous key are then shown as "key-changed".
   */
  resetStudentKey(id) {
    const row = this.db.prepare('SELECT document FROM students WHERE id = ?').get(id);
    if (!row) throw new Error('학생 기록이 없습니다.');
    const document = JSON.parse(row.document);
    if (document.publicKey) document.keyHistory = keyEvent(document, 'revoked', document.publicKey);
    delete document.publicKey;
    delete document.identityConfirmation;
    this.db.prepare('UPDATE students SET document = ? WHERE id = ?').run(JSON.stringify(document), id);
    return { id };
  }
  confirmStudentIdentity(id, expectedKey, expectedIdentity) {
    const row = this.db.prepare('SELECT document FROM students WHERE id = ?').get(id);
    if (!row) throw new Error('학생 기록이 없습니다.');
    const document = JSON.parse(row.document);
    if (!document.publicKey || document.publicKey !== expectedKey || identity(document) !== expectedIdentity) throw new Error('학생 정보 또는 서명 키가 변경되었습니다. 다시 확인하세요.');
    document.identityConfirmation = { publicKey: expectedKey, profile: expectedIdentity, at: new Date().toISOString() };
    document.keyHistory = keyEvent(document, 'identity-confirmed', expectedKey);
    this.db.prepare('UPDATE students SET document = ? WHERE id = ?').run(JSON.stringify(document), id);
    return { id, confirmed: true };
  }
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
    const status = { verified: '검증 완료', unavailable: '검증 불가', 'pending-verification': '검증 대기' };
    const row = (student, record) => {
      const approved = student.status === 'approved' && record?.studentId === student.id && record.scoreEligible;
      const sum = record?.summary;
      return [student.className, student.number, student.name, student.status === 'approved' ? '등록' : '미등록',
        record?.sequence ?? '', localMinute(record?.receivedAt), approved && Number.isFinite(record.score) ? record.score : '',
        record ? (record.identityPending ? '본인 확인 대기 · 성적 미반영' : record.signature === 'key-changed' || !approved ? '서명 확인 불가 · 성적 미반영' : (record.status !== 'verified' && approved && Number.isFinite(record.score) ? '이전 공식 점수 유지 · ' : '') + (status[record.status] || '상태 확인 필요')) : '제출 없음', record?.id ?? '',
        sum?.total ?? '', sum?.attempted ?? '', sum?.correct ?? '', sum?.wrong ?? '', student.grade ?? ''];
    };
    const rows = [['반', '번호', '이름', '학생 상태', '제출 순번', '접수일', '공식 점수', '검증 상태', '제출 ID', '전체 문제', '푼 문제', '맞은 문제', '틀린 문제', '학년']];
    if (scope === 'latest') {
      for (const student of students.filter(s => s.status === 'approved').sort((a, b) => String(a.grade ?? '').localeCompare(String(b.grade ?? ''), 'ko', { numeric: true }) || a.className.localeCompare(b.className, 'ko', { numeric: true }) || a.number.localeCompare(b.number, 'ko', { numeric: true }))) {
        rows.push(row(student, records.find(record => record.studentId === student.id && record.official) || records.find(record => record.studentId === student.id)));
      }
    } else for (const record of records) rows.push(row(profiles.get(record.studentId) || { ...record.profile,
      status: record.status === 'rejected' || profiles.get(record.profileId)?.status === 'rejected' ? 'rejected' : 'pending' }, record));
    return rows;
  }
  compare(firstId, secondId) {
    if (firstId === secondId) throw new Error('서로 다른 제출 두 개를 선택하세요.');
    const [first, second] = [this.submission(firstId), this.submission(secondId)].sort((a, b) => a.sequence - b.sequence);
    if (!first.student_id || first.student_id !== second.student_id) throw new Error('같은 학생의 제출 두 개를 선택하세요.');
    const student = this.students().find(item=>item.id===first.student_id);
    const summary = submission => {
      const eligible = submissionIdentity(student,submission.manifest,submission.session.profile).scoreEligible;
      const official = this.history(submission.id).find(v => v.status === 'verified' && Number.isFinite(v.score) && v.score === submission.score);
      return { id: submission.id, sequence: submission.sequence, receivedAt: submission.received_at,
        score: eligible && Number.isFinite(submission.score) ? submission.score : null, status: submission.status,
        criteriaHash: official?.criteriaHash || null, runtime: official?.runtime || null };
    };
    const before = summary(first), after = summary(second);
    const environments = runtime => runtime?.environments || [runtime || {}];
    const environment = runtime => JSON.stringify(environments(runtime).map(r => [r.language || 'java', r.javaVersion ?? r.version ?? null, r.toolchainId ?? null, r.isolated ?? null, r.platform ?? null, r.fingerprint ?? null, r.databaseFingerprint ?? null]));
    let notice = '';
    if (before.score === null || after.score === null) notice = '공식 점수가 미확정인 제출이 있어 점수 차이를 계산하지 않습니다.';
    else if (!before.criteriaHash || !after.criteriaHash) notice = '채점 기준 기록이 없어 점수를 직접 비교할 수 없습니다.';
    else if (before.criteriaHash !== after.criteriaHash) notice = '채점 기준이 다릅니다. 같은 기준으로 재채점한 뒤 점수를 비교하세요.';
    else if ([before.runtime, after.runtime].some(runtime => environments(runtime).some(r => !(r.javaVersion || r.version) || (r.javaVersion || r.version) === 'unknown'
      || typeof r.isolated !== 'boolean' || !r.platform))) notice = '실행 환경 기록이 부족해 점수를 직접 비교할 수 없습니다.';
    else if (environment(before.runtime) !== environment(after.runtime)) notice = '실행 환경이 다릅니다. 같은 환경으로 재채점한 뒤 점수를 비교하세요.';
    const fileMap = submission => new Map(submission.session.workspace.lessons.flatMap(l => l.problems.flatMap(p => require('./learning.cjs').sources(submission.session, p).map(file => [file.id, file.path]))));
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
      if (verification.status === 'verified' && Number.isFinite(verification.score) && verification.score >= 0) {
        // Only a successfully verified result adopts the selected teacher criteria.
        // A failed regrade must not change the previous score's eligibility.
        if (typeof verification.requiresIdentityConfirmation === 'boolean' && verification.requiresIdentityConfirmation !== !!submission.manifest.requiresIdentityConfirmation) {
          this.db.prepare('UPDATE submissions SET manifest = ? WHERE id = ?').run(JSON.stringify({...submission.manifest,requiresIdentityConfirmation:verification.requiresIdentityConfirmation}),submissionId);
        }
        this.db.prepare('UPDATE submissions SET score = ?, status = ? WHERE id = ?').run(verification.score, 'verified', submissionId);
      } else this.db.prepare('UPDATE submissions SET status = ? WHERE id = ?').run(verification.status, submissionId);
      this.db.exec('COMMIT');
    } catch (error) { rollback(this.db); throw error; }
  }
  history(submissionId) { return this.db.prepare('SELECT document, created_at AS createdAt FROM verifications WHERE submission_id = ? ORDER BY rowid DESC').all(submissionId).map(r => ({ ...JSON.parse(r.document), createdAt: r.createdAt })); }
}
// Infrastructure and cancellation must never be counted as a student's wrong answer.
function confirmedJudgeScore(result, maxScore, signal) {
  if (signal?.aborted || result?.canceled || result?.details?.some(d=>d.canceled)) throw new Error('공식 채점이 취소되었습니다. 다시 채점하세요.');
  if (result?.infrastructure || result?.details?.some(d=>d.error)) throw new Error(result?.error || result.details?.find(d=>d.error)?.error || '채점 시스템 오류');
  if (!result?.available) return null;
  if (!Number.isFinite(result.score) || result.score < 0 || result.score > maxScore) throw new Error('채점 결과의 점수가 유효 범위를 벗어났습니다.');
  return result.score;
}
// External-IDE problems (C5) need a grader for real projects and, for DB problems, the problem
// database on this PC: judgeExternal(options) and databaseFor(problem) → { engine, reset, check } | null.
async function verifySubmission(submission, authority, { toolchains = {}, signal, judge = judgeProblem, judgeExternal = null, databaseFor = () => null, currentCriteria = false, gradingToolchains = [], gradingEnvironments = null, captureEnvironment = null, onProblem = () => {} } = {}) {
  const verification = { id: randomUUID(), submissionId: submission.id, status: 'verified', score: 0,
    distributionId: submission.manifest.metadata.distributionId, criteriaHash: authority ? sha(JSON.stringify(authority)) : null,
    runtime: { platform: process.platform, node: process.versions.node, jdk: toolchains.jdk || 'system', policy: currentCriteria ? 'teacher-current' : 'teacher-distribution', requiredToolchains: gradingToolchains }, problems: [] };
  if (!authority) return { ...verification, status: 'unavailable', score: null, error: '이 배포 버전의 교사 테스트가 없습니다.' };
  verification.requiresIdentityConfirmation = requiresIdentityConfirmation(authority);
  const environmentCache=new Map();
  const authoritySourceIds = new Set(authority.lessons.flatMap(l => l.problems.flatMap(p => problemFiles(p).map(f => f.id))));
  const seenAddedIds = new Set();
  const problemCount = authority.lessons.reduce((sum, lesson) => sum + lesson.problems.length, 0);
  let started = 0;
  for (const lesson of authority.lessons) for (const problem of lesson.problems) {
    onProblem({ index: ++started, total: problemCount });
    const policy = resolveSettings(authority, lesson, problem), files = [];
    let error, edits = {}, added = { files: [], folders: [] };
    try {
      const learning = require('./learning.cjs');
      edits = learning.validateSourceEdits(problem, submission.session.sourceEdits?.[problem.id] ?? {});
      added = learning.validateStudentProject(problem, submission.session.studentProject?.[problem.id] ?? {}, edits);
      for (const file of added.files) {
        if (authoritySourceIds.has(file.id) || seenAddedIds.has(file.id)) throw new Error('중복 학생 소스 파일 ID');
        seenAddedIds.add(file.id);
      }
    }
    catch (e) { error = e.message; }
    for (const file of [...problemFiles(problem), ...added.files]) {
      const content = submission.session.codes[file.id];
      if (typeof content !== 'string' || (file.readOnly && content !== file.content)) { error = '제출 소스 누락 또는 읽기 전용 파일 변경'; break; }
      if (Object.hasOwn(edits, file.id) && edits[file.id] === null) continue;
      files.push({ ...file, path: Object.hasOwn(edits, file.id) ? edits[file.id] : file.path, content });
    }
    const external = !!problem.externalIde?.enabled, snapshot = submission.session.projects?.[problem.id];
    const hashed = external && snapshot ? [...files, ...snapshot.files.map(f => ({ id: `project:${f.path}`, path: f.path, content: f.content, readOnly: false }))] : files;
    const record = { problemId: problem.id, gradingVersion: problem.gradingVersion, sourceHash: sourceHash(hashed), score: null, maxScore: Number(problem.points) || 0 };
    if (signal?.aborted) { record.state = 'error'; record.error = '공식 채점이 취소되었습니다. 다시 채점하세요.'; verification.problems.push(record); continue; }
    if (!isQuiz(problem) && problem.deferredGrading && (!currentCriteria || !problem.tests.length)) {
      record.state = 'deferred'; record.error = '소스 수집 완료 · 추후 채점 대기'; verification.problems.push(record); continue;
    }
    // A problem the student never touched (starter code unchanged, no checks, no project) scores 0
    // without running anything, so a partly finished submission still gets an official score.
    const untouched = problemFiles(problem).every(file => { const content = submission.session.codes[file.id]; return content === undefined || content === file.content; })
      && !submission.session.progress?.[problem.id]?.attempts?.length && !snapshot && !Object.keys(edits).length && !added.files.length && !added.folders.length && !error;
    if (untouched && (isQuiz(problem) || problem.assessmentMode !== 'assessment')) { record.score = 0; record.state = 'unattempted'; verification.problems.push(record); continue; }
    if (isQuiz(problem) && !error) {
      // Objective / fill-in / short answer: graded against the teacher's plaintext answers, no runtime.
      record.result = gradeQuiz(problem, files[0].content, policy);
      try { record.score = confirmedJudgeScore(record.result, record.maxScore, signal); }
      catch (failure) { record.error = failure.message; }
      if (record.score === null) record.error ||= record.result.error || '정답 채점 결과를 확인할 수 없습니다.';
    } else if (error || (!external && !supportsGrading(policy.language)) || (external && !judgeExternal)) record.error = error || '해당 언어의 공식 검증은 지원하지 않습니다.';
    else {
      let base = { problem, files, libraries: authority.libraries.filter(l => problem.libraryIds.includes(l.id)), settings: policy, toolchains, signal };
      let grade = judge;
      try {
      if (external) {
        const { gradingFiles } = require('./external-ide/project-sync.cjs');
        base = { workspace: authority, lesson, problem, settings: policy, toolchains, signal, db: databaseFor(problem),
          files: gradingFiles({ workspace: authority, lesson, problem, sources: files, snapshot }) };
        grade = judgeExternal;
      }
        const previous = external ? null : submission.session.progress?.[problem.id]?.attempts?.findLast(attempt =>
          attempt.status === 'finished' && attempt.result?.runtime?.language === policy.language)?.result.runtime;
        // Only the teacher's stored deployment metadata may select a historical runtime.
        // Student runtime records are untrusted comparison information, never selection inputs.
        const language = policy.language === 'cpp' ? 'c' : policy.language;
        const pin = !external && !currentCriteria && gradingToolchains.find(item => item.language === language && item.version);
        if (pin) {
          let selected = toolchains.selected?.[language];
          if (selected?.version !== pin.version && toolchains.selectForGrading) {
            selected = await toolchains.selectForGrading(language, { version: pin.version });
          }
          if (!selected?.root || selected.version !== pin.version) throw new Error(`교사 배포 기준 실행 환경(${pin.version})을 앱 설정에서 준비하세요.`);
          const rootKey = language === 'java' ? 'jdk' : language;
          base.toolchains = { ...toolchains, [rootKey]: selected.root, selected: { ...toolchains.selected, [language]: selected, [policy.language]: selected } };
          // toolFor checks explicit java/javac overrides before jdk. Historical grading
          // must resolve both executables from the selected teacher JDK, never the current aliases.
          if (language === 'java') { delete base.toolchains.java; delete base.toolchains.javac; }
        }
        const expectedEnvironment = !currentCriteria && gradingEnvironments && Object.hasOwn(gradingEnvironments,problem.id) ? gradingEnvironments[problem.id] : null;
        if (!currentCriteria && gradingEnvironments && problem.assessmentMode === 'assessment' && !expectedEnvironment) throw new Error('배포 당시 교사 실행 환경 기록이 누락되었습니다. 현재 기준을 확인하여 재채점하세요.');
        const hasDb = ['mysql','mssql'].includes(problem.externalIde?.database?.engine);
        if (hasDb && !base.db) throw new Error('DB 공식 채점 환경을 먼저 준비하세요.');
        const {captureDbEvidence} = require('./grading-environment.cjs');
        if (hasDb && (expectedEnvironment?.database || typeof base.db.evidence === 'function' || (problem.assessmentMode === 'assessment' && gradingEnvironments))) {
          record.databaseEvidence=await captureDbEvidence(base.db);
          if (expectedEnvironment?.database && record.databaseEvidence.fingerprint !== expectedEnvironment.database.fingerprint) throw new Error('교사 배포 당시 DB 서버 버전·설정 또는 초기 데이터 정의가 다릅니다.');
        }
        if (expectedEnvironment?.status === 'unavailable' && problem.assessmentMode === 'assessment') throw new Error('배포 당시 교사 실행 환경 지문이 없습니다. 현재 기준을 확인하여 재채점하세요.');
        if (captureEnvironment) {
          try {
            record.environmentEvidence = await captureEnvironment({workspace:authority,lesson,problem,settings:policy,toolchains:base.toolchains,files:external?base.files:null,cache:environmentCache});
          } catch (failure) {
            record.environmentEvidence = {status:'unavailable',reason:failure.message};
          }
          if (expectedEnvironment?.status === 'recorded' && record.environmentEvidence.fingerprint !== expectedEnvironment.fingerprint) throw new Error('교사 배포 실행 환경 또는 라이브러리 지문이 일치하지 않습니다.');
        } else if (expectedEnvironment?.status === 'recorded') throw new Error('교사 배포 실행 환경 지문을 검증할 수 없습니다.');
        // The official score re-runs every test in the teacher's authoritative problem.
        if (problem.tests.length) record.result = await grade({ ...base, tests: problem.tests });
        if(record.result?.details?.some(detail=>detail.ownerExited))throw Error('실행 소유 프로세스가 종료되었습니다. 다시 채점하세요.');
        record.score = confirmedJudgeScore(record.result, record.maxScore, signal);
        if (record.environmentEvidence?.fingerprint && captureEnvironment && Number.isFinite(record.score)) {
          const after = await captureEnvironment({workspace:authority,lesson,problem,settings:policy,toolchains:base.toolchains,files:external?base.files:null,cache:environmentCache});
          if (after.fingerprint !== record.environmentEvidence.fingerprint) throw new Error('채점 중 실행 환경 또는 라이브러리가 변경되었습니다.');
        }
        if (record.databaseEvidence && Number.isFinite(record.score)) {
          const after = await captureDbEvidence(base.db);
          if(after.fingerprint !== record.databaseEvidence.fingerprint) throw new Error('채점 중 DB 서버 환경이 변경되었습니다.');
        }
        const environment = record.result?.runtime;
        if (pin && !environment) { record.score = null; record.error = '교사 배포 기준 실행 환경을 확인할 수 없습니다.'; }
        if (environment) {
          record.runtime = { ...environment, ...(record.environmentEvidence?.fingerprint ? { fingerprint: record.environmentEvidence.fingerprint,
            language: environment.language || record.environmentEvidence.language || policy.language,
            version: environment.version || record.environmentEvidence.version || null } : {}) };
          if (record.databaseEvidence) record.runtime.databaseFingerprint=record.databaseEvidence.fingerprint;
          if (pin && (environment.version ?? environment.javaVersion) !== pin.version) {
            record.score = null;
            record.error = '실제 실행 환경이 교사 배포 기준과 다릅니다.';
          }
          if (environment.javaVersion) verification.runtime.javaVersion = environment.javaVersion;
          verification.runtime.isolated = (verification.runtime.isolated ?? true) && environment.isolated;
          if (previous?.version && (previous.version !== environment.version || (previous.toolchainId && previous.toolchainId !== environment.toolchainId))) {
            record.environmentChanged = verification.runtime.environmentChanged = true;
          }
        }
        if (record.score === null) record.error = record.error || record.result?.error || (problem.tests.length ? '테스트·배점·실행 환경을 확인하세요.' : '채점 테스트가 없습니다.');
      } catch (failure) { record.score = null; record.error = failure.message; }
    }
    if (error) { record.score = 0; record.state = 'wrong'; } // missing source or changed read-only file: 0 points, not a broken run
    else if (record.score === null) record.state = 'error';
    else record.state = record.result?.passed === true || (record.maxScore > 0 && record.score >= record.maxScore) ? 'correct' : 'wrong';
    verification.problems.push(record);
  }
  // Infrastructure failures (no runtime, no tests) leave the official score open; everything else counts.
  if (verification.problems.some(r => r.state === 'error')) { verification.status = 'unavailable'; verification.score = null; }
  else if (verification.problems.some(r => r.state === 'deferred')) { verification.status = 'pending-verification'; verification.score = null; }
  else verification.score = Math.round(verification.problems.reduce((sum, r) => sum + (Number(r.score) || 0), 0) * 100) / 100;
  verification.summary = summarize(verification.problems);
  const environments = verification.problems.flatMap(record => record.runtime ? [record.runtime] : []);
  if (environments.length) verification.runtime.environments = environments;
  verification.scoreBreakdown = {
    confirmedScore: Math.round(verification.problems.reduce((sum, r) => sum + (Number.isFinite(r.score) ? r.score : 0), 0) * 100) / 100,
    confirmedMaxScore: Math.round(verification.problems.reduce((sum, r) => sum + (Number.isFinite(r.score) ? r.maxScore : 0), 0) * 100) / 100,
    pendingMaxScore: Math.round(verification.problems.reduce((sum, r) => sum + (!Number.isFinite(r.score) ? r.maxScore : 0), 0) * 100) / 100,
    deferred: verification.problems.filter(r => r.state === 'deferred').length,
    unavailable: verification.problems.filter(r => r.state === 'error').length
  };
  return verification;
}
function summarize(problems) {
  const count = state => problems.filter(r => r.state === state).length;
  const correct = count('correct'), wrong = count('wrong'), unattempted = count('unattempted'), errors = count('error');
  return { total: problems.length, attempted: problems.length - unattempted, correct, wrong, unattempted, unavailable: errors,
    maxScore: Math.round(problems.reduce((sum, r) => sum + (Number(r.maxScore) || 0), 0) * 100) / 100 };
}
module.exports = { Gradebook, verifySubmission, summarize, identity };
