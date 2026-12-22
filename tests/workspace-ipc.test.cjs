'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { registerWorkspaceHandlers } = require('../electron/workspace-ipc.cjs');
const { createDistribution, readDistribution } = require('../core/package-engine.cjs');

test('선택한 경로에 첫 저장본부터 지정한 제목과 기본 정책을 저장한다', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'classtime-workspace-draft-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const destination = path.join(dir, '수업');
  const userData = path.join(dir, 'app-data');
  const handlers = new Map(), sender = {};
  let suggested, picks = 0;
  registerWorkspaceHandlers({ handle: (key, fn) => handlers.set(key, fn) }, {
    showSaveDialog: async options => { suggested = options.defaultPath; picks++; return { canceled: false, filePath: destination }; }
  }, undefined, userData);
  const invoke = (channel, payload, source = sender) => handlers.get(channel)({ sender: source }, payload);
  const selected = await invoke('workspace:create-path', { title: '파이썬: 기초' });
  assert.equal(selected, destination + '.classworkspace');
  assert.equal(suggested, '파이썬_ 기초.classworkspace');
  await assert.rejects(fs.access(selected), { code: 'ENOENT' });
  const draft = { path: selected, title: '  파이썬 기초  ', settings: { progression: 'sequential', language: 'python', attemptLimit: 0, partialCredit: false } };
  await assert.rejects(invoke('workspace:create', draft, {}), /저장 위치/);
  await assert.rejects(invoke('workspace:create', { ...draft, settings: { attemptLimit: -1 } }), /확인 횟수/);
  await assert.rejects(fs.access(selected), { code: 'ENOENT' });
  const created = await invoke('workspace:create', draft);
  assert.equal(created.revision, 1);
  assert.equal(created.workspace.title, '파이썬 기초');
  assert.deepEqual(created.workspace.settings, draft.settings);
  assert.equal(invoke('workspace:history')[0].reason, 'create');
  assert.equal(picks, 1, '생성할 때 두 번째 파일 선택 창을 띄우지 않음');
  assert.equal(await fs.stat(destination + '.classworkspace').then(stat => stat.isFile()), true);
  await assert.rejects(fs.access(destination + '.classworkspace.files'), { code: 'ENOENT' });
  await assert.rejects(fs.access(destination + '.classworkspace.backups'), { code: 'ENOENT' });
  assert.ok((await fs.readdir(require('../core/workspace-files.cjs').workspaceBackupDirectory(selected, userData))).length > 0);
  const bytes = await fs.readFile(selected);
  await invoke('workspace:create-path', { title: '다른 수업' });
  await assert.rejects(invoke('workspace:create', { ...draft, title: '다른 수업' }), { code: 'EEXIST' });
  assert.deepEqual(await fs.readFile(selected), bytes);
});

