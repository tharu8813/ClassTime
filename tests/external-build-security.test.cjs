'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { MSBUILD_SECURITY_ARGS, isBuildCustomization, validateProjectFiles, safePackage, buildEnvironment, assertProtectedExternal } = require('../core/external-ide/build-security.cjs');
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
test('required sandbox missing aborts before layout, compiler and database callbacks', async () => {
  assert.throws(() => assertProtectedExternal({requireIsolation:true,sandboxHelper:'missing'}, {platform:'win32',exists:()=>false}), /중단/);
  assert.doesNotThrow(() => assertProtectedExternal({requireIsolation:true,sandboxHelper:'helper'}, {platform:'win32',exists:()=>true}));
  await assert.rejects(judgeExternal({toolchains:{requireIsolation:true},db:{reset(){throw Error('must not reset');}}}), /빌드 및 실행을 중단/);
});
