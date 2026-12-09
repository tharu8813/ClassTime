'use strict';
// Official regrading of one online submission on the teacher's PC (docs/backend/ONLINE_GRADING_ARCHITECTURE.md 3, 4).
// This module never grades by itself: it converts the R2 submission into the `{ id, manifest, session }` shape of a
// signed .classresult and runs core/gradebook.cjs verifySubmission inside core/official-security.cjs withOfficialGrading,
// so AppContainer isolation, the limited-isolation approval and the no-host-fallback rule stay exactly the local ones.
const { verifySubmission } = require('../../../core/gradebook.cjs');
const { withOfficialGrading } = require('../../../core/official-security.cjs');
const { isQuiz, problemFiles, answerFileId } = require('../../../core/quiz.cjs');
const { CloudError } = require('../errors.cjs');

const ENGINE_PREFIX = 'classtime-core/';

function findProblem(authority, problemIds) {
  const wanted = problemIds.filter(Boolean);
  for (const lesson of authority?.lessons || []) {
    for (const problem of lesson.problems || []) {
      if (wanted.includes(problem.id)) return { lesson, problem };
    }
  }
  return null;
}

// verifySubmission grades every problem of the authority it is given; an online submission is one problem.
function scopeAuthority(authority, lesson, problem) {
  return { ...authority, lessons: [{ ...lesson, problems: [problem] }] };
}

// Same rule as core/official-security.cjs withExternalGrading: DB, GUI and Visual Studio projects run with
// Low Integrity + Job Object and need the teacher's explicit approval. The engine still enforces this itself.
function limitedKind(authority, lesson, problem) {
  const external = problem?.externalIde;
  if (!external?.enabled) return null;
  let kind = null;
  try { kind = require('../../../core/external-ide/project-sync.cjs').layout(authority, lesson, problem).kind; } catch { kind = null; }
  const engine = external.database?.engine;
  const database = ['mysql', 'mssql'].includes(engine) ? engine : null;
  const gui = (problem.tests || []).some(t => t?.type === 'gui') || (kind === 'eclipse' && external.java?.projectType === 'swing');
  if (!database && !gui && kind !== 'visualstudio') return null;
  return { kind: kind || 'external', gui, engine: database };
}

/**
 * @param {{ submissionId: string, snapshotId: string|null, manifest: object, files: Array<{fileId?: string, path: string, content: string, origin?: string}>, problem: object }} input
 */
function buildSubmission({ submissionId, snapshotId, manifest, files, problem }) {
  const byId = new Map(), byPath = new Map();
  for (const file of files) {
    if (file.fileId) byId.set(file.fileId, file.content);
    byPath.set(file.path, file.content);
  }
  const codes = {};
  if (isQuiz(problem)) {
    const id = answerFileId(problem);
    const values = Array.isArray(manifest?.quizAnswer?.values) ? manifest.quizAnswer.values : null;
    codes[id] = byId.get(id) ?? (values ? JSON.stringify({ values }) : byPath.get('answer.json'));
  } else {
    for (const file of problemFiles(problem)) {
      const content = byId.get(file.id) ?? byPath.get(file.path);
      if (typeof content === 'string') codes[file.id] = content;
    }
  }
  const studentProject = manifest?.studentProject && typeof manifest.studentProject === 'object' ? manifest.studentProject : { files: [], folders: [] };
  // Files the student added: their content travels as manifest files with origin 'student'.
  for (const added of Array.isArray(studentProject.files) ? studentProject.files : []) {
    if (!added?.id || Object.hasOwn(codes, added.id)) continue;
    const content = byId.get(added.id) ?? byPath.get(added.path);
    if (typeof content === 'string') codes[added.id] = content;
  }
  const session = {
    codes,
    sourceEdits: { [problem.id]: manifest?.sourceEdits && typeof manifest.sourceEdits === 'object' ? manifest.sourceEdits : {} },
    studentProject: { [problem.id]: studentProject },
    projects: manifest?.externalProject && typeof manifest.externalProject === 'object' ? { [problem.id]: manifest.externalProject } : {},
    // Student attempt history is untrusted and not part of an online submission.
    progress: {}
  };
  return { id: submissionId, manifest: { metadata: { distributionId: snapshotId || null } }, session };
}