test('워크스페이스 IPC 생성·재열기·복원·취소·기존 파일 보호', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'classtime-workspace-ipc-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const filename = path.join(dir, '선생님.classworkspace');
  const userData = path.join(dir, 'app-data');
  const handlers = new Map(); let canceled = false, selected = filename;
  const ipc = { handle: (channel, handler) => handlers.set(channel, handler) };
  const dialog = { showSaveDialog: async () => ({ canceled, filePath: selected }),
    showOpenDialog: async () => ({ canceled, filePaths: [selected] }) };
  registerWorkspaceHandlers(ipc, dialog, undefined, userData);
  const invoke = (channel, payload) => handlers.get(channel)(null, payload);
  assert.throws(() => invoke('workspace:history'), /먼저/);
  const first = await invoke('workspace:create');
  const next = invoke('workspace:save', { workspace: { ...first.workspace, title: '수정' }, revision: first.revision });
  assert.equal(next.revision, 2);
  assert.equal((await invoke('workspace:open')).workspace.title, '수정');
  assert.equal(invoke('workspace:restore', { targetRevision: 1, revision: 2 }).workspace.title, '새 워크스페이스');
  const history = invoke('workspace:history');
  assert.equal(history.length, 3);
  assert.equal(history.find(item => item.revision === 2).outline.title, '수정');
  assert.equal(invoke('workspace:save', { workspace: { ...first.workspace, title: '직접' }, revision: history[0].revision, reason: 'manual' }).revision, 4);
  assert.equal(invoke('workspace:history')[0].reason, 'manual');
  assert.equal(invoke('workspace:save', { workspace: { ...first.workspace, title: '거절된 이유' }, revision: 4, reason: 'restore:1' }).revision, 5);
  assert.equal(invoke('workspace:history')[0].reason, 'save');
  const before = await fs.readFile(filename);
  await assert.rejects(invoke('workspace:create'), { code: 'EEXIST' });
  assert.deepEqual(await fs.readFile(filename), before);
  canceled = true;
  assert.equal(await invoke('workspace:open'), null);
  assert.equal(await invoke('workspace:create'), null);
  canceled = false; selected = path.join(dir, '손상.classworkspace');
  await fs.writeFile(selected, 'broken');
  await assert.rejects(invoke('workspace:open'));
  assert.equal(invoke('workspace:history').length, 5, '잘못된 파일 열기 후 기존 작업 유지');
});

test('교사용 실행 작업이 완료될 때까지 중복 실행과 중지가 유지된다', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'classtime-execution-ipc-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const filename = path.join(dir, '실행.classworkspace');
  const handlers = new Map();
  const ipc = { handle: (channel, handler) => handlers.set(channel, handler) };
  const dialog = { showSaveDialog: async () => ({ canceled: false, filePath: filename }) };
  let activeSignal, finishExecution, activeFiles, starts = 0;
  const fakeRunner = ({ signal, files }) => new Promise(resolve => {
    starts++; activeSignal = signal; activeFiles = files; finishExecution = resolve;
  });
  registerWorkspaceHandlers(ipc, dialog, () => ({}), null, { runProblem: fakeRunner, judge: fakeRunner });
  const invoke = (channel, payload) => handlers.get(channel)(null, payload);
  const created = await invoke('workspace:create');
  const workspace = structuredClone(created.workspace);
  workspace.lessons = [{ id: 'lesson', title: '수업', settings: {}, problems: [{
    id: 'problem', title: '실행 중단', type: 'console', description: '', points: 10, settings: {},
    files: [{ id: 'source', path: 'Main.java', content: 'public class Main {}', readOnly: false }],
    tests: []
  }] }];
  const saved = invoke('workspace:save', { workspace, revision: created.revision });
  assert.deepEqual(invoke('workspace:publish-check'), { revision: saved.revision, lessonCount: 1, problemCount: 1, issues: [{
    lessonId: 'lesson', problemId: 'problem', section: 'tests', message: '수업 → 실행 중단 → 채점 테스트 없음'
  }] });
  await assert.rejects(invoke('workspace:publish', { revision: created.revision }), /배포 범위를 다시 확인/);
  const request = { lessonId: 'lesson', problemId: 'problem', mode: 'run' };
  const referenceRequest = { ...request, mode: 'run-reference', input: '3' };
  const fallback = invoke('workspace:execute', referenceRequest);
  assert.equal(starts, 1);
  assert.deepEqual(activeFiles.map(file => file.content), ['public class Main {}'], '완성 코드가 없으면 시작 코드로 실행');
  finishExecution({ exitCode: 0, stdout: '' });
  await fallback;
  const running = invoke('workspace:execute', request);
  assert.equal(starts, 2);
  await assert.rejects(invoke('workspace:execute', request), /이미 실행 중/);
  assert.equal(invoke('workspace:stop'), true);
  assert.equal(activeSignal.aborted, true, '실행 중 중지 요청은 실제 실행의 AbortSignal에 전달');
  finishExecution({ exitCode: -1, canceled: true });
  assert.deepEqual(await running, { exitCode: -1, canceled: true });
  const restarted = invoke('workspace:execute', request);
  assert.equal(starts, 3, '실행이 끝나면 다음 실행 가능');
  finishExecution({ exitCode: 0, stdout: 'ok' });
  assert.deepEqual(await restarted, { exitCode: 0, stdout: 'ok' });

  const problem = workspace.lessons[0].problems[0];
  problem.files.push({ id: 'helper', path: 'Helper.java', content: 'class Helper {}', readOnly: true });
  problem.referenceCode = { source: 'public class Main { /* solution */ }' };
  const updated = invoke('workspace:save', { workspace, revision: saved.revision });
  const scopedCheck = { ...request, mode: 'check-reference', workspaceId: workspace.id, revision: updated.revision };
  await assert.rejects(invoke('workspace:execute', { ...scopedCheck, workspaceId: 'another' }), /워크스페이스가 바뀌었습니다/);
  await assert.rejects(invoke('workspace:execute', { ...scopedCheck, revision: saved.revision }), /워크스페이스가 바뀌었습니다/);
  const check = invoke('workspace:execute', scopedCheck);
  assert.deepEqual(activeFiles.map(file => file.content), [problem.referenceCode.source, problem.files[1].content]);
  finishExecution({ passed: true, details: [] });
  assert.equal((await check).passed, true);
  const referenceRun = invoke('workspace:execute', referenceRequest);
  assert.deepEqual(activeFiles.map(file => file.content), [problem.referenceCode.source, problem.files[1].content]);
  finishExecution({ exitCode: 0, stdout: '6\n' });
  await referenceRun;
  const normalRun = invoke('workspace:execute', request);
  assert.deepEqual(activeFiles, problem.files);
  finishExecution({ exitCode: 0, stdout: '' });
  await normalRun;
  const distribution = await createDistribution(workspace);
  const published = (await readDistribution(distribution.buffer)).workspace.lessons[0].problems[0];
  assert.equal(published.referenceCode, undefined);
  assert.deepEqual(published.files, problem.files);
});

