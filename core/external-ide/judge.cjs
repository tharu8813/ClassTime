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
const { runBinary } = require('../runtime/process-runner.cjs');
const { consolePassed, scoreTests, completeCanceledDetails } = require('../runtime/grading-rules.cjs');
const { succeeded } = require('../runtime/process-outcome.cjs');
const { assertExternalAllowed, isOfficialGrading, withExternalGrading } = require('../official-security.cjs');
const { isBuildCustomization, validateProjectFiles, validateBuildXml, externalIsolation, assertProtectedExternal } = require('./build-security.cjs');
const { DEFAULT_SETTINGS } = require('../workspace.cjs');
const { layout } = require('./project-sync.cjs');
const { bindSessionDatabase } = require('../db/grading-session.cjs');

const BUILD_LIMIT = 180_000, MIN_RUN_LIMIT = 10_000, GUI_RUN_LIMIT = 40_000, CHECK_ROWS = 5000;
const eclipse = require('./adapters/eclipse.cjs');
const visualstudio = require('./adapters/visualstudio.cjs');
const { javaMainClasses, pickMainClass, sourceFolders } = eclipse;
const { sanitizeCsproj, findPackage } = visualstudio;
const BOM = '\uFEFF';

const { compareRows, canonicalCell, parseExpected } = require('./judge-compare.cjs');
const { encodeScenario, parseHarnessOutput, evaluateScenario } = require('./gui-harness.cjs');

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
  // Low integrity restricts writes, and job alone only limits resources. Neither is AppContainer.
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ct-ext-'));
  let stagedRuntime = null;
  try {
    await writeProject(dir, files, kind);
    const out = path.join(dir, 'classtime-out'); await fs.mkdir(out);
    const warnings = [];
    let compilation = null, launch = null, guiError = null;
    const requiredForms = kind === 'visualstudio' && !tools.manualRun ? problem.files.filter(f => f.guiForm).map(f => f.guiForm) : [];
    const needsMain = tests.some(t => t.type === 'console'), needsGui = tests.some(t => t.type === 'gui') || requiredForms.length > 0;

    const adapter = kind === 'eclipse' ? eclipse : visualstudio;
    const built = await adapter.buildProject({
      workspace, problem, files, settings, toolchains, tools, environment, dir, out, warnings,
      needsMain, needsGui, interactiveLaunch, signal, name, BUILD_LIMIT, nativeAvailable, runtimeIsolation
    });
    if (built.dependencyError) return interactiveLaunch
      ? await interactiveLaunch({ ok: false, cached: false, output: built.dependencyError })
      : { passed: false, score: null, infrastructure: true, details: [], error: built.dependencyError, runtime: environment };
    ({ compilation, launch, guiError } = built);
    // The protected compiler labels its outputs Low Integrity. Legacy SQL Server
    // is explicitly Job-only, not Low Integrity; keep that policy after compilation.
    if (kind === 'visualstudio' && nativeAvailable && runtimeIsolation === 'job' && !compilation && launch) {
      if (isOfficialGrading()) throw Error('공식 채점에서 Job-only 실행은 허용하지 않습니다.');
      try {
        const staged = await require('./job-runtime.cjs').stageJobRuntime(out, launch);
        stagedRuntime = staged.directory;
        launch = staged.launch;
      } catch (error) {
        const message = 'SQL Server 실행 파일 준비 실패: ' + error.message;
        return interactiveLaunch ? await interactiveLaunch({ ok: false, cached: false, output: message })
          : { passed: false, score: null, infrastructure: true, details: [], error: message, runtime: environment };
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
        const result = await run({ binary: launch.harness, args: [scenario, launch.exe], roots: launch.roots || [], language: 'native', cwd: dir, input: '', limit: Math.max(settings.timeLimitMs, GUI_RUN_LIMIT), isolation, desktop: !tools.visible, memoryMb: Math.max(768, settings.memoryMb + 512) });
        const parsed = parseHarnessOutput(result.stdout);
        const verdict = evaluateScenario({ steps }, parsed);
        if (!verdict.passed || !succeeded(result)) {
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
          : { binary: launch.harness, roots: launch.roots || [], language: 'native', args: [scenario, launch.exe] };
        result = await run({ ...target, cwd: dir, input: '', limit: Math.max(settings.timeLimitMs, GUI_RUN_LIMIT), isolation, desktop: !tools.visible, memoryMb: Math.max(768, settings.memoryMb + 512) });
        const parsed = parseHarnessOutput(result.stdout), verdict = evaluateScenario(test, parsed);
        passed = verdict.passed && succeeded(result);
        item = { ...detail, stage: 'run', ...result, stdout: parsed.output.slice(0, 4000), gui: verdict };
        if (result.timedOut) item.gui.error = '시간 제한 안에 시나리오가 끝나지 않았습니다.';
      } else {
        result = await run({ ...launch, cwd: dir, input: test.input, limit: tools.manualRun && tools.visible ? Math.max(runLimit, 120000) : runLimit, isolation, ...(guiProject ? { desktop: !tools.visible } : {}), memoryMb: Math.max(512, settings.memoryMb + 512) });
        passed = consolePassed(result, test.expectedOutput, settings.comparison, test.compareOutput !== false);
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
    completeCanceledDetails(tests, details);
    const scored = scoreTests(problem, tests, details, settings);
    // A DB server or helper failure is not the student's: say why at the top level, which every feedback level shows.
    if (scored.infrastructure && !scored.error) scored.error = details.find(d => d.error && !d.canceled)?.error;
    return { ...scored, runtime: environment, ...(warnings.length ? { warnings } : {}) };
  } finally {
    if (stagedRuntime) await fs.rm(stagedRuntime, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 }).catch(() => {});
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
