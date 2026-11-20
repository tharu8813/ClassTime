const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
const { spawnSync } = require('node:child_process');
const { registerWorkspaceHandlers } = require('../electron/workspace-ipc.cjs');
const { registerLearningHandlers } = require('../electron/learning-ipc.cjs');
const { registerGradebookHandlers } = require('../electron/gradebook-ipc.cjs');
const hasJava = spawnSync('javac', ['-version'], { timeout: 5000, windowsHide: true }).status === 0;
test('오프라인 교사 제작→학생 확인→최신 코드 제출→승인·재채점·이력·복원 통합', { skip: !hasJava }, async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ct-e2e-'));
  let openPath, savePath = path.join(root, 'teacher.classworkspace');
  const dialog = { showSaveDialog: async () => ({ canceled: false, filePath: savePath }),
    showOpenDialog: async () => ({ canceled: false, filePaths: [openPath] }), showMessageBox: async () => ({ response: 0 }) };
  const teacherHandlers = new Map(), studentHandlers = new Map();
  const teacherIpc = { handle: (name, handler) => teacherHandlers.set(name, handler) }, studentIpc = { handle: (name, handler) => studentHandlers.set(name, handler) };
  const invokeTeacher = (name, p) => teacherHandlers.get(name)({}, p), invokeStudent = (name, p) => studentHandlers.get(name)({}, p);
  const toolchains = process.platform === 'win32' ? { sandboxRoot: path.resolve('.runtime-test'), sandboxHelper: require('../scripts/build-sandbox.cjs').buildSandbox() } : {};
  const workspaceApi = registerWorkspaceHandlers(teacherIpc, dialog, () => toolchains); registerGradebookHandlers(teacherIpc, dialog, workspaceApi, () => toolchains);
  const created = await invokeTeacher('workspace:create'), workspace = created.workspace;
  workspace.lessons.push({ id: 'l', title: '기초', settings: {}, problems: [{ id: 'p', title: '두 배', type: 'console', description: '두 배를 출력하세요.', points: 10,
    settings: { officialScore: 'private', attemptLimit: 3 }, files: [
      { id: 'main', path: 'Main.java', readOnly: false, content: 'public class Main { TODO }' },
      { id: 'helper', path: 'Helper.java', readOnly: true, content: 'public class Helper { public static int twice(int x){return x*2;} }' }],
    tests: [{ id: 'local', type: 'console', visibility: 'public', input: '3', expectedOutput: '6\n', weight: 1, required: true },
      { id: 'private', type: 'console', visibility: 'private', input: '5', expectedOutput: '10\n', weight: 1, required: true }] }] });
  let saved = await invokeTeacher('workspace:save', { workspace, revision: created.revision });
  savePath = path.join(root, 'lesson.classtime'); await invokeTeacher('workspace:publish'); openPath = savePath;
  const learning = registerLearningHandlers(studentIpc, dialog, root, () => toolchains);
  t.after(async () => { learning.close(); assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep)); await fs.rm(root, { recursive: true, force: true }); });
  const student = await invokeStudent('student:profile:create', { name: '통합 학생', className: '1', number: '1' });
  await invokeStudent('student:profile:select', student); const imported = await invokeStudent('student:import'); assert.equal(imported.workspace.lessons[0].problems[0].tests.length, 1);
  const compile = await invokeStudent('student:check', { problemId: 'p' }); assert.equal(compile.session.progress.p.used, 1); assert.equal(compile.result.infrastructure, false);
  await assert.rejects(async () => invokeStudent('student:save', { codes: { helper: 'tampered' } }), /읽기 전용/);
  const correct = 'public class Main { public static void main(String[] a){java.util.Scanner s=new java.util.Scanner(System.in);System.out.println(Helper.twice(s.nextInt()));} }';
  await invokeStudent('student:save', { codes: { main: correct }, selectedProblem: 'p' });
  assert.equal((await invokeStudent('student:check', { problemId: 'p' })).result.passed, true);
  const run = await invokeStudent('student:run', { problemId: 'p', input: '8' }); assert.equal(run.result.stdout.trim(), '16');
  assert.equal((await invokeStudent('student:current')).progress.p.used, 2, '코드 실행은 확인 횟수를 사용하지 않음');
  await invokeStudent('student:save', { codes: { main: 'public class Main { public static void main(String[] a){System.out.println(999);} }' } });
  savePath = path.join(root, 'answer.classresult'); await invokeStudent('student:submit'); openPath = savePath;
  await invokeTeacher('teacher:import-results'); let book = await invokeTeacher('teacher:gradebook');
  assert.equal(book.records[0].score, 0, '과거 정답 코드가 아닌 최신 999 출력 코드를 검증'); assert.equal(book.records[0].studentId, null);
  await invokeTeacher('teacher:approve', { profileId: student.id }); book = await invokeTeacher('teacher:gradebook'); assert.equal(book.records[0].status, 'verified');
  await invokeTeacher('teacher:import-results'); assert.equal((await invokeTeacher('teacher:gradebook')).records.length, 1);
  saved.workspace.lessons[0].problems[0].tests[1].expectedOutput = '999\n';
  saved = await invokeTeacher('workspace:save', { workspace: saved.workspace, revision: saved.revision });
  await invokeTeacher('teacher:regrade', { id: book.records[0].id, currentCriteria: true });
  assert.equal((await invokeTeacher('teacher:gradebook')).records[0].score, 10);
  assert.equal((await invokeTeacher('teacher:verification-history', { id: book.records[0].id })).length, 2);
  await invokeStudent('student:save', { codes: { main: 'new unsent work' } });
  const restored = await invokeStudent('student:restore'); assert.ok(restored.codes.main.includes('999'));
  const history = await invokeStudent('student:history'); assert.ok(history.some(s => s.reason === 'result-restore'));
});