test('배포 파일 쓰기가 실패하면 교사 저장소에 배포 기록을 남기지 않는다', async t => {
  const { DatabaseSync } = require('node:sqlite');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'classtime-failed-publish-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const filename = path.join(dir, '교사.classworkspace');
  const target = path.join(dir, '학생.classtime');
  let selected = filename;
  const handlers = new Map();
  registerWorkspaceHandlers({ handle: (name, handler) => handlers.set(name, handler) }, {
    showSaveDialog: async () => ({ canceled: false, filePath: selected })
  });
  const created = await handlers.get('workspace:create')();
  created.workspace.lessons = [{ id: 'lesson', title: '수업', settings: {}, problems: [{
    id: 'problem', title: '출력', description: '', type: 'console', points: 10, settings: {},
    files: [{ id: 'source', path: 'Main.java', content: 'class Main {}', readOnly: false }],
    tests: [{ id: 'test', type: 'console', input: '', expectedOutput: '', weight: 1, required: true }]
  }] }];
  handlers.get('workspace:save')(null, created);
  selected = target;
  const rename = fs.rename;
  t.mock.method(fs, 'rename', async (from, to) => {
    if (to === target) throw new Error('배포 파일 쓰기 실패');
    return rename(from, to);
  });
  await assert.rejects(handlers.get('workspace:publish')(), /배포 파일 쓰기 실패/);
  const db = new DatabaseSync(filename, { readOnly: true });
  try { assert.equal(db.prepare('SELECT count(*) AS count FROM deployments').get().count, 0); }
  finally { db.close(); }
});

