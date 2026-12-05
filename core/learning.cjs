'use strict';
const { randomUUID } = require('node:crypto');
const { normalizeWorkspace, resolveSettings, validSourcePath } = require('./workspace.cjs');
const { sourceHash } = require('./java-engine.cjs');
const { problemFiles } = require('./quiz.cjs');
const { noLocalCheck, modeOf } = require('./assessment-policy.cjs');
const assert = (value, message) => { if (!value) throw new Error(message); };
function profile(raw) {
  assert(raw && typeof raw === 'object', '학생 정보 오류');
  for (const key of ['name', 'className', 'number']) assert(typeof raw[key] === 'string' && raw[key].trim() && raw[key].length <= 100 && !/[\x00-\x1f]/.test(raw[key]), '이름·반·번호를 모두 입력하세요.');
  assert(typeof raw.id === 'string' && /^[\w-]{1,100}$/.test(raw.id), '학생 프로필 ID 오류');
  // 학년 (grade) came with the .classtime identity (docs/FILE_FORMAT.md); older profiles have none.
  if (raw.grade !== undefined && raw.grade !== null && raw.grade !== '') assert(typeof raw.grade === 'string' && raw.grade.trim() && raw.grade.length <= 20 && !/[\x00-\x1f]/.test(raw.grade), '학년을 확인하세요.');
  return { id: raw.id, name: raw.name.trim(), ...(raw.grade ? { grade: raw.grade.trim() } : {}), className: raw.className.trim(), number: raw.number.trim() };
}
function newSession(student, workspace, distribution) {
  const session = { schemaVersion: 1, profile: profile(student), workspace: normalizeWorkspace(workspace), distribution,
    codes: {}, projects: {}, progress: {}, conflicts: [], archived: [], selectedProblem: null };
  for (const lesson of session.workspace.lessons) lesson.problems.forEach((problem, index) => {
    session.progress[problem.id] = { used: 0, bonusUsed: false, everPassed: false, lastPassedHash: null, currentPassed: false,
      bestScore: 0, unlocked: index === 0 || resolveSettings(session.workspace, lesson, problem).progression === 'free', attempts: [], needsCheck: false };
    for (const file of problemFiles(problem)) session.codes[file.id] = file.content;
  });
  for (const lesson of session.workspace.lessons) lesson.problems.forEach((problem, index) => {
    const settings = resolveSettings(session.workspace, lesson, problem);
    if (session.progress[problem.id].unlocked && (noLocalCheck(problem) || (settings.attemptLimit === 0 && settings.unlockOnExhaustion)) && lesson.problems[index + 1]) session.progress[lesson.problems[index + 1].id].unlocked = true;
  });
  return session;
}
function locate(session, problemId) {
  const lesson = session.workspace.lessons.find(l => l.problems.some(p => p.id === problemId)), problem = lesson?.problems.find(p => p.id === problemId);
  assert(problem, '문제가 없습니다.');
  return { lesson, problem, progress: session.progress[problem.id], settings: resolveSettings(session.workspace, lesson, problem) };
}
// A quiz problem's "source" is its answer file (core/quiz.cjs answerFile).
// Keep the distributed workspace immutable. Student structural edits are keyed by stable source ID.
function validateSourceEdits(problem, edits = {}) {
  assert(edits && typeof edits === 'object' && !Array.isArray(edits), '파일 변경 형식 오류');
  const files = problemFiles(problem);
  assert(!Object.keys(edits).length || (!problem.externalIde?.enabled && problem.type !== 'theory' && files === problem.files), '이 문제에서는 파일 구조를 변경할 수 없습니다.');
  for (const [id, value] of Object.entries(edits)) {
    const file = files.find(f => f.id === id);
    assert(file, '알 수 없는 소스 파일입니다.');
    if (value === null) assert(file.allowStudentDelete === true, '교사가 삭제를 허용하지 않은 파일입니다.');
    else {
      assert(file.allowStudentRename === true, '교사가 이름 변경을 허용하지 않은 파일입니다.');
      assert(validSourcePath(value) && value.split('/').slice(0, -1).join('/') === file.path.split('/').slice(0, -1).join('/'), '같은 폴더 안에서 올바른 파일 이름을 입력하세요.');
    }
  }
  const paths = [];
  for (const f of files) {
    const value = Object.hasOwn(edits, f.id) ? edits[f.id] : f.path;
    if (value === null) continue;
    const key = value.toLowerCase();
    assert(!paths.some(p => p === key || p.startsWith(key + '/') || key.startsWith(p + '/')), '중복 파일 경로입니다.');
    assert(!(problem.projectFolders || []).some(p => p.toLowerCase() === key || p.toLowerCase().startsWith(key + '/')), '프로젝트 폴더와 파일 이름이 충돌합니다.');
    paths.push(key);
  }
  return edits;
}
function sources(session, problem) {
  const edits = validateSourceEdits(problem, session.sourceEdits?.[problem.id] ?? {});
  return problemFiles(problem).filter(f => !Object.hasOwn(edits, f.id) || edits[f.id] !== null)
    .map(f => ({ ...f, path: Object.hasOwn(edits, f.id) ? edits[f.id] : f.path, content: session.codes[f.id] ?? f.content }));
}
function changeSourceFile(session, problemId, fileId, operation, name) {
  const { problem, progress } = locate(session, problemId);
  assert(progress.unlocked && !progress.currentPassed && !availability(session, problemId).pending, '현재 파일을 변경할 수 없습니다.');
  const file = sources(session, problem).find(f => f.id === fileId);
  assert(file && ['delete', 'rename'].includes(operation), '잘못된 파일 변경 요청입니다.');
  const edits = { ...(session.sourceEdits?.[problemId] || {}) };
  if (operation === 'delete') edits[fileId] = null;
  else {
    assert(typeof name === 'string' && name.length > 0 && !name.includes('/'), '파일 이름을 입력하세요.');
    const prefix = file.path.split('/').slice(0, -1).join('/');
    edits[fileId] = prefix ? prefix + '/' + name : name;
  }
  validateSourceEdits(problem, edits);
  (session.sourceEdits ||= {})[problemId] = edits;
  if (progress.everPassed) progress.needsCheck = true;
  return session;
}
// External-IDE problems (C5): the teacher's files plus everything else the student's project holds
// (forms, designer files, .csproj …), synced from the project folder. Same as sources() otherwise.
function solutionFiles(session, problem) {
  const extra = session.projects?.[problem.id]?.files || [];
  return [...sources(session, problem), ...extra.map(f => ({ id: `project:${f.path}`, path: f.path, content: f.content, readOnly: false }))];
}
function updateCodes(session, codes) {
  assert(codes && typeof codes === 'object' && !Array.isArray(codes) && Object.keys(codes).length <= 10000, '코드 저장 형식 오류');
  const files = new Map(session.workspace.lessons.flatMap(l => l.problems.flatMap(p => problemFiles(p).map(f => [f.id, { file: f, problemId: p.id }]))));
  for (const [id, code] of Object.entries(codes)) {
    const item = files.get(id), file = item?.file; assert(file && typeof code === 'string' && code.length <= 150000, '알 수 없는 파일 또는 코드 크기 오류');
    assert(session.progress[item.problemId].unlocked || code === session.codes[id], '잠긴 문제는 수정할 수 없습니다.');
    assert(!file.readOnly || code === (session.codes[id] ?? file.content), '읽기 전용 파일은 수정할 수 없습니다.');
  }
  Object.assign(session.codes, codes);
  for (const lesson of session.workspace.lessons) for (const problem of lesson.problems) {
    const p = session.progress[problem.id], hash = sourceHash(solutionFiles(session, problem));
    if (p.currentPassed && p.lastPassedHash !== hash) { p.currentPassed = false; p.needsCheck = true; }
  }
}
// Reset only this problem. Attempts, earned unlocks and bonus charges are historical facts.
function reopenProblem(session, problemId, reset = false) {
  const { problem, progress } = locate(session, problemId);
  assert(progress.unlocked, '잠긴 문제입니다.');
  assert(!availability(session, problemId).pending, '정답 확인 중에는 초기화할 수 없습니다.');
  if (reset) {
    for (const file of problemFiles(problem)) session.codes[file.id] = file.content;
    if (session.projects) delete session.projects[problemId];
    if (session.sourceEdits) delete session.sourceEdits[problemId];
    session.conflicts = (session.conflicts || []).filter(c => c.problemId !== problemId);
  }
  progress.currentPassed = false;
  progress.needsCheck = progress.everPassed;
  return session;
}
function availability(session, problemId) {
  const { problem, progress, settings } = locate(session, problemId);
  if (noLocalCheck(problem)) return { remaining: 0, bonus: false, pending: false, canCheck: false };
  const remaining = problem.type === 'theory' ? Number(!progress.currentPassed) : Math.max(0, settings.attemptLimit - progress.used);
  const bonus = !remaining && progress.everPassed && progress.lastPassedHash !== sourceHash(solutionFiles(session, problem)) && !progress.bonusUsed;
  return { remaining, bonus, pending: progress.attempts.some(a => a.status === 'pending'), canCheck: progress.unlocked && (remaining > 0 || bonus) };
}
function checkMode(session, problemId) {
  const { problem, progress } = locate(session, problemId);
  assert(!noLocalCheck(problem), '추후 채점 또는 평가 문제입니다. 소스 코드를 제출하세요.');
  const available = availability(session, problemId);
  assert(progress.unlocked, '아직 열리지 않은 문제입니다.');
  assert(!available.pending, '이미 정답 확인 중입니다.');
  return available.canCheck ? 'official' : 'practice';
}
function beginAttempt(session, problemId) {
  const { problem, progress } = locate(session, problemId), available = availability(session, problemId);
  assert(!available.pending, '이미 정답 확인 중입니다.'); assert(available.canCheck, '정답 확인 기회가 없거나 잠긴 문제입니다.');
  const files = solutionFiles(session, problem);
  const attempt = { id: randomUUID(), status: 'pending', charged: true, bonus: available.remaining === 0,
    sourceHash: sourceHash(files), files: structuredClone(files), startedAt: new Date().toISOString(), result: null };
  if (attempt.bonus) progress.bonusUsed = true; else progress.used++;
  progress.attempts.push(attempt); return structuredClone(attempt);
}
function finishAttempt(session, problemId, attemptId, result) {
  const { lesson, problem, progress, settings } = locate(session, problemId);
  const attempt = progress.attempts.find(a => a.id === attemptId);
  assert(attempt?.status === 'pending', '이미 처리했거나 알 수 없는 확인 시도입니다.');
  attempt.status = result.infrastructure ? 'system-error' : 'finished'; attempt.result = result; attempt.finishedAt = new Date().toISOString();
  if (result.infrastructure) {
    attempt.charged = false; if (attempt.bonus) progress.bonusUsed = false; else progress.used--;
    return;
  }
  progress.bestScore = Math.max(progress.bestScore, result.score || 0);
  if (result.passed) { progress.everPassed = true; progress.lastPassedHash = attempt.sourceHash; }
  progress.currentPassed = result.passed && attempt.sourceHash === sourceHash(solutionFiles(session, problem));
  progress.needsCheck = progress.everPassed && !progress.currentPassed;
  const exhausted = settings.attemptLimit <= progress.used;
  const index = lesson.problems.indexOf(problem), next = lesson.problems[index + 1];
  if (next && (result.passed || (exhausted && settings.unlockOnExhaustion))) {
    for (let i = index + 1; i < lesson.problems.length; i++) {
      const candidate = lesson.problems[i]; session.progress[candidate.id].unlocked = true;
      if (!noLocalCheck(candidate)) break;
    }
  }
}
function recoverPending(session) {
  for (const lesson of session.workspace.lessons) for (const problem of lesson.problems) {
    for (const attempt of session.progress[problem.id].attempts.filter(a => a.status === 'pending')) {
      finishAttempt(session, problem.id, attempt.id, { passed: false, score: null, infrastructure: true, details: [], error: '이전 실행이 중단되어 확인 기회를 복구했습니다.' });
    }
  }
  return session;
}
function feedback(result, level) {
  const visible = structuredClone(result);
  // minimal is the only level that hides why a run failed. basic (the default) keeps each test's
  // actual and expected output, because every test is already in the student file.
  if (level === 'minimal') {
    delete visible.score; delete visible.quiz;
    visible.details = (visible.details || []).filter(d => d.stage === 'compile').map(d => ({ stage: d.stage, stderr: d.stderr, error: d.error, passed: d.passed }));
    return visible;
  }
  if (level !== 'basic') return visible;
  const answers = (visible.details || []).filter(d => d.stage === 'answer').map(({ stage, label, passed, stderr }) => ({ stage, label, passed, ...(stderr ? { stderr } : {}) }));
  visible.details = (visible.details || []).filter(d => d.stage !== 'answer').map(d => ({
    id: d.id, stage: d.stage, passed: d.passed, stderr: d.stderr, error: d.error,
    stdout: d.stdout, expectedOutput: d.expectedOutput, compareOutput: d.compareOutput,
    timedOut: d.timedOut, memoryLimited: d.memoryLimited, canceled: d.canceled, exitCode: d.exitCode,
    ...(d.database ? { database: { passed: d.database.passed } } : {})
  }));
  visible.details.push(...answers);
  return visible;
}
function updateSession(session, incoming, distribution) {
  incoming = normalizeWorkspace(incoming); assert(incoming.id === session.workspace.id, '다른 워크스페이스입니다.');
  const fresh = newSession(session.profile, incoming, distribution), oldProblems = new Map(session.workspace.lessons.flatMap(l => l.problems.map(p => [p.id, p])));
  fresh.archived = [...(session.archived || [])]; fresh.conflicts = [...(session.conflicts || [])];
  for (const lesson of incoming.lessons) for (const problem of lesson.problems) {
    const archived = [...(session.archived || [])].reverse().find(a => a.problem?.id === problem.id);
    const old = oldProblems.get(problem.id) || archived?.problem; if (!old) continue;
    const unlocked = fresh.progress[problem.id].unlocked;
    fresh.progress[problem.id] = structuredClone(session.progress[problem.id] || archived.progress);
    fresh.progress[problem.id].unlocked ||= unlocked;
    const oldFiles = new Map(problemFiles(old).map(f => [f.id, f]));
    for (const file of problemFiles(problem)) {
      const previous = oldFiles.get(file.id); if (!previous) continue;
      const code = session.codes[file.id] ?? archived?.files?.find(f => f.id === file.id)?.content ?? previous.content;
      if (code !== previous.content) {
        fresh.codes[file.id] = code;
        if (file.content !== previous.content || file.path !== previous.path || file.readOnly !== previous.readOnly) fresh.conflicts.push({ problemId: problem.id, fileId: file.id, path: file.path, previousStarter: previous.content, incomingStarter: file.content, studentCode: code });
      }
      oldFiles.delete(file.id);
    }
    for (const file of oldFiles.values()) fresh.archived.push({ problemId: old.id, file, code: session.codes[file.id] ?? file.content });
    const oldLesson = session.workspace.lessons.find(l => l.problems.some(p => p.id === problem.id));
    const oldSettings = archived?.settings && !oldLesson ? archived.settings : resolveSettings(session.workspace, oldLesson, old);
    const settings = resolveSettings(incoming, lesson, problem);
    const gradingKeys = ['language', 'javaVersion', 'partialCredit', 'comparison', 'passPercent', 'timeLimitMs', 'memoryMb', 'mainClass'];
    const libraries = (workspace, item) => (item.libraryIds || []).map(id => workspace.libraries.find(lib => lib.id === id)?.sha256);
    const criteriaChanged = modeOf(old) !== modeOf(problem) || !!old.deferredGrading !== !!problem.deferredGrading || JSON.stringify(old.tests) !== JSON.stringify(problem.tests) || old.gradingVersion !== problem.gradingVersion
      || old.type !== problem.type || JSON.stringify(old.quiz ?? null) !== JSON.stringify(problem.quiz ?? null) || old.points !== problem.points || gradingKeys.some(key => oldSettings[key] !== settings[key])
      || JSON.stringify(libraries(session.workspace, old)) !== JSON.stringify(libraries(incoming, problem));
    if (session.projects?.[problem.id]) fresh.projects[problem.id] = structuredClone(session.projects[problem.id]);
    // Reapply only edits still allowed by the incoming teacher's policy and paths.
    const edits = {};
    for (const [id, value] of Object.entries(session.sourceEdits?.[problem.id] || {})) {
      try { validateSourceEdits(problem, { ...edits, [id]: value }); edits[id] = value; } catch { /* new teacher policy takes precedence */ }
    }
    if (Object.keys(edits).length) (fresh.sourceEdits ||= {})[problem.id] = edits;
    if (criteriaChanged || fresh.progress[problem.id].lastPassedHash !== sourceHash(solutionFiles(fresh, problem))) {
      fresh.progress[problem.id].currentPassed = false; fresh.progress[problem.id].needsCheck = fresh.progress[problem.id].everPassed;
    }
    oldProblems.delete(problem.id);
  }
  for (const problem of oldProblems.values()) fresh.archived.push({ problem, progress: session.progress[problem.id], files: sources(session, problem),
    settings: resolveSettings(session.workspace, session.workspace.lessons.find(l => l.problems.some(p => p.id === problem.id)), problem) });
  for (const lesson of incoming.lessons) lesson.problems.forEach((problem, index) => {
    if (noLocalCheck(problem) && fresh.progress[problem.id].unlocked && lesson.problems[index + 1]) fresh.progress[lesson.problems[index + 1].id].unlocked = true;
  });
  fresh.selectedProblem = incoming.lessons.some(l => l.problems.some(p => p.id === session.selectedProblem)) ? session.selectedProblem : null;
  return fresh;
}
/**
 * Store a project folder scan (core/external-ide/project-sync.cjs splitScan) for a problem.
 * Teacher-file changes go through updateCodes (lock and read-only rules); returns whether anything changed.
 */
