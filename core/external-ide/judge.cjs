'use strict';
// C5 grading of external-IDE problems (docs/COMPETITION_DESIGN.md §6–7): build the student's
// Eclipse / Visual Studio project in a temporary folder exactly as it was synced, run it once per
// test with the test's standard input, then compare the output and, for DB problems, the result
// of the teacher's check query. The problem database is re-created before every test.
//
// Build: Java → javac (--release <compliance>, the teacher's JARs, -proc:none so no annotation
// processor runs); C# → MSBuild of a *rebuilt* .csproj that keeps only the student's items
// (sources, forms, resources, references) — targets, imports and tasks from the student's file are
// dropped and implicit build customizations disabled. Native builds use Low Integrity + Job Object.
// Non-GUI/non-DB runtime uses AppContainer. GUI uses Low Integrity; SQL Server problems use Job only,
// because Low Integrity cannot reach .\SQLEXPRESS over Shared Memory (§6, option 2).
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { runBinary, toolFor } = require('../multi-runner.cjs');
const { assertExternalAllowed, isOfficialGrading, withExternalGrading } = require('../official-security.cjs');
const { MSBUILD_SECURITY_ARGS, isBuildCustomization, validateProjectFiles, safeRelative, safePackage, buildEnvironment, validateBuildXml, externalIsolation, assertProtectedExternal } = require('./build-security.cjs');
const { compare, scoreTests } = require('../java-engine.cjs');
const { DEFAULT_SETTINGS, EXTERNAL_IDE_DEFAULTS } = require('../workspace.cjs');
const { layout } = require('./project-sync.cjs');
const { bindSessionDatabase } = require('../db/grading-session.cjs');
const { resolveLockedNuget } = require('./nuget-offline.cjs');