test('외부 IDE Java/C#의 완성 코드는 실제 채점 프로젝트를 따르며 예상 출력용 단일 테스트와 전체 채점을 분리한다', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ct-external-reference-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const handlers = new Map();
  const requests = [];
  registerWorkspaceHandlers({ handle: (name, fn) => handlers.set(name, fn) }, {
    showSaveDialog: async () => ({ canceled: false, filePath: path.join(dir, 'teacher.classworkspace') })
  }, () => ({}), null, {
    judgeExternal: async options => {
      requests.push(options);
      return { passed: true, details: options.tests.map(test => ({ id: test.id, stage: 'run', exitCode: 0, stdout: '6\n', stderr: '', passed: true })) };
    },
    runProblem() { throw new Error('일반 런타임으로 실행하면 안 됩니다.'); }
  });
  const invoke = (channel, payload) => handlers.get(channel)(null, payload);
  const created = await invoke('workspace:create');
  const w = created.workspace;
  w.lessons = [{ id: 'l', title: '수업', settings: {}, problems: ['java','csharp'].map(language => ({
    id: language, title: language, description: '', points: 10, type: 'console', settings: { language }, externalIde: { enabled: true, projectName: 'Sample' },
    files: [{ id: language + '-f', path: language === 'java' ? 'Main.java' : 'Program.cs', content: 'STARTER', readOnly: false }],
    referenceCode: { [language + '-f']: 'TEACHER_ONLY' }, tests: [{ id: language + '-t', type: 'console', input: '3', expectedOutput: '6\n', weight: 1, required: true }]
  })) }];
  const saved = invoke('workspace:save', { workspace: w, revision: created.revision });
  for (const language of ['java','csharp']) {
    const request = { workspaceId: w.id, revision: saved.revision, lessonId: 'l', problemId: language };
    const result = await invoke('workspace:execute', { ...request, mode: 'run-reference', input: '3' });
    assert.equal(result.stdout, '6\n');
    const run = requests.at(-1);
    assert.equal(run.tests.length, 1); assert.equal(run.tests[0].compareOutput, false);
    assert.equal(run.tests[0].input, '3');
    const source = run.files.find(file => file.path === (language === 'java' ? 'src/Main.java' : 'Sample/Program.cs'));
    assert.equal(source.content, 'TEACHER_ONLY');
    assert.equal((await invoke('workspace:execute', { ...request, mode: 'check-reference' })).passed, true);
    assert.equal(requests.at(-1).tests[0].id, language + '-t');
    assert.equal(requests.at(-1).tests[0].expectedOutput, '6\n');
  }
  const published = (await readDistribution((await createDistribution(saved.workspace)).buffer)).workspace;
  assert.ok(published.lessons[0].problems.every(p => p.referenceCode === undefined && p.files[0].content === 'STARTER'));
  w.lessons[0].problems[1].files = []; delete w.lessons[0].problems[1].referenceCode;
  invoke('workspace:save', { workspace: w, revision: saved.revision });
  const template = invoke('workspace:project-template', { title: 'ConsoleApp', projectType: 'console' });
  assert.deepEqual(template.files.map(file => file.path), ['Program.cs']);
  const javaTemplate = invoke('workspace:project-template', { title: 'JavaApp', language: 'java', projectType: 'swing' });
  assert.equal(javaTemplate.mainClass, 'app.Main');
  assert.deepEqual(javaTemplate.files.map(file => file.path), ['app/Main.java', 'ui/MainFrame.java']);
  assert.match(javaTemplate.files[0].content, /package app;[\s\S]*new MainFrame/);
  assert.match(javaTemplate.files[1].content, /package ui;[\s\S]*extends JFrame/);
  const javaConsole = invoke('workspace:project-template', { title: 'JavaApp', language: 'java', projectType: 'console' });
  assert.deepEqual(javaConsole.files.map(file => file.path), ['Main.java']);
  assert.throws(() => invoke('workspace:project-template', { title: 'JavaApp', language: 'java', projectType: 'windows-forms' }), /템플릿/);
  const frameworkTemplate = invoke('workspace:project-template', { title: 'FormsApp', projectType: 'windows-forms', framework: 'v4.8' });
  assert.match(frameworkTemplate.files.find(file => file.path === 'App.config').content, /Version=v4\.8"/);
  const form = invoke('workspace:project-template', { title: 'Sample', projectType: 'windows-forms', formPath: 'Forms/Login.cs' });
  assert.deepEqual(form.files.map(file => file.path), ['Forms/Login.cs', 'Forms/Login.Designer.cs', 'Forms/Login.resx']);
  assert.match(form.files[0].content, /namespace Sample\.Forms/);
  assert.match(form.files[1].content, /partial class Login/);
  assert.throws(() => invoke('workspace:project-template', { title: 'Sample', projectType: 'windows-forms', formPath: '../Bad.cs' }), /폼 경로/);
  const files = invoke('workspace:external-starter-files', { workspaceId: w.id, lessonId: 'l', problemId: 'csharp' });
  assert.ok(files.some(file => file.path === 'Program.cs'));
  assert.ok(files.some(file => file.path === 'Form1.Designer.cs'));
  assert.ok(files.every(file => !file.path.endsWith('.csproj')));
  // Regression: the Java starter had literal "\n" text instead of line breaks, so it never compiled.
  w.lessons[0].problems[0].files = []; delete w.lessons[0].problems[0].referenceCode;
  const latest = invoke('workspace:save', { workspace: w, revision: invoke('workspace:history')[0].revision });
  const java = invoke('workspace:external-starter-files', { workspaceId: w.id, lessonId: 'l', problemId: 'java' });
  assert.deepEqual(java.map(file => file.path), ['Main.java']);
  assert.ok(!java[0].content.includes('\\n'));
  assert.match(java[0].content, /public class Main \{\n {4}public static void main/);
  w.lessons[0].problems[0].externalIde.java = { projectType: 'swing' };
  invoke('workspace:save', { workspace: w, revision: latest.revision });
  const swing = invoke('workspace:external-starter-files', { workspaceId: w.id, lessonId: 'l', problemId: 'java' });
  assert.deepEqual(swing.map(file => file.path), ['app/Main.java', 'ui/MainFrame.java']);
});

test('교사 편집 잠금은 다른 프로그램의 열기를 거부하고 정상 종료 후 해제한다', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ct-workspace-edit-lock-'));
  const file = path.join(dir, 'teacher.classworkspace'), other = path.join(dir, 'other.classworkspace');
  let selected = file;
  function instance() {
    const handlers = new Map();
    const api = registerWorkspaceHandlers({ handle: (name, handler) => handlers.set(name, handler) }, {
      showSaveDialog: async () => ({ canceled: false, filePath: selected }),
      showOpenDialog: async () => ({ canceled: false, filePaths: [selected] })
    });
    return { api, invoke: (name, data) => handlers.get(name)(null, data) };
  }
  const a = instance(), b = instance();
  t.after(async () => { a.api.close(); b.api.close(); await fs.rm(dir, { recursive: true, force: true }); });
  const first = await a.invoke('workspace:create');
  await assert.rejects(b.invoke('workspace:open'), { code: 'CLASSTIME_WORKSPACE_LOCKED' });
  assert.equal((await a.invoke('workspace:open')).workspace.id, first.workspace.id);
  selected = other;
  await a.invoke('workspace:create');
  selected = file;
  // A pending gradebook job may still own the first file, even after opening another.
  await assert.rejects(b.invoke('workspace:open'), { code: 'CLASSTIME_WORKSPACE_LOCKED' });
  a.api.close();
  assert.equal((await b.invoke('workspace:open')).workspace.id, first.workspace.id);
  const canonical = b.api.getFilename();
  const lock = canonical + '.ct-edit-lock';
  await fs.writeFile(lock, JSON.stringify({ token: 'replacement' }));
  assert.throws(() => b.invoke('workspace:save', first), { code: 'CLASSTIME_WORKSPACE_LOCKED' });
  b.api.close();
  assert.equal(JSON.parse(await fs.readFile(lock, 'utf8')).token, 'replacement');
  await assert.rejects(a.invoke('workspace:open'), { code: 'CLASSTIME_WORKSPACE_LOCKED' });
});
test('열기 실패 시 잠금을 해제하고 기존 열린 워크스페이스를 유지한다', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ct-workspace-lock-failure-'));
  const file = path.join(dir, 'teacher.classworkspace'), broken = path.join(dir, 'broken.classworkspace');
  let selected = file;
  const handlers = new Map();
  const api = registerWorkspaceHandlers({ handle: (name, handler) => handlers.set(name, handler) }, {
    showSaveDialog: async () => ({ canceled: false, filePath: selected }),
    showOpenDialog: async () => ({ canceled: false, filePaths: [selected] })
  });
  t.after(async () => { api.close(); await fs.rm(dir, { recursive: true, force: true }); });
  const saved = await handlers.get('workspace:create')();
  selected = broken; await fs.writeFile(broken, 'broken');
  await assert.rejects(handlers.get('workspace:open')());
  await assert.rejects(fs.access(broken + '.ct-edit-lock'), { code: 'ENOENT' });
  assert.equal(handlers.get('workspace:history')()[0].revision, saved.revision);
});

