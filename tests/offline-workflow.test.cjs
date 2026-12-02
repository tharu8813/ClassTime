const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
const { spawnSync } = require('node:child_process');
const { registerWorkspaceHandlers } = require('../electron/workspace-ipc.cjs');
const { registerLearningHandlers } = require('../electron/learning-ipc.cjs');
const { registerGradebookHandlers } = require('../electron/gradebook-ipc.cjs');
const { readSubmission } = require('../core/submission.cjs');
const hasJava = spawnSync('javac', ['-version'], { timeout: 5000, windowsHide: true }).status === 0;
test('오프라인에서 로그인 없이 풀이하고 제출할 때 학생 확인, 승인·재채점·복원', { skip: !hasJava }, async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ct-e2e-'));
  let openPath, savePath = path.join(root, 'teacher.classworkspace');
  const dialog = { showSaveDialog: async () => ({ canceled: false, filePath: savePath }),
    showOpenDialog: async () => ({ canceled: false, filePaths: [openPath] }), showMessageBox: async () => ({ response: 0 }) };
  const teacherHandlers = new Map(), studentHandlers = new Map();
  const teacherIpc = { handle: (name, handler) => teacherHandlers.set(name, handler) }, studentIpc = { handle: (name, handler) => studentHandlers.set(name, handler) };
  const invokeTeacher = (name, p) => teacherHandlers.get(name)({}, p), invokeStudent = (name, p) => studentHandlers.get(name)({}, p);
  // A full JDK (javac): the bundled one if present, else the one that owns `javac` on PATH. The `java` on
  // PATH can be a JRE without javac, so it is not asked.
  const javaHome = require('node:fs').existsSync(path.resolve('vendor/jdk/bin/javac.exe')) ? path.resolve('vendor/jdk')
    : (() => { const where = spawnSync(process.platform === 'win32' ? 'where' : 'which', ['javac'], { encoding: 'utf8', windowsHide: true }).stdout.split(/\r?\n/)[0].trim();
      return where ? path.dirname(path.dirname(require('node:fs').realpathSync(where))) : undefined; })();
  const toolchains = process.platform === 'win32' ? { jdk: javaHome, sandboxRoot: path.resolve('.runtime-test'), sandboxHelper: require('../scripts/build-sandbox.cjs').buildSandbox() } : {};
  const workspaceApi = registerWorkspaceHandlers(teacherIpc, dialog, () => toolchains); registerGradebookHandlers(teacherIpc, dialog, workspaceApi, () => toolchains);
  const created = await invokeTeacher('workspace:create'), workspace = created.workspace;
  workspace.lessons.push({ id: 'l', title: '기초', settings: {}, problems: [{ id: 'p', title: '두 배', type: 'console', description: '두 배를 출력하세요.', points: 10,
    settings: { officialScore: 'private', attemptLimit: 3 }, files: [
      { id: 'main', path: 'Main.java', readOnly: false, content: 'public class Main { TODO }' },
      { id: 'helper', path: 'Helper.java', readOnly: true, content: 'public class Helper { public static int twice(int x){return x*2;} }' }],
    tests: [{ id: 'local', type: 'console', visibility: 'public', input: '3', expectedOutput: '6\n', weight: 1, required: true },
      { id: 'private', type: 'console', visibility: 'private', input: '5', expectedOutput: '10\n', weight: 1, required: true }] }] });
  let saved = await invokeTeacher('workspace:save', { workspace, revision: created.revision });
  savePath = path.join(root, 'lesson.classworkspace'); await invokeTeacher('workspace:publish'); openPath = savePath;
  const learning = registerLearningHandlers(studentIpc, dialog, root, () => toolchains);
  t.after(async () => { learning.close(); assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep)); await fs.rm(root, { recursive: true, force: true }); });
  const imported = await invokeStudent('student:import');
  assert.equal(imported.workspace.lessons[0].problems[0].tests.length, 1);
  assert.deepEqual(invokeStudent('student:profiles'), []);
  const live = await invokeStudent('run:diagnose', { problemId: 'p' });
  assert.ok(live.items.some(item => item.file === 'Main.java' && item.severity === 'error'), live.message);
  assert.equal((await invokeStudent('student:current')).progress.p.used, 0);
  const compile = await invokeStudent('student:check', { problemId: 'p' }); assert.equal(compile.session.progress.p.used, 1); assert.equal(compile.result.infrastructure, false);
  await assert.rejects(async () => invokeStudent('student:save', { codes: { helper: 'tampered' } }), /읽기 전용/);
  const correct = 'public class Main { public static void main(String[] a){java.util.Scanner s=new java.util.Scanner(System.in);System.out.println(Helper.twice(s.nextInt()));} }';
  await invokeStudent('student:save', { codes: { main: correct }, selectedProblem: 'p' });
  assert.deepEqual((await invokeStudent('run:diagnose', { problemId: 'p' })).items, []);
  const timeline = await invokeStudent('student:timeline', { problemId: 'p' });
  assert.ok(timeline.some(entry => entry.kind === 'code' && entry.title === 'Main.java' && entry.text === correct));
  assert.equal((await invokeStudent('student:check', { problemId: 'p' })).result.passed, true);
  const run = await invokeStudent('student:run', { problemId: 'p', input: '8' }); assert.equal(run.result.stdout.trim(), '16');
  assert.equal((await invokeStudent('student:current')).progress.p.used, 2, '코드 실행은 확인 횟수를 사용하지 않음');
  const wrong = 'public class Main { public static void main(String[] a){System.out.println(999);} }';
  await invokeStudent('student:save', { codes: { main: wrong } });
  await invokeStudent('student:check', { problemId: 'p' });
  assert.equal((await invokeStudent('student:check', { problemId: 'p' })).availability.canCheck, false, '추가 확인까지 1회 사용');
  await invokeStudent('student:save', { codes: { main: correct } });
  const before = (await invokeStudent('student:current')).progress.p;
  const practice = await invokeStudent('student:check', { problemId: 'p' });
  assert.equal(practice.practice, true);
  assert.equal(practice.result.passed, true);
  assert.deepEqual((await invokeStudent('student:current')).progress.p, before, '연습 확인은 시도 기록, 정답 상태, 점수를 갱신하지 않는다');
  await invokeStudent('student:save', { codes: { main: wrong } });
  savePath = path.join(root, 'answer.classresult');
  const identity = { name: '통합 학생', className: '1', number: '1' };
  await invokeStudent('student:submit', { identity, workspaceId: workspace.id });
  const { session: uploaded } = await readSubmission(await fs.readFile(savePath));
  const student = uploaded.profile;
  assert.equal(student.name, identity.name);
  assert.notEqual(student.id, imported.profile.id);
  openPath = savePath;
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

