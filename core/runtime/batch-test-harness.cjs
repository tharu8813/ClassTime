'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { succeeded } = require('./process-outcome.cjs');
const { compileCsharp, resolveToolchain } = require('./build-cache.cjs');

const helpers = {
  python: path.join(__dirname, 'python-check.py'),
  csharp: path.join(__dirname, 'CSharpMethodCheck.cs')
};

async function prepareHarness({ build, signal, tests, language, toolchains, run }) {
  if (build.ok && !signal?.aborted && tests.some(test => test.type !== 'console')) {
    const internal = path.join(build.work, '.classtime');
    if (language === 'python') await fs.writeFile(path.join(internal, 'check.py'), await fs.readFile(helpers.python));
    else {
      const toolchain = await resolveToolchain(language, toolchains);
      const source = path.join(internal, 'ClassTimeMethodCheck.cs');
      await fs.writeFile(source, await fs.readFile(helpers.csharp));
      const harness = await compileCsharp({ toolchain, sources: [source], work: build.work, assembly: path.join(internal, 'check.dll'),
        run: (binary, args, memoryMb) => run({ binary, args, language, roots: [toolchain.root] }, build.work, '', 60_000, memoryMb) });
      if (!succeeded(harness) && !signal?.aborted) throw new Error(harness.error || 'C# 메서드 검사 프로그램을 준비하지 못했습니다.');
    }
  }
}

async function runHarness(test, { work, launch, run, settings }) {
  const token = `@@CT-${randomUUID()}:`;
  const internal = path.join(work, '.classtime');
  const input = test.type === 'method' ? JSON.stringify({ module: test.className, className: test.className,
    methodName: test.methodName, arguments: test.arguments, isStatic: test.isStatic }) : '';
  let args;
  if (settings.language === 'python') {
    args = ['-I', '-B', '-X', 'utf8', path.join(internal, 'check.py'), token, test.type];
    if (test.type === 'unittest') {
      const testFile = path.join(internal, 'tests.py');
      await fs.writeFile(testFile, test.source, 'utf8');
      args.push(testFile);
    }
  } else args = [path.join(internal, 'check.dll'), path.join(internal, 'out', 'app.dll'), token];
  const result = await run({ ...launch, args }, work, input);
  let report;
  const visible = (result.stdout || '').split(/\r?\n/).filter(line => {
    if (!line.startsWith(token)) return true;
    try { report = JSON.parse(line.slice(token.length)); } catch {}
    return false;
  }).join('\n');
  const detail = { ...result, stdout: visible, passed: false };
  if (!succeeded(result) || !report) return detail;
  if (report.configurationError) return { ...detail, error: report.configurationError };
  if (test.type === 'unittest') return { ...detail, passed: report.passed === true };
  const passed = test.expectedException ? Array.isArray(report.exceptions) && report.exceptions.includes(test.expectedException)
    : Object.hasOwn(report, 'value') && isDeepStrictEqual(report.value, test.expected);
  if (passed) return { ...detail, passed };
  // Say what came back, so the student can compare (public tests are visible to them anyway).
  const show = value => { try { return JSON.stringify(value); } catch { return String(value); } };
  const got = Array.isArray(report.exceptions) ? `${report.exceptions[0]} 예외가 발생했습니다` : `반환값 ${show(report.value)}`;
  const want = test.expectedException ? `${test.expectedException} 예외` : show(test.expected);
  return { ...detail, passed, stderr: [detail.stderr, `${got} (기대: ${want})`].filter(Boolean).join('\n') };
}

module.exports = { prepareHarness, runHarness };