test('생성 실패 후 기존 워크스페이스가 유지되고 잠금 때문에 빈 파일이 생기지 않는다', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ct-create-locked-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const first = path.join(dir, 'first.classworkspace'), next = path.join(dir, 'next.classworkspace');
  const handlers = new Map();
  let selected = first;
  const api = registerWorkspaceHandlers({ handle: (key, fn) => handlers.set(key, fn) }, {
    showSaveDialog: async () => ({ canceled: false, filePath: selected })
  }, undefined, path.join(dir, 'app'));
  t.after(() => api.close());
  const invoke = (channel, payload) => handlers.get(channel)(null, payload);
  const saved = await invoke('workspace:create');
  selected = next;
  await fs.writeFile(next + '.ct-edit-lock', 'stale');
  await assert.rejects(invoke('workspace:create'), { code: 'CLASSTIME_WORKSPACE_LOCKED' });
  await assert.rejects(fs.stat(next), { code: 'ENOENT' });
  assert.equal(await fs.readFile(next + '.ct-edit-lock', 'utf8'), 'stale');
  assert.equal(invoke('workspace:history')[0].revision, saved.revision);
  await fs.unlink(next + '.ct-edit-lock');
  const created = await invoke('workspace:create');
  assert.notEqual(created.workspace.id, saved.workspace.id);
  api.close();
});