function testResults(record, problem) {
  const tests = Array.isArray(problem.tests) ? problem.tests : [];
  const details = Array.isArray(record?.result?.details) ? record.result.details : [];
  if (!tests.length || isQuiz(problem)) return [];
  const total = tests.reduce((sum, t) => sum + (Number(t.weight) || 0), 0) || tests.length;
  const points = Number(problem.points) || 0;
  return tests.slice(0, 500).map((t, i) => {
    const detail = details[i] || details.find(d => d?.id === t.id) || null;
    const maxPoints = Math.round(points * (Number(t.weight) || (total === tests.length ? 1 : 0)) / total * 100) / 100;
    const outcome = !detail ? 'skipped' : detail.error || detail.canceled ? 'error' : detail.passed ? 'passed' : 'failed';
    return {
      testRef: String(t.id || `test-${i + 1}`).slice(0, 200),
      visibility: t.officialOnly ? 'hidden' : 'public',
      outcome,
      earnedPoints: outcome === 'passed' ? maxPoints : 0,
      maxPoints,
      ...(Number.isFinite(detail?.durationMs) ? { durationMs: Math.max(0, Math.round(detail.durationMs)) } : {})
    };
  });
}

// GradingRunCreate (LEARNING_SUBMISSION_API_CONTRACT.md 2.4) from a verifySubmission result.
function toGradingRun(verification, problem, { recordAsOfficialGrade = true, engineVersion = `${ENGINE_PREFIX}unknown` } = {}) {
  const record = verification?.problems?.[0] || null;
  const completed = verification?.status === 'verified' && Number.isFinite(verification.score);
  return {
    outcome: completed ? 'completed' : 'failed',
    score: completed ? verification.score : null,
    passed: completed && record?.state === 'correct',
    engineVersion: String(engineVersion).slice(0, 64),
    detailsObjectId: null,
    recordAsOfficialGrade: completed && recordAsOfficialGrade === true,
    tests: testResults(record, problem)
  };
}

function summarizeVerification(verification) {
  const record = verification?.problems?.[0] || null;
  return {
    status: verification?.status || 'unavailable',
    score: Number.isFinite(verification?.score) ? verification.score : null,
    maxScore: Number.isFinite(record?.maxScore) ? record.maxScore : null,
    state: record?.state || null,
    error: typeof (record?.error || verification?.error) === 'string' ? String(record?.error || verification.error).slice(0, 300) : null
  };
}

function createGradingRunner({
  getToolchains = () => ({}),
  dbService = null,
  verify = verifySubmission,
  officialScope = withOfficialGrading,
  judgeExternal = null,
  captureEnvironment = null,
  env = process.env
} = {}) {
  const external = judgeExternal || (() => require('../../../core/external-ide/judge.cjs').judgeExternal);
  const capture = captureEnvironment || require('../../../core/grading-environment.cjs').captureEnvironment;
  const databaseFor = problem => {
    const definition = problem.externalIde?.database;
    return dbService && ['mysql', 'mssql'].includes(definition?.engine) && definition.name ? dbService.forProblem(definition) : null;
  };
  // Same opt-in as electron/gradebook-ipc.cjs: dedicated grading DB servers only.
  const withOfficialDatabase = (env.CLASSTIME_GRADING_MYSQL === '1' || env.CLASSTIME_GRADING_MSSQL === '1') ? (problem, task) => {
    const engine = problem.externalIde?.database?.engine;
    if (engine === 'mysql') return require('../../../core/db/official-mysql.cjs').withOfficialMysql(problem, task);
    if (engine === 'mssql') return require('../../../core/db/official-mssql.cjs').withOfficialMssql(problem, task);
    throw new Error('지원하지 않는 전용 채점 DB입니다.');
  } : null;

  /**
   * @param {{ submission: object, authority: object, signal?: AbortSignal, confirmLimitedExternal: (o: object) => Promise<boolean> }} input
   */
  async function grade({ submission, authority, signal, confirmLimitedExternal }) {
    if (!authority) throw new CloudError('invalid_request', { message: '교사 원본 워크스페이스가 없어 공식 채점을 할 수 없습니다.' });
    const judge = typeof judgeExternal === 'function' ? judgeExternal : external();
    return officialScope(() => verify(submission, authority, {
      toolchains: getToolchains(), signal, judgeExternal: judge, databaseFor,
      // The teacher's current workspace (linked to the cloud workspace) is the grading criteria.
      currentCriteria: true, captureEnvironment: capture
    }), { confirmLimitedExternal: typeof confirmLimitedExternal === 'function' ? confirmLimitedExternal : async () => false, withOfficialDatabase });
  }

  return { grade };
}

module.exports = {
  createGradingRunner, buildSubmission, scopeAuthority, findProblem, limitedKind, toGradingRun, summarizeVerification, ENGINE_PREFIX
};
