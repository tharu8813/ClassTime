'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const { execFileSync } = require('node:child_process');
const { normalizeWorkspace, createWorkspace, normalizeExternalIde } = require('../core/workspace.cjs');
const { buildProject, materializeProject } = require('../core/external-ide/project.cjs');
const { detectEclipse, detectVisualStudio } = require('../core/external-ide/ide-detect.cjs');
const { createExternalIdeService, safeName } = require('../electron/external-ide-ipc.cjs');
const { parseImportResult, zipStore, pluginJars, compileImportPlugin, findJavac } = require('../core/external-ide/eclipse-import.cjs');
const { coachBounds } = require('../core/external-ide/coach-layout.cjs');

function tempDir(t, prefix = 'ct-extide-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => { assert.ok(path.resolve(dir).startsWith(path.resolve(os.tmpdir()) + path.sep)); fs.rmSync(dir, { recursive: true, force: true }); });
  return dir;
}
// A minimal valid JAR (zip local-file header is all normalizeWorkspace checks).
const JAR = Buffer.from('504b0304' + '00'.repeat(26), 'hex').toString('base64');
function sample({ javaFiles, csharpFiles, javaIde = {}, csharpIde = {} } = {}) {
  const w = createWorkspace('대회 연습');
  w.libraries = [{ id: 'lib1', name: 'mysql-connector-java-8.0.16.jar', data: JAR }];
  w.lessons = [{ id: 'l1', title: '1교시', settings: {}, problems: [
    { id: 'pjava', title: '회원 관리', description: '', type: 'console', points: 10, settings: { language: 'java' }, libraryIds: ['lib1'], tests: [],
      externalIde: { enabled: true, projectName: '회원관리', ...javaIde },
      files: javaFiles ?? [{ id: 'f1', path: 'jdbc/DBManager.java', readOnly: false, content: 'package jdbc;\npublic class DBManager {}\n' }] },
    { id: 'pcs', title: 'Member App', description: '', type: 'console', points: 10, settings: { language: 'csharp' }, tests: [],
      externalIde: { enabled: true, projectName: 'MemberApp', ...csharpIde }, files: csharpFiles ?? [] }
  ] }];
  const ws = normalizeWorkspace(w);
  return { ws, lesson: ws.lessons[0], java: ws.lessons[0].problems[0], cs: ws.lessons[0].problems[1] };
}
const file = (project, p) => project.files.find(f => f.path === p)?.data;