test('백업 선택 중 종료 보호 상태가 유지되고 취소·실패 후 해제된다', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ct-backup-busy-'));
  const filename = path.join(dir, 'teacher.classworkspace'), handlers = new Map();
  let finish, fail;
  const api = registerWorkspaceHandlers({ handle: (name, fn) => handlers.set(name, fn) }, {
    showSaveDialog: async () => ({ canceled: false, filePath: filename }),
    showOpenDialog: () => new Promise((resolve, reject) => { finish = resolve; fail = reject; })
  }, undefined, path.join(dir, 'app'));
  t.after(async () => { api.close(); await fs.rm(dir, { recursive: true, force: true }); });
  await handlers.get('workspace:create')();
  assert.equal(api.busyReason(), null);
  const backup = handlers.get('workspace:backup')();
  assert.match(api.busyReason(), /백업/);
  await assert.rejects(handlers.get('workspace:backup')(), /이미 진행/);
  finish({ canceled: true }); assert.equal(await backup, null);
  assert.equal(api.busyReason(), null);
  const failed = handlers.get('workspace:backup')();
  fail(new Error('device unavailable'));
  await assert.rejects(failed, /device unavailable/);
  assert.equal(api.busyReason(), null);
  assert.ok(await fs.stat(api.getFilename() + '.ct-edit-lock'));
});

