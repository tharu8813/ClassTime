'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const eclipse = require('../core/external-ide/adapters/eclipse.cjs');
const vs = require('../core/external-ide/adapters/visualstudio.cjs');
const judge = require('../core/external-ide/judge.cjs');
const java = require('../core/runtime/adapters/java.cjs');

test('external adapter extraction retains legacy exports and Java source-root filtering', () => {
  for (const name of ['javaMainClasses', 'sourceFolders', 'pickMainClass']) assert.equal(judge[name], eclipse[name]);
  for (const name of ['sanitizeCsproj', 'findPackage']) assert.equal(judge[name], vs[name]);
  const files = [
    { path: '.classpath', content: '<classpathentry kind="src" path="sources"/>' },
    { path: 'sources/app/Main.java', content: 'package app; class Main { public static void main(String[] args) {} }' },
    { path: 'other/Other.java', content: 'class Other { static void main(String[] args) {} }' }
  ];
  assert.deepEqual(eclipse.sourceFolders(files), ['sources']);
  assert.deepEqual(eclipse.javaMainClasses(files, eclipse.sourceFolders(files)), ['app.Main']);
  assert.deepEqual(java.javaMainClasses(files), ['app.Main', 'Other']);
  assert.equal(eclipse.pickMainClass(['app.Main'], 'Main'), 'app.Main');
});

test('external compiler adapters return the existing missing-source failures without launching a compiler', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ct-ext-adapter-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const out = path.join(dir, 'out');
  await fs.mkdir(out);
  const common = { workspace: { libraries: [] }, problem: { libraryIds: [] }, files: [], settings: {},
    toolchains: {}, tools: { javac: 'unused', java: 'unused', jdkHome: dir, msbuild: 'unused' },
    environment: {}, dir, out, warnings: [], needsMain: true, needsGui: false, name: 'Example', BUILD_LIMIT: 180000 };
  const j = await eclipse.buildProject(common);
  assert.equal(j.compilation.exitCode, 1);
  assert.match(j.compilation.stderr, /Java 소스가 없습니다/);
  assert.equal(j.launch, null);
  assert.equal(j.guiError, null);
  const c = await vs.buildProject(common);
  assert.equal(c.compilation.exitCode, 1);
  assert.match(c.compilation.stderr, /\.csproj/);
  assert.equal(c.launch, null);
  assert.equal(c.guiError, null);
});

test('Phase 5 Java source roots and Unicode packages survive shared adapter dispatch', () => {
  const files = [
    { path: '.classpath', content: "<classpathentry path='sources' kind='src'/>" },
    { path: 'sources/수업/Main.java', content: 'package 수업; class Main { public static void main(String[] args) {} }' }
  ];
  assert.deepEqual(eclipse.sourceFolders(files), ['sources']);
  assert.deepEqual(eclipse.javaMainClasses(files, eclipse.sourceFolders(files)), ['수업.Main']);
  assert.deepEqual(java.javaMainClasses(files), ['수업.Main']);
});

test('external adapters report dependency failures before compiler invocation', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ct-ext-dependency-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const out = path.join(dir, 'out');
  await fs.mkdir(out);
  const common = { workspace: { libraries: [] }, problem: { libraryIds: ['missing'] }, files: [],
    settings: {}, toolchains: {}, tools: { javac: 'unused', java: 'unused', jdkHome: dir },
    environment: {}, dir, out, warnings: [], needsMain: true, needsGui: false, name: 'Example', BUILD_LIMIT: 180000 };
  const j = await eclipse.buildProject(common);
  assert.match(j.dependencyError, /JAR.*missing/);
  assert.deepEqual(common.environment.dependencies, []);
  const clean = vs.sanitizeCsproj('<Project><ItemGroup><PackageReference Include="Example" Version="1.0.0" /></ItemGroup><PropertyGroup><TargetFrameworkVersion>v4.8</TargetFrameworkVersion></PropertyGroup></Project>', { name: 'Example', framework: 'v4.8' });
  assert.deepEqual(clean.packageReferences, ['Example']);
  assert.equal(clean.targetFramework, 'v4.8');
  assert.equal(vs.findPackage({ id: 'Example', version: '1.0.0', file: '../outside.dll' }), null);
});
