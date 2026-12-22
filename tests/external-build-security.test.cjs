'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { MSBUILD_SECURITY_ARGS, isBuildCustomization, validateProjectFiles, safePackage, buildEnvironment, validateBuildXml, externalIsolation, assertProtectedExternal } = require('../core/external-ide/build-security.cjs');
const { sanitizeCsproj, judgeExternal, findPackage } = require('../core/external-ide/judge.cjs');
test('외부 프로젝트는 경로 탈출, Windows 장치명, 중복, 내부 실행 파일을 차단', () => {
  for (const file of ['../a.cs','C:/a.cs','src/a.cs:stream','src/CON.cs','src/a.cs.','classtime-out/a.cs','classtime-gui-1.txt','classtime-sources.txt']) {
    assert.throws(() => validateProjectFiles([{ path:file, content:'' }]), /경로/);
  }
  assert.throws(() => validateProjectFiles([{path:'src/A.cs',content:''},{path:'src/a.cs',content:''}]), /중복/);
  assert.throws(() => validateProjectFiles([{path:'src',content:''},{path:'src/a.cs',content:''}]), /충돌/);
  assert.doesNotThrow(() => validateProjectFiles([{path:'src/Main.java',content:''},{path:'.project',content:''}]));
});
test('MSBuild implicit imports, response files, metadata expansion and package traversal are blocked', () => {
  for (const file of ['Directory.Build.props','Directory.Build.targets','App/App.csproj.user','App/MSBuild.rsp','App/MSBuild.exe.config'])
    assert.equal(isBuildCustomization(file),true);
  assert.ok(MSBUILD_SECURITY_ARGS.includes('-noAutoResponse'));
  assert.ok(MSBUILD_SECURITY_ARGS.includes('-p:ImportDirectoryBuildProps=false'));
  assert.ok(MSBUILD_SECURITY_ARGS.includes('-p:ImportDirectoryBuildTargets=false'));
  assert.ok(MSBUILD_SECURITY_ARGS.includes('-p:ImportUserLocationsByWildcardBeforeMicrosoftCSharpTargets=false'));
  const clean = sanitizeCsproj('<Project><ItemGroup><Compile Include="A.cs"><DependentUpon>$(Secret)</DependentUpon></Compile><None Include="Directory.Build.props"/><Reference Include="P"><HintPath>..\\packages\\P.1.2.3\\..\\outside.dll</HintPath></Reference></ItemGroup></Project>', {name:'App',framework:'v4.7.2'});
  assert.doesNotMatch(clean.csproj, /Secret|Directory.Build.props|outside.dll/);
  assert.equal(clean.packages.length,0);
  const bad={id:'..',version:'1.2.3',file:'outside.dll'};
  assert.equal(safePackage(bad),false);
  assert.equal(findPackage(bad),null);
});
test('MSBuild compiler environment contains only OS values and temporary profile', () => {
  const env = buildEnvironment('work',{Path:'bin',SystemRoot:'Windows',TEMP:'original',USERPROFILE:'private',OPENAI_API_KEY:'secret',MSBuildExtensionsPath:'untrusted',JAVA_TOOL_OPTIONS:'untrusted'});
  assert.equal(env.Path,'bin');assert.equal(env.SystemRoot,'Windows');assert.equal(env.TEMP,'work');assert.equal(env.USERPROFILE,'work');
  assert.equal(env.OPENAI_API_KEY,undefined);assert.equal(env.MSBuildExtensionsPath,undefined);assert.equal(env.JAVA_TOOL_OPTIONS,undefined);
});
test('MSBuild alone keeps the pre-18.9 resource rule so designer .resx files still build', () => {
  const source = {Path:'bin',msbuilddisablefeaturesfromversion:'99.0'};
  const msbuild = buildEnvironment('work',source,{binary:'C:\\VS\\MSBuild\\Current\\Bin\\MSBuild.exe'});
  assert.equal(msbuild.MSBUILDDISABLEFEATURESFROMVERSION,'18.9');
  assert.equal(Object.keys(msbuild).filter(key => key.toLowerCase() === 'msbuilddisablefeaturesfromversion').length,1);
  for (const binary of [undefined,'C:\\jdk\\bin\\javac.exe','C:\\Windows\\csc.exe','C:\\x\\MSBuild.exe.config'])
    assert.equal(Object.keys(buildEnvironment('work',{Path:'bin'},{binary})).some(key => /^msbuilddisablefeaturesfromversion$/i.test(key)),false,String(binary));
});
test('Windows sandbox gives the MSBuild change-wave value only to MSBuild.exe', {skip:process.platform!=='win32',timeout:120000}, async t => {
  const path=require('node:path'),fs=require('node:fs'),os=require('node:os'),{spawnSync}=require('node:child_process');
  const {runInSandbox}=require('../core/windows-sandbox.cjs');
  const helper=require('../scripts/build-sandbox.cjs').buildSandbox();
  const work=fs.mkdtempSync(path.join(os.tmpdir(),'ct-msbuild-env-'));
  t.after(()=>fs.rmSync(work,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
  const source=path.join(work,'Program.cs');
  fs.writeFileSync(source,'class Program { static void Main(){ System.Console.WriteLine(System.Environment.GetEnvironmentVariable("MSBUILDDISABLEFEATURESFROMVERSION") ?? "none"); }}');
  const csc=path.join(process.env.SystemRoot||'C:\\Windows','Microsoft.NET','Framework64','v4.0.30319','csc.exe');
  const expected={'MSBuild.exe':'18.9','Student.exe':'none'};
  for(const [name,value] of Object.entries(expected)){
    const dir=fs.mkdtempSync(path.join(work,'bin-')),binary=path.join(dir,name);
    assert.equal(spawnSync(csc,['/nologo','/out:'+binary,source],{windowsHide:true,encoding:'utf8'}).status,0);
    const run=await runInSandbox({binary,args:[],cwd:dir,input:'',limit:10000,language:'native',isolation:'lowintegrity',helper});
    assert.equal(run.exitCode,0,JSON.stringify(run));
    assert.equal(run.stdout.trim(),value,name);
  }
});
test('required sandbox missing aborts before layout, compiler and database callbacks', async () => {
  assert.throws(() => assertProtectedExternal({requireIsolation:true,sandboxHelper:'missing'}, {platform:'win32',exists:()=>false}), /중단/);
  assert.doesNotThrow(() => assertProtectedExternal({requireIsolation:true,sandboxHelper:'helper'}, {platform:'win32',exists:()=>true}));
  await assert.rejects(judgeExternal({toolchains:{requireIsolation:true},db:{reset(){throw Error('must not reset');}}}), /빌드 및 실행을 중단/);
});

test('C# build rejects dangerous resource types and XML external definitions',()=>{
  const resource=content=>[{path:'App/Form.resx',content}];
  for(const content of [
    '<root><data name="x" type="System.Resources.ResXFileRef, System.Windows.Forms"><value>C:\\secret.txt;System.String</value></data></root>',
    '<root><data name="x" type="Custom.Converter, StudentAssembly"><value>abc</value></data></root>',
    '<root><data name="x" mimetype="application/x-microsoft.net.object.binary.base64"><value>AAA</value></data></root>',
    '<root><data name="x" type="System.String, StudentAssembly"><value>abc</value></data></root>',
    '<root><data name="x" type="System&#46;String"><value>abc</value></data></root>',
    '<root><assembly alias="mscorlib" name="StudentAssembly" /></root>',
    '<root><data name="a>b" type="System.Resources.ResXFileRef, System.Windows.Forms"><value>secret</value></data></root>',
    '<root><x:data xmlns:x="urn:test" type="Custom.Converter, StudentAssembly"/></root>',
    '<root><data name="x" type="System.String" type="Custom.Converter"/></root>',
    '<root><x:assembly xmlns:x="urn:test" alias="mscorlib" name="StudentAssembly"/></root>',
    '<!DOCTYPE root [<!ENTITY ext SYSTEM "file:///private">]><root/>'
  ]) assert.throws(()=>validateBuildXml(resource(content)),/리소스|XML/);
  assert.doesNotThrow(()=>validateBuildXml(resource('<root><xsd:schema><xsd:element type="xsd:string"/></xsd:schema><data name="Text" xml:space="preserve"><value>안녕</value></data><data name="size" type="System.Int32, mscorlib"><value>42</value></data></root>')));
  assert.doesNotThrow(()=>validateBuildXml(resource('<?xml version="1.0" encoding="utf-8"?><root><!-- harmless --><data name="a>b"><value><![CDATA[<text>]]></value></data></root>')));
  assert.throws(()=>validateBuildXml([{path:'App/file.resources',content:''}]),/리소스/);
});
test('external console isolation uses AppContainer only without GUI or database dependencies',()=>{
  assert.equal(externalIsolation({}),'appcontainer');
  assert.equal(externalIsolation({engine:'mysql'}),'lowintegrity');
  assert.equal(externalIsolation({engine:'mssql'}),'job');
  assert.equal(externalIsolation({engine:'mssql',dedicatedDb:true}),'lowintegrity');
  assert.equal(externalIsolation({gui:true}),'lowintegrity');
  assert.equal(externalIsolation({manual:true,visible:true}),'lowintegrity');
  assert.ok(MSBUILD_SECURITY_ARGS.includes('-p:BuildProjectReferences=false'));
});

test('standard WinForms framework aliases work, redirected identities and extra assembly metadata are rejected',()=>{
  const res=content=>[{path:'App/Form1.resx',content:'<root>'+content+'</root>'}];
  const drawing='System.Drawing, Version=4.0.0.0, Culture=neutral, PublicKeyToken=b03f5f7f11d50a3a';
  const alias='<assembly alias="System.Drawing" name="'+drawing+'" />';
  const data='<data name="Size" type="System.Drawing.Size, System.Drawing"><value>200, 100</value></data>';
  assert.doesNotThrow(()=>validateBuildXml(res(alias+data)));
  for(const content of [
    alias+alias+data,
    alias.replace('b03f5f7f11d50a3a','0000000000000000')+data,
    alias.replace('alias="System.Drawing"','alias="mscorlib"')+data,
    data.replace('System.Drawing.Size, System.Drawing','System.Drawing.Size, mscorlib'),
    data.replace('System.Drawing.Size, System.Drawing','System.Drawing.Size, '+drawing+', CodeBase=C:\\private.dll')
  ])assert.throws(()=>validateBuildXml(res(content)),/리소스/);
});

test('legacy Job runtime stages only fresh regular output bytes and preserves config and dependencies', async t => {
  const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
  const { stageJobRuntime } = require('../core/external-ide/job-runtime.cjs');
  const output = await fs.mkdtemp(path.join(os.tmpdir(),'ct-stage-test-'));
  t.after(() => fs.rm(output,{recursive:true,force:true}));
  await fs.writeFile(path.join(output,'App.exe'),'app');
  await fs.writeFile(path.join(output,'ClassTimeGui.exe'),'harness');
  await fs.writeFile(path.join(output,'ClassTimeGui.exe.config'),'config');
  await fs.mkdir(path.join(output,'ko'));
  await fs.writeFile(path.join(output,'ko','App.resources.dll'),'dependency');
  const staged = await stageJobRuntime(output,{binary:path.join(output,'App.exe'),exe:path.join(output,'App.exe'),harness:path.join(output,'ClassTimeGui.exe'),roots:[],args:[]});
  t.after(() => fs.rm(staged.directory,{recursive:true,force:true}));
  assert.notEqual(staged.directory,output);
  assert.deepEqual(staged.launch.roots,[staged.directory]);
  assert.equal(await fs.readFile(staged.launch.binary,'utf8'),'app');
  assert.equal(await fs.readFile(staged.launch.harness,'utf8'),'harness');
  assert.equal(await fs.readFile(staged.launch.harness+'.config','utf8'),'config');
  assert.equal(await fs.readFile(path.join(staged.directory,'ko','App.resources.dll'),'utf8'),'dependency');
  await fs.writeFile(staged.launch.binary,'changed');
  assert.equal(await fs.readFile(path.join(output,'App.exe'),'utf8'),'app');
  await assert.rejects(stageJobRuntime(output,{binary:path.join(output,'missing.exe'),exe:path.join(output,'App.exe')}),/검증된 빌드 결과/);
  await fs.link(path.join(output,'App.exe'),path.join(output,'linked.exe'));
  await assert.rejects(stageJobRuntime(output,{binary:path.join(output,'App.exe'),exe:path.join(output,'App.exe')}),/파일 형식/);
});