function applyProjectScan(session, problemId, { codes, snapshot }, syncedAt = new Date().toISOString()) {
  const { problem } = locate(session, problemId);
  session.projects ||= {};
  const before = sourceHash(solutionFiles(session, problem)), previous = session.projects[problem.id];
  const missingChanged = JSON.stringify(previous?.missing || []) !== JSON.stringify(snapshot.missing || []);
  session.projects[problem.id] = { files: snapshot.files, missing: snapshot.missing || [], skipped: snapshot.skipped || [], syncedAt };
  updateCodes(session, codes);
  if (missingChanged && session.progress[problemId].currentPassed) {
    session.progress[problemId].currentPassed = false;
    session.progress[problemId].needsCheck = true;
  }
  return before !== sourceHash(solutionFiles(session, problem)) || missingChanged || !previous;
}
/**
 * Check chances already spent stay spent: a restored state (an earlier snapshot from [작업 기록], or a submission
 * file through [제출 파일로 복원]) keeps code and progress from that time, but never fewer used checks or an unused
 * bonus check than the current state. Otherwise restoring an older point would hand back used attempts.
 */
function keepCharges(current, restored) {
  const charges = new Map();
  const note = (id, progress) => {
    if (!progress) return;
    const seen = charges.get(id) || { used: 0, bonusUsed: false };
    charges.set(id, { used: Math.max(seen.used, Number.isInteger(progress.used) ? progress.used : 0), bonusUsed: seen.bonusUsed || progress.bonusUsed === true });
  };
  const apply = (id, progress) => {
    const seen = charges.get(id); if (!seen || !progress) return;
    progress.used = Math.max(Number.isInteger(progress.used) ? progress.used : 0, seen.used);
    progress.bonusUsed = progress.bonusUsed === true || seen.bonusUsed;
  };
  for (const [id, progress] of Object.entries(current?.progress || {})) note(id, progress);
  for (const item of current?.archived || []) if (item?.problem && item.progress) note(item.problem.id, item.progress);
  for (const [id, progress] of Object.entries(restored.progress || {})) apply(id, progress);
  for (const item of restored.archived || []) if (item?.problem && item.progress) apply(item.problem.id, item.progress);
  return restored;
}
module.exports = { validateSourceEdits, changeSourceFile, reopenProblem, keepCharges, profile, newSession, locate, sources, solutionFiles, applyProjectScan, updateCodes, availability, checkMode, beginAttempt, finishAttempt, recoverPending, feedback, updateSession };
