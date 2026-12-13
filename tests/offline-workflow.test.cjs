const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
const { spawnSync } = require('node:child_process');
const { registerWorkspaceHandlers } = require('../electron/workspace-ipc.cjs');
const { registerLearningHandlers } = require('../electron/learning-ipc.cjs');
const { registerGradebookHandlers } = require('../electron/gradebook-ipc.cjs');
const { readSubmission } = require('../core/submission.cjs');
const classtimeFile = require('../core/classtime-file.cjs');
const { resolveJavaHome } = require('../core/runtime/java-home.cjs');
const hasJava = spawnSync('javac', ['-version'], { timeout: 5000, windowsHide: true }).status === 0;
const FAST = { N: 1 << 14, r: 8, p: 1 };
const identity = { name: '통합 학생', grade: '2', className: '1', number: '1' };

// The whole flow of docs/FILE_FORMAT.md: the teacher publishes a .classtime file, the student sets it up
// (name, grade, class, number, password), works in it, submits a signed .classresult, and the teacher's
// workspace verifies the signature and re-grades with the private tests.
test('교사 배포(.classtime) → 학생 설정·풀이·서명된 제출 → 교사 서명 확인·승인·재채점 → 복원', { skip: process.platform !== 'win32' ? 'Windows 실행 격리 통합 테스트' : !hasJava ? 'JDK 필요' : false }, async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ct-e2e-'));
  let openPath, savePath = path.join(root, 'teacher.classworkspace');
  const dialog = { showSaveDialog: async () => ({ canceled: false, filePath: savePath }),
    showOpenDialog: async () => ({ canceled: false, filePaths: [openPath] }), showMessageBox: async () => ({ response: 0 }) };
  const teacherHandlers = new Map(), studentHandlers = new Map();
  const teacherIpc = { handle: (name, handler) => teacherHandlers.set(name, handler) }, studentIpc = { handle: (name, handler) => studentHandlers.set(name, handler) };
  const invokeTeacher = (name, p) => teacherHandlers.get(name)({}, p), invokeStudent = (name, p) => studentHandlers.get(name)({}, p);
  // A full JDK (javac): the bundled one if present, else the one that owns `javac` on PATH. The `java` on
  // PATH can be a JRE without javac, so it is not asked. The `javac` on PATH can be Oracle's javapath shim,
  // so the engine's resolver finds its real home.
  const javaHome = require('node:fs').existsSync(path.resolve('vendor/jdk/bin/javac.exe')) ? path.resolve('vendor/jdk')
    : await (async () => { const where = spawnSync(process.platform === 'win32' ? 'where' : 'which', ['javac'], { encoding: 'utf8', windowsHide: true }).stdout.split(/\r?\n/)[0].trim();
      return where ? resolveJavaHome(where) : undefined; })();
  const toolchains = process.platform === 'win32' ? { jdk: javaHome, sandboxRoot: path.resolve('.runtime-test'), sandboxHelper: require('../scripts/build-sandbox.cjs').buildSandbox() } : {};
  const workspaceApi = registerWorkspaceHandlers(teacherIpc, dialog, () => toolchains); registerGradebookHandlers(teacherIpc, dialog, workspaceApi, () => toolchains);
  const created = await invokeTeacher('workspace:create'), workspace = created.workspace;
  workspace.lessons.push({ id: 'l', title: '기초', settings: {}, problems: [{ id: 'p', title: '두 배', type: 'console', description: '두 배를 출력하세요.', points: 10,
    settings: { attemptLimit: 3 }, files: [
      { id: 'main', path: 'Main.java', readOnly: false, content: 'public class Main { TODO }' },
      { id: 'helper', path: 'Helper.java', readOnly: true, content: 'public class Helper { public static int twice(int x){return x*2;} }' }],
    tests: [{ id: 't1', type: 'console', input: '3', expectedOutput: '6', weight: 1, required: true },
      { id: 't2', type: 'console', input: '5', expectedOutput: '10', weight: 1, required: true }] }] });
  let saved = await invokeTeacher('workspace:save', { workspace, revision: created.revision });
  const lessonFile = path.join(root, 'lesson.classtime');
  savePath = lessonFile; await invokeTeacher('workspace:publish');
  const published = classtimeFile.parse(await fs.readFile(lessonFile));
  assert.equal(published.header.state, 'fresh');
  assert.ok(published.header.recoveryKey, '워크스페이스 복구 공개 키가 들어 있음');
  assert.deepEqual(classtimeFile.readFresh(published).workspace.lessons[0].problems[0].tests.map(item => item.id), ['t1', 't2'], '모든 채점 테스트가 학생 파일에 들어감');

  let learning = registerLearningHandlers(studentIpc, dialog, root, () => toolchains, null, null, { kdf: FAST });
  t.after(async () => { await learning.close(); assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep)); await fs.rm(root, { recursive: true, force: true }); });
  openPath = lessonFile;
  const info = await invokeStudent('student:file', { op: 'choose' });
  assert.equal(info.state, 'fresh');
  const opened = await invokeStudent('student:file', { op: 'setup', path: info.path, identity, password: '123456' });
  assert.equal(opened.session.workspace.lessons[0].problems[0].tests.length, 2);
  assert.equal(opened.file.profile.name, identity.name);
  const live = await invokeStudent('run:diagnose', { problemId: 'p' });
  assert.ok(live.items.some(item => item.file === 'Main.java' && item.severity === 'error'), live.message);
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
  const missed = await invokeStudent('student:check', { problemId: 'p' });
  assert.equal(missed.result.passed, false);
  assert.ok(missed.result.details.some(detail => detail.expectedOutput === '6' && String(detail.stdout).includes('999')), '기본 피드백은 기대 출력과 실제 출력을 보여 준다');
  assert.equal((await invokeStudent('student:check', { problemId: 'p' })).availability.canCheck, false, '추가 확인까지 1회 사용');
  await invokeStudent('student:save', { codes: { main: correct } });
  const before = (await invokeStudent('student:current')).progress.p;
  const practice = await invokeStudent('student:check', { problemId: 'p' });
  assert.equal(practice.practice, true);
  assert.equal(practice.result.passed, true);
  assert.deepEqual((await invokeStudent('student:current')).progress.p, before, '연습 확인은 시도 기록, 정답 상태, 점수를 갱신하지 않는다');
  await invokeStudent('student:save', { codes: { main: wrong } });

  // Everything above lives in the student's file: close the app, open again with name and password.
  await learning.close();
  assert.ok(!(await fs.readFile(lessonFile)).includes(Buffer.from('println(999)')), '학습 파일의 코드는 암호화됨');
  learning = registerLearningHandlers(studentIpc, dialog, root, () => toolchains, null, null, { kdf: FAST });
  const [recent] = await invokeStudent('student:file', { op: 'recent' });
  assert.equal(recent.state, 'locked');
  await assert.rejects(invokeStudent('student:file', { op: 'login', path: recent.path, name: identity.name, password: 'wrong' }), /이름 또는 비밀번호/);
  const again = await invokeStudent('student:file', { op: 'login', path: recent.path, name: identity.name, password: '123456' });
  assert.match(again.session.codes.main, /999/);
  assert.equal(again.session.progress.p.used, 3);

  savePath = path.join(root, 'answer.classresult');
  await invokeStudent('student:submit', { workspaceId: workspace.id });
  const submission = await readSubmission(await fs.readFile(savePath));
  assert.equal(submission.session.profile.name, identity.name);
  assert.equal(submission.session.profile.grade, '2');
  assert.equal(submission.signer.id, again.file.profile.id, '제출은 학습 파일의 학생 키로 서명됨');
  openPath = savePath;
  await invokeTeacher('teacher:import-results'); let book = await invokeTeacher('teacher:gradebook');
  assert.equal(book.records[0].score, 0, '과거 정답 코드가 아닌 최신 999 출력 코드를 검증'); assert.equal(book.records[0].studentId, submission.session.profile.id, '새 학생은 바로 등록');
  assert.equal(book.records[0].signature, 'signed');
  assert.ok(book.students[0].publicKey, '처음 받은 학생 공개 키를 기록');
  assert.equal(book.records[0].status, 'verified');
  await invokeTeacher('teacher:import-results'); assert.equal((await invokeTeacher('teacher:gradebook')).records.length, 1);
  // Current criteria: every test now expects 999, so the latest (999) code scores full marks.
  for (const item of saved.workspace.lessons[0].problems[0].tests) item.expectedOutput = '999\n';
  saved = await invokeTeacher('workspace:save', { workspace: saved.workspace, revision: saved.revision });
  await invokeTeacher('teacher:regrade', { id: book.records[0].id, currentCriteria: true });
  assert.equal((await invokeTeacher('teacher:gradebook')).records[0].score, 10);
  assert.equal((await invokeTeacher('teacher:verification-history', { id: book.records[0].id })).length, 2);
  await invokeStudent('student:save', { codes: { main: 'new unsent work' } });
  const restored = await invokeStudent('student:restore'); assert.ok(restored.session.codes.main.includes('999'));
  const history = await invokeStudent('student:history'); assert.ok(history.some(s => s.reason === 'result-restore'));
});

