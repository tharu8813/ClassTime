'use strict';
const { encodePackage, decodePackage } = require('./package-engine.cjs');
const { normalizeWorkspace } = require('./workspace.cjs');
const { projectPublicProblem, assertPublicProblem } = require('./assessment-policy.cjs');
const { profile, newSession, updateCodes, sources, solutionFiles, updateSession, validateSourceEdits, validateStudentProject, projectAdditions } = require('./learning.cjs');
const { checkSnapshot } = require('./external-ide/project-sync.cjs');
const { sourceHash } = require('./java-engine.cjs');
const { problemFiles } = require('./quiz.cjs');
const assert = (value, message) => { if (!value) throw new Error(message); };
/**
 * @param signer  the open .classtime file: { id, publicKey, sign(fields) } — the student's Ed25519 key signs the
 *                content hash, workspace, distribution and student ID (docs/FILE_FORMAT.md). Older callers omit it.
 */
async function createSubmission(session, signer = null) {
  assert(!signer || signer.id === session.profile.id, '제출 학생과 서명 키가 맞지 않습니다.');
  const workspace = structuredClone(session.workspace), missingLibraries = workspace.libraries.map(({ id, name, sha256, purpose }) => ({ id, name, sha256, purpose }));
  workspace.libraries = [];
  for (const lesson of workspace.lessons) for (const problem of lesson.problems) { problem.libraryIds = []; projectPublicProblem(problem); }
  const archived = structuredClone(session.archived || []);
  for (const item of archived) if (item.problem) {
    projectPublicProblem(item.problem);
  }
  const entries = [{ path: 'profile.json', data: JSON.stringify(session.profile) },
    { path: 'progress.json', data: JSON.stringify({ schemaVersion: 1, workspace, progress: session.progress, conflicts: session.conflicts, archived, sourceEdits: session.sourceEdits || {}, studentProject: session.studentProject || {}, missingLibraries }) }];
  for (const lesson of session.workspace.lessons) for (const problem of lesson.problems) for (const file of [...problemFiles(problem), ...projectAdditions(session, problem).files]) entries.push({ path: `submission/${problem.id}/${file.id}.java`, data: session.codes[file.id] ?? file.content });
  // External-IDE problems (C5): the synced Eclipse / Visual Studio project files.
  for (const lesson of session.workspace.lessons) for (const problem of lesson.problems) {
    const snapshot = session.projects?.[problem.id];
    if (snapshot) entries.push({ path: `project/${problem.id}.json`, data: JSON.stringify(snapshot) });
  }
  return encodePackage('classtime.submission', entries, { workspaceId: workspace.id, distributionId: session.distribution.id,
    distributionHash: session.distribution.contentHash, contentVersion: session.distribution.metadata.contentVersion, runtime: { platform: process.platform, node: process.versions.node } },
    { seal: signer ? contentHash => ({ student: { id: signer.id, publicKey: signer.publicKey },
      signature: signer.sign({ contentHash, workspaceId: workspace.id, distributionId: session.distribution.id, studentId: signer.id }) }) : null });
}
// A missing or damaged entry must reach the teacher as a ClassTime message, not a raw SyntaxError/TypeError.
function jsonEntry(decoded, name, message) {
  const data = decoded.entries.get(name);
  assert(data, message);
  let value;
  try { value = JSON.parse(data.toString('utf8')); } catch { throw new Error(message); }
  assert(value && typeof value === 'object' && !Array.isArray(value), message);
  return value;
}
async function readSubmission(buffer) {
  const decoded = await decodePackage(buffer, 'classtime.submission');
  const student = profile(jsonEntry(decoded, 'profile.json', '제출 파일의 학생 정보가 없거나 손상되었습니다.'));
  const saved = jsonEntry(decoded, 'progress.json', '제출 파일의 학습 상태가 없거나 손상되었습니다.');
  assert(saved.schemaVersion === 1 && saved.progress && typeof saved.progress === 'object' && Array.isArray(saved.missingLibraries), '학습 상태 형식 오류');
  const workspace = normalizeWorkspace(saved.workspace);
  assert(workspace.id === decoded.manifest.metadata?.workspaceId && typeof decoded.manifest.metadata.distributionId === 'string' && /^[a-f0-9]{64}$/.test(decoded.manifest.metadata.distributionHash), '제출 배포 식별 정보 오류');
  assert(workspace.libraries.length === 0, '제출에 실행 라이브러리를 포함할 수 없습니다.');
  const distribution = { id: decoded.manifest.metadata.distributionId, contentHash: decoded.manifest.metadata.distributionHash, metadata: { workspaceId: workspace.id, contentVersion: decoded.manifest.metadata.contentVersion } };
  const session = newSession(student, workspace, distribution), expected = new Set(['profile.json', 'progress.json']);
  const sourceIds = new Set(workspace.lessons.flatMap(l => l.problems.flatMap(p => problemFiles(p).map(f => f.id))));
  for (const lesson of workspace.lessons) for (const problem of lesson.problems) {
    assertPublicProblem(problem);
    const edits = validateSourceEdits(problem, saved.sourceEdits?.[problem.id] ?? {});
    const added = validateStudentProject(problem, saved.studentProject?.[problem.id] ?? {}, edits);
    for (const file of added.files) { assert(!sourceIds.has(file.id), '중복 학생 소스 파일 ID'); sourceIds.add(file.id); }
    if (added.files.length || added.folders.length) (session.studentProject ||= {})[problem.id] = added;
    for (const file of [...problemFiles(problem), ...added.files]) {
      const key = `submission/${problem.id}/${file.id}.java`; expected.add(key);
      const data = decoded.entries.get(key); assert(data && data.length <= 600000, '제출 소스 누락/크기 오류');
      const code = data.toString('utf8'); assert(code.length <= 150000, '제출 코드 크기 오류');
      session.codes[file.id] = code;
      assert(!file.readOnly || code === file.content, '읽기 전용 시작 코드가 변경되었습니다.');
    }
    const projectKey = `project/${problem.id}.json`;
    if (decoded.entries.has(projectKey)) {
      if (!problem.externalIde?.enabled) throw new Error('외부 IDE 문제가 아닌데 프로젝트 파일이 있습니다.');
      expected.add(projectKey);
      session.projects[problem.id] = checkSnapshot(jsonEntry(decoded, projectKey, '제출 파일의 외부 IDE 프로젝트 정보가 손상되었습니다.'));
    }
    if (Object.keys(edits).length) (session.sourceEdits ||= {})[problem.id] = edits;
    const p = saved.progress[problem.id];
    assert(p && Number.isInteger(p.used) && p.used >= 0 && p.used <= 1000 && ['bonusUsed', 'everPassed', 'currentPassed', 'unlocked', 'needsCheck'].every(key => typeof p[key] === 'boolean'), '진도/추가 확인 상태 오류');
    assert(Array.isArray(p.attempts) && p.attempts.length <= 2000 && Number.isFinite(p.bestScore) && p.bestScore >= 0, '확인 이력 오류');
    const ids = new Set();
    for (const attempt of p.attempts) {
      assert(typeof attempt.id === 'string' && !ids.has(attempt.id) && ['finished', 'system-error'].includes(attempt.status) && typeof attempt.charged === 'boolean' && typeof attempt.bonus === 'boolean', '확인 시도 형식 오류');
      ids.add(attempt.id);
      assert(Array.isArray(attempt.files) && attempt.files.length <= 400 && attempt.files.every(f => typeof f.id === 'string' && typeof f.path === 'string' && typeof f.content === 'string' && f.content.length <= 150000) && sourceHash(attempt.files) === attempt.sourceHash, '확인 시도 소스 해시 오류');
    }
    assert(p.attempts.filter(a => a.bonus && a.charged).length <= 1, '추가 확인 중복 사용 기록');
    assert(!p.currentPassed || p.lastPassedHash === sourceHash(solutionFiles(session, problem)), '현재 정답 소스 해시 불일치');
    session.progress[problem.id] = structuredClone(p);
  }
  assert(decoded.entries.size === expected.size && [...decoded.entries.keys()].every(key => expected.has(key)), '예상하지 못한 제출 파일');
  session.missingLibraries = saved.missingLibraries;
  session.archived = Array.isArray(saved.archived) ? saved.archived : [];
  // Older files may contain an archived teacher problem from a preview; never re-expose its private fields.
  for (const item of session.archived) if (item?.problem) projectPublicProblem(item.problem);
  session.conflicts = Array.isArray(saved.conflicts) ? saved.conflicts : [];
  return { session, manifest: decoded.manifest, signer: checkSignature(decoded.manifest, student) };
}
/** The student's signature: null for an unsigned (older) submission; a wrong signature is rejected. */
function checkSignature(manifest, student) {
  const { student: signer, signature, workspaceId, distributionId } = manifest.metadata || {};
  if (!signer && !signature) return null;
  assert(signer && typeof signer.id === 'string' && signer.id === student.id && typeof signer.publicKey === 'string' && typeof signature === 'string', '제출 파일의 학생 서명 정보가 올바르지 않습니다.');
  assert(require('./classtime-file.cjs').verify(signer.publicKey, signature, { contentHash: manifest.contentHash, workspaceId, distributionId, studentId: signer.id }),
    '제출 파일의 학생 서명이 맞지 않습니다. 파일이 바뀌었을 수 있습니다.');
  return { id: signer.id, publicKey: signer.publicKey };
}
function restoreSubmission(existing, imported) {
  assert(!existing || existing.workspace.id === imported.workspace.id, '워크스페이스가 다릅니다.');
  let restored = structuredClone(imported);
  if (existing) {
    if (existing.distribution.id !== imported.distribution.id || existing.distribution.contentHash !== imported.distribution.contentHash) {
      // Keep the installed course authoritative while migrating the submitted work by stable IDs.
      restored = updateSession(restored, existing.workspace, existing.distribution);
      restored.profile = structuredClone(existing.profile);
      restored.missingLibraries = [];
    } else {
      const actual = newSession(existing.profile, existing.workspace, existing.distribution);
      actual.projects = structuredClone(imported.projects || {});
      for (const lesson of actual.workspace.lessons) for (const problem of lesson.problems) {
        const edits = validateSourceEdits(problem, imported.sourceEdits?.[problem.id] ?? {});
        if (Object.keys(edits).length) (actual.sourceEdits ||= {})[problem.id] = structuredClone(edits);
        const added = validateStudentProject(problem, imported.studentProject?.[problem.id] ?? {}, edits);
        if (added.files.length || added.folders.length) (actual.studentProject ||= {})[problem.id] = added;
      }
      for (const id of Object.keys(actual.progress)) {
        assert(imported.progress[id], '복원할 문제 진도가 없습니다.');
        actual.progress[id] = structuredClone(imported.progress[id]);
      }
      // Use the already imported course as the authority for policies and file permissions.
      const changes = {};
      for (const lesson of actual.workspace.lessons) for (const problem of lesson.problems) for (const file of [...problemFiles(problem), ...projectAdditions(actual, problem).files]) {
        assert(typeof imported.codes[file.id] === 'string', '복원 코드가 없습니다.'); changes[file.id] = imported.codes[file.id];
      }
      updateCodes(actual, changes);
      restored.workspace = actual.workspace; restored.codes = actual.codes; restored.sourceEdits = actual.sourceEdits || {}; restored.studentProject = actual.studentProject || {}; restored.missingLibraries = [];
    }
    const usedBonus = new Set(Object.entries(existing.progress).filter(([, progress]) => progress.bonusUsed).map(([id]) => id));
    for (const archived of existing.archived || []) if (archived.problem && archived.progress?.bonusUsed) usedBonus.add(archived.problem.id);
    for (const archived of existing.archived || []) {
      if (archived.problem && usedBonus.has(archived.problem.id) && !restored.progress[archived.problem.id]
        && !restored.archived.some(item => item.problem?.id === archived.problem.id)) restored.archived.push(structuredClone(archived));
    }
    for (const [id, progress] of Object.entries(restored.progress)) progress.bonusUsed ||= usedBonus.has(id);
    for (const archived of restored.archived || []) if (archived.problem && usedBonus.has(archived.problem.id)) archived.progress.bonusUsed = true;
  }
  return restored;
}
module.exports = { createSubmission, readSubmission, restoreSubmission };