test('외부 IDE 옵션은 기본값을 채우고 잘못된 값과 지원하지 않는 언어를 거부한다', () => {
  assert.deepEqual(normalizeExternalIde({ enabled: true }), { enabled: true, editInClassTime: false, projectName: '',
    java: { compliance: 12, windowBuilder: true }, csharp: { framework: 'v4.7.2', efModel: 'student' }, database: { engine: 'none', name: '' } });
  assert.equal(normalizeExternalIde(undefined), undefined);
  assert.throws(() => normalizeExternalIde({ enabled: true, projectName: '1st project' }), /프로젝트 이름/);
  assert.throws(() => normalizeExternalIde({ enabled: true, csharp: { framework: 'v3.5' } }), /Visual Studio/);
  assert.throws(() => normalizeExternalIde({ enabled: true, database: { engine: 'oracle' } }), /DB/);
  assert.equal(normalizeExternalIde({ enabled: true, projectName: '회원_관리2' }).projectName, '회원_관리2');
  const w = createWorkspace('x');
  w.lessons = [{ id: 'l', title: 'l', settings: {}, problems: [{ id: 'p', title: 'p', description: '', type: 'console', points: 1, settings: { language: 'python' }, tests: [], files: [], externalIde: { enabled: true } }] }];
  assert.throws(() => normalizeWorkspace(w), /Java\(Eclipse\)와 C#\(Visual Studio\)/);
  w.lessons[0].problems[0].externalIde.enabled = false;
  assert.equal(normalizeWorkspace(w).lessons[0].problems[0].externalIde.enabled, false, '꺼진 옵션은 다른 언어에도 저장 가능');
  const { java } = sample();
  assert.equal(java.externalIde.projectName, '회원관리', '저장·불러오기 후에도 유지');
});

test('Java 문제는 라이브러리·준수 수준·UTF-8 인코딩이 들어간 Eclipse 프로젝트가 된다', () => {
  const { ws, lesson, java } = sample();
  const project = buildProject({ workspace: ws, lesson, problem: java, sources: java.files });
  assert.equal(project.kind, 'eclipse'); assert.equal(project.name, '회원관리'); assert.equal(project.open, '.');
  assert.match(file(project, '.project'), /<name>회원관리<\/name>[\s\S]*org\.eclipse\.jdt\.core\.javanature/);
  const classpath = file(project, '.classpath');
  assert.match(classpath, /StandardVMType\/JavaSE-12"/); assert.match(classpath, /kind="src" path="src"/);
  assert.match(classpath, /kind="lib" path="lib\/mysql-connector-java-8\.0\.16\.jar"/); assert.match(classpath, /kind="output" path="bin"/);
  assert.match(file(project, '.settings/org.eclipse.jdt.core.prefs'), /compiler\.compliance=12\n[\s\S]*compiler\.release=enabled/);
  assert.equal(file(project, '.settings/org.eclipse.core.resources.prefs'), 'eclipse.preferences.version=1\nencoding/<project>=UTF-8\n');
  assert.equal(file(project, 'src/jdbc/DBManager.java'), 'package jdbc;\npublic class DBManager {}\n');
  assert.deepEqual(file(project, 'lib/mysql-connector-java-8.0.16.jar'), Buffer.from(JAR, 'base64'));
  const old = sample({ javaIde: { java: { compliance: 8 } } });
  const java8 = buildProject({ workspace: old.ws, lesson: old.lesson, problem: old.java, sources: old.java.files });
  assert.match(file(java8, '.classpath'), /JavaSE-1\.8"/); assert.match(file(java8, '.settings/org.eclipse.jdt.core.prefs'), /compliance=1\.8/);
  assert.doesNotMatch(file(java8, '.settings/org.eclipse.jdt.core.prefs'), /release=enabled/);
});

test('C# 문제는 Visual Studio WinForms(.NET Framework) 솔루션이 되고 교사 파일이 기본 템플릿보다 우선한다', () => {
  const empty = sample();
  const project = buildProject({ workspace: empty.ws, lesson: empty.lesson, problem: empty.cs, sources: [] });
  assert.equal(project.kind, 'visualstudio'); assert.equal(project.open, 'MemberApp.sln');
  const csproj = file(project, 'MemberApp/MemberApp.csproj');
  assert.match(csproj, /<TargetFrameworkVersion>v4\.7\.2<\/TargetFrameworkVersion>/); assert.match(csproj, /<OutputType>WinExe<\/OutputType>/);
  assert.match(csproj, /<Compile Include="Form1\.cs">\r\n      <SubType>Form<\/SubType>/);
  assert.match(csproj, /<Compile Include="Form1\.Designer\.cs">\r\n      <DependentUpon>Form1\.cs<\/DependentUpon>/);
  assert.match(csproj, /<Compile Include="Properties\\AssemblyInfo\.cs" \/>/); assert.match(csproj, /<None Include="App\.config" \/>/);
  assert.match(csproj, /<Reference Include="System\.Windows\.Forms" \/>/);
  assert.ok(file(project, 'MemberApp/Program.cs').startsWith('\uFEFF'), 'C# 소스는 VS처럼 BOM'); assert.match(file(project, 'MemberApp/Program.cs'), /\r\n/);
  assert.match(file(project, 'MemberApp/Program.cs'), /namespace MemberApp/);
  const withPackage = buildProject({ workspace: empty.ws, lesson: empty.lesson,
    problem: { ...empty.cs, nugetPackages: [{ id: 'Newtonsoft.Json', version: '13.0.3' }] }, sources: [] });
  assert.match(file(withPackage, 'MemberApp/MemberApp.csproj'), /<PackageReference Include="Newtonsoft\.Json" Version="13\.0\.3" \/>/);
  const sln = file(project, 'MemberApp.sln');
  assert.match(sln, /"MemberApp", "MemberApp\\MemberApp\.csproj", "\{[0-9A-F-]{36}\}"/);
  assert.equal(buildProject({ workspace: empty.ws, lesson: empty.lesson, problem: empty.cs, sources: [] }).files.find(f => f.path.endsWith('.sln')).data, sln, 'GUID는 다시 만들어도 같다');

  const custom = sample({ csharpIde: { csharp: { framework: 'v4.8' } }, csharpFiles: [
    { id: 'c1', path: 'Form1.cs', readOnly: false, content: 'namespace MemberApp { public partial class Form1 : System.Windows.Forms.Form { /* teacher */ public Form1() { InitializeComponent(); } } }' },
    { id: 'c2', path: 'Forms/Login.cs', readOnly: false, content: 'class Login {}' }, { id: 'c3', path: 'Forms/Login.Designer.cs', readOnly: false, content: 'partial class Login {}' },
    { id: 'c4', path: 'Forms/Login.resx', readOnly: false, content: '<root/>' }] });
  const p2 = buildProject({ workspace: custom.ws, lesson: custom.lesson, problem: custom.cs, sources: custom.cs.files });
  assert.match(file(p2, 'MemberApp/Form1.cs'), /teacher/);
  const csproj2 = file(p2, 'MemberApp/MemberApp.csproj');
  assert.match(csproj2, /v4\.8</); assert.match(file(p2, 'MemberApp/App.config'), /sku="\.NETFramework,Version=v4\.8"/);
  assert.match(csproj2, /<Compile Include="Forms\\Login\.Designer\.cs">\r\n      <DependentUpon>Login\.cs<\/DependentUpon>/);
  assert.match(csproj2, /<EmbeddedResource Include="Forms\\Login\.resx">\r\n      <DependentUpon>Login\.cs<\/DependentUpon>/);
});

test('프로젝트 폴더의 기존 파일은 덮어쓰지 않고 폴더 밖 경로는 거부한다', async t => {
  const dir = tempDir(t);
  const { ws, lesson, java } = sample();
  const project = buildProject({ workspace: ws, lesson, problem: java, sources: java.files });
  const first = await materializeProject(project, dir);
  assert.equal(first.written.length, project.files.length);
  fs.writeFileSync(path.join(dir, 'src', 'jdbc', 'DBManager.java'), 'student work');
  const second = await materializeProject(project, dir);
  assert.deepEqual(second.written, []); assert.equal(fs.readFileSync(path.join(dir, 'src', 'jdbc', 'DBManager.java'), 'utf8'), 'student work');
  await assert.rejects(materializeProject({ files: [{ path: '../escape.txt', data: 'x' }], open: '.' }, dir), /경로 오류/);
  assert.throws(() => buildProject({ workspace: ws, lesson, problem: java, sources: [{ path: '../x.java', content: '' }] }), /잘못된 파일 경로/);
});

test('외부 IDE 열기: 학생별 폴더에 만들고 IDE를 실행하며 Eclipse는 가져오기 안내를 준다', async t => {
  const root = tempDir(t), launches = [];
  let vs = { found: true, devenv: 'C:\\VS\\devenv.exe', problems: [] }, eclipse = { found: true, exe: 'C:\\eclipse\\eclipse.exe', problems: ['WindowBuilder가 설치되어 있지 않습니다.'] };
  const service = createExternalIdeService({ userData: path.join(root, 'data'), documents: path.join(root, 'docs'), launch: (exe, args) => launches.push([exe, ...args]),
    detect: { visualStudio: async () => vs, eclipse: () => eclipse } });
  const { ws, lesson, java, cs } = sample();
  const owner = '1반 3번 홍길동';
  const opened = await service.open({ owner, workspace: ws, lesson, problem: java, sources: java.files });
  const expectedBase = path.join(root, 'docs', 'ClassTime', 'Projects', owner, `대회 연습-${ws.id.slice(0, 8)}`);
  assert.equal(opened.root, path.join(expectedBase, 'eclipse-workspace', '회원관리'));
  assert.deepEqual(launches[0], ['C:\\eclipse\\eclipse.exe', '-data', path.join(expectedBase, 'eclipse-workspace')]);
  assert.equal(opened.launched, true); assert.equal(opened.guide.length, 5); assert.match(opened.guide[2], new RegExp(opened.root.replace(/\\/g, '\\\\')));
  assert.equal(opened.warnings[0], 'WindowBuilder가 설치되어 있지 않습니다.');
  assert.match(opened.warnings[1], /자동으로 열지 못했습니다/);
  assert.ok(fs.existsSync(path.join(opened.root, '.classtime')));
  const again = await service.open({ owner, workspace: ws, lesson, problem: java, sources: [{ path: 'jdbc/DBManager.java', content: 'changed' }] });
  assert.equal(again.written, 0); assert.equal(fs.readFileSync(path.join(opened.root, 'src', 'jdbc', 'DBManager.java'), 'utf8'), 'package jdbc;\npublic class DBManager {}\n');
  // Another problem that reuses the project name must not take over the folder.
  const clash = structuredClone(java); clash.id = 'other';
  await assert.rejects(service.open({ owner, workspace: ws, lesson, problem: clash, sources: [] }), /다른 문제의 폴더/);

  const vsOpen = await service.open({ owner, workspace: ws, lesson, problem: cs, sources: [] });
  assert.equal(vsOpen.open, path.join(expectedBase, 'MemberApp', 'MemberApp.sln'));
  assert.deepEqual(launches.at(-1), ['C:\\VS\\devenv.exe', vsOpen.open]); assert.deepEqual(vsOpen.guide, []);

  vs = { found: false, problems: ['Visual Studio가 설치되어 있지 않습니다.'] };
  const strange = path.join(root, 'docs2');
  const noVs = createExternalIdeService({ userData: path.join(root, 'data'), documents: strange, launch: () => assert.fail('실행하면 안 됨'), detect: { visualStudio: async () => vs, eclipse: () => eclipse } });
  const folderOnly = await noVs.open({ owner, workspace: ws, lesson, problem: cs, sources: [] });
  assert.equal(folderOnly.launched, false); assert.match(folderOnly.warnings[0], /Visual Studio를 찾지 못해/);
  // A folder ClassTime did not create is never written into.
  const foreign = path.join(strange, 'ClassTime', 'Projects', owner, `대회 연습-${ws.id.slice(0, 8)}`, 'eclipse-workspace', '회원관리');
  fs.mkdirSync(foreign, { recursive: true }); fs.writeFileSync(path.join(foreign, 'mine.txt'), 'x');
  await assert.rejects(noVs.open({ owner, workspace: ws, lesson, problem: java, sources: [] }), /ClassTime이 만들지 않은 폴더/);
  assert.equal(safeName('a/b:c*?"<>|.'), 'a b c'); assert.equal(safeName('CON'), 'ClassTime');
});

test('Eclipse 자동 가져오기: 플러그인이 준비되면 표시 파일을 남기고, 실패 결과면 안내로 돌아간다', async t => {
  const root = tempDir(t), launches = [], notices = [], coaches = [];
  const service = createExternalIdeService({ userData: path.join(root, 'data'), documents: path.join(root, 'docs'),
    launch: (exe, args) => launches.push([exe, ...args]), coach: info => coaches.push(info),
    detect: { visualStudio: async () => ({ found: false, problems: [] }), eclipse: () => ({ found: true, exe: 'C:\\eclipse\\eclipse.exe', problems: [] }) },
    prepareEclipse: async () => ({ ok: true, clean: true }) });
  const { ws, lesson, java } = sample();
  const opened = await service.open({ owner: '학생', workspace: ws, lesson, problem: java, sources: java.files, notify: update => notices.push(update) });
  assert.equal(opened.importing, true); assert.deepEqual(opened.guide, []);
  assert.deepEqual(launches[0], ['C:\\eclipse\\eclipse.exe', '-data', opened.eclipseWorkspace, '-clean']);
  assert.equal(fs.readFileSync(path.join(opened.eclipseWorkspace, '.classtime-import'), 'utf8'), opened.root);
  fs.mkdirSync(path.join(opened.eclipseWorkspace, '.metadata', '.plugins', 'org.eclipse.core.resources', '.projects', '회원관리'), { recursive: true });
  await new Promise(resolve => setTimeout(resolve, 700));
  assert.equal(notices.at(-1)?.imported, true); assert.equal(coaches.length, 0);
  const failed = await service.open({ owner: '다른학생', workspace: ws, lesson, problem: java, sources: java.files, notify: update => notices.push(update) });
  fs.writeFileSync(path.join(failed.eclipseWorkspace, '.classtime-import-result'), 'error\n프로젝트를 열 수 없습니다.\n');
  await new Promise(resolve => setTimeout(resolve, 700));
  assert.equal(notices.at(-1)?.imported, false); assert.equal(notices.at(-1)?.watchId, failed.root);
  assert.equal(coaches.at(-1)?.ide, 'eclipse'); assert.match(coaches.at(-1).steps[2], /다른학생/);
});

test('이미 등록된 Eclipse 프로젝트는 다시 가져오지 않고, EF 모델 안내는 문제마다 한 번이다', async t => {
  const root = tempDir(t), coaches = [];
  const detect = { visualStudio: async () => ({ found: true, devenv: 'C:\\VS\\devenv.exe', problems: [] }), eclipse: () => ({ found: true, exe: 'C:\\eclipse\\eclipse.exe', problems: [] }) };
  let prepares = 0;
  const service = createExternalIdeService({ userData: path.join(root, 'data'), documents: path.join(root, 'docs'), launch: () => {}, coach: info => coaches.push(info),
    detect, prepareEclipse: async () => { prepares += 1; return { ok: true, clean: false }; } });
  const { ws, lesson, java, cs } = sample();
  const first = await service.open({ owner: '학생', workspace: ws, lesson, problem: java, sources: java.files });
  fs.mkdirSync(path.join(first.eclipseWorkspace, '.metadata', '.plugins', 'org.eclipse.core.resources', '.projects', '회원관리'), { recursive: true });
  const again = await service.open({ owner: '학생', workspace: ws, lesson, problem: java, sources: java.files });
  assert.equal(prepares, 1); assert.equal(again.imported, true); assert.equal(again.importing, false); assert.deepEqual(again.guide, []);
  // The default non-DB problem must not display or consume its one-time EF guide.
  assert.equal(cs.externalIde.database.engine, 'none');
  await service.open({ owner: '교사 미리보기', workspace: ws, lesson, problem: cs, sources: [] });
  await service.open({ owner: '학생', workspace: ws, lesson, problem: cs, sources: [] });
  assert.equal(coaches.length, 0);
  cs.externalIde.database = { engine: 'mssql', name: 'Member' };
  await service.open({ owner: '학생', workspace: ws, lesson, problem: cs, sources: [] });
  await service.open({ owner: '학생', workspace: ws, lesson, problem: cs, sources: [] });
  assert.equal(coaches.filter(item => item.ide === 'visualstudio').length, 1);
  assert.match(coaches[0].steps[3], /Member/);
  const provided = sample({ csharpIde: { csharp: { efModel: 'provided' }, database: { engine: 'mssql', name: 'Member' } } });
  const quiet = createExternalIdeService({ userData: path.join(root, 'data2'), documents: path.join(root, 'docs'), launch: () => {}, coach: info => coaches.push(info), detect, prepareEclipse: async () => ({ ok: false }) });
  await quiet.open({ owner: '학생', workspace: provided.ws, lesson: provided.lesson, problem: provided.cs, sources: [] });
  assert.equal(coaches.filter(item => item.ide === 'visualstudio').length, 1);
  const mysql = sample({ csharpIde: { database: { engine: 'mysql', name: 'Shop' } } });
  await quiet.open({ owner: '교사 미리보기', workspace: mysql.ws, lesson: mysql.lesson, problem: mysql.cs, sources: [] });
  assert.equal(coaches.filter(item => item.ide === 'visualstudio').length, 2);
  assert.match(coaches.at(-1).steps[3], /MySQL.*Shop/);
  assert.doesNotMatch(coaches.at(-1).steps[3], /SQLEXPRESS/);
});

test('학생 IDE 편집: 실시간 반영, 종료 직전 수정의 최종 저장, 정리 후 제출·재열기, 제외 파일 보관', async t => {
  const root = tempDir(t);
  const { ws, java } = sample();
  const lessonFile = path.join(root, 'lesson.classtime'), submission = path.join(root, 'submission.classresult');
  const lessonFormat = require('../core/classtime-file.cjs');
  fs.writeFileSync(lessonFile, lessonFormat.encodeFresh({ workspace: ws,
    distribution: { id: 'test-dist', contentHash: 'a'.repeat(64), metadata: { workspaceId: ws.id, contentVersion: 1 } } }));
  let child, editorRunning = false;
  const service = createExternalIdeService({ userData: root, documents: root,
    launch: async () => (child = { pid: 42, exitCode: null, signalCode: null }), isEditorRunning: async () => editorRunning,
    detect: { visualStudio: async () => ({ found: false }), eclipse: () => ({ found: true, exe: 'eclipse.exe' }) },
    prepareEclipse: async () => ({ ok: false }) });
  const handlers = new Map(), updates = [];
  const event = { sender: { isDestroyed: () => false, send(channel, update) { if (channel === 'student:project-sync') updates.push(update); } } };
  const dialog = { showSaveDialog: async () => ({ filePath: submission }), showMessageBox: async () => ({ response: 0 }) };
  const learning = require('../electron/learning-ipc.cjs').registerLearningHandlers({ handle: (name, handler) => handlers.set(name, handler) },
    dialog, root, undefined, service, null, { kdf: { N: 1 << 14, r: 8, p: 1 } });
  t.after(() => learning.close());
  const invoke = (name, payload) => handlers.get(name)(event, payload);
  async function waitFor(match) {
    const end = Date.now() + 7000;
    do {
      const found = updates.find(match);
      if (found) return found;
      await new Promise(resolve => setTimeout(resolve, 20));
    } while (Date.now() < end);
    assert.fail('IDE 동기화 이벤트를 받지 못했습니다.');
  }
  learning.allow(lessonFile);
  await invoke('student:file', { op: 'setup', path: lessonFile, identity: { name: '테스트', grade: '1', className: '1', number: '1' }, password: '123456' });
  const open = () => invoke('student:external-ide', { problemId: java.id });
  const started = await open();
  assert.equal(started.editing, true);
  await assert.rejects(open(), /IDE에서 작업을 저장/);
  await assert.rejects(invoke('student:check', { problemId: java.id }), /IDE에서 작업을 저장/);
  const source = path.join(started.root, 'src', 'jdbc', 'DBManager.java');
  fs.writeFileSync(source, 'package jdbc; public class DBManager { int realtime; }');
  await waitFor(update => update.live?.some(file => file.content.includes('realtime')));
  editorRunning = true;
  child.exitCode = 0;
  await new Promise(resolve => setTimeout(resolve, 1600));
  assert.equal(updates.some(update => update.finished), false);
  const latest = 'package jdbc; public class DBManager { int lastEdit; }';
  fs.writeFileSync(source, latest);
  fs.writeFileSync(path.join(started.root, 'src', 'Added.java'), 'class Added {}');
  editorRunning = false;
  const finished = await waitFor(update => update.finished);
  assert.equal(finished.cleaned, true, finished.error);
  assert.equal(fs.existsSync(started.root), false);
  const locked = lessonFormat.parse(fs.readFileSync(lessonFile));
  const data = lessonFormat.decrypt(locked, await lessonFormat.unlockWithPassword(locked, '테스트', '123456'));
  assert.equal(data.session.codes.f1, latest);
  assert.ok(data.session.projects[java.id].files.some(file => file.path === 'src/Added.java'));
  const history = await invoke('student:timeline', { problemId: java.id });
  assert.match(history.find(entry => entry.text === latest)?.beforeText || '', /realtime/);
  assert.equal(history.find(entry => entry.title === 'src/Added.java')?.beforeText, '');
  await invoke('student:submit');
  assert.ok(fs.existsSync(submission));

  updates.length = 0;
  await open();
  assert.equal(fs.readFileSync(source, 'utf8'), latest);
  assert.equal(fs.readFileSync(path.join(started.root, 'src', 'Added.java'), 'utf8'), 'class Added {}');
  fs.writeFileSync(path.join(started.root, 'asset.png'), Buffer.from([0, 1, 2]));
  child.exitCode = 0;
  const retained = await waitFor(update => update.finished);
  assert.equal(retained.cleaned, false, retained.error);
  assert.ok(fs.existsSync(path.join(started.root, 'asset.png')));

  updates.length = 0;
  fs.unlinkSync(path.join(started.root, 'asset.png'));
  await open();
  fs.writeFileSync(source, latest.replace('lastEdit', 'keepIfSaveFails'));
  const backup = path.join(root, 'backup.classtime');
  fs.renameSync(lessonFile, backup);
  fs.mkdirSync(lessonFile);
  try {
    child.exitCode = 0;
    const failed = await waitFor(update => update.finished);
    assert.match(failed.error, /저장하지 못/);
    assert.match(fs.readFileSync(source, 'utf8'), /keepIfSaveFails/);
  } finally {
    fs.rmdirSync(lessonFile);
    fs.renameSync(backup, lessonFile);
  }
});

test('IDE 감지: 저장한 Eclipse 경로·WindowBuilder·VS 워크로드·대상 팩', async t => {
  const root = tempDir(t);
  const make = (dir, wb) => { fs.mkdirSync(path.join(dir, 'plugins'), { recursive: true }); fs.writeFileSync(path.join(dir, 'eclipse.exe'), ''); fs.writeFileSync(path.join(dir, '.eclipseproduct'), 'name=Eclipse Platform\nversion=4.18.0\n'); if (wb) fs.writeFileSync(path.join(dir, 'plugins', 'org.eclipse.wb.core_1.11.0.jar'), ''); };
  make(path.join(root, 'eclipse', 'java-2020-12', 'eclipse'), true);
  make(path.join(root, 'custom'), false);
  const found = detectEclipse({ env: { USERPROFILE: root } });
  assert.equal(found.version, '4.18.0'); assert.equal(found.windowBuilder, true); assert.deepEqual(found.problems, []);
  const saved = detectEclipse({ env: { USERPROFILE: root }, saved: path.join(root, 'custom', 'eclipse.exe') });
  assert.equal(saved.exe, path.join(root, 'custom', 'eclipse.exe')); assert.match(saved.problems[0], /WindowBuilder/);
  assert.equal(detectEclipse({ env: { USERPROFILE: path.join(root, 'nobody') } }).found, false);

  const x86 = path.join(root, 'x86');
  fs.mkdirSync(path.join(x86, 'Microsoft Visual Studio', 'Installer'), { recursive: true }); fs.writeFileSync(path.join(x86, 'Microsoft Visual Studio', 'Installer', 'vswhere.exe'), '');
  const vsJson = JSON.stringify([{ displayName: 'Visual Studio Community 2022', installationVersion: '17.14.1', installationPath: 'C:\\VS', productPath: 'C:\\VS\\devenv.exe' }]);
  let workload = true;
  const exec = async (_file, args) => args.includes('-requires') ? (workload ? vsJson : '[]') : vsJson;
  let vs = await detectVisualStudio({ exec, env: { 'ProgramFiles(x86)': x86 } });
  assert.equal(vs.found, true); assert.equal(vs.devenv, 'C:\\VS\\devenv.exe'); assert.match(vs.problems.join(), /4\.7\.2 대상 팩/);
  fs.mkdirSync(path.join(x86, 'Reference Assemblies', 'Microsoft', 'Framework', '.NETFramework', 'v4.7.2'), { recursive: true });
  vs = await detectVisualStudio({ exec, env: { 'ProgramFiles(x86)': x86 } }); assert.deepEqual(vs.problems, []);
  workload = false;
  vs = await detectVisualStudio({ exec, env: { 'ProgramFiles(x86)': x86 } }); assert.match(vs.problems[0], /\.NET 데스크톱 개발/);
  assert.equal((await detectVisualStudio({ exec, env: { 'ProgramFiles(x86)': path.join(root, 'none') } })).found, false);
});

test('IDE detection prefers a working older Visual Studio over an incomplete newer installation', async t=>{
  const root=tempDir(t),x86=path.join(root,'x86');
  fs.mkdirSync(path.join(x86,'Microsoft Visual Studio','Installer'),{recursive:true});
  fs.writeFileSync(path.join(x86,'Microsoft Visual Studio','Installer','vswhere.exe'),'');
  const newer=path.join(root,'newer'),older=path.join(root,'older');
  const instances=[{installationVersion:'18.0',installationPath:newer,productPath:path.join(newer,'devenv.exe'),displayName:'New'},
    {installationVersion:'17.14',installationPath:older,productPath:path.join(older,'devenv.exe'),displayName:'Working'}];
  const msbuild=path.join(older,'MSBuild','Current','Bin','MSBuild.exe');
  fs.mkdirSync(path.dirname(msbuild),{recursive:true});
  fs.writeFileSync(msbuild,'');fs.writeFileSync(instances[1].productPath,'');
  const result=await detectVisualStudio({exec:async()=>JSON.stringify(instances),env:{'ProgramFiles(x86)':x86}});
  assert.equal(result.version,'17.14');
  assert.equal(result.devenv,instances[1].productPath);
  assert.equal(result.msbuild,msbuild);
});

test('외부 IDE 문제의 C# 파일·설정 파일도 수업 배포 파일에 들어간다', async () => {
  const { createDistribution, readDistribution } = require('../core/package-engine.cjs');
  const { ws } = sample({ csharpFiles: [{ id: 'c1', path: 'Form1.resx', readOnly: false, content: '<root/>' }, { id: 'c2', path: 'App.config', readOnly: false, content: '<configuration/>' }] });
  const encoded = await createDistribution(ws);
  const decoded = await readDistribution(encoded.buffer);
  assert.equal(decoded.workspace.lessons[0].problems[1].externalIde.enabled, true);
  assert.deepEqual(decoded.workspace.lessons[0].problems[1].files.map(f => f.path), ['Form1.resx', 'App.config']);
});

// Builds the generated projects with the real tools of this PC (Visual Studio MSBuild, JDK javac).
test('생성한 프로젝트가 이 PC의 Visual Studio MSBuild와 javac로 빌드된다', { skip: process.platform !== 'win32' }, async t => {
  const vs = await detectVisualStudio();
  const javac = ['C:\\Program Files\\Java'].flatMap(base => { try { return fs.readdirSync(base).map(d => path.join(base, d, 'bin', 'javac.exe')); } catch { return []; } }).find(f => fs.existsSync(f));
  if (!vs.found || !vs.msbuild || vs.problems.length) t.diagnostic('Visual Studio(.NET 데스크톱·4.7.2 대상 팩)가 없어 C# 빌드는 건너뜀');
  const dir = tempDir(t);
  const { ws, lesson, java, cs } = sample({ csharpFiles: [{ id: 'c1', path: 'Helpers/Text.cs', readOnly: false, content: 'namespace MemberApp.Helpers { static class Text { public static string Hello => "안녕"; } }' }] });
  if (vs.found && vs.msbuild && !vs.problems.length) {
    const project = buildProject({ workspace: ws, lesson, problem: cs, sources: cs.files });
    const written = await materializeProject(project, path.join(dir, 'cs'));
    execFileSync(vs.msbuild, [written.open, '/nologo', '/v:quiet', '/p:Configuration=Debug', '-restore:false'], { encoding: 'utf8' });
    assert.ok(fs.existsSync(path.join(dir, 'cs', 'MemberApp', 'bin', 'Debug', 'MemberApp.exe')));
  }
  if (!javac) return t.diagnostic('JDK가 없어 Java 빌드는 건너뜀');
  const withMain = sample({ javaFiles: [{ id: 'f1', path: 'jdbc/DBManager.java', readOnly: false, content: 'package jdbc;\npublic class DBManager { public static String name() { return "한글"; } }\n' },
    { id: 'f2', path: 'ui/MainFrame.java', readOnly: false, content: 'package ui;\nimport javax.swing.JFrame;\npublic class MainFrame extends JFrame { public static void main(String[] a) { System.out.println(jdbc.DBManager.name()); } }\n' }] });
  const jproject = buildProject({ workspace: withMain.ws, lesson: withMain.lesson, problem: withMain.java, sources: withMain.java.files });
  await materializeProject(jproject, path.join(dir, 'java'));
  execFileSync(javac, ['-encoding', 'UTF-8', '-d', path.join(dir, 'java', 'bin'), path.join(dir, 'java', 'src', 'jdbc', 'DBManager.java'), path.join(dir, 'java', 'src', 'ui', 'MainFrame.java')]);
  assert.ok(fs.existsSync(path.join(dir, 'java', 'bin', 'ui', 'MainFrame.class')));
});

test('외부 IDE 화면: 교사 설정과 미리보기, 학생 화면 잠금·파일 표시·해제', async t => {
  class Element extends EventTarget {
    constructor(tag) { super(); this.tag = tag; this.children = []; this.className = ''; this.textContent = ''; this.value = ''; this.checked = false; this.disabled = false; this.open = false; }
    append(...nodes) { for (const node of nodes) { node.parent = this; this.children.push(node); } }
    replaceChildren() { this.children = []; }
    setAttribute() {}
    focus() {}
    remove() { this.parent.children = this.parent.children.filter(child => child !== this); }
    all(predicate) { return [...(predicate(this) ? [this] : []), ...this.children.flatMap(node => node.all ? node.all(predicate) : [])]; }
  }
  const original = { window: global.window, document: global.document };
  t.after(() => Object.assign(global, original));
  global.window = Object.assign(new EventTarget(), { classTime: { invoke: async () => ({}) } });
  global.document = { createElement: tag => new Element(tag), createElementNS: (_namespace, tag) => new Element(tag), getElementById: () => null, body: new Element('body') };
  const { renderExternalIdeOptions, renderExternalIdePanel, renderOpenResult, showIdeEditing } = await import('../src/shared/external-ide.mjs');
  const problem = { settings: {}, files: [] };
  let changes = 0, previews = 0, host;
  const draw = () => { host = new Element('div'); renderExternalIdeOptions(host, problem, { language: problem.settings.language || 'java', changed: () => changes++, rerender: draw,
    preview: async () => { previews++; return { language: 'csharp', launched: true, root: 'C:\p', warnings: ['경고'], guide: [] }; } }); };
  draw();
  const labels = () => host.all(n => n.tag === 'span' && n.className === 'field-label').map(n => n.textContent);
  assert.deepEqual(labels(), ['외부 IDE로 풀이 허용']);
  const enable = host.all(n => n.tag === 'input' && n.type === 'checkbox')[0];
  enable.checked = true; enable.dispatchEvent(new Event('change'));
  assert.equal(problem.externalIde.enabled, true); assert.equal(problem.settings.language, 'java', '외부 IDE를 켜면 현재 언어를 고정');
  assert.ok(labels().includes('Java 버전 (준수 수준)')); assert.ok(labels().includes('사용할 DB'));
  assert.ok(!labels().includes('IDE · 언어'));
  assert.ok(host.all(n => n.className.split(/\s+/).includes('external-ide-assignment') && /Eclipse/.test(n.textContent)).length);
  const unsupported = new Element('div'), python = { settings: { language: 'python' } };
  renderExternalIdeOptions(unsupported, python, { language: 'python', changed: () => assert.fail('지원하지 않는 언어는 변경하지 않음'), rerender: () => {}, preview: async () => ({}) });
  const unsupportedToggle = unsupported.all(n => n.tag === 'input' && n.type === 'checkbox')[0];
  assert.equal(unsupportedToggle.disabled, true);
  unsupportedToggle.checked = true; unsupportedToggle.dispatchEvent(new Event('change'));
  assert.equal(python.settings.language, 'python'); assert.equal(python.externalIde, undefined);
  problem.settings.language = 'csharp'; draw();
  assert.ok(!labels().includes('IDE · 언어'));
  assert.ok(host.all(n => n.className.split(/\s+/).includes('external-ide-assignment') && /Visual Studio/.test(n.textContent)).length);
  assert.ok(labels().includes('.NET Framework')); assert.ok(!labels().includes('EF 모델'));
  const dbSelect = host.all(n => n.tag === 'select').find(s => s.children.some(o => o.value === 'mssql'));
  dbSelect.value = 'mssql'; dbSelect.dispatchEvent(new Event('change'));
  assert.equal(problem.externalIde.database.engine, 'mssql'); assert.ok(labels().includes('DB 이름')); assert.ok(labels().includes('EF 모델'));
  const withoutDb = host.all(n => n.tag === 'select').find(s => s.children.some(o => o.value === 'mssql'));
  withoutDb.value = 'none'; withoutDb.dispatchEvent(new Event('change'));
  assert.equal(problem.externalIde.database.engine, 'none'); assert.ok(!labels().includes('EF 모델'));
  const previewButton = host.all(n => n.tag === 'button' && n.textContent.includes('교사 미리보기'))[0];
  assert.match(previewButton.textContent, /Visual Studio/);
  previewButton.dispatchEvent(new Event('click')); await new Promise(r => setImmediate(r)); await new Promise(r => setImmediate(r));
  assert.equal(previews, 1); assert.ok(host.all(n => n.textContent === '경고').length);
  assert.ok(changes >= 2);

  problem.nugetPackages = [{id:'Example',version:'1.0.0'}];
  draw();
  assert.ok(host.all(n=>n.textContent==='잠금 파일 가져오기').length);
  assert.ok(host.all(n=>n.textContent==='오프라인 폴더 내보내기').length);
  const offlineStudent=new Element('div');
  renderExternalIdePanel(offlineStudent,{problem,language:'csharp',open:async()=>({})});
  assert.ok(offlineStudent.all(n=>n.textContent==='오프라인 폴더 가져오기').length);
  assert.equal(offlineStudent.all(n=>n.textContent==='오프라인 폴더 내보내기').length,0);

  const {renderDbRecovery}=await import('../src/shared/db-recovery.mjs');
  const calls=[];
  const records=['running','stopped','unknown','stopped'].map((owner,i)=>({name:'ct_grade_'+String(i).repeat(32),engine:'mysql',state:'review',owner,verifiable:i!==3,updatedAt:'2026-12-06T00:00:00Z'}));
  const recovery=renderDbRecovery({invoke:async(channel,payload)=>{
    calls.push([channel,payload]);
    return channel==='db:recovery-records'?records:{status:'canceled'};
  }});
  recovery.all(n=>n.textContent==='복구 기록 확인')[0].dispatchEvent(new Event('click'));
  await new Promise(r=>setImmediate(r));
  const cleanup=recovery.all(n=>n.tag==='button'&&n.textContent==='소유권 확인 및 정리');
  assert.equal(cleanup.length,1);
  cleanup[0].dispatchEvent(new Event('click'));
  await new Promise(r=>setImmediate(r));
  assert.deepEqual(calls[1],['db:recover-session',{name:records[1].name}]);
  assert.equal(cleanup[0].disabled,false);
  assert.ok(recovery.all(n=>n.textContent==='취소했습니다.').length);

  const panelHost = new Element('div');
  renderExternalIdePanel(panelHost, { problem: { externalIde: { editInClassTime: false } }, language: 'java', disabled: true, open: async () => ({}) });
  const openButton = panelHost.all(n => n.tag === 'button')[0];
  assert.equal(openButton.textContent, 'IDE 실행 · Eclipse'); assert.equal(openButton.disabled, true, '미리보기에서는 열 수 없다');
  assert.ok(panelHost.all(n => /읽기 전용/.test(n.textContent)).length);
  const pending = new Element('div');
  renderOpenResult(pending, { launched: true, language: 'java', root: 'C:\\ws', warnings: [], guide: [], importing: true });
  assert.ok(pending.all(node => /등록하는 중/.test(node.textContent || '')).length);

  const student = new Element('div'), workspace = new Element('main');
  student.append(workspace);
  const editing = showIdeEditing(student, workspace, 'Eclipse');
  assert.equal(workspace.inert, true);
  editing.opened({ launched: true, language: 'java', root: 'C:\\ws' });
  editing.update({ live: [{ path: 'src/Main.java', content: 'class Main {}' }] });
  assert.equal(student.all(node => node.tag === 'pre')[0].textContent, 'class Main {}');
  editing.update({ live: [{ path: 'src/Main.java', content: 'class Main { int saved; }' }] });
  assert.match(student.all(node => node.tag === 'pre')[0].textContent, /int saved/);
  editing.update({ finalizing: true });
  assert.ok(student.all(node => /프로젝트를 다시 읽고/.test(node.textContent)).length);
  editing.close();
  assert.equal(workspace.inert, false);
  assert.deepEqual(student.children, [workspace]);
});

test('가져오기 결과 판정·안내 위치·플러그인 묶음', () => {
  assert.deepEqual(parseImportResult('ok\n회원관리\n'), { ok: true, message: '회원관리' });
  assert.equal(parseImportResult('error\n실패').ok, false);
  assert.equal(parseImportResult(''), null);
  const placed = coachBounds({ x: 100, y: 40, width: 1400, height: 900 }, { width: 420, height: 280 });
  assert.equal(placed.x, 100 + 1400 - 420 - 16); assert.equal(placed.y, 56); assert.equal(placed.width, 420);
  assert.deepEqual(coachBounds({ x: 100, y: 40, width: 1400, height: 900 }, { width: 420, height: 280 }, 'left'), { x: 116, y: 56, width: 420, height: 280 });
  assert.equal(coachBounds({ x: -1920, y: 0, width: 1920, height: 1080 }, { width: 420, height: 280 }, 'left').x, -1904);
  const narrow = coachBounds({ x: 0, y: 0, width: 200, height: 200 }, { width: 420, height: 100 });
  assert.equal(narrow.x, 16);
  const jar = zipStore([{ name: 'META-INF/MANIFEST.MF', data: 'Bundle-SymbolicName: classtime.import\r\n' }, { name: 'plugin.xml', data: '<plugin/>' }]);
  assert.equal(jar.readUInt32LE(0), 0x04034b50); assert.ok(jar.includes(Buffer.from('Bundle-SymbolicName')));
  assert.ok(pluginJars(path.join(os.tmpdir(), 'ct-no-eclipse-plugins')).missing.includes('org.eclipse.core.resources'));
});

test('이 PC의 Eclipse와 javac로 가져오기 플러그인이 컴파일된다', { skip: process.platform !== 'win32' }, async t => {
  const eclipse = detectEclipse();
  const javac = findJavac();
  if (!eclipse.found || !javac) return t.diagnostic('Eclipse 또는 javac가 없어 컴파일은 건너뜀');
  const dir = tempDir(t);
  await compileImportPlugin({ javac, eclipseExe: eclipse.exe, jarPath: path.join(dir, 'classtime.import_1.0.0.jar') });
  const jar = fs.readFileSync(path.join(dir, 'classtime.import_1.0.0.jar'));
  assert.ok(jar.length > 400); assert.ok(jar.includes(Buffer.from('ImportStartup.class'))); assert.ok(jar.includes(Buffer.from('plugin.xml')));
});


test('C# 콘솔 템플릿에는 화면 기본 파일이나 WinExe가 없으며 화면 템플릿에는 리소스가 있다', async t => {
  const { ws, lesson, cs } = sample({ csharpIde: { csharp: { projectType: 'console' } } });
  cs.projectFolders = ['Models', 'Services/Empty'];
  const project = buildProject({ workspace: ws, lesson, problem: cs, sources: [] });
  const csproj = file(project, 'MemberApp/MemberApp.csproj');
  assert.match(csproj, /<OutputType>Exe<\/OutputType>/);
  assert.doesNotMatch(csproj, /System\.Windows\.Forms|Form1/);
  assert.match(file(project, 'MemberApp/Program.cs'), /Main\(string\[\] args\)/);
  assert.ok(!project.files.some(f => /Form1/.test(f.path)));
  const dir = tempDir(t); await materializeProject(project, dir);
  assert.ok(fs.statSync(path.join(dir, 'MemberApp', 'Services', 'Empty')).isDirectory());
  assert.deepEqual(normalizeWorkspace(ws).lessons[0].problems[1].projectFolders, cs.projectFolders);
  const legacy = sample();
  const gui = buildProject({ workspace: legacy.ws, lesson: legacy.lesson, problem: legacy.cs, sources: [] });
  assert.match(file(gui, 'MemberApp/MemberApp.csproj'), /<OutputType>WinExe<\/OutputType>/);
  assert.match(file(gui, 'MemberApp/MemberApp.csproj'), /EmbeddedResource Include="Form1\.resx"/);
  assert.match(file(gui, 'MemberApp/Form1.resx'), /resmimetype/);
  assert.throws(() => normalizeExternalIde({ csharp: { projectType: 'unknown' } }), /Visual Studio/);
  cs.projectFolders = ['../outside']; assert.throws(() => normalizeWorkspace(ws), /프로젝트 폴더/);
});


test('명시적인 C# 프로젝트는 교사가 정한 실제 파일을 사용하고 삭제한 기본 파일을 되살리지 않는다', () => {
  const { ws, lesson, cs } = sample({ csharpIde: { csharp: { projectType: 'windows-forms' } }, csharpFiles: [{ id: 'only', path: 'Program.cs', content: 'class Program {}', readOnly: false }] });
  const project = buildProject({ workspace: ws, lesson, problem: cs, sources: cs.files });
  assert.ok(file(project, 'MemberApp/Program.cs'));
  assert.equal(file(project, 'MemberApp/Form1.cs'), undefined);
});

test('Java 화면 템플릿은 src 아래의 실행 패키지와 화면 패키지를 정확히 유지한다', () => {
  const { javaDefaults } = require('../core/external-ide/project.cjs');
  const { ws, lesson, java } = sample({ javaIde: { java: { projectType: 'swing' } } });
  java.settings.mainClass = 'app.Main';
  java.files = Object.entries(javaDefaults('swing')).map(([path, content], index) => ({ id: 'swing-' + index, path, content, readOnly: false }));
  const saved = normalizeWorkspace(ws).lessons[0].problems[0];
  assert.equal(saved.externalIde.java.projectType, 'swing');
  const project = buildProject({ workspace: ws, lesson, problem: java, sources: java.files });
  assert.match(file(project, 'src/app/Main.java'), /package app;/);
  assert.match(file(project, 'src/ui/MainFrame.java'), /package ui;/);
  assert.equal(file(project, 'src/src/app/Main.java'), undefined);
  assert.throws(() => normalizeExternalIde({ java: { projectType: 'unknown' } }), /Eclipse/);
});

test('reopening a C# snapshot preserves teacher DLL bytes and saved source', async t => {
  const root = tempDir(t, 'ct-restore-dll-');
  const { ws, lesson, cs } = sample({ csharpFiles: [{ id:'c1', path:'Program.cs', content:'class Program {}', readOnly:false }] });
  const dll = Buffer.alloc(64); dll.writeUInt16LE(0x5a4d, 0); dll[63] = 42;
  ws.libraries.push({ id:'dll-test', name:'Helper.dll', data:dll.toString('base64'), sha256:require('node:crypto').createHash('sha256').update(dll).digest('hex') });
  cs.libraryIds = ['dll-test'];
  const project = buildProject({ workspace:ws, lesson, problem:cs, sources:cs.files });
  const snapshot = { files:project.files.filter(f => typeof f.data === 'string' && f.path !== 'MemberApp/Program.cs').map(f => ({ path:f.path, content:f.data })), missing:[] };
  const service = createExternalIdeService({ userData:root, documents:root, detect:{ visualStudio:async()=>({found:false,problems:[]}), eclipse:()=>({found:false}) } });
  const opened = await service.open({ owner:'student', workspace:ws, lesson, problem:cs, sources:[{ ...cs.files[0], content:'class Program { int saved; }' }], snapshot });
  assert.deepEqual(fs.readFileSync(path.join(opened.root,'MemberApp','lib','Helper.dll')),dll);
  assert.match(fs.readFileSync(path.join(opened.root,'MemberApp','Program.cs'),'utf8'),/int saved/);
  assert.ok(fs.existsSync(path.join(opened.root,'MemberApp.sln')));
});