test('배포 파일 보호, 학생 파일 다시 열기, 교사 비밀번호 재설정, 다른 키로 서명된 제출', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ct-workspace-submission-'));
  const original = path.join(dir, 'teacher.classworkspace');
  const other = path.join(dir, 'other.classworkspace');
  const course = path.join(dir, 'student.classtime');
  const result = path.join(dir, 'answer.classresult');
  const teacher = new Map(), handlers = new Map();
  let openPath, savePath = original, cancelSave = false, saveCalls = 0;
  const notices = [], revealed = [];
  const shell = { showItemInFolder: filename => revealed.push(filename) };
  const dialog = {
    showOpenDialog: async () => ({ canceled: false, filePaths: [openPath] }),
    showSaveDialog: async () => { saveCalls++; return { canceled: cancelSave, filePath: savePath }; },
    showMessageBox: async opts => { notices.push(opts); return { response: 0 }; }
  };
  const api = map => ({ handle: (name, handler) => map.set(name, handler) });
  const invoke = (name, payload) => teacher.get(name)({}, payload);
  const study = (name, payload) => handlers.get(name)({}, payload);
  const file = (op, payload = {}) => study('student:file', { op, ...payload });
  const workspaceApi = registerWorkspaceHandlers(api(teacher), dialog, undefined, null, undefined, null, null, shell);
  registerGradebookHandlers(api(teacher), dialog, workspaceApi, () => ({ requireIsolation: true }));
  let learning = registerLearningHandlers(api(handlers), dialog, dir, undefined, null, null, { kdf: FAST });
  t.after(async () => { await learning.close(); await fs.rm(dir, { recursive: true, force: true }); });

  const created = await invoke('workspace:create');
  const { workspace } = created;
  assert.match(workspace.id, /^[0-9a-f-]{36}$/);
  const testCase = { id: 'first', type: 'console', weight: 1, required: true, input: '', expectedOutput: 'a' };
  workspace.lessons.push({ id: 'lesson', title: '수업', problems: [{ id: 'problem', title: '문제', description: '', type: 'console', points: 10,
    tests: [testCase, { ...testCase, id: 'second', expectedOutput: 'b' }],
    files: [{ id: 'source', path: 'Main.java', content: 'start', readOnly: false }] }] });
  await invoke('workspace:save', { workspace, revision: created.revision });
  savePath = course;
  assert.equal((await invoke('workspace:publish')).path, course);
  openPath = course;
  await assert.rejects(invoke('workspace:open'), /학생용 수업 파일/);
  assert.deepEqual(await file('recent'), []);
  assert.equal(await file('info'), null);
  openPath = original;
  await assert.rejects(file('choose'), /작업 원본/);
  await assert.rejects(file('inspect', { path: course }), /수업 파일 열기/, '고르지 않은 경로는 열지 않음');
  openPath = course;
  const fresh = await file('choose');
  await assert.rejects(file('setup', { path: fresh.path, identity: { name: '새 학생', grade: '1', className: '2', number: '14' }, password: '12' }), /숫자 6자리/);
  const opened = await file('setup', { path: fresh.path, identity: { name: '새 학생', grade: '1', className: '2', number: '14' }, password: '111111' });
  assert.deepEqual(opened.session.workspace.lessons[0].problems[0].tests.map(item => item.id), ['first', 'second']);
  await study('student:save', { codes: { source: '학생 작업' } });

  // The teacher cannot publish over a student's file.
  savePath = course;
  await assert.rejects(invoke('workspace:publish'), /학생의 학습 파일에는 덮어쓸 수 없습니다/);

  savePath = result; cancelSave = true;
  assert.equal(await study('student:submit', { workspaceId: workspace.id }), null);
  await assert.rejects(fs.access(result), { code: 'ENOENT' });

  await learning.close();
  learning = registerLearningHandlers(api(handlers), dialog, dir, undefined, null, null, { kdf: FAST, shell });
  const [recent] = await file('recent');
  assert.equal(recent.path, course);
  const reopened = await file('login', { path: recent.path, name: '새 학생', password: '111111' });
  assert.equal(reopened.session.codes.source, '학생 작업');
  cancelSave = false;
  const submitted = await study('student:submit', { workspaceId: workspace.id });
  assert.deepEqual(revealed, [course, result]);
  assert.match(notices.find(notice => notice.message === '학생용 수업 파일을 만들었습니다').detail, /학생에게 공유/);
  assert.match(notices.at(-1).detail, /선생님께 보내면 제출이 완료/);
  const archived = await readSubmission(await fs.readFile(result));
  assert.equal(submitted.path, result);
  assert.equal(archived.session.workspace.id, workspace.id);
  assert.equal(archived.session.codes.source, '학생 작업');
  assert.equal(archived.session.profile.id, reopened.file.profile.id);
  await learning.close();

  // A forgotten password: the teacher's workspace resets it with its recovery key.
  await assert.rejects(invoke('teacher:student-file', { op: 'reset', password: '222222' }), /먼저 학생 파일/);
  openPath = original; await invoke('workspace:open');
  openPath = course;
  const student = await invoke('teacher:student-file', { op: 'open' });
  assert.equal(student.profile.name, '새 학생');
  await invoke('teacher:student-file', { op: 'reset', password: '222222' });
  learning = registerLearningHandlers(api(handlers), dialog, dir, undefined, null, null, { kdf: FAST });
  await assert.rejects(file('login', { path: course, name: '새 학생', password: '111111' }), /이름 또는 비밀번호/);
  assert.equal((await file('login', { path: course, name: '새 학생', password: '222222' })).session.codes.source, '학생 작업');

  // Another workspace with the same title does not take this workspace's submissions.
  savePath = other;
  const otherWorkspace = await invoke('workspace:create');
  assert.equal(otherWorkspace.workspace.title, workspace.title);
  assert.notEqual(otherWorkspace.workspace.id, workspace.id);
  openPath = course;
  await assert.rejects(invoke('teacher:student-file', { op: 'open' }), /지금 연 워크스페이스의 수업 파일이 아닙니다/);
  openPath = result;
  const rejected = await invoke('teacher:import-results');
  assert.match(rejected[0].error, /선택한 워크스페이스/);
  assert.deepEqual((await invoke('teacher:gradebook')).records, []);
  openPath = original;
  await invoke('workspace:open');
  openPath = result;
  assert.equal((await invoke('teacher:import-results'))[0].id, submitted.id);
  assert.equal((await invoke('teacher:import-results'))[0].duplicate, true);
  let book = await invoke('teacher:gradebook');
  assert.equal(book.workspace.id, workspace.id);
  assert.equal(book.records.length, 1);
  assert.equal(book.records[0].profile.name, '새 학생');
  assert.equal(book.records[0].signature, 'signed');
  assert.deepEqual(book.records[0].criteria, { mode: 'distributed', version: 2 });
  await assert.rejects(invoke('teacher:regrade', { id: submitted.id, currentCriteria: true, revision: 1 }), /다시 확인/);
  await invoke('teacher:regrade', { id: submitted.id, currentCriteria: true, revision: book.workspace.revision });
  book = await invoke('teacher:gradebook');
  assert.deepEqual(book.records[0].criteria, { mode: 'current', version: book.workspace.revision });

  // A submission for the same student ID signed with another key (made from another file) is recorded and flagged.
  const { createSubmission } = require('../core/submission.cjs');
  const crypto = require('node:crypto'), keys = crypto.generateKeyPairSync('ed25519');
  const forged = { id: archived.session.profile.id, publicKey: keys.publicKey.export({ format: 'der', type: 'spki' }).toString('base64'),
    sign: fields => classtimeFile.sign({ signingKey: keys.privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64') }, fields) };
  const copy = { ...archived.session, codes: { source: '다른 파일의 작업' } };
  const forgedPath = path.join(dir, 'forged.classresult');
  await fs.writeFile(forgedPath, (await createSubmission(copy, forged)).buffer);
  openPath = forgedPath;
  const [added] = await invoke('teacher:import-results');
  assert.equal(added.signature, 'key-changed');
  book = await invoke('teacher:gradebook');
  const flagged = book.records.find(record => record.id === added.id);
  assert.equal(flagged.signature, 'key-changed');
  assert.equal(flagged.studentId, archived.session.profile.id, '다른 키의 제출도 기록하되 표시한다');
});

test('Student opens an older lesson at startup or by file association and keeps the original', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ct-legacy-launch-'));
  const original = path.join(dir, 'older.classtime');
  const target = path.join(dir, 'converted.classtime');
  const sample = await fs.readFile(path.join(__dirname, '..', 'samples', 'ClassTime_5_languages.classtime'));
  await fs.writeFile(original, sample);
  const handlers = new Map(), events = [];
  let canceled = true, filePath = target;
  const dialog = { showSaveDialog: async () => ({ canceled, filePath }) };
  const learning = registerLearningHandlers({ handle: (name, handler) => handlers.set(name, handler) }, dialog, dir);
  t.after(async () => { await learning.close(); await fs.rm(dir, { recursive: true, force: true }); });
  const sender = { send: (...args) => events.push(args) };
  const invoke = payload => handlers.get('student:file')({ sender }, payload);

  assert.equal(learning.openPath(original), original);
  assert.equal(await invoke({ op: 'launch' }), null, 'Cancel leaves the source intact');
  await assert.rejects(fs.access(target), { code: 'ENOENT' });
  assert.equal(await invoke({ op: 'launch' }), null, 'The canceled request is consumed');

  canceled = false;
  filePath = original;
  learning.openPath(original);
  await assert.rejects(invoke({ op: 'launch' }), /원본 수업 파일을 보존/);
  assert.deepEqual(await fs.readFile(original), sample);
  filePath = target;
  assert.equal(learning.openPath(original), original);
  assert.deepEqual(events.at(-1), ['student:open-file', { path: original }]);
  assert.equal(await invoke({ op: 'launch', path: target }), null, 'The renderer cannot supply a new launch path');
  const opened = await invoke({ op: 'launch', path: original });
  assert.equal(opened.path, target);
  assert.equal(opened.state, 'fresh');
  assert.deepEqual(await fs.readFile(original), sample);
  const converted = classtimeFile.readFresh(classtimeFile.parse(await fs.readFile(target)));
  assert.equal(converted.workspace.lessons.flatMap(lesson => lesson.problems).length, 5);

  learning.openPath(target);
  assert.equal((await invoke({ op: 'launch' })).path, target, 'Modern file startup uses the original path');
});