test('워크스페이스 배포와 로그인 없는 학습, 제출자 확인, UUID별 결과 등록', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ct-workspace-submission-'));
  const original = path.join(dir, 'teacher.classworkspace');
  const other = path.join(dir, 'other.classworkspace');
  const course = path.join(dir, 'student.classworkspace');
  const result = path.join(dir, 'answer.classresult');
  const teacher = new Map(), handlers = new Map();
  let openPath, savePath = original, cancelSave = false, saveCalls = 0;
  const dialog = {
    showOpenDialog: async () => ({ canceled: false, filePaths: [openPath] }),
    showSaveDialog: async () => { saveCalls++; return { canceled: cancelSave, filePath: savePath }; },
    showMessageBox: async () => ({ response: 0 })
  };
  const api = map => ({ handle: (name, handler) => map.set(name, handler) });
  const invoke = (name, payload) => teacher.get(name)({}, payload);
  const study = (name, payload) => handlers.get(name)({}, payload);
  const workspaceApi = registerWorkspaceHandlers(api(teacher), dialog);
  registerGradebookHandlers(api(teacher), dialog, workspaceApi, () => ({ requireIsolation: true }));
  let learning = registerLearningHandlers(api(handlers), dialog, dir);
  t.after(async () => { learning.close(); await fs.rm(dir, { recursive: true, force: true }); });

  const created = await invoke('workspace:create');
  const { workspace } = created;
  assert.match(workspace.id, /^[0-9a-f-]{36}$/);
  const testCase = { id: 'public', type: 'console', visibility: 'public', weight: 1, required: true, input: '', expectedOutput: 'a' };
  workspace.lessons.push({ id: 'lesson', title: '수업', problems: [{ id: 'problem', title: '문제', description: '', type: 'console', points: 10,
    tests: [testCase, { ...testCase, id: 'private', visibility: 'private', expectedOutput: 'secret' }],
    files: [{ id: 'source', path: 'Main.java', content: 'start', readOnly: false }] }] });
  await invoke('workspace:save', { workspace, revision: created.revision });
  const originalBytes = await fs.readFile(original);
  await assert.rejects(invoke('workspace:publish'), /덮어쓸 수 없습니다/);
  assert.deepEqual(await fs.readFile(original), originalBytes);
  savePath = course;
  assert.equal((await invoke('workspace:publish')).path, course);
  openPath = course;
  await assert.rejects(invoke('workspace:open'), /학생용 배포 파일/);
  assert.deepEqual(study('student:profiles'), []);
  assert.deepEqual(study('student:workspaces'), []);
  openPath = original;
  await assert.rejects(study('student:import'), /학생용 수업 배포/);
  openPath = course;
  const imported = await study('student:import');
  assert.equal(imported.workspace.id, workspace.id);
  assert.deepEqual(imported.workspace.lessons[0].problems[0].tests.map(item => item.id), ['public']);
  assert.deepEqual(study('student:profiles'), []);
  await study('student:save', { codes: { source: '학생 작업' } });
  const beforeMissingIdentity = saveCalls;
  await assert.rejects(study('student:submit'), /이름·반·번호/);
  assert.equal(saveCalls, beforeMissingIdentity);
  const identity = { name: '새 학생', className: '2', number: '14' };
  savePath = result; cancelSave = true;
  assert.equal(await study('student:submit', { identity, workspaceId: workspace.id }), null);
  assert.deepEqual(study('student:profiles'), []);
  await assert.rejects(fs.access(result), { code: 'ENOENT' });

  learning.close();
  learning = registerLearningHandlers(api(handlers), dialog, dir);
  const [recent] = await study('student:workspaces');
  assert.equal((await study('student:open', recent)).codes.source, '학생 작업');
  cancelSave = false;
  const submitted = await study('student:submit', { identity, workspaceId: workspace.id });
  const archived = await readSubmission(await fs.readFile(result));
  assert.equal(submitted.path, result);
  assert.equal(archived.session.workspace.id, workspace.id);
  assert.equal(archived.session.codes.source, '학생 작업');
  assert.equal(archived.session.profile.name, identity.name);
  assert.notEqual(archived.session.profile.id, (await study('student:current')).profile.id);
  const secondPath = path.join(dir, 'second.classresult');
  savePath = secondPath;
  await study('student:submit', { identity, workspaceId: workspace.id });
  assert.equal((await readSubmission(await fs.readFile(secondPath))).session.profile.id, archived.session.profile.id);

  // A prior signed-in workspace stays separate and can be reopened from the local list.
  study('student:profile:select', archived.session.profile);
  openPath = course;
  await study('student:import');
  await study('student:save', { codes: { source: '이전 프로필의 작업' } });
  learning.close();
  learning = registerLearningHandlers(api(handlers), dialog, dir);
  const oldRecord = study('student:workspaces').find(item => item.ownerId === archived.session.profile.id);
  assert.equal((await study('student:open', oldRecord)).codes.source, '이전 프로필의 작업');

  savePath = other;
  const otherWorkspace = await invoke('workspace:create');
  assert.equal(otherWorkspace.workspace.title, workspace.title);
  assert.notEqual(otherWorkspace.workspace.id, workspace.id);
  openPath = result;
  const rejected = await invoke('teacher:import-results');
  assert.match(rejected[0].error, /선택한 워크스페이스/);
  assert.deepEqual((await invoke('teacher:gradebook')).records, []);
  openPath = original;
  await invoke('workspace:open');
  openPath = result;
  assert.equal((await invoke('teacher:import-results'))[0].id, submitted.id);
  assert.equal((await invoke('teacher:import-results'))[0].duplicate, true);
  const book = await invoke('teacher:gradebook');
  assert.equal(book.workspace.id, workspace.id);
  assert.equal(book.records.length, 1);
  assert.equal(book.records[0].profile.name, identity.name);
});