test('배포 전 교사 완성 코드 실패 시 학생 파일과 배포 기록을 만들지 않는다', async t => {
  const { DatabaseSync } = require('node:sqlite');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ct-publish-preflight-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const filename=path.join(dir,'teacher.classworkspace'),target=path.join(dir,'student.classtime');
  let selected=filename, calls=0; const handlers=new Map();
  registerWorkspaceHandlers({handle:(name,handler)=>handlers.set(name,handler)},{
    showSaveDialog:async()=>({canceled:false,filePath:selected})
  },()=>({}),null,{judge:async({tests,files})=>{calls++;assert.equal(files[0].content,'teacher');return {available:true,passed:false,score:0,details:tests.map(t=>({id:t.id,passed:false,stdout:'wrong',exitCode:0}))};}});
  const created=await handlers.get('workspace:create')();
  created.workspace.lessons=[{id:'l',title:'수업',settings:{},problems:[{id:'p',title:'문제',description:'',type:'console',points:10,settings:{},files:[{id:'f',path:'Main.java',content:'starter',readOnly:false}],referenceCode:{f:'teacher'},tests:[{id:'t',type:'console',input:'',expectedOutput:'answer',weight:1,required:true}]}]}];
  handlers.get('workspace:save')(null,created);
  selected=target;
  await assert.rejects(handlers.get('workspace:publish')(),/통과 기준/);
  assert.equal(calls,2);await assert.rejects(fs.access(target),{code:'ENOENT'});
  const db=new DatabaseSync(filename,{readOnly:true});
  try{assert.equal(db.prepare('SELECT count(*) AS count FROM deployments').get().count,0);}finally{db.close();}
});

test('교사 배포 기록에만 원본 비공개 테스트와 사전 검증·환경 증거가 보존된다',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'ct-phase2-authority-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const filename=path.join(dir,'teacher.classworkspace'),target=path.join(dir,'student.classtime'),jdk=path.join(dir,'jdk');
  await fs.mkdir(path.join(jdk,'bin'),{recursive:true});await fs.mkdir(path.join(jdk,'lib'));
  for(const name of ['java','javac'])await fs.writeFile(path.join(jdk,'bin',name+(process.platform==='win32'?'.exe':'')),name);
  await fs.writeFile(path.join(jdk,'release'),'JAVA_VERSION="21"\n');await fs.writeFile(path.join(jdk,'lib','modules'),'runtime');
  let selected=filename,calls=0;const handlers=new Map();
  registerWorkspaceHandlers({handle:(name,handler)=>handlers.set(name,handler)},{showSaveDialog:async()=>({canceled:false,filePath:selected})},
    ()=>({jdk,selected:{java:{root:jdk,version:'21'}}}),null,{judge:async({tests,files})=>{
      calls++;assert.equal(files[0].content,'TEACHER_REFERENCE');assert.equal(tests.length,2);
      return {available:true,passed:true,score:10,runtime:{language:'java',version:'21'},details:tests.map(test=>({id:test.id,passed:true,stdout:test.expectedOutput,exitCode:0}))};
    }});
  const created=await handlers.get('workspace:create')();
  created.workspace.lessons=[{id:'l',title:'수업',settings:{},problems:[{id:'p',title:'문제',description:'',type:'console',points:10,settings:{},assessmentMode:'assignment',
    files:[{id:'f',path:'Main.java',content:'starter',readOnly:false}],referenceCode:{f:'TEACHER_REFERENCE'},teacherNotes:'TEACHER_NOTES',
    tests:[{id:'public',type:'console',input:'public',expectedOutput:'public',weight:1,required:true},{id:'private',type:'console',input:'PRIVATE_INPUT',expectedOutput:'PRIVATE_EXPECTED',weight:1,required:true,officialOnly:true}]}]}];
  handlers.get('workspace:save')(null,created);selected=target;
  const published=await handlers.get('workspace:publish')();
  assert.equal(calls,2);
  const cf=require('../core/classtime-file.cjs');
  const student=cf.readFresh(cf.parse(await fs.readFile(target)));
  const publicJson=JSON.stringify(student);
  for(const secret of ['TEACHER_REFERENCE','TEACHER_NOTES','PRIVATE_INPUT','PRIVATE_EXPECTED','teacherPreflight','teacherEnvironments'])assert.ok(!publicJson.includes(secret),secret);
  const {WorkspaceStore}=require('../core/workspace-store.cjs'),store=new WorkspaceStore(filename);
  try{
    const stored=store.deployment(published.manifest.id,published.manifest.contentHash);
    assert.equal(stored.workspace.lessons[0].problems[0].tests[1].expectedOutput,'PRIVATE_EXPECTED');
    assert.equal(stored.manifest.teacherPreflight.results[0].runs,2);
    assert.equal(stored.manifest.teacherEnvironments.p.status,'recorded');
    assert.match(stored.manifest.teacherEnvironments.p.fingerprint,/^[a-f0-9]{64}$/);
  }finally{store.close();}
});

