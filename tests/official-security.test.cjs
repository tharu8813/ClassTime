'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { withOfficialGrading, isOfficialGrading, assertOfficialIsolation, assertOfficialRuntime, assertExternalAllowed, withExternalGrading, assertOfficialDatabaseConnection, withSandboxHelper, assertHostProcess } = require('../core/official-security.cjs');
const { judgeExternal } = require('../core/external-ide/judge.cjs');
const { judge } = require('../core/runtime/judge.cjs');
const { runBinary } = require('../core/multi-runner.cjs');
const { runBinary: sharedRunBinary } = require('../core/runtime/process-runner.cjs');
const { guardTeacherIpc } = require('../electron/ipc-security.cjs');

test('공식 채점은 병렬 연습 실행과 분리되며 비격리 및 약한 격리를 거부', async () => {
  let release;
  const held = new Promise(resolve => { release = resolve; });
  const official = withOfficialGrading(async () => {
    await held;
    assert.equal(isOfficialGrading(), true);
    for (const mode of ['job', 'lowintegrity', 'none']) assert.throws(() => assertOfficialIsolation(mode), /공식 채점 보안 정책/);
    assert.doesNotThrow(() => assertOfficialIsolation('appcontainer'));
    assert.throws(() => assertOfficialRuntime({}, 'java'), /AppContainer/);
    assert.equal(runBinary, sharedRunBinary);
    assert.throws(() => sharedRunBinary('must-not-start', [], '.'), /호스트 프로세스/);
    assert.throws(() => runBinary('must-not-start', [], '.'), /호스트 프로세스/);
    assert.throws(() => assertExternalAllowed(), /외부 IDE/);
    withSandboxHelper('trusted-helper', () => {
      assert.doesNotThrow(() => assertHostProcess('trusted-helper'));
      assert.throws(() => assertHostProcess('other'), /호스트 프로세스/);
    });
    assert.throws(() => assertHostProcess('trusted-helper'), /호스트 프로세스/);
  });
  assert.equal(isOfficialGrading(), false);
  assert.doesNotThrow(() => assertOfficialIsolation('job'));
  assert.doesNotThrow(() => assertExternalAllowed());
  release(); await official;
  assert.equal(isOfficialGrading(), false);
});
test('외부 IDE 공식 채점은 프로젝트 준비, DB 초기화, 실행 전에 중단', async () => {
  let called = false;
  await assert.rejects(withOfficialGrading(() => judgeExternal({
    db: { reset() { called = true; } }, tools: { run() { called = true; } }
  })), /공식 채점 보안 정책/);
  assert.equal(called, false);
});
test('공식 일반 코드 채점은 도우미 부재를 오답이 아닌 오류로 반환하는 경로 사용', async () => {
  await assert.rejects(withOfficialGrading(() => judge({ problem: {}, settings: { language: 'java' },
    tests: [{ type: 'console' }], toolchains: {} })), /AppContainer/);
});
test('교사 IPC는 등록된 교사 최상위 문서에서만 실행', async () => {
  const handlers = new Map(), ipc = { handle: (channel, handler) => handlers.set(channel, handler) };
  const mainFrame = { url: 'classtime://app/src/teacher.html#review=123' };
  const teacher = { mainFrame }, preview = { mainFrame: { url: 'classtime://app/src/student.html' } };
  const trusted = new WeakSet([teacher]);
  const guarded = guardTeacherIpc(ipc, 'teacher', trusted);
  for (const name of ['teacher:gradebook', 'workspace:save', 'db:provision', 'ai:agent-send', 'run:start', 'run:input', 'run:stop']) {
    guarded.handle(name, () => 'allowed');
    const invoke = handlers.get(name);
    assert.equal(invoke({ sender: teacher, senderFrame: mainFrame }), 'allowed');
    assert.throws(() => invoke({ sender: preview, senderFrame: preview.mainFrame }), /승인된 창/);
    assert.throws(() => invoke({ sender: teacher, senderFrame: { url: mainFrame.url } }), /승인된 창/);
    mainFrame.url = 'classtime://app/src/student.html';
    assert.throws(() => invoke({ sender: teacher, senderFrame: mainFrame }), /승인된 페이지/);
    mainFrame.url = 'classtime://app/src/teacher.html#review=123';
  }
  guardTeacherIpc(ipc, 'student', trusted).handle('teacher:gradebook', () => 'bad');
  assert.throws(() => handlers.get('teacher:gradebook')({ sender: teacher, senderFrame: mainFrame }), /승인된 창/);
  guardTeacherIpc(ipc, 'student', trusted).handle('run:start', () => 'student run');
  assert.equal(handlers.get('run:start')({ sender: preview, senderFrame: preview.mainFrame }), 'student run');
  guarded.handle('preview:check', () => 'preview');
  assert.equal(handlers.get('preview:check')({ sender: preview, senderFrame: preview.mainFrame }), 'preview');
});