const BUILD_LIMIT = 180_000, MIN_RUN_LIMIT = 10_000, GUI_RUN_LIMIT = 40_000, CHECK_ROWS = 5000;
const CSC = path.join(process.env.SystemRoot || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
const xml = value => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const unxml = value => String(value).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const BOM = '\uFEFF';

// ---------------------------------------------------------------- C# project rebuilt for grading
const ITEM_TYPES = ['Compile', 'EmbeddedResource', 'None', 'Content', 'EntityDeploy', 'Reference'];
const ITEM_METADATA = new Set(['DependentUpon', 'SubType', 'AutoGen', 'DesignTime', 'DesignTimeSharedInput', 'Generator', 'LastGenOutput', 'CopyToOutputDirectory', 'CustomToolNamespace', 'HintPath', 'Private', 'SpecificVersion', 'EmbedInteropTypes']);
const SAFE_ITEM = /^(?![\\/])(?!.*(?:^|[\\/])\.\.(?:[\\/]|$))(?!.*[*?$%@;:<>|"])[^\x00-\x1f]{1,240}$/;
const REFERENCE = /^[\w.]+(?:\s*,\s*(?:Version|Culture|PublicKeyToken|processorArchitecture)=[\w.]+)*$/;
const PACKAGE_HINT = /^\.\.[\\/]packages[\\/]([\w.-]+?)\.(\d+(?:\.\d+){1,3}(?:-[\w.]+)?)[\\/]([\w.\\/+-]+\.dll)$/i;
const LOCAL_LIBRARY_HINT = /^lib[\\/][^\\/:*?"<>|;\x00-\x1f]+\.dll$/i;

function property(text, name) { return unxml(new RegExp(`<${name}>([^<]*)</${name}>`).exec(text)?.[1] || '').trim(); }

/**
 * @param text the student's .csproj (old-style .NET Framework project)
 * @returns {{ csproj, assemblyName, outputType, packages: {hint, id, version, file}[], warnings }}
 */
function sanitizeCsproj(text, { name, framework }) {
  const warnings = [], items = [], packages = [];
  const packageReferences = [...text.matchAll(/<PackageReference\b[^>]*>/gi)].map(match => unxml(/\bInclude\s*=\s*["']([^"']+)["']/i.exec(match[0])?.[1] || '?'));
  const assemblyName = /^[\p{L}\p{N}_.-]{1,100}$/u.test(property(text, 'AssemblyName')) ? property(text, 'AssemblyName') : name;
  const rootNamespace = /^[\p{L}_][\p{L}\p{N}_.]{0,200}$/u.test(property(text, 'RootNamespace')) ? property(text, 'RootNamespace') : name;
  const outputType = ['Exe', 'WinExe'].includes(property(text, 'OutputType')) ? property(text, 'OutputType') : 'WinExe';
  const targetFramework = /^v4\.[5-8](?:\.\d)?$/.test(property(text, 'TargetFrameworkVersion')) ? property(text, 'TargetFrameworkVersion') : framework;
  const startup = /^[\p{L}_][\p{L}\p{N}_.]{0,200}$/u.test(property(text, 'StartupObject')) ? property(text, 'StartupObject') : '';
  const pattern = new RegExp(`<(${ITEM_TYPES.join('|')})\\s+Include="([^"]*)"\\s*(?:/>|>([\\s\\S]*?)</\\1\\s*>)`, 'g');
  for (const match of text.matchAll(pattern)) {
    const [, type, rawInclude, body = ''] = match, include = unxml(rawInclude).trim();
    const metadata = [];
    for (const [, key, value] of body.matchAll(/<(\w+)>([^<]*)<\/\1>/g)) if (ITEM_METADATA.has(key) && key !== 'HintPath') {
      const decoded = unxml(value).trim();
      if (safeRelative(decoded)) metadata.push([key, decoded]);
    }
    if (type === 'Reference') {
      if (!REFERENCE.test(include)) { warnings.push(`참조 "${include}"는 채점 빌드에서 뺐습니다.`); continue; }
      const hint = unxml(/<HintPath>([^<]*)<\/HintPath>/.exec(body)?.[1] || '').trim();
      if (hint) {
        const pkg = PACKAGE_HINT.exec(hint);
        if (pkg && safePackage({ id: pkg[1], version: pkg[2], file: pkg[3] })) packages.push({ hint, id: pkg[1], version: pkg[2], file: pkg[3] });
        else if (!LOCAL_LIBRARY_HINT.test(hint) || !safeRelative(hint)) {
          warnings.push(`참조 "${include}"의 DLL 위치(${hint})는 채점 빌드에서 쓰지 않습니다.`);
          continue;
        }
        metadata.unshift(['HintPath', hint]);
      }
      items.push({ type, include, metadata }); continue;
    }
    if (!SAFE_ITEM.test(include) || !safeRelative(include) || isBuildCustomization(include.replace(/\\/g, '/'))) { warnings.push(`항목 "${include}"는 채점 빌드에서 뺐습니다.`); continue; }
    items.push({ type, include, metadata: metadata.filter(([key, value]) => key !== 'CopyToOutputDirectory' || ['Always', 'PreserveNewest'].includes(value)) });
  }
  if (!items.some(item => item.type === 'Compile')) warnings.push('프로젝트 파일에 컴파일할 소스(Compile 항목)가 없습니다.');
  const render = item => item.metadata.length
    ? `    <${item.type} Include="${xml(item.include)}">\n${item.metadata.map(([k, v]) => `      <${k}>${xml(v)}</${k}>`).join('\n')}\n    </${item.type}>`
    : `    <${item.type} Include="${xml(item.include)}" />`;
  const groups = ITEM_TYPES.map(type => items.filter(item => item.type === type)).filter(group => group.length)
    .map(group => `  <ItemGroup>\n${group.map(render).join('\n')}\n  </ItemGroup>`).join('\n');
  const csproj = `<?xml version="1.0" encoding="utf-8"?>
<Project ToolsVersion="15.0" xmlns="http://schemas.microsoft.com/developer/msbuild/2003">
  <Import Project="$(MSBuildExtensionsPath)\\$(MSBuildToolsVersion)\\Microsoft.Common.props" Condition="Exists('$(MSBuildExtensionsPath)\\$(MSBuildToolsVersion)\\Microsoft.Common.props')" />
  <PropertyGroup>
    <Configuration Condition=" '$(Configuration)' == '' ">Debug</Configuration>
    <Platform Condition=" '$(Platform)' == '' ">AnyCPU</Platform>
    <OutputType>${outputType}</OutputType>
    <RootNamespace>${xml(rootNamespace)}</RootNamespace>
    <AssemblyName>${xml(assemblyName)}</AssemblyName>
    <TargetFrameworkVersion>${targetFramework}</TargetFrameworkVersion>${startup ? `\n    <StartupObject>${xml(startup)}</StartupObject>` : ''}
    <PlatformTarget>AnyCPU</PlatformTarget>
    <OutputPath>bin\Debug\</OutputPath>
    <DebugSymbols>true</DebugSymbols>
    <DebugType>full</DebugType>
    <Optimize>false</Optimize>
    <DefineConstants>DEBUG;TRACE</DefineConstants>
    <WarningLevel>4</WarningLevel>
    <AutoGenerateBindingRedirects>true</AutoGenerateBindingRedirects>
  </PropertyGroup>
${groups}
  <Import Project="$(MSBuildToolsPath)\\Microsoft.CSharp.targets" />
</Project>
`;
  return { csproj, assemblyName, outputType, packages, packageReferences, targetFramework, warnings };
}

/** NuGet DLLs referenced as ..\packages\<id>.<version>\lib\…: the project's own packages folder first, then the user cache. */
function findPackage(pkg, { packageRoots = [], env = process.env } = {}) {
  if (!safePackage(pkg)) return null;
  const relative = pkg.file.split(/[\\/]+/);
  const candidates = packageRoots.map(root => path.join(root, `${pkg.id}.${pkg.version}`, ...relative));
  const home = env.USERPROFILE || env.HOME;
  if (env.NUGET_PACKAGES) candidates.push(path.join(env.NUGET_PACKAGES, pkg.id.toLowerCase(), pkg.version.toLowerCase(), ...relative));
  if (home) candidates.push(path.join(home, '.nuget', 'packages', pkg.id.toLowerCase(), pkg.version.toLowerCase(), ...relative));
  return candidates.find(file => { try { return fsSync.statSync(file).isFile(); } catch { return false; } }) || null;
}

// ---------------------------------------------------------------- Java sources and main class
function sourceFolders(files) {
  const classpath = files.find(file => file.path === '.classpath')?.content || '';
  const folders = [...classpath.matchAll(/<classpathentry\b[^>]*>/g)].filter(m => /\bkind\s*=\s*['"]src['"]/.test(m[0])).map(m => unxml(/\bpath\s*=\s*['"]([^'"]+)['"]/.exec(m[0])?.[1] || '').replace(/\\/g, '/').replace(/\/+$/, ''))
    .filter(folder => folder && !folder.startsWith('/') && !folder.split('/').includes('..'));
  return folders.length ? folders : ['src'];
}
function javaMainClasses(files, folders) {
  const found = [];
  for (const file of files) {
    const folder = folders.find(f => file.path.startsWith(`${f}/`));
    if (!folder || !file.path.endsWith('.java') || !/\bstatic\s+void\s+main\s*\(/.test(file.content)) continue;
    const pkg = /^\s*package\s+([\p{L}\p{N}_$.]+)\s*;/mu.exec(file.content.replace(/\/\*[\s\S]*?\*\//g, ''))?.[1];
    const simple = path.posix.basename(file.path, '.java');
    found.push(pkg ? `${pkg}.${simple}` : simple);
  }
  return found;
}
function pickMainClass(candidates, preferred) {
  const exact = candidates.find(c => c === preferred) || candidates.find(c => c.split('.').pop() === preferred);
  if (exact) return exact;
  if (candidates.length === 1) return candidates[0];
  throw new Error(candidates.length ? `main 메서드가 있는 클래스가 여러 개입니다(${candidates.join(', ')}). 교사가 문제 설정의 main 클래스를 정해야 합니다.` : 'main 메서드가 있는 클래스를 찾지 못했습니다.');
}

const { compareRows, canonicalCell, parseExpected } = require('./judge-compare.cjs');
const { encodeScenario, parseHarnessOutput, evaluateScenario, JAVA_HARNESS, CSHARP_HARNESS } = require('./gui-harness.cjs');

// ---------------------------------------------------------------- build + run
async function writeProject(dir, files, kind) {
  for (const file of files) {
    if (kind === 'visualstudio' && isBuildCustomization(file.path)) continue;
    const target = path.resolve(dir, ...file.path.split('/'));
    if (!target.startsWith(path.resolve(dir) + path.sep)) throw new Error('프로젝트 경로 오류');
    await fs.mkdir(path.dirname(target), { recursive: true });
    if (Buffer.isBuffer(file.data)) {
      await fs.writeFile(target, file.data);
      continue;
    }
    const vs = kind === 'visualstudio' && /\.(cs|resx|config|settings|csproj|sln)$/i.test(file.path);
    await fs.writeFile(target, vs ? BOM + file.content.replace(/\r?\n/g, '\r\n') : file.content, 'utf8');
  }
}

/**
 * @param files    project files from project-sync gradingFiles()
 * @param db       null, or { engine, reset(), check(sql) } for the problem database
 * @param tools    test seam: { javac, java, jdkHome, msbuild, csc, run, packageRoots, visible (GUI on the user's desktop) }
 */
async function judgeExternal(options = {}) {
  if (!isOfficialGrading()) return judgeExternalProtected(options);
  // The teacher's authority, not the student snapshot or the presence of a DB callback,
  // determines the runtime policy. A missing DB service must not downgrade a DB problem.
  const { workspace, lesson, problem, tests, toolchains = {}, db, tools = {}, interactiveLaunch } = options;
  if (!workspace || !lesson || !problem || !Array.isArray(tests)) assertExternalAllowed();
  const {kind} = layout(workspace,lesson,problem);
  const configuredEngine = problem.externalIde?.database?.engine;
  const engine = configuredEngine && configuredEngine !== 'none' ? configuredEngine : db?.engine;
  const gui = externalGui(kind,problem,tests);
  return withExternalGrading({kind,engine,gui,toolchains,problem,interactive:!!interactiveLaunch || !!tools.manualRun || !!tools.visible,
    injected:!!tools.run || !!tools.javac || !!tools.java || !!tools.jdkHome || !!tools.msbuild || !!tools.csc || !!tools.packageRoots}, scopedDb => judgeExternalProtected(scopedDb ? {...options,db:scopedDb} : options));
}
function externalGui(kind,problem,tests) {
  return tests.some(t => t.type === 'gui') || (kind === 'eclipse' && problem.externalIde?.java?.projectType === 'swing') ||
    (kind === 'visualstudio' && (problem.files.some(f => f.guiForm) || problem.externalIde?.csharp?.projectType !== 'console'));
}
async function judgeExternalProtected({ workspace, lesson, problem, files, tests, settings, toolchains = {}, db = null, signal, tools = {}, interactiveLaunch = null }) {
  // Before writing project files, compiling, or resetting the DB.
  assertExternalAllowed();
  assertProtectedExternal(toolchains, { injectedRun: typeof tools.run === 'function' });
  validateProjectFiles(files);
  // Practice leases never precede the official security decision.
  if (db?.withGradingLease) {
    try {
      return await db.withGradingLease(leased => {
        let bound = files;
        if (leased.sessionDatabaseName) {
          try { bound = bindSessionDatabase(files, leased.sessionDatabaseName); }
          catch (error) { return { passed: false, score: null, infrastructure: true, details: [], error: error.message }; }
        }
        return judgeExternalProtected({ workspace, lesson, problem, files: bound, tests, settings, toolchains, db: leased, signal, tools, interactiveLaunch });
      }, { isolated: !tools.manualRun && !interactiveLaunch });
    } catch (error) {
      if (!['DB_BUSY', 'DB_SESSION_JOURNAL'].includes(error.code) || interactiveLaunch) throw error;
      return { passed: false, score: null, infrastructure: true, details: [], error: error.message };
    }
  }
  settings = { ...DEFAULT_SETTINGS, ...settings };
  const { kind, name, teacherPath } = layout(workspace, lesson, problem);
  if (!tools.manualRun && kind === 'visualstudio') {
    const present = new Set(files.map(f => f.path.toLowerCase()));
    const missing = problem.files.filter(f => f.guiForm && !present.has(teacherPath(f).toLowerCase()));
    if (missing.length) return { passed: false, score: null, infrastructure: true, requiredControls: true, details: [], error: '필수 폼 파일을 삭제하거나 이름을 변경했습니다: ' + missing.map(f => f.path).join(', ') };
  }
  if (!files.length) return { passed: false, score: null, infrastructure: true, details: [], error: '실행할 프로젝트 파일이 없습니다.' };
  const runLimit = Math.max(settings.timeLimitMs, MIN_RUN_LIMIT);
  const guiProject = externalGui(kind, problem, tests);
  const isolation = externalIsolation({engine:db?.engine,gui:guiProject,manual:tools.manualRun,visible:tools.visible,dedicatedDb:db?.officialScratch===true});
  if (kind === 'visualstudio') validateBuildXml(files);
  const nativeAvailable = !!toolchains.sandboxHelper && process.platform === 'win32' && fsSync.existsSync(toolchains.sandboxHelper);
  const runtimeIsolation = tools.run || nativeAvailable ? isolation : 'none';
  const environment = { platform: process.platform, isolation: runtimeIsolation, compileIsolation: 'none', kind, isolated: false,
    ...(db?.officialScratch || db?.sessionDatabaseName ? {databaseMode:'session'} : db ? {databaseMode:'legacy-named'} : {}),
    ...(isOfficialGrading() ? { securityPolicy: kind === 'eclipse' && isolation === 'appcontainer' ? 'appcontainer' : 'teacher-approved-limited',
      ...(db?.officialScratch ? { databaseIsolation:'dedicated-'+db.engine+'-scratch' } : {}),
      securityNotice: kind === 'eclipse' && isolation === 'appcontainer' ? 'AppContainer 컴파일·실행' : '교사 승인 제한 격리: Low Integrity는 호스트 읽기 및 네트워크를 차단하지 않습니다.' } : {}) };
  const buildCsharp = (binary, args, dir) => {
    if (!nativeAvailable) return runBinary(binary, args, dir, '', BUILD_LIMIT, signal, undefined, { env: buildEnvironment(dir) });
    environment.compileIsolation = 'lowintegrity';
    return require('../windows-sandbox.cjs').runInSandbox({ binary: path.resolve(binary), args, cwd: dir, input:'', limit:BUILD_LIMIT, signal,
      roots:[path.dirname(path.resolve(binary))], language:'native', isolation:'lowintegrity', helper:toolchains.sandboxHelper, memoryMb:2048 });
  };
  // Low integrity restricts writes, and job alone only limits resources. Neither is AppContainer.
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ct-ext-'));
  try {
    await writeProject(dir, files, kind);
    const out = path.join(dir, 'classtime-out'); await fs.mkdir(out);
    const warnings = [];
    const dependencyFailure = message => interactiveLaunch
      ? interactiveLaunch({ ok: false, cached: false, output: message })
      : { passed: false, score: null, infrastructure: true, details: [], error: message, runtime: environment };
    let compilation = null, launch = null, guiError = null;
    const requiredForms = kind === 'visualstudio' && !tools.manualRun ? problem.files.filter(f => f.guiForm).map(f => f.guiForm) : [];
    const needsMain = tests.some(t => t.type === 'console'), needsGui = tests.some(t => t.type === 'gui') || requiredForms.length > 0;

    if (kind === 'eclipse') {
      let javac = tools.javac || toolFor('java', 'javac', toolchains), java = tools.java || toolFor('java', 'java', toolchains);
      let jdkHome = tools.jdkHome || path.dirname(path.dirname(await fs.realpath(java).catch(() => java)));
      if (nativeAvailable) {
        const { sandboxJdk, inStore } = require('../windows-sandbox.cjs');
        jdkHome = toolchains.sandboxRoot && !inStore(jdkHome, toolchains.storeRoot)
          ? await sandboxJdk(jdkHome, toolchains.sandboxRoot) : path.resolve(jdkHome);
        javac = path.join(jdkHome, 'bin', 'javac.exe'); java = path.join(jdkHome, 'bin', 'java.exe');
        environment.compileIsolation = 'appcontainer';
        environment.isolated = runtimeIsolation === 'appcontainer';
      }
      const compileJava = args => nativeAvailable
        ? require('../windows-sandbox.cjs').runInSandbox({ binary: javac, args, cwd: dir, input: '', limit: BUILD_LIMIT,
          signal, jdk: jdkHome, helper: toolchains.sandboxHelper, language: 'java', memoryMb: 1024 })
        : runBinary(javac, args, dir, '', BUILD_LIMIT, signal, undefined, { env: buildEnvironment(dir) });
      try { const release = await fs.readFile(path.join(jdkHome, 'release'), 'utf8'); environment.javaVersion = /^JAVA_VERSION="(.*)"/m.exec(release)?.[1] || 'unknown'; } catch { environment.javaVersion = 'unknown'; }
      const folders = sourceFolders(files);
      const sources = files.filter(file => file.path.endsWith('.java') && folders.some(f => file.path.startsWith(`${f}/`)));
      const libraries = [];
      environment.dependencies = [];
      for (const id of problem.libraryIds || []) {
        const lib = workspace.libraries.find(item => item.id === id); if (!lib) return await dependencyFailure('배포된 JAR 라이브러리를 찾지 못했습니다: ' + id);
        const bytes = Buffer.from(lib.data, 'base64');
        if (createHash('sha256').update(bytes).digest('hex') !== lib.sha256) return await dependencyFailure('JAR 무결성 오류: ' + lib.name);
        const target = path.join(dir, 'classtime-lib', `${lib.id}.jar`); await fs.mkdir(path.dirname(target), { recursive: true }); await fs.writeFile(target, bytes);
        libraries.push(target);
        environment.dependencies.push({ id: lib.id, name: lib.name, sha256: lib.sha256 });
      }
      if (!sources.length) compilation = { exitCode: 1, stdout: '', stderr: `${folders.join(', ')} 폴더에 Java 소스가 없습니다.` };
      else {
        const list = path.join(dir, 'classtime-sources.txt');
        // Relative paths are valid both on the host and the helper's temporary drive.
        await fs.writeFile(list, sources.map(file => `"${file.path}"`).join('\n'), 'utf8');
        const compliance = problem.externalIde?.java?.compliance ?? EXTERNAL_IDE_DEFAULTS.java.compliance;
        environment.javaCompliance = compliance;
        const major = Number(/^(?:1\.)?(\d+)/.exec(environment.javaVersion)?.[1] || 0);
        if (major && (major < 9 || compliance > major)) return await dependencyFailure(`설치된 JDK ${environment.javaVersion}은(는) 지정된 Java ${compliance} 소스 호환 수준의 --release 빌드를 지원하지 않습니다. 호환되는 JDK를 준비하세요.`);
        const built = await compileJava(['-J-Xmx384m', '-encoding', 'UTF-8', '-proc:none', '--release', String(compliance), '-d', out,
          ...(libraries.length ? ['-cp', libraries.map(file => path.relative(dir, file)).join(path.delimiter)] : []), `@${list}`]);
        if (built.exitCode !== 0 || built.error || built.timedOut || built.canceled || built.memoryLimited || built.overflow) compilation = built;
        else {
          // Resources next to the sources (images aren't synced; .properties etc. are) go on the classpath too.
          for (const file of files) {
            const folder = folders.find(f => file.path.startsWith(`${f}/`));
            if (!folder || file.path.endsWith('.java')) continue;
            const target = path.join(out, ...file.path.slice(folder.length + 1).split('/'));
            await fs.mkdir(path.dirname(target), { recursive: true }); await fs.writeFile(target, file.content, 'utf8');
          }
          let mainClass = null;
          if (needsMain) {
            try { mainClass = pickMainClass(javaMainClasses(files, folders), settings.mainClass); }
            catch (error) { compilation = { exitCode: 1, stdout: '', stderr: error.message }; }
          }
          const classpath = [out, ...libraries].map(file => path.relative(dir, file)).join(path.delimiter);
          const base = [`-Xmx${Math.max(settings.memoryMb, needsGui ? 256 : 0)}m`, '-Dfile.encoding=UTF-8', '-Dsun.stdout.encoding=UTF-8', '-Dsun.stderr.encoding=UTF-8', '-Dstdout.encoding=UTF-8', '-Dstderr.encoding=UTF-8', '-cp', classpath];
          if (!compilation) launch = { binary: java, roots: [jdkHome], language: 'java', args: mainClass ? [...base, mainClass] : [], base };
          if (!compilation && needsGui) {
            // C6: the Swing scenario harness is compiled against the student's classes.
            const harness = path.join(dir, 'classtime-gui', 'classtime', 'gui', 'GuiCheck.java');
            await fs.mkdir(path.dirname(harness), { recursive: true }); await fs.writeFile(harness, JAVA_HARNESS, 'utf8');
            const made = await compileJava(['-J-Xmx256m', '-encoding', 'UTF-8', '-proc:none', '--release', String(Math.max(8, compliance)), '-d', out, '-cp', classpath, harness]);
            if (made.exitCode !== 0 || made.error) guiError = `화면 채점 도구를 준비하지 못했습니다: ${(made.error || made.stderr || made.stdout || '').trim().slice(0, 2000)}`;
          }
        }
      }
    } else {
      let msbuild = tools.msbuild;
      if (!msbuild) { const vs = await require('./ide-detect.cjs').detectVisualStudio({ framework: problem.externalIde?.csharp?.framework }); msbuild = vs.msbuild; environment.visualStudio = vs.version || null; }
      if (!msbuild) return await dependencyFailure('Visual Studio의 MSBuild를 찾지 못했습니다. ".NET 데스크톱 개발" 워크로드가 설치된 Visual Studio가 필요합니다.');
      const projects = files.filter(file => file.path.toLowerCase().endsWith('.csproj'));
      const project = projects.find(file => file.path.toLowerCase() === `${name}/${name}.csproj`.toLowerCase()) || projects[0];
      if (!project) compilation = { exitCode: 1, stdout: '', stderr: '프로젝트 파일(.csproj)이 없습니다.' };
      else {
        const framework = problem.externalIde?.csharp?.framework ?? EXTERNAL_IDE_DEFAULTS.csharp.framework;
        const clean = sanitizeCsproj(project.content, { name, framework });
        if (interactiveLaunch && clean.outputType !== 'Exe') throw new Error('콘솔 실행 파일(Exe) 프로젝트만 실시간 표준 입력을 지원합니다.');
        warnings.push(...clean.warnings);
        environment.targetFramework = clean.targetFramework;
        environment.dependencies = [];
        const projectDir = path.join(dir, ...path.posix.dirname(project.path).split('/').filter(part => part !== '.'));
        const csproj = path.join(dir, ...project.path.split('/'));
        let projectXml = clean.csproj;
        const declared = problem.nugetPackages || [];
        const lock = problem.files.find(file => file.readOnly && file.path === 'packages.lock.json');
        // Existing packages.config / explicit HintPath projects are a supported school workflow.
        // Do not require conversion or a new lock file just because teacher metadata lists a package.
        const legacyOnly = clean.packages.length > 0 && clean.packageReferences.length === 0 && !lock;
        if (legacyOnly) {
          const mismatched = declared.find(pkg => !clean.packages.some(ref => ref.id.toLowerCase() === pkg.id.toLowerCase() && ref.version === pkg.version));
          if (mismatched) return await dependencyFailure('기존 NuGet 참조에서 교사가 지정한 버전을 찾을 수 없습니다: ' + mismatched.id + ' ' + mismatched.version + '. Visual Studio에서 참조를 확인하세요.');
          environment.nugetMode = 'legacy-local';
          warnings.push('기존 NuGet DLL 참조로 오프라인 채점합니다. DLL 해시는 기록되지만 잠금 파일 기반 재현성은 보장되지 않습니다.');
        }
        if (!legacyOnly && (clean.packageReferences.length || declared.length)) {
          const known = new Set(declared.map(pkg => pkg.id.toLowerCase()));
          if (clean.packageReferences.some(id => !known.has(id.toLowerCase()))) return await dependencyFailure('교사가 지정하지 않은 PackageReference는 채점에서 사용할 수 없습니다.');
          if (clean.packages.length) return await dependencyFailure('PackageReference와 기존 packages HintPath를 함께 사용하는 프로젝트는 잠금 채점으로 변환해야 합니다.');
          if (!lock) return await dependencyFailure('교사의 읽기 전용 packages.lock.json이 필요합니다. Visual Studio에서 잠금 파일을 생성한 뒤 문제에 추가하세요.');
          try {
            const restored = await resolveLockedNuget({ lockText: lock.content, framework: clean.targetFramework, declared, packageRoots: tools.packageRoots || [] });
            const assets = await fs.mkdtemp(path.join(projectDir, 'ct-nuget-'));
            const references = [];
            for (const dll of restored.libraries) {
              const target = path.join(assets, dll.name);
              await fs.writeFile(target, dll.bytes);
              references.push('    <Reference Include="' + xml(path.basename(dll.name, path.extname(dll.name))) + '"><HintPath>' + xml(path.relative(projectDir, target)) + '</HintPath><Private>True</Private></Reference>');
            }
            projectXml = projectXml.replace('</Project>', '  <ItemGroup>\n' + references.join('\n') + '\n  </ItemGroup>\n</Project>');
            environment.dependencies.push(...restored.dependencies);
            environment.nugetMode = 'locked-offline';
          } catch (error) { return await dependencyFailure(error.message); }
        }
        await fs.writeFile(csproj, BOM + projectXml.replace(/\n/g, '\r\n'), 'utf8');
        for (const pkg of clean.packages) {
          const found = findPackage(pkg, { packageRoots: tools.packageRoots || [] });
          if (!found) return await dependencyFailure(`NuGet 패키지 ${pkg.id} ${pkg.version}을(를) 이 PC에서 찾지 못했습니다. 필요한 패키지를 준비한 뒤 다시 채점하세요.`);
          const target = path.resolve(projectDir, ...pkg.hint.split(/[\\/]+/));
          if (!target.startsWith(path.resolve(dir) + path.sep)) continue;
          await fs.mkdir(path.dirname(target), { recursive: true });
          const bytes = await fs.readFile(found);
          await fs.writeFile(target, bytes);
          environment.dependencies.push({ id: pkg.id, version: pkg.version, file: pkg.file.replace(/\\/g, '/'), sha256: createHash('sha256').update(bytes).digest('hex') });
        }
        const built = await buildCsharp(msbuild, [csproj, ...MSBUILD_SECURITY_ARGS, '-nologo', '-v:minimal', '-nr:false', '-p:Configuration=Debug', '-p:Platform=AnyCPU',
          `-p:OutDir=${out}${path.sep}`, '-p:UseSharedCompilation=false', '-p:GenerateDocumentationFile=false'], dir);
        if (!built.canceled && !built.timedOut && /\berror\s+MSB3644\s*:/i.test([built.stdout,built.stderr].filter(Boolean).join('\n'))) {
          return await dependencyFailure(`.NET Framework ${clean.targetFramework} 대상 팩이 없습니다. Visual Studio Installer에서 해당 대상 팩을 설치한 뒤 다시 시도하세요.`);
        }
        const exe = path.join(out, `${clean.assemblyName}.exe`);
        if (built.exitCode !== 0 || built.error || built.timedOut || built.canceled || built.memoryLimited || built.overflow || !fsSync.existsSync(exe)) {
          compilation = { ...built, exitCode: built.exitCode || 1, stdout: '', stderr: [built.stdout, built.stderr].filter(Boolean).join('\n').trim() || '빌드한 실행 파일이 없습니다.' };
        } else {
          // .NET Framework reads redirected stdin in the console code page (CP949 here): give it a UTF-8 console.
          launch = { binary: exe, roots: [], language: 'native', args: [], exe, consoleCodePage: 65001 };
          if (needsGui) {
            // C6: ClassTimeGui.exe loads the student's assembly; it reads the student's App.config (EF, connection strings).
            const harness = path.join(dir, 'classtime-gui', 'ClassTimeGui.cs'), harnessExe = path.join(out, 'ClassTimeGui.exe');
            await fs.mkdir(path.dirname(harness), { recursive: true }); await fs.writeFile(harness, CSHARP_HARNESS, 'utf8');
            const made = await buildCsharp(tools.csc || CSC, ['/nologo', '/target:exe', '/platform:anycpu', '/codepage:65001', `/out:${harnessExe}`, '/r:System.Windows.Forms.dll', '/r:System.Drawing.dll', harness], dir);
            if (made.exitCode !== 0 || made.error || !fsSync.existsSync(harnessExe)) guiError = `화면 채점 도구를 준비하지 못했습니다: ${(made.error || made.stdout || made.stderr || '').trim().slice(0, 2000)}`;
            else {
              if (fsSync.existsSync(`${exe}.config`)) await fs.copyFile(`${exe}.config`, `${harnessExe}.config`);
              launch.harness = harnessExe;
            }
          }
        }
      }
    }

    // Reuse the sanitized MSBuild project and keep its temporary folder alive for the
    // entire interactive process. Grading remains a separate, fixed-input path.
    if (interactiveLaunch) {
      if (compilation || signal?.aborted) return interactiveLaunch({ ok: false, cached: false,
        output: [compilation?.stdout, compilation?.stderr, compilation?.error, ...warnings].filter(Boolean).join('\n') });
      if (db) {
        const reset = await db.reset();
        if (!reset?.ok) throw new Error('DB 초기화 실패: ' + (reset?.message || '알 수 없는 오류'));
      }
      return await interactiveLaunch({ ok: true, cached: false, output: warnings.join('\n'), work: dir,
        toolchain: { id: 'framework-msbuild' }, launch: config => ({ ...launch, args: config.args || [], isolation }) });
    }
    const nativeRun = tools.run || (options => runProgram({ ...options, toolchains, signal }));
    const run = db?.officialScratch ? options => db.withRun(dbConnection => nativeRun({...options,dbConnection})) : nativeRun;
    const details = [];
    if (requiredForms.length && guiError) return { passed: false, score: null, infrastructure: true, details: [], error: guiError, runtime: environment };
    if (requiredForms.length && compilation && !compilation.canceled) {
      const messages = String(compilation.stderr || '');
      const names = requiredForms.flatMap(f => [f.className.split('.').pop(), ...f.controls.map(c => c.name)]);
      const missing = names.filter(name => messages.split('\n').some(line => /CS0103|CS1061|CS0246/.test(line) && (line.includes("'" + name + "'") || line.includes('"' + name + '"'))));
      if (missing.length) return { passed: false, score: null, infrastructure: true, requiredControls: true, details: [], error: '필수 폼·컨트롤을 찾지 못했습니다: ' + [...new Set(missing)].join(', ') + '\n' + messages.slice(0, 3000), runtime: environment };
    }
    // Separate, non-scoring preflight: verify the actual constructed form before executing any test.
    if (requiredForms.length && !compilation && !guiError) {
      for (const [index, form] of requiredForms.entries()) {
        if (db) { const reset = await Promise.resolve().then(() => db.reset()).catch(error => ({ ok: false, message: error.message })); if (!reset?.ok) return { passed: false, score: null, infrastructure: true, details: [], error: '필수 폼 검사 전 DB 초기화 실패: ' + (reset?.message || '') }; }
        const scenario = path.join(dir, 'classtime-required-' + index + '.txt');
        const steps = form.controls.map(c => ({ action: 'require', target: c.name, value: c.type }));
        await fs.writeFile(scenario, encodeScenario({ form: form.className, steps }), 'utf8');
        const result = await run({ binary: launch.harness, args: [scenario, launch.exe], roots: [], language: 'native', cwd: dir, input: '', limit: Math.max(settings.timeLimitMs, GUI_RUN_LIMIT), isolation, desktop: !tools.visible, memoryMb: Math.max(768, settings.memoryMb + 512) });
        const parsed = parseHarnessOutput(result.stdout);
        const verdict = evaluateScenario({ steps }, parsed);
        if (!verdict.passed || result.exitCode !== 0 || result.error || result.timedOut || result.canceled) {
          const errors = [verdict.error, ...verdict.steps.filter(s => !s.passed).map(s => s.target + ': ' + s.message), result.error].filter(Boolean);
          return { passed: false, score: null, infrastructure: true, requiredControls: true, details: [], error: '필수 폼·컨트롤 검사 실패 (확인 횟수 차감 없음): ' + form.className + '\n' + (errors.join('\n') || '폼을 열어 필수 컨트롤을 확인하지 못했습니다.'), runtime: environment };
        }
      }
    }
    for (const test of tests) {
      const gui = test.type === 'gui';
      const detail = { id: test.id, ...(gui ? { kind: 'gui' } : { expectedOutput: test.expectedOutput }), ...(test.compareOutput === false ? { compareOutput: false } : {}) };
      if (compilation) { details.push({ ...detail, stage: 'compile', ...compilation, passed: false }); continue; }
      if (!['console', 'gui'].includes(test.type)) { details.push({ ...detail, stage: 'run', passed: false, error: '외부 IDE 문제는 콘솔·화면 테스트만 채점할 수 있습니다.' }); continue; }
      if (gui && guiError) { details.push({ ...detail, stage: 'run', passed: false, error: guiError }); continue; }
      // An unfinished scenario is the teacher's to fix: an infrastructure error, the attempt is given back.
      const unfinished = gui && (!test.form || test.steps.some(step => !['message', 'messageTitle', 'answer', 'wait', 'close'].includes(step.action) && !step.target));
      if (unfinished) { details.push({ ...detail, stage: 'run', passed: false, error: '교사가 화면 테스트를 아직 완성하지 않았습니다(폼 클래스 또는 컨트롤 이름이 비어 있음).' }); continue; }
      if (db) {
        const reset = await Promise.resolve().then(() => db.reset()).catch(error => ({ ok: false, message: error.message }));
        if (!reset?.ok) { details.push({ ...detail, stage: 'run', passed: false, error: `DB를 초기 상태로 만들지 못했습니다: ${reset?.message || '알 수 없는 오류'}` }); continue; }
      }
      let result, passed, item;
      if (gui) {
        // C6: one fresh process per scenario, on a hidden desktop unless the caller wants to watch.
        const scenario = path.join(dir, `classtime-gui-${details.length + 1}.txt`);
        await fs.writeFile(scenario, encodeScenario(test), 'utf8');
        const target = kind === 'eclipse' ? { binary: launch.binary, roots: launch.roots, language: 'java', args: [...launch.base, 'classtime.gui.GuiCheck', scenario] }
          : { binary: launch.harness, roots: [], language: 'native', args: [scenario, launch.exe] };
        result = await run({ ...target, cwd: dir, input: '', limit: Math.max(settings.timeLimitMs, GUI_RUN_LIMIT), isolation, desktop: !tools.visible, memoryMb: Math.max(768, settings.memoryMb + 512) });
        const parsed = parseHarnessOutput(result.stdout), verdict = evaluateScenario(test, parsed);
        passed = verdict.passed && result.exitCode === 0 && !result.error && !result.canceled && !result.timedOut && !result.overflow && !result.memoryLimited && !result.ownerExited;
        item = { ...detail, stage: 'run', ...result, stdout: parsed.output.slice(0, 4000), gui: verdict };
        if (result.timedOut) item.gui.error = '시간 제한 안에 시나리오가 끝나지 않았습니다.';
      } else {
        result = await run({ ...launch, cwd: dir, input: test.input, limit: tools.manualRun && tools.visible ? Math.max(runLimit, 120000) : runLimit, isolation, ...(guiProject ? { desktop: !tools.visible } : {}), memoryMb: Math.max(512, settings.memoryMb + 512) });
        passed = result.exitCode === 0 && !result.error && !result.timedOut && !result.overflow && !result.canceled && !result.memoryLimited && !result.ownerExited;
        if (passed && test.compareOutput !== false) passed = compare(result.stdout, test.expectedOutput, settings.comparison);
        item = { ...detail, stage: 'run', ...result };
      }
      if (test.database && db && !result.error && !result.canceled) {
        const checked = await Promise.resolve().then(() => db.check(test.database.query)).catch(error => ({ ok: false, message: error.message }));
        if (!checked.ok) item.error = `DB 검사 쿼리를 실행하지 못했습니다: ${checked.message}`;
        else {
          const verdict = compareRows(checked, test.database.expected);
          item.database = { passed: verdict.passed, message: verdict.message, actual: verdict.actual, expected: test.database.expected };
          passed = passed && verdict.passed;
        }
      } else if (test.database && !db) item.error = '이 문제의 DB 정의가 없어 DB 검사를 할 수 없습니다.';
      details.push({ ...item, passed: passed && !item.error });
      if (signal?.aborted) break;
    }
    while (details.length < tests.length) details.push({ id: tests[details.length].id, stage: 'run', passed: false, canceled: true });
    const scored = scoreTests(problem, tests, details, settings);
    // A DB server or helper failure is not the student's: say why at the top level, which every feedback level shows.
    if (scored.infrastructure && !scored.error) scored.error = details.find(d => d.error && !d.canceled)?.error;
    return { ...scored, runtime: environment, ...(warnings.length ? { warnings } : {}) };
  } finally {
    if (path.resolve(dir).startsWith(path.resolve(os.tmpdir()) + path.sep)) await fs.rm(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 }).catch(() => {});
  }
}

/** One run through the native helper (Windows); production callers cannot fall back to host execution. */
async function runProgram({ binary, args, cwd, input, limit, roots, language, isolation, desktop, memoryMb, consoleCodePage, toolchains, signal, dbConnection }) {
  if (toolchains.sandboxHelper && process.platform === 'win32') {
    return require('../windows-sandbox.cjs').runInSandbox({ binary, args, cwd, input, limit, signal, roots, language, isolation, desktop, memoryMb, consoleCodePage, dbConnection, helper: toolchains.sandboxHelper });
  }
  if (toolchains.requireIsolation) return { exitCode: -1, stdout: '', stderr: '', error: '보호된 실행은 Windows 10/11에서 지원합니다.' };
  return runBinary(binary, args, cwd, input, limit, signal);
}

function isInteractiveFrameworkConsole(problem, language) {
  return language === 'csharp' && problem.externalIde?.enabled === true && problem.externalIde.csharp?.projectType === 'console';
}
function runFrameworkConsole(options, { signal, launch }) {
  if (!isInteractiveFrameworkConsole(options.problem, options.settings.language)) throw new Error('C# 콘솔 프로젝트만 실시간 입력을 지원합니다.');
  return judgeExternal({ ...options, signal, tests: [{ type: 'console' }], tools: { ...options.tools, manualRun: true }, interactiveLaunch: launch });
}

module.exports = { judgeExternal, isInteractiveFrameworkConsole, runFrameworkConsole, sanitizeCsproj, findPackage, compareRows, canonicalCell, parseExpected, javaMainClasses, pickMainClass, sourceFolders };