test('강제 종료로 남은 편집 잠금은 사용자가 동의하면 풀고 이어서 열며 취소하면 그대로 둔다', async t => {
  const { spawnSync } = require('node:child_process');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ct-workspace-abandoned-'));
  const file = path.join(dir, 'teacher.classworkspace'), userData = path.join(dir, 'app');
  const questions = []; let answer = 1;
  const handlers = new Map();
  const api = registerWorkspaceHandlers({ handle: (name, handler) => handlers.set(name, handler) }, {
    showSaveDialog: async () => ({ canceled: false, filePath: file }),
    showOpenDialog: async () => ({ canceled: false, filePaths: [file] }),
    showMessageBox: async options => { questions.push(options); return { response: answer }; }
  }, undefined, userData);
  t.after(async () => { api.close(); await fs.rm(dir, { recursive: true, force: true }); });
  const created = await handlers.get('workspace:create')();
  const lock = api.getFilename() + '.ct-edit-lock';
  api.close();
  const crash = recordDir => assert.equal(spawnSync(process.execPath, ['-e',
    "new (require(process.argv[1]).WorkspaceEditLocks)({ recordDir: process.argv[3] }).acquire(process.argv[2]); process.exit(24);",
    require.resolve('../core/workspace-edit-lock.cjs'), file, recordDir],
  { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, windowsHide: true }).status, 24);

  // A lock made on another PC is never offered for release.
  crash(path.join(dir, 'other-pc'));
  await assert.rejects(handlers.get('workspace:open')(), { code: 'CLASSTIME_WORKSPACE_LOCKED' });
  assert.equal(questions.length, 0);
  await fs.unlink(lock);

  crash(path.join(userData, 'workspace-edit-locks'));
  const before = await fs.readFile(lock, 'utf8');
  assert.equal(await handlers.get('workspace:open')(), null);
  assert.equal(await fs.readFile(lock, 'utf8'), before);
  assert.equal(api.hasOpenWorkspace(), false);
  assert.equal(api.busyReason(), null);
  assert.equal(questions[0].buttons[questions[0].cancelId], '취소');
  assert.equal(questions[0].defaultId, questions[0].cancelId);
  assert.match(questions[0].detail, /teacher\.classworkspace/);

  answer = 0;
  assert.equal((await handlers.get('workspace:open')()).workspace.id, created.workspace.id);
  assert.equal(questions.length, 2);
  assert.notEqual(await fs.readFile(lock, 'utf8'), before);
  api.close();
  await assert.rejects(fs.access(lock), { code: 'ENOENT' });
});