test('교육용 외부 채점 정책은 DB 및 비격리 우회를 거부하고 기본 콘솔 실행은 승인 없이 허용하는 정책을 사용',async()=>{
  let asked=0;
  await withOfficialGrading(async()=>{
    await assert.rejects(withExternalGrading({kind:'eclipse',engine:'mysql',gui:true,toolchains:{}},()=>{throw Error('must not run')}),/별도 실습 PC/);
    await assert.rejects(withExternalGrading({kind:'visualstudio',engine:'mssql',toolchains:{}},()=>{throw Error('must not run')}),/별도 실습 PC/);
    await assert.rejects(withExternalGrading({kind:'eclipse',injected:true,toolchains:{}},()=>{throw Error('must not run')}),/네이티브 보호/);
    await assert.rejects(withExternalGrading({kind:'eclipse',gui:false,toolchains:{}},()=>{throw Error('must not run')}),/AppContainer/);
    assert.throws(()=>assertOfficialIsolation('lowintegrity'),/공식 채점 보안 정책/);
  },{confirmLimitedExternal:async()=>{asked++;return true;}});
  assert.equal(asked,0);
});
test('Windows 공식 외부 경로의 제한 승인은 범위 내에서만 유효하며 Job-only와 호스트 실행은 차단', {skip:process.platform!=='win32'},async()=>{
  const helper=require('../scripts/build-sandbox.cjs').buildSandbox();
  const toolchains={sandboxHelper:helper,sandboxRoot:require('node:os').tmpdir()};
  let asked=0;
  await withOfficialGrading(async()=>{
    await withExternalGrading({kind:'eclipse',gui:false,toolchains},()=>{
      assertExternalAllowed();assertOfficialIsolation('appcontainer');
      assert.throws(()=>assertOfficialIsolation('lowintegrity'),/공식 채점 보안 정책/);
    });
    await withExternalGrading({kind:'visualstudio',gui:true,toolchains},()=>{
      assertExternalAllowed();assertOfficialIsolation('lowintegrity');assertOfficialIsolation('appcontainer');
      assert.throws(()=>assertOfficialIsolation('job'),/공식 채점 보안 정책/);
      assert.throws(()=>assertHostProcess('msbuild.exe'),/호스트 프로세스/);
      withSandboxHelper(helper,()=>assertHostProcess(helper));
    });
    assert.throws(()=>assertOfficialIsolation('lowintegrity'),/공식 채점 보안 정책/);
  },{confirmLimitedExternal:async()=>{asked++;return true;}});
  assert.equal(asked,1);
  await assert.rejects(withOfficialGrading(()=>withExternalGrading({kind:'visualstudio',toolchains},()=>{throw Error('must not run')})),/승인하지/);
});

