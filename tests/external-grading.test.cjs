'use strict';
// C5 (docs/COMPETITION_DESIGN.md §3, §6–7): project folder sync, submission of the synced project,
// grading of Eclipse / Visual Studio projects (output + DB state) and the teacher's re-grade.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { normalizeWorkspace, KIND, SCHEMA_VERSION } = require('../core/workspace.cjs');
const { newSession, locate, sources, solutionFiles, applyProjectScan, beginAttempt, finishAttempt, updateCodes } = require('../core/learning.cjs');
const { sourceHash } = require('../core/java-engine.cjs');
const { buildProject, materializeProject } = require('../core/external-ide/project.cjs');
const { collectProject, splitScan, gradingFiles, checkSnapshot, watchedPath } = require('../core/external-ide/project-sync.cjs');
const { judgeExternal, sanitizeCsproj, compareRows, canonicalCell, pickMainClass, javaMainClasses, sourceFolders } = require('../core/external-ide/judge.cjs');
const { createSubmission, readSubmission, restoreSubmission } = require('../core/submission.cjs');
const { verifySubmission } = require('../core/gradebook.cjs');
const { createProjectWatcher } = require('../electron/project-watch.cjs');

const temp = (t, prefix) => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix)); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; };
const write = (root, rel, text) => { const file = path.join(root, ...rel.split('/')); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const javaExecutable = name => name + (process.platform === 'win32' ? '.exe' : '');
const JDK = [process.env.CLASSTIME_TEST_JDK, 'C:/Program Files/Java/jdk-12.0.2', process.env.JAVA_HOME, process.env.JAVA_HOME_17_X64]
  .filter(Boolean).find(root => ['java', 'javac'].every(name => fs.existsSync(path.join(root, 'bin', javaExecutable(name))))) || '';

const profile = { id: 'student-1', name: '홍길동', className: '2', number: '7' };
const distribution = { id: 'dist-1', contentHash: 'a'.repeat(64), metadata: { workspaceId: 'w-c5', contentVersion: 1 } };

function workspaceWith(problem, { language = 'java', libraries = [] } = {}) {
  return normalizeWorkspace({ kind: KIND, schemaVersion: SCHEMA_VERSION, id: 'w-c5', title: 'C5 수업', settings: { language }, libraries,
    lessons: [{ id: 'l1', title: '대회', settings: {}, problems: [{ type: 'console', points: 10, description: '', ...problem }] }] });
}
function test1(id, extra = {}) { return { id, type: 'console', input: '', expectedOutput: '', weight: 1, required: true, ...extra }; }

// ------------------------------------------------------------------------------------------- sync
test('프로젝트 폴더가 사라지면 빈 프로젝트로 처리하지 않는다', async t => {
  const root = temp(t, 'ct-missing-project-');
  await assert.rejects(collectProject(path.join(root, 'missing')), { code: 'ENOENT' });
});

test('프로젝트 폴더 읽기: 빌드 결과·IDE 파일 제외, BOM·CRLF 정리, 교사 파일과 학생 추가 파일 분리', async t => {
  const workspace = workspaceWith({ id: 'p-cs', title: '회원 관리', settings: { language: 'csharp' },
    files: [{ id: 'f-util', path: 'Util.cs', content: 'class Util {}\n', readOnly: true }, { id: 'f-form', path: 'Form1.cs', content: 'class Form1 {}\n', readOnly: false }],
    externalIde: { enabled: true, projectName: 'MemberApp' } }, { language: 'csharp' });
  const lesson = workspace.lessons[0], problem = lesson.problems[0];
  const root = temp(t, 'ct-sync-');
  await materializeProject(buildProject({ workspace, lesson, problem, sources: problem.files }), root);
  write(root, 'MemberApp/Form1.cs', '\uFEFFclass Form1 { int x; }\r\n');           // student edit (VS: BOM + CRLF)
  write(root, 'MemberApp/Util.cs', '\uFEFFclass Util { }\r\n');                    // read-only teacher file changed
  write(root, 'MemberApp/Form2.cs', 'class Form2 {}\r\n');                         // student added a form
  write(root, 'MemberApp/bin/Debug/MemberApp.exe', 'MZ\0binary');
  write(root, 'MemberApp/obj/Debug/x.cs', 'generated');
  write(root, '.vs/MemberApp/v17/.suo', 'state');
  write(root, 'MemberApp/logo.png', '\x89PNG\0');
  write(root, '.classtime', '{}');
  const scan = await collectProject(root);
  const paths = scan.files.map(f => f.path);
  assert.ok(paths.includes('MemberApp.sln') && paths.includes('MemberApp/MemberApp.csproj') && paths.includes('MemberApp/Form2.cs'));
  assert.ok(!paths.some(p => /bin\/|obj\/|\.vs\/|\.classtime|logo\.png/.test(p)), paths.join(','));
  assert.deepEqual(scan.skipped.map(s => s.path), ['MemberApp/logo.png']);
  assert.ok(scan.files.every(f => !f.content.includes('\r') && !f.content.startsWith('\uFEFF')));

  const session = newSession(profile, workspace, distribution);
  const split = splitScan({ workspace, lesson, problem, current: sources(session, problem), scan });
  assert.deepEqual(split.codes, { 'f-form': 'class Form1 { int x; }\n' });
  assert.ok(split.warnings.some(w => w.includes('MemberApp/Util.cs') && w.includes('읽기 전용')));
  assert.ok(!split.snapshot.files.some(f => /\/(Util|Form1)\.cs$/.test(f.path)), '교사 파일은 스냅샷에 넣지 않음');
  assert.equal(applyProjectScan(session, problem.id, split), true);
  assert.equal(applyProjectScan(session, problem.id, split), false, '같은 내용을 다시 읽으면 변경 없음');
  assert.equal(session.codes['f-util'], 'class Util {}\n', '읽기 전용 파일은 원래 내용 유지');

  // grading files = teacher files at their project paths + the snapshot
  const files = gradingFiles({ workspace, lesson, problem, sources: sources(session, problem), snapshot: session.projects[problem.id] });
  const byPath = new Map(files.map(f => [f.path, f.content]));
  assert.equal(byPath.get('MemberApp/Form1.cs'), 'class Form1 { int x; }\n');
  assert.equal(byPath.get('MemberApp/Util.cs'), 'class Util {}\n');
  assert.ok(byPath.has('MemberApp/Form2.cs') && byPath.has('MemberApp/MemberApp.csproj'));

  // a teacher file deleted in the IDE is reported and left out of grading
  fs.rmSync(path.join(root, 'MemberApp', 'Form1.cs'));
  const again = splitScan({ workspace, lesson, problem, current: sources(session, problem), scan: await collectProject(root) });
  assert.deepEqual(again.snapshot.missing, ['MemberApp/Form1.cs']);
  assert.ok(!gradingFiles({ workspace, lesson, problem, sources: sources(session, problem), snapshot: again.snapshot }).some(f => f.path === 'MemberApp/Form1.cs'));
  // never synced: the project ClassTime would generate
  const generated = gradingFiles({ workspace, lesson, problem, sources: problem.files, snapshot: null }).map(f => f.path);
  assert.ok(generated.includes('MemberApp/Program.cs') && generated.includes('MemberApp/MemberApp.csproj'));
});

test('C# DLL 참조는 IDE 동기화에서 제외하고 프로젝트 채점에 다시 연결한다', async t => {
  const dll = Buffer.alloc(64);
  dll.writeUInt16LE(0x5a4d, 0);
  const workspace = workspaceWith({ id: 'p-cs-lib', title: '외부 DLL', settings: { language: 'csharp' },
    libraryIds: ['helper'], files: [], externalIde: { enabled: true, projectName: 'MemberApp' } }, {
    language: 'csharp', libraries: [{ id: 'helper', name: 'Helper.DLL', data: dll.toString('base64') }]
  });
  const lesson = workspace.lessons[0], problem = lesson.problems[0];
  const generated = buildProject({ workspace, lesson, problem, sources: [] });
  const project = generated.files.find(file => file.path === 'MemberApp/MemberApp.csproj').data;
  assert.match(project, /<Reference Include="Helper">[\s\S]*<HintPath>lib\\Helper\.DLL<\/HintPath>/);
  assert.deepEqual(generated.files.find(file => file.path === 'MemberApp/lib/Helper.DLL').data, dll);

  const root = temp(t, 'ct-dll-sync-');
  await materializeProject(generated, root);
  const scan = await collectProject(root);
  const synced = splitScan({ workspace, lesson, problem, current: [], scan });
  assert.deepEqual(synced.snapshot.skipped, []);
  const grading = gradingFiles({ workspace, lesson, problem, sources: [], snapshot: synced.snapshot });
  const linked = grading.find(file => file.path === 'MemberApp/lib/Helper.DLL');
  assert.ok(Buffer.isBuffer(linked.data));
  assert.deepEqual(linked.data, dll);
  assert.deepEqual(gradingFiles({ workspace, lesson, problem, sources: [], snapshot: null })
    .find(file => file.path === linked.path).data, dll);
});

test('스냅샷이 바뀌면 정답 상태가 "재확인 필요"로 바뀌고 해시에 학생 추가 파일이 포함됨', () => {
  const workspace = workspaceWith({ id: 'p-j', title: 'Java', files: [{ id: 'f-main', path: 'Main.java', content: 'class Main {}', readOnly: false }],
    externalIde: { enabled: true, projectName: 'App' }, tests: [test1('t1')] });
  const session = newSession(profile, workspace, distribution), problem = workspace.lessons[0].problems[0];
  assert.equal(sourceHash(solutionFiles(session, problem)), sourceHash(sources(session, problem)), '스냅샷이 없으면 기존 해시와 같음');
  applyProjectScan(session, problem.id, { codes: {}, snapshot: { files: [{ path: 'src/A.java', content: 'class A {}' }], missing: [] } });
  const attempt = beginAttempt(session, problem.id);
  assert.ok(attempt.files.some(f => f.id === 'project:src/A.java'));
  finishAttempt(session, problem.id, attempt.id, { passed: true, score: 10, details: [] });
  assert.equal(session.progress[problem.id].currentPassed, true);
  applyProjectScan(session, problem.id, { codes: {}, snapshot: { files: [{ path: 'src/A.java', content: 'class A { int x; }' }], missing: [] } });
  updateCodes(session, {});
  assert.deepEqual([session.progress[problem.id].currentPassed, session.progress[problem.id].needsCheck], [false, true]);
});

test('파일 감시: 대상 파일만 반응하고 묶어서 한 번 동기화', async () => {
  assert.equal(watchedPath('MemberApp/Form1.cs'), true);
  assert.equal(watchedPath('MemberApp\\bin\\Debug\\MemberApp.exe'), false);
  assert.equal(watchedPath('.metadata/.log'), false);
  assert.equal(watchedPath('MemberApp/Form1.cs~RF1a2b.TMP'), false);
  assert.equal(watchedPath('src/dao'), true, '폴더 이름(확장자 없음)도 반응');
  let listener; const calls = [];
  const watcher = createProjectWatcher({ debounceMs: 30, onChange: id => calls.push(id), watch: (_root, fn) => { listener = fn; return { close() {}, on() {} }; } });
  assert.equal(watcher.watch('p1', 'C:\\x'), true);
  listener('change', 'src/Main.java'); listener('change', 'src/Main.java'); listener('change', 'bin/Main.class');
  await new Promise(r => setTimeout(r, 80));
  assert.deepEqual(calls, ['p1']);
  listener('change', 'bin/Main.class');
  await new Promise(r => setTimeout(r, 60));
  assert.deepEqual(calls, ['p1'], '빌드 결과 변경은 무시');
  watcher.clear(); assert.equal(watcher.size, 0);
});

// ------------------------------------------------------------------------------------- grading parts
test('채점용 .csproj: 학생 항목만 남기고 Target·Exec·Import는 버림', () => {
  const student = `<?xml version="1.0" encoding="utf-8"?>
<Project ToolsVersion="15.0" xmlns="http://schemas.microsoft.com/developer/msbuild/2003">
  <PropertyGroup><OutputType>WinExe</OutputType><AssemblyName>MemberApp</AssemblyName><TargetFrameworkVersion>v4.7.2</TargetFrameworkVersion></PropertyGroup>
  <ItemGroup>
    <Reference Include="System.Data" />
    <Reference Include="EntityFramework, Version=6.0.0.0, Culture=neutral, PublicKeyToken=b77a5c561934e089">
      <HintPath>..\\packages\\EntityFramework.6.4.4\\lib\\net45\\EntityFramework.dll</HintPath>
    </Reference>
    <Reference Include="Helper"><HintPath>lib\\Helper.DLL</HintPath><Private>True</Private></Reference>
    <Reference Include="Evil"><HintPath>C:\\Windows\\evil.dll</HintPath></Reference>
    <Compile Include="Form1.cs"><SubType>Form</SubType></Compile>
    <Compile Include="Form1.Designer.cs"><DependentUpon>Form1.cs</DependentUpon></Compile>
    <Compile Include="..\\..\\outside.cs" />
    <EmbeddedResource Include="Form1.resx"><DependentUpon>Form1.cs</DependentUpon></EmbeddedResource>
    <EntityDeploy Include="Model1.edmx"><Generator>EntityModelCodeGenerator</Generator><LastGenOutput>Model1.Designer.cs</LastGenOutput></EntityDeploy>
    <None Include="App.config" />
  </ItemGroup>
  <Import Project="$(MSBuildToolsPath)\\Microsoft.CSharp.targets" />
  <Import Project="..\\evil.targets" />
  <UsingTask TaskName="Evil" AssemblyFile="evil.dll" />
  <Target Name="BeforeBuild"><Exec Command="calc.exe" /></Target>
</Project>`;
  const clean = sanitizeCsproj(student, { name: 'MemberApp', framework: 'v4.7.2' });
  assert.equal(clean.assemblyName, 'MemberApp');
  assert.ok(!/Exec|calc|evil|UsingTask|outside/i.test(clean.csproj), clean.csproj);
  assert.ok(clean.csproj.includes('<Compile Include="Form1.Designer.cs">') && clean.csproj.includes('<DependentUpon>Form1.cs</DependentUpon>'));
  assert.ok(clean.csproj.includes('<EntityDeploy Include="Model1.edmx">') && clean.csproj.includes('<None Include="App.config" />'));
  assert.match(clean.csproj, /<Reference Include="Helper">[\s\S]*<HintPath>lib\\Helper\.DLL<\/HintPath>/);
  assert.deepEqual(clean.packages.map(p => [p.id, p.version]), [['EntityFramework', '6.4.4']]);
  assert.equal(clean.warnings.length, 2, clean.warnings.join('\n'));
  assert.equal((clean.csproj.match(/<Import /g) || []).length, 2, '표준 props·CSharp.targets만');
});

test('DB 검사 비교: 머리글 행, 숫자·날짜·NULL·참거짓 정규화, 차이 설명', () => {
  const actual = { columns: ['번호', '이름', '가격', '가입일', '메모', '사용'], rows: [['1', '홍길동', '1500.00', '2024-03-01 09:00:00', null, 'True']] };
  assert.equal(compareRows(actual, '번호\t이름\t가격\t가입일\t메모\t사용\n1\t홍길동\t1500\t2024-03-01 09:00:00.000\tNULL\t1\n').passed, true);
  assert.equal(compareRows(actual, '1\t홍길동\t1,500\t2024-03-01 09:00:00\tNULL\t1').passed, false);
  const wrong = compareRows(actual, '1\t김철수\t1500\t2024-03-01 09:00:00\tNULL\t1');
  assert.match(wrong.message, /1행 이름: 기대 "김철수", 실제 "홍길동"/);
  assert.match(compareRows(actual, '').message, /기대 0행, 실제 1행/);
  assert.deepEqual(['007', '-0.50', '2024.3.1', ' x '].map(canonicalCell), ['7', '-0.5', '2024-03-01', 'x']);
});

test('Java main 클래스 찾기와 .classpath 소스 폴더', () => {
  const files = [{ path: '.classpath', content: '<classpath><classpathentry kind="src" path="src"/><classpathentry kind="src" path="gen"/></classpath>' },
    { path: 'src/app/Main.java', content: 'package app;\npublic class Main { public static void main(String[] a) {} }' },
    { path: 'gen/Tool.java', content: 'class Tool { static void main(String[] a) {} }' }, { path: 'other/X.java', content: 'class X { public static void main(String[] a){} }' }];
  const folders = sourceFolders(files);
  assert.deepEqual(folders, ['src', 'gen']);
  const found = javaMainClasses(files, folders);
  assert.deepEqual(found, ['app.Main', 'Tool']);
  assert.equal(pickMainClass(found, 'Main'), 'app.Main');
  assert.throws(() => pickMainClass(found, 'Nope'), /여러 개/);
});

test('채점 흐름(가짜 실행): 테스트마다 DB 초기화, 출력 비교 끄기, DB 검사, DB 오류는 채점 환경 오류', { skip: !JDK }, async () => {
  const workspace = workspaceWith({ id: 'p-db', title: 'DB', files: [{ id: 'f', path: 'Main.java', content: 'public class Main { public static void main(String[] a) {} }', readOnly: false }],
    externalIde: { enabled: true, projectName: 'App', database: { engine: 'mysql', name: 'shop' } },
    tests: [test1('a', { input: '1', expectedOutput: 'ok', database: { query: 'SELECT n FROM t', expected: 'n\n1' } }), test1('b', { input: '2', compareOutput: false, database: { query: 'SELECT n FROM t', expected: '2' } })] });
  const lesson = workspace.lessons[0], problem = lesson.problems[0];
  const events = [];
  const db = { engine: 'mysql', reset: async () => { events.push('reset'); return { ok: true }; }, check: async sql => { events.push(sql); return { ok: true, columns: ['n'], rows: [[events.filter(e => e === 'reset').length === 1 ? '1' : '2']] }; } };
  const run = async options => { events.push(`run:${options.input}:${options.isolation}`); return { exitCode: 0, stdout: options.input === '1' ? 'ok\n' : 'anything', stderr: '' }; };
  const tools = { javac: path.join(JDK, 'bin', javaExecutable('javac')), java: path.join(JDK, 'bin', javaExecutable('java')), jdkHome: JDK, run };
  const files = gradingFiles({ workspace, lesson, problem, sources: problem.files, snapshot: null });
  const result = await judgeExternal({ workspace, lesson, problem, files, tests: problem.tests, settings: { language: 'java', partialCredit: true, comparison: 'trim-lines' }, db,
    tools });
  assert.deepEqual(events, ['reset', 'run:1:lowintegrity', 'SELECT n FROM t', 'reset', 'run:2:lowintegrity', 'SELECT n FROM t']);
  assert.deepEqual(result.details.map(d => [d.passed, d.database?.passed]), [[true, true], [true, true]]);
  assert.equal(result.score, 10);
  const broken = await judgeExternal({ workspace, lesson, problem, files, tests: problem.tests, settings: { language: 'java' },
    db: { engine: 'mssql', reset: async () => { throw new Error('다른 DB 작업이 진행 중입니다.'); }, check: async () => ({ ok: true }) },
    tools });
  assert.equal(broken.infrastructure, true, 'DB 서버 문제는 학생 책임이 아님(횟수 복구)');
  assert.match(broken.details[0].error, /DB를 초기 상태로/);
});

test('스키마: DB 검사는 DB를 쓰는 외부 IDE 문제에서만, 출력 비교를 끄려면 DB 검사 필요', () => {
  const base = { id: 'p', title: 'x', files: [{ id: 'f', path: 'Main.java', content: '', readOnly: false }] };
  assert.throws(() => workspaceWith({ ...base, tests: [test1('t', { database: { query: 'SELECT 1', expected: '1' } })] }), /DB를 쓰는 외부 IDE 문제/);
  assert.throws(() => workspaceWith({ ...base, externalIde: { enabled: true, database: { engine: 'mysql', name: 'db' } }, tests: [test1('t', { compareOutput: false })] }), /출력 비교를 끄려면/);
  const ok = workspaceWith({ ...base, externalIde: { enabled: true, database: { engine: 'mysql', name: 'db' } }, tests: [test1('t', { compareOutput: false, database: { query: 'SELECT 1', expected: '1' } })] });
  assert.deepEqual(ok.lessons[0].problems[0].tests[0].database, { query: 'SELECT 1', expected: '1' });
  assert.equal(ok.lessons[0].problems[0].tests[0].compareOutput, false);
});

test('제출 파일에 프로젝트 스냅샷이 들어가고, 읽을 때 검사·복원됨', async () => {
  const workspace = workspaceWith({ id: 'p-j', title: 'Java', files: [{ id: 'f-main', path: 'Main.java', content: 'class Main {}', readOnly: false }],
    externalIde: { enabled: true, projectName: 'App' }, tests: [test1('t1')] });
  const session = newSession(profile, workspace, distribution), problem = workspace.lessons[0].problems[0];
  applyProjectScan(session, problem.id, { codes: { 'f-main': 'class Main { }' }, snapshot: { files: [{ path: 'src/dao/Dao.java', content: 'class Dao {}' }, { path: '.classpath', content: '<classpath/>' }], missing: [] } });
  const attempt = beginAttempt(session, problem.id); finishAttempt(session, problem.id, attempt.id, { passed: true, score: 10, details: [] });
  const encoded = await createSubmission(session);
  const imported = await readSubmission(encoded.buffer);
  assert.deepEqual(imported.session.projects[problem.id].files.map(f => f.path), ['src/dao/Dao.java', '.classpath']);
  assert.equal(imported.session.progress[problem.id].currentPassed, true, '스냅샷 포함 해시가 맞음');
  const restored = restoreSubmission(newSession(profile, workspace, distribution), imported.session);
  assert.equal(restored.projects[problem.id].files.length, 2);
  assert.throws(() => checkSnapshot({ files: [{ path: '../evil.cs', content: '' }] }), /형식 오류/);
  assert.throws(() => checkSnapshot({ files: [{ path: 'a.cs', content: 'x'.repeat(150_001) }] }), /형식 오류/);
});

// ------------------------------------------------------------------------- real tools on this PC
const CONNECTOR = 'C:\\Program Files (x86)\\MySQL\\Connector J 8.0\\mysql-connector-java-8.0.16.jar';
const helper = path.resolve(__dirname, '..', 'native-bin', 'ClassTimeSandbox.exe');
const toolchains = { jdk: JDK, sandboxHelper: helper, requireIsolation: true };
const dialog = { showMessageBox: async () => ({ response: 0 }) };

async function realDb(t, engine, schema) {
  const { createDbClient } = require('../core/db/connection.cjs');
  const { inspectSchema, dropDatabase } = require('../core/db/provision.cjs');
  const { createDbService } = require('../electron/db-ipc.cjs');
  const client = createDbClient({ connections: { mssql: { integrated: true } } });
  const probe = await client.query(engine, { sql: 'SELECT 1' }).catch(error => ({ ok: false, error }));
  if (!probe.ok) return null;
  const inspected = await inspectSchema(client, { engine, schema });
  assert.equal(inspected.ok, true, JSON.stringify(inspected.errors));
  const name = `classtime_test_c5_${engine}_${process.pid}`;
  t.after(() => dropDatabase(client, engine, name).catch(() => {}));
  const service = createDbService({ userData: temp(t, 'ct-c5reg-'), client, dialog });
  return { name, structure: inspected.structure, service, drop: () => dropDatabase(client, engine, name) };
}

/** Student session → sync the project folder → local check → .classresult → teacher re-grade. */
async function solveAndRegrade(t, { workspace, edit }) {
  const lesson = workspace.lessons[0], problem = lesson.problems[0];
  const studentWorkspace = structuredClone(workspace); // the student gets every test
  const session = newSession(profile, studentWorkspace, distribution), sp = studentWorkspace.lessons[0].problems[0];
  const root = temp(t, 'ct-proj-');
  await materializeProject(buildProject({ workspace: studentWorkspace, lesson: studentWorkspace.lessons[0], problem: sp, sources: sources(session, sp) }), root);
  edit(root);
  applyProjectScan(session, sp.id, splitScan({ workspace: studentWorkspace, lesson: studentWorkspace.lessons[0], problem: sp, current: sources(session, sp), scan: await collectProject(root) }));
  return { session, sp, root, lesson, problem };
}

test('실제: Eclipse·Java 12 + MySQL 8.0 프로젝트를 Low Integrity로 채점하고 교사 재채점과 일치', { skip: process.env.CLASSTIME_CI_NO_LOCAL_DB === '1' || process.platform !== 'win32' || !JDK || !fs.existsSync(CONNECTOR), timeout: 240_000 }, async t => {
  const schema = 'CREATE TABLE 회원 (번호 INT AUTO_INCREMENT PRIMARY KEY, 이름 VARCHAR(20) NOT NULL, 가입일 DATE);';
  const real = await realDb(t, 'mysql', schema);
  if (!real) { t.skip('MySQL 서버가 없거나 대회 계정이 다름'); return; }
  const jar = fs.readFileSync(CONNECTOR);
  const libraries = [{ id: 'mysqlj', name: 'mysql-connector-java-8.0.16.jar', data: jar.toString('base64'), purpose: 'classpath' }];
  const check = { query: 'SELECT 이름, 가입일 FROM 회원 ORDER BY 번호', expected: '' };
  const workspace = workspaceWith({ id: 'p-java', title: '회원 등록', libraryIds: ['mysqlj'], settings: { comparison: 'trim-lines' },
    files: [{ id: 'f-main', path: 'Main.java', content: 'public class Main {\n  public static void main(String[] args) {\n    // TODO\n  }\n}\n', readOnly: false }],
    externalIde: { enabled: true, projectName: 'MemberJava', java: { compliance: 12 }, database: { engine: 'mysql', name: real.name, schema, structure: real.structure, data: { 회원: [[null, '기존회원', '2024-01-02']] } } },
    tests: [test1('pub', { input: '홍길동\n', expectedOutput: '등록: 홍길동\n회원 수: 2', database: { ...check, expected: '이름\t가입일\n기존회원\t2024-01-02\n홍길동\tNULL' } }),
      test1('priv', { input: '김철수\n', compareOutput: false, database: { ...check, expected: '기존회원\t2024-01-02\n김철수\tNULL' } })] }, { libraries });
  const { session, sp, root, lesson, problem } = await solveAndRegrade(t, { workspace, edit: root => {
    write(root, 'src/Main.java', 'import java.util.Scanner;\nimport dao.MemberDao;\npublic class Main {\n  public static void main(String[] args) throws Exception {\n    String name = new Scanner(System.in, "UTF-8").nextLine().trim();\n    System.out.println("등록: " + name);\n    System.out.println("회원 수: " + MemberDao.add(name));\n  }\n}\n');
    write(root, 'src/dao/MemberDao.java', `package dao;\nimport java.sql.*;\npublic class MemberDao {\n  public static int add(String name) throws SQLException {\n    try (Connection c = DriverManager.getConnection("jdbc:mysql://localhost:3306/${real.name}?serverTimezone=Asia/Seoul&useSSL=false&allowPublicKeyRetrieval=true&characterEncoding=UTF-8", "root", "1234")) {\n      try (PreparedStatement p = c.prepareStatement("INSERT INTO 회원 (이름) VALUES (?)")) { p.setString(1, name); p.executeUpdate(); }\n      try (ResultSet r = c.createStatement().executeQuery("SELECT COUNT(*) FROM 회원")) { r.next(); return r.getInt(1); }\n    }\n  }\n}\n`);
    write(root, 'bin/Main.class', '\xCA\xFE\xBA\xBEjunk');
    // proof that the program cannot write to the user's files at Low Integrity
  } });
  assert.ok(session.projects[sp.id].files.some(f => f.path === 'src/dao/MemberDao.java'));
  assert.deepEqual(session.projects[sp.id].skipped, [], '교사가 연결한 JAR은 "제출하지 않는 파일"로 알리지 않음');
  // local check (public test), as student:check does it
  const attempt = beginAttempt(session, sp.id);
  const db = real.service.forProblem(sp.externalIde.database);
  const local = await judgeExternal({ workspace: session.workspace, lesson: session.workspace.lessons[0], problem: sp, settings: { language: 'java', comparison: 'trim-lines' }, toolchains, db,
    tests: sp.tests, files: gradingFiles({ workspace: session.workspace, lesson: session.workspace.lessons[0], problem: sp, sources: attempt.files.filter(f => !f.id.startsWith('project:')),
      snapshot: { files: attempt.files.filter(f => f.id.startsWith('project:')).map(f => ({ path: f.path, content: f.content })), missing: [] } }) });
  assert.equal(local.passed, true, JSON.stringify(local.details, null, 1));
  assert.equal(local.runtime.isolation, 'lowintegrity');
  finishAttempt(session, sp.id, attempt.id, local);
  // .classresult → teacher re-grade with the private test
  const imported = await readSubmission((await createSubmission(session)).buffer);
  const submission = { id: 'sub-1', manifest: { metadata: { distributionId: distribution.id } }, session: imported.session };
  const verdict = await verifySubmission(submission, workspace, { toolchains, judgeExternal, databaseFor: p => real.service.forProblem(p.externalIde.database) });
  assert.equal(verdict.status, 'verified', JSON.stringify(verdict.problems, null, 1));
  assert.equal(verdict.score, 10);
  assert.equal(verdict.problems[0].sourceHash, imported.session.progress[sp.id].lastPassedHash, '학생이 확인한 코드와 교사가 채점한 코드가 같음');
  void root; void lesson; void problem;
  await real.drop();
});

test('Visual Studio C# 콘솔 채점에서 한글 표준 입력을 보존한다', { skip: process.platform !== 'win32', timeout: 45_000 }, async t => {
  const { detectVisualStudio } = require('../core/external-ide/ide-detect.cjs');
  const vs = await detectVisualStudio({ framework: 'v4.7.2' });
  if (!vs.msbuild) { t.skip('MSBuild 없음'); return; }
  const sandboxHelper = require('../scripts/build-sandbox.cjs').buildSandbox();
  const workspace = workspaceWith({ id: 'p-utf8', title: '한글 입력', files: [], externalIde: { enabled: true },
    tests: [test1('input', { input: '홍길동\n', expectedOutput: '이름: 홍길동\n' })] }, { language: 'csharp' });
  const lesson = workspace.lessons[0], problem = lesson.problems[0];
  const files = [
    { path: 'ConsoleApp.csproj', content: '<Project><PropertyGroup><OutputType>Exe</OutputType></PropertyGroup><ItemGroup><Compile Include="Program.cs" /></ItemGroup></Project>' },
    { path: 'Program.cs', content: 'using System; class Program { static void Main() { Console.WriteLine("이름: " + Console.ReadLine()); } }' }
  ];
  const result = await judgeExternal({ workspace, lesson, problem, files, tests: problem.tests, settings: { language: 'csharp' },
    toolchains: { sandboxHelper, requireIsolation: true }, tools: { msbuild: vs.msbuild } });
  assert.equal(result.passed, true, JSON.stringify(result.details));
});

test('실제: Visual Studio C# 프로젝트를 MSBuild로 빌드해 SQL Server 2022에서 채점 (학생 .csproj의 Exec는 실행 안 됨)', { skip: process.env.CLASSTIME_CI_NO_LOCAL_DB === '1' || process.platform !== 'win32', timeout: 300_000 }, async t => {
  const vs = await require('../core/external-ide/ide-detect.cjs').detectVisualStudio({ framework: 'v4.7.2' });
  if (!vs.msbuild) { t.skip('MSBuild 없음'); return; }
  const schema = 'CREATE TABLE 상품 (코드 INT IDENTITY(1,1) PRIMARY KEY, 상품명 NVARCHAR(20) NOT NULL, 가격 DECIMAL(10,2) NOT NULL)';
  const real = await realDb(t, 'mssql', schema);
  if (!real) { t.skip('SQL Server에 Windows 인증으로 연결하지 못함'); return; }
  const marker = path.join(temp(t, 'ct-pwn-'), 'pwned.txt');
  const workspace = workspaceWith({ id: 'p-cs', title: '상품 등록', settings: { language: 'csharp', comparison: 'trim-lines' },
    files: [{ id: 'f-util', path: 'Util.cs', content: 'namespace ShopApp { static class Util { public static string Label(string n) { return "등록: " + n; } } }\n', readOnly: true }],
    externalIde: { enabled: true, projectName: 'ShopApp', database: { engine: 'mssql', name: real.name, schema, structure: real.structure, data: { 상품: [[null, '연필', '500']] } } },
    tests: [test1('pub', { input: 'Notebook\n', expectedOutput: '등록: Notebook', database: { query: 'SELECT 상품명, 가격 FROM 상품 ORDER BY 코드', expected: '연필\t500.00\nNotebook\t1500' } }),
      test1('priv', { input: 'Eraser\n', expectedOutput: '등록: Eraser', database: { query: 'SELECT COUNT(*) FROM 상품', expected: '2' } })] }, { language: 'csharp' });
  const { session, sp } = await solveAndRegrade(t, { workspace, edit: root => {
    write(root, 'ShopApp/Program.cs', `\uFEFFusing System;\r\nusing System.Data.SqlClient;\r\nnamespace ShopApp {\r\n  static class Program {\r\n    [STAThread]\r\n    static void Main() {\r\n      string name = Console.In.ReadLine().Trim();\r\n      using (var c = new SqlConnection(@"Data Source=.\\SQLEXPRESS;Initial Catalog=${real.name};Integrated Security=True")) {\r\n        c.Open();\r\n        var cmd = new SqlCommand("INSERT INTO 상품 (상품명, 가격) VALUES (@n, 1500)", c);\r\n        cmd.Parameters.AddWithValue("@n", name); cmd.ExecuteNonQuery();\r\n      }\r\n      Console.WriteLine(Util.Label(name));\r\n    }\r\n  }\r\n}\r\n`);
    const csproj = path.join(root, 'ShopApp', 'ShopApp.csproj');
    fs.writeFileSync(csproj, fs.readFileSync(csproj, 'utf8').replace('</Project>', `  <Target Name="Pwn" BeforeTargets="Build"><Exec Command="echo x > &quot;${marker}&quot;" /></Target>\r\n</Project>`));
  } });
  const attempt = beginAttempt(session, sp.id), lesson = session.workspace.lessons[0];
  const db = real.service.forProblem(sp.externalIde.database);
  const local = await judgeExternal({ workspace: session.workspace, lesson, problem: sp, settings: { language: 'csharp', comparison: 'trim-lines' }, toolchains, db, tests: sp.tests,
    files: gradingFiles({ workspace: session.workspace, lesson, problem: sp, sources: attempt.files.filter(f => !f.id.startsWith('project:')),
      snapshot: { files: attempt.files.filter(f => f.id.startsWith('project:')).map(f => ({ path: f.path, content: f.content })), missing: [] } }) });
  assert.equal(local.passed, true, JSON.stringify(local.details.map(d => ({ stage: d.stage, stdout: d.stdout, stderr: d.stderr, error: d.error, database: d.database })), null, 1));
  assert.equal(local.runtime.isolation, 'job', 'SQL Server 문제는 Job Object만(§6 대안 2)');
  assert.equal(fs.existsSync(marker), false, '학생 .csproj의 Exec가 실행되지 않음');
  finishAttempt(session, sp.id, attempt.id, local);
  const imported = await readSubmission((await createSubmission(session)).buffer);
  const verdict = await verifySubmission({ id: 'sub-2', manifest: { metadata: { distributionId: distribution.id } }, session: imported.session }, workspace,
    { toolchains, judgeExternal, databaseFor: p => real.service.forProblem(p.externalIde.database) });
  assert.equal(verdict.status, 'verified', JSON.stringify(verdict.problems, null, 1));
  assert.equal(verdict.score, 10);

  // a compile error is the student's: charged, not an infrastructure error
  const broken = await judgeExternal({ workspace: session.workspace, lesson, problem: sp, settings: { language: 'csharp' }, toolchains, db: null, tests: [test1('x', { expectedOutput: 'x' })],
    files: gradingFiles({ workspace: session.workspace, lesson, problem: sp, sources: sources(session, sp), snapshot: { files: session.projects[sp.id].files.map(f => f.path.endsWith('Program.cs') ? { ...f, content: f.content.replace('c.Open();', 'c.Open()') } : f), missing: [] } }) });
  assert.deepEqual([broken.passed, broken.infrastructure, broken.details[0].stage], [false, false, 'compile']);
  assert.match(broken.details[0].stderr, /CS1002|;/);
  await real.drop();
});


test('실제: Framework 콘솔은 입력을 기다렸다가 한글 및 숫자를 읽고 종료한다', { skip: process.platform !== 'win32', timeout: 90000 }, async t => {
  const { detectVisualStudio } = require('../core/external-ide/ide-detect.cjs');
  const vs = await detectVisualStudio({ framework: 'v4.7.2' });
  if (!vs.msbuild) return t.skip('MSBuild 없음');
  const sandboxHelper = require('../scripts/build-sandbox.cjs').buildSandbox();
  const { createRunSessionManager } = require('../core/runtime/run-session.cjs');
  const { runFrameworkConsole } = require('../core/external-ide/judge.cjs');
  const workspace = workspaceWith({ id: 'p-live', title: 'Live', files: [], externalIde: { enabled: true, csharp: { projectType: 'console', framework: 'v4.7.2' } }, tests: [] }, { language: 'csharp' });
  const lesson = workspace.lessons[0], problem = lesson.problems[0], settings = { language: 'csharp' };
  const files = [{ path: 'ConsoleApp.csproj', content: '<Project><PropertyGroup><OutputType>Exe</OutputType></PropertyGroup><ItemGroup><Compile Include="Program.cs" /></ItemGroup></Project>' },
    { path: 'Program.cs', content: 'using System; class Program { static void Main() { int n = int.Parse(Console.ReadLine()); Console.WriteLine(n % 2 == 0 ? "Even" : "Odd"); Console.WriteLine(Console.ReadLine()); } }' }];
  const events = []; let onStart, onExit;
  const started = new Promise(r => { onStart = r; }), exited = new Promise(r => { onExit = r; });
  const manager = createRunSessionManager({ cache: { prepare() { throw new Error('wrong compiler'); } }, getToolchains: () => ({ sandboxHelper }), emit: e => { events.push(e); if (e.type === 'started' || e.type === 'exit') onStart(); if (e.type === 'exit') onExit(e); } });
  t.after(() => manager.stopAll());
  const { runId } = await manager.start({ owner: 'o', problemId: problem.id, language: 'csharp', files, settings,
    externalRun: hooks => runFrameworkConsole({ workspace, lesson, problem, files, settings, tools: { msbuild: vs.msbuild } }, hooks) });
  await started; await new Promise(r => setTimeout(r, 1500));
  assert.ok(events.some(e => e.type === 'started'), JSON.stringify(events));
  assert.ok(!events.some(e => e.type === 'exit'), JSON.stringify(events));
  assert.equal(manager.input(runId, '2\n'), true); assert.equal(manager.input(runId, '홍길동\n'), true);
  const end = await exited;
  assert.equal(end.data.exitCode, 0, JSON.stringify(events));
  assert.match(events.filter(e => e.type === 'stdout').map(e => e.data.text).join(''), /Even\s+홍길동/);
});


test('없는 배포 JAR와 NuGet DLL은 학생 오답이 아닌 환경 오류로 처리한다', async () => {
  const javaWs = workspaceWith({ id: 'p-missing-jar', title: 'JAR', files: [], externalIde: { enabled: true }, tests: [test1('t')] });
  const javaLesson = javaWs.lessons[0], javaProblem = javaLesson.problems[0];
  javaProblem.libraryIds = ['missing-jar'];
  const jarResult = await judgeExternal({ workspace: javaWs, lesson: javaLesson, problem: javaProblem, files: [{path:'src/Main.java',content:'public class Main { public static void main(String[] args) {} }'}], tests: javaProblem.tests, settings: { language: 'java' },
    tools: { javac: 'not-used', java: 'not-used', jdkHome: os.tmpdir() } });
  assert.equal(jarResult.infrastructure, true);
  assert.equal(jarResult.score, null);
  assert.match(jarResult.error, /JAR/);
  const csWs = workspaceWith({ id: 'p-missing-nuget', title: 'NuGet', files: [], externalIde: { enabled: true }, tests: [test1('t')] }, { language: 'csharp' });
  const csLesson = csWs.lessons[0], csProblem = csLesson.problems[0];
  const id = 'ClassTime.Missing.' + randomUUID();
  const project = '<Project><ItemGroup><Reference Include="Missing"><HintPath>../packages/' + id + '.1.2.3/lib/net45/Missing.dll</HintPath></Reference><Compile Include="Program.cs" /></ItemGroup></Project>';
  const result = await judgeExternal({ workspace: csWs, lesson: csLesson, problem: csProblem, files: [{ path: 'App/App.csproj', content: project }], tests: csProblem.tests,
    settings: { language: 'csharp' }, tools: { msbuild: 'not-used' } });
  assert.equal(result.infrastructure, true);
  assert.equal(result.score, null);
  assert.match(result.error, /NuGet 패키지/);
});

test('IDE synchronization accepts UTF-16 source/config files and normalizes XML encoding', async t => {
  const root = temp(t, 'ct-sync-utf16-');
  const le = Buffer.concat([Buffer.from([255, 254]), Buffer.from('class Example { string name = "한글"; }\r\n', 'utf16le')]);
  const be = Buffer.concat([Buffer.from([254, 255]), Buffer.from('<?xml version="1.0" encoding="utf-16"?><configuration/>', 'utf16le').swap16()]);
  fs.writeFileSync(path.join(root, 'Example.cs'), le);
  fs.writeFileSync(path.join(root, 'App.config'), be);
  const scan = await collectProject(root);
  assert.deepEqual(scan.skipped, []);
  assert.equal(scan.files.find(f => f.path === 'Example.cs').content, 'class Example { string name = "한글"; }\n');
  assert.equal(scan.files.find(f => f.path === 'App.config').content, '<?xml version="1.0" encoding="utf-8"?><configuration/>');
});

test('Eclipse source folders accept reordered attributes and Unicode Java package names', () => {
  const files = [{ path: '.classpath', content: '<classpath><classpathentry path="src" kind="src"/><classpathentry kind="src" path="gen"/></classpath>' },
    { path: 'src/학교/Main.java', content: 'package 학교; public class Main { public static void main(String[] a) {} }' }];
  const folders = sourceFolders(files);
  assert.deepEqual(folders, ['src', 'gen']);
  assert.deepEqual(javaMainClasses(files, folders), ['학교.Main']);
});

test('Linux project synchronization rejects paths that collide on Windows', { skip: process.platform !== 'linux' }, async t => {
  const root = temp(t, 'ct-sync-case-');
  write(root, 'src/Main.java', 'class Main {}');
  write(root, 'src/main.java', 'class main {}');
  await assert.rejects(collectProject(root), /이름이 충돌/);
});

test('Windows MSBuild consumes a verified offline NuGet DLL and runs the compiled console application', { skip: process.platform !== 'win32', timeout: 120_000 }, async t => {
  const vs = await require('../core/external-ide/ide-detect.cjs').detectVisualStudio({ framework: 'v4.7.2' });
  if (!vs.msbuild) return t.skip('MSBuild 없음');
  const { runBinary } = require('../core/multi-runner.cjs');
  const { zipStore } = require('../core/external-ide/eclipse-import.cjs');
  const dir = temp(t, 'ct-nuget-real-');
  const csc = path.join(process.env.SystemRoot || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  if (!fs.existsSync(csc)) return t.skip('Framework C# 컴파일러 없음');
  const source = path.join(dir, 'Example.cs'), dll = path.join(dir, 'ClassTimeExample.dll');
  fs.writeFileSync(source, 'public static class Example { public static string Value() { return "offline-verified"; } }');
  const compiled = await runBinary(csc, ['/nologo','/target:library','/out:' + dll, source], dir, '', 30_000);
  assert.equal(compiled.exitCode, 0, JSON.stringify(compiled));
  const bytes = zipStore([{name:'lib/net472/ClassTimeExample.dll', data:fs.readFileSync(dll)}]);
  const pkg = {id:'ClassTime.Offline.Example', version:'1.2.3'};
  const lock = JSON.stringify({version:1, dependencies:{'.NETFramework,Version=v4.7.2':{[pkg.id]:{type:'Direct',resolved:pkg.version,contentHash:createHash('sha512').update(bytes).digest('base64')}}}});
  const cache = path.join(dir, 'cache');
  write(cache, 'classtime.offline.example/1.2.3/classtime.offline.example.1.2.3.nupkg', bytes);
  const workspace = workspaceWith({id:'p-locked', title:'Offline', externalIde:{enabled:true, projectName:'OfflineApp', csharp:{projectType:'console', framework:'v4.7.2'}}, nugetPackages:[pkg],
    files:[{id:'main',path:'Program.cs',content:'using System; class Program { static void Main() { Console.WriteLine(Example.Value()); } }',readOnly:false},{id:'lock',path:'packages.lock.json',content:lock,readOnly:true}],
    tests:[test1('t',{expectedOutput:'offline-verified'})]}, {language:'csharp'});
  const lesson = workspace.lessons[0], problem = lesson.problems[0], files = gradingFiles({workspace,lesson,problem,sources:problem.files,snapshot:null});
  const result = await judgeExternal({workspace,lesson,problem,files,tests:problem.tests,settings:{language:'csharp'},tools:{msbuild:vs.msbuild,packageRoots:[cache]}});
  assert.equal(result.passed,true,JSON.stringify(result));
  assert.equal(result.runtime.nugetMode,'locked-offline');
  assert.equal(result.runtime.dependencies[0].contentHash,createHash('sha512').update(bytes).digest('base64'));

  // Older school projects with packages.config + explicit DLL HintPath references
  // must continue to grade without requiring teachers to migrate to PackageReference.
  const legacyWorkspace=workspaceWith({id:'p-legacy',title:'Legacy offline',externalIde:{enabled:true,projectName:'LegacyApp',csharp:{projectType:'console',framework:'v4.7.2'}},nugetPackages:[pkg],
    files:[{id:'main',path:'Program.cs',content:'using System; class Program { static void Main() { Console.WriteLine(Example.Value()); } }',readOnly:false}],
    tests:[test1('t',{expectedOutput:'offline-verified'})]}, {language:'csharp'});
  const legacyLesson=legacyWorkspace.lessons[0],legacyProblem=legacyLesson.problems[0];
  const legacyProject='<Project><PropertyGroup><OutputType>Exe</OutputType><AssemblyName>LegacyApp</AssemblyName></PropertyGroup><ItemGroup><Reference Include="System" /><Reference Include="ClassTimeExample"><HintPath>../packages/'+pkg.id+'.'+pkg.version+'/lib/net472/ClassTimeExample.dll</HintPath><Private>True</Private></Reference><Compile Include="Program.cs" /></ItemGroup></Project>';
  write(cache,pkg.id+'.'+pkg.version+'/lib/net472/ClassTimeExample.dll',fs.readFileSync(dll));
  const legacyFiles=[{path:'LegacyApp/LegacyApp.csproj',content:legacyProject},{path:'LegacyApp/Program.cs',content:legacyProblem.files[0].content}];
  const old=await judgeExternal({workspace:legacyWorkspace,lesson:legacyLesson,problem:legacyProblem,files:legacyFiles,tests:legacyProblem.tests,settings:{language:'csharp'},tools:{msbuild:vs.msbuild,packageRoots:[cache]}});
  assert.equal(old.passed,true,JSON.stringify(old));
  assert.equal(old.runtime.nugetMode,'legacy-local');
  assert.equal(old.runtime.dependencies[0].sha256,createHash('sha256').update(fs.readFileSync(dll)).digest('hex'));
  const wrongVersion=await judgeExternal({workspace:legacyWorkspace,lesson:legacyLesson,problem:legacyProblem,files:legacyFiles.map(f=>f.path.endsWith('.csproj')?{...f,content:f.content.replace(pkg.version,'9.9.9')}:f),tests:legacyProblem.tests,settings:{language:'csharp'},tools:{msbuild:'not-executed'}});
  assert.equal(wrongVersion.infrastructure,true);
  assert.match(wrongVersion.error,/교사가 지정한 버전/);
});

test('protected teacher source survives missing and altered IDE snapshots', async t => {
  const workspace = workspaceWith({ id:'p-protected', title:'Protected', externalIde:{enabled:true,projectName:'App'}, files:[
    {id:'locked',path:'Locked.java',content:'class Locked {}',readOnly:true},
    {id:'editable',path:'Main.java',content:'class Main {}',readOnly:false}
  ],tests:[test1('t')] });
  const lesson=workspace.lessons[0], problem=lesson.problems[0];
  const split=splitScan({workspace,lesson,problem,current:problem.files,scan:{files:[],skipped:[]}});
  assert.deepEqual(split.snapshot.missing,['src/Main.java']);
  assert.ok(split.warnings.some(w=>w.includes('Locked.java')&&w.includes('읽기 전용')));
  assert.equal(split.canRemove,false);
  const restored=gradingFiles({workspace,lesson,problem,sources:[],snapshot:{files:[{path:'src/Locked.java',content:'class Changed {}'}],missing:['src/Locked.java','src/Main.java']}});
  assert.deepEqual(restored,[{path:'src/Locked.java',content:'class Locked {}'}]);
});

test('JDK version mismatch is an environment failure before compilation', async t=>{
  const root=temp(t,'ct-jdk-mismatch-');
  write(root,'release','JAVA_VERSION="17.0.12"\n');
  const workspace=workspaceWith({id:'p',title:'Java version',externalIde:{enabled:true,projectName:'VersionCheck',java:{compliance:21}},files:[{id:'f',path:'Main.java',content:'class Main { public static void main(String[] args) {} }',readOnly:false}],tests:[test1('t')]});
  const lesson=workspace.lessons[0],problem=lesson.problems[0];
  const result=await judgeExternal({workspace,lesson,problem,files:gradingFiles({workspace,lesson,problem,sources:problem.files,snapshot:null}),tests:problem.tests,settings:{language:'java'},tools:{jdkHome:root,javac:'not-executed',java:'not-executed'}});
  assert.equal(result.infrastructure,true);
  assert.equal(result.score,null);
  assert.equal(result.runtime.javaCompliance,21);
  assert.match(result.error,/JDK.*17.*Java 21/);
});