function officialWorkspace(language, externalIde, tests) {
  const {normalizeWorkspace,KIND,SCHEMA_VERSION}=require('../core/workspace.cjs');
  const workspace=normalizeWorkspace({kind:KIND,schemaVersion:SCHEMA_VERSION,id:'official-test',title:'보호된 채점',
    settings:{language},libraries:[],lessons:[{id:'l',title:'실습',settings:{},problems:[{
      id:'p',title:'실습',type:'console',description:'',points:10,files:[],externalIde,tests
    }]}]});
  const lesson=workspace.lessons[0],problem=lesson.problems[0];
  return {workspace,lesson,problem,tests:problem.tests,settings:{language}};
}
const consoleCase={id:'c',type:'console',input:'',expectedOutput:'ok',weight:1,required:true};
function officialToolchains(t){
  const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'ct-official-test-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
  return {sandboxHelper:require('../scripts/build-sandbox.cjs').buildSandbox(),sandboxRoot:root,requireIsolation:true};
}
test('Windows official Java console and Swing preserve protected grading and report the actual policy', {skip:process.platform!=='win32',timeout:180000},async t=>{
  const fs=require('node:fs'),path=require('node:path');
  const jdk=[process.env.JAVA_HOME,path.resolve('vendor/jdk')].filter(Boolean).find(root=>
    ['bin/java.exe','bin/javac.exe','release'].every(file=>fs.existsSync(path.join(root,file))));
  if(!jdk){t.skip('Java JDK 없음');return;}
  const toolchains={...officialToolchains(t),jdk};
  let approvals=0;
  const consoleProblem=officialWorkspace('java',{enabled:true,java:{projectType:'console'}},[consoleCase]);
  const consoleResult=await withOfficialGrading(()=>judgeExternal({...consoleProblem,toolchains,files:[
    {path:'src/Main.java',content:'public class Main { public static void main(String[] args) { System.out.println("ok"); } }'}
  ]}),{confirmLimitedExternal:async()=>{approvals++;return false;}});
  assert.equal(consoleResult.passed,true,JSON.stringify(consoleResult));
  assert.equal(consoleResult.runtime.isolated,true);
  assert.equal(consoleResult.runtime.securityPolicy,'appcontainer');
  assert.equal(approvals,0);
  const guiCase={id:'g',type:'gui',form:'Main',steps:[{action:'read',target:'label',value:'ok'}],weight:1,required:true};
  const guiProblem=officialWorkspace('java',{enabled:true,java:{projectType:'swing'}},[guiCase]);
  const options={...guiProblem,toolchains,files:[{path:'src/Main.java',content:'import javax.swing.*; public class Main extends JFrame { JLabel label=new JLabel("ok"); public Main(){ add(label); pack(); } }'}]};
  await assert.rejects(withOfficialGrading(()=>judgeExternal(options)),/승인하지/);
  const guiResult=await withOfficialGrading(()=>judgeExternal(options),{confirmLimitedExternal:async()=>{approvals++;return true;}});
  assert.equal(guiResult.passed,true,JSON.stringify(guiResult));
  assert.equal(guiResult.runtime.isolated,false);
  assert.equal(guiResult.runtime.isolation,'lowintegrity');
  assert.equal(guiResult.runtime.compileIsolation,'appcontainer');
  assert.equal(guiResult.runtime.securityPolicy,'teacher-approved-limited');
  assert.equal(approvals,1);
});
test('Windows official C# console uses limited compiler and AppContainer runtime', {skip:process.platform!=='win32',timeout:180000},async t=>{
  const vs=await require('../core/external-ide/ide-detect.cjs').detectVisualStudio({framework:'v4.7.2'});
  if(!vs.msbuild || vs.problems?.some(p=>p.includes('대상 팩'))){t.skip('Visual Studio/MSBuild 대상 팩 없음');return;}
  const toolchains=officialToolchains(t);
  const options={...officialWorkspace('csharp',{enabled:true,csharp:{projectType:'console'}},[consoleCase]),toolchains,files:[
    {path:'ConsoleApp.csproj',content:'<Project><PropertyGroup><OutputType>Exe</OutputType></PropertyGroup><ItemGroup><Compile Include="Program.cs" /></ItemGroup></Project>'},
    {path:'Program.cs',content:'using System; class Program { static void Main(){ Console.WriteLine("ok"); } }'}
  ]};
  const result=await withOfficialGrading(()=>judgeExternal(options),{confirmLimitedExternal:async()=>true});
  assert.equal(result.passed,true,JSON.stringify(result));
  assert.equal(result.runtime.compileIsolation,'lowintegrity');
  assert.equal(result.runtime.isolation,'appcontainer');
  assert.equal(result.runtime.isolated,false);
  assert.equal(result.runtime.securityPolicy,'teacher-approved-limited');
});

test('temporary DB credentials are never accepted outside the approved official MySQL scope',()=>{
  const connection={database:'ct_grade_'+'a'.repeat(32),user:'ctdb_'+'b'.repeat(24),password:'Ct!9'+'c'.repeat(48)};
  assert.throws(()=>assertOfficialDatabaseConnection(connection,'lowintegrity'),/승인된 MySQL/);
  withOfficialGrading(()=>assert.throws(()=>assertOfficialDatabaseConnection(connection,'lowintegrity'),/승인된 MySQL/));
});
test('Windows dedicated MySQL scope passes only temporary connection fields to native process', {skip:process.platform!=='win32',timeout:60000},async t=>{
  const path=require('node:path'),fs=require('node:fs'),os=require('node:os');
  const {spawnSync}=require('node:child_process');
  const {runInSandbox}=require('../core/windows-sandbox.cjs');
  const toolchains=officialToolchains(t),work=fs.mkdtempSync(path.join(os.tmpdir(),'ct-db-env-'));
  t.after(()=>fs.rmSync(work,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
  const source=path.join(work,'Program.cs'),binary=path.join(work,'test.exe');
  fs.writeFileSync(source,'using System; class Program { static void Main(){ Console.WriteLine(Environment.GetEnvironmentVariable("CLASSTIME_DB_NAME")); Console.WriteLine(Environment.GetEnvironmentVariable("CLASSTIME_DB_USER")); Console.WriteLine(Environment.GetEnvironmentVariable("CLASSTIME_DB_PASSWORD") != null); Console.WriteLine(Environment.GetEnvironmentVariable("CLASSTIME_GRADING_MYSQL_ADMIN_PASSWORD") == null); }}');
  const csc=path.join(process.env.SystemRoot||'C:\\Windows','Microsoft.NET','Framework64','v4.0.30319','csc.exe');
  assert.equal(spawnSync(csc,['/nologo','/out:'+binary,source],{windowsHide:true,encoding:'utf8'}).status,0);
  const dbConnection={database:'ct_grade_'+'a'.repeat(32),user:'ctdb_'+'b'.repeat(24),password:'Ct!9'+'c'.repeat(48)};
  const problem={files:[{content:'CLASSTIME_DB_NAME CLASSTIME_DB_USER CLASSTIME_DB_PASSWORD'}]};
  const prior=process.env.CLASSTIME_GRADING_MYSQL_ADMIN_PASSWORD;
  process.env.CLASSTIME_GRADING_MYSQL_ADMIN_PASSWORD='test-admin-password';
  t.after(()=>{if(prior===undefined)delete process.env.CLASSTIME_GRADING_MYSQL_ADMIN_PASSWORD;else process.env.CLASSTIME_GRADING_MYSQL_ADMIN_PASSWORD=prior;});
  await withOfficialGrading(()=>withExternalGrading({kind:'visualstudio',engine:'mysql',problem,toolchains},async db=>{
    assert.equal(db.officialScratch,true);
    assert.throws(()=>assertOfficialDatabaseConnection(dbConnection,'appcontainer'),/승인된 MySQL/);
    const run=await runInSandbox({binary,args:[],cwd:work,input:'',limit:10000,language:'native',isolation:'lowintegrity',helper:toolchains.sandboxHelper,dbConnection});
    assert.equal(run.exitCode,0,JSON.stringify(run));
    assert.equal(run.isolation,'lowintegrity');
    assert.deepEqual(run.stdout.trim().split(/\r?\n/),[dbConnection.database,dbConnection.user,'True','True']);
  }),{confirmLimitedExternal:async()=>true,withOfficialDatabase:async(_problem,task)=>task({officialScratch:true})});
});

test('Windows dedicated SQL Server approval permits only the limited runtime, never Job-only', {skip:process.platform!=='win32'},async t=>{
  const toolchains=officialToolchains(t),problem={files:[{content:'CLASSTIME_DB_NAME CLASSTIME_DB_USER CLASSTIME_DB_PASSWORD'}]};
  const dbConnection={database:'ct_grade_'+'a'.repeat(32),user:'ctdb_'+'b'.repeat(24),password:'Ct!9'+'c'.repeat(48)};
  let approved=0;
  await withOfficialGrading(()=>withExternalGrading({kind:'visualstudio',engine:'mssql',problem,toolchains},db=>{
    assert.equal(db.engine,'mssql');
    assertOfficialIsolation('lowintegrity');
    assertOfficialDatabaseConnection(dbConnection,'lowintegrity');
    assert.throws(()=>assertOfficialIsolation('job'),/공식 채점 보안 정책/);
  }),{confirmLimitedExternal:async options=>{assert.equal(options.engine,'mssql');approved++;return true;},
    withOfficialDatabase:async(_problem,task)=>task({engine:'mssql',officialScratch:true})});
  assert.equal(approved,1);
});

test('Windows official WinForms with standard designer resources supports approved hidden-desktop grading', {skip:process.platform!=='win32',timeout:180000},async t=>{
  const vs=await require('../core/external-ide/ide-detect.cjs').detectVisualStudio({framework:'v4.7.2'});
  if(!vs.msbuild||vs.problems?.some(p=>p.includes('대상 팩'))){t.skip('Visual Studio/MSBuild 대상 팩 없음');return;}
  const toolchains=officialToolchains(t);
  const guiCase={id:'g',type:'gui',form:'Sample.Form1',steps:[{action:'read',target:'label',value:'ok'}],weight:1,required:true};
  const resx='<root><resheader name="resmimetype"><value>text/microsoft-resx</value></resheader><resheader name="version"><value>2.0</value></resheader>'+
    '<resheader name="reader"><value>System.Resources.ResXResourceReader, System.Windows.Forms</value></resheader><resheader name="writer"><value>System.Resources.ResXResourceWriter, System.Windows.Forms</value></resheader>'+
    '<assembly alias="System.Drawing" name="System.Drawing, Version=4.0.0.0, Culture=neutral, PublicKeyToken=b03f5f7f11d50a3a" />'+
    '<data name="Size" type="System.Drawing.Size, System.Drawing"><value>200, 100</value></data><data name="Message"><value>ok</value></data></root>';
  const options={...officialWorkspace('csharp',{enabled:true,csharp:{projectType:'windows-forms',framework:'v4.7.2'}},[guiCase]),toolchains,files:[
    {path:'Sample.csproj',content:'<Project><PropertyGroup><OutputType>WinExe</OutputType><RootNamespace>Sample</RootNamespace><AssemblyName>Sample</AssemblyName></PropertyGroup><ItemGroup><Reference Include="System"/><Reference Include="System.Windows.Forms"/><Reference Include="System.Drawing"/><Compile Include="Form1.cs"/><EmbeddedResource Include="Form1.resx"><DependentUpon>Form1.cs</DependentUpon></EmbeddedResource></ItemGroup></Project>'},
    {path:'Form1.cs',content:'using System; using System.Drawing; using System.Windows.Forms; using System.Resources; namespace Sample { public class Form1 : Form { public Form1() { var r=new ResourceManager("Sample.Form1",typeof(Form1).Assembly); ClientSize=(Size)r.GetObject("Size"); Controls.Add(new Label { Name="label",Text=r.GetString("Message") }); } [STAThread] static void Main(){ Application.Run(new Form1()); } } }'},
    {path:'Form1.resx',content:resx}
  ]};
  await assert.rejects(withOfficialGrading(()=>judgeExternal(options)),/승인하지/);
  const result=await withOfficialGrading(()=>judgeExternal(options),{confirmLimitedExternal:async()=>true});
  assert.equal(result.passed,true,JSON.stringify(result));
  assert.equal(result.runtime.compileIsolation,'lowintegrity');
  assert.equal(result.runtime.isolation,'lowintegrity');
  assert.equal(result.runtime.isolated,false);
  assert.equal(result.runtime.securityPolicy,'teacher-approved-limited');
});
