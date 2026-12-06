'use strict';
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { consolePassed, scoreTests, canceledDetail } = require('./grading-rules.cjs');
const { DEFAULT_SETTINGS } = require('../workspace.cjs');
const { createBuildCache } = require('./build-cache.cjs');
const { prepareHarness, runHarness } = require('./batch-test-harness.cjs');

async function withBatch(options, tests, batch, use) {
  const { files, toolchains = {}, signal } = options;
  const settings = { ...DEFAULT_SETTINGS, ...options.settings }, { language } = settings;
  if (!toolchains.sandboxHelper) throw new Error('Windows 실행 격리 도우미가 없습니다.');
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'ct-judge-'));
  try {
    const build = await createBuildCache({ root: folder }).prepare({ owner: 'batch', problemId: 'program', language, files, settings, toolchains, signal,
      batch: options => batch({ ...options, helper: toolchains.sandboxHelper }), csharpMethodsOnly: tests.length > 0 && tests.every(t => t.type === 'method') });
    const runtime = { language, version: build.toolchain.version, toolchainId: toolchains.selected?.[language]?.id ?? null, isolated: true, isolation: 'appcontainer', compileIsolation: 'appcontainer', platform: process.platform };
    const run = (target, cwd, input, limit = settings.timeLimitMs, memoryMb = settings.memoryMb + 512) =>
      batch({ ...target, cwd, input, limit, signal, memoryMb, helper: toolchains.sandboxHelper });
    await prepareHarness({ build, signal, tests, language, toolchains, run });
    async function runCase(callback) {
      const work = path.join(folder, 'test');
      // Each test gets pristine sources and compiled files. A program may write to its own folder.
      await fs.cp(build.work, work, { recursive: true, errorOnExist: true, force: false });
      try { return await callback(work, build.launch({ batch: true }, work)); }
      finally { await fs.rm(work, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 }); }
    }
    return await use({ build, run, runCase, runtime, settings });
  } finally {
    await fs.rm(folder, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  }
}

async function runTest(test, { run, runCase, settings }) {
  return runCase(async (work, launch) => {
    if (test.type === 'console') {
      const result = await run(launch, work, test.input);
      return { ...result, passed: consolePassed(result, test.expectedOutput, settings.comparison), expectedOutput: test.expectedOutput };
    }
    return runHarness(test, { work, launch, run, settings });
  });
}

async function judgeBatch(options, batch) {
  const { problem, tests, signal } = options;
  return withBatch(options, tests, batch, async context => {
    const { build, runtime, settings } = context, details = [];
    for (const test of tests) {
      let result, stage = 'run';
      if (signal?.aborted) { details.push(canceledDetail(test)); continue; }
      else if (!build.ok) {
        stage = 'compile';
        result = { passed: false, stderr: build.output, ...(build.infrastructure ? { error: build.output } : {}) };
      } else result = await runTest(test, context);
      details.push({ id: test.id, stage, ...result });
    }
    const scored = scoreTests(problem, tests, details, settings);
    return { ...scored, runtime, ...(scored.infrastructure ? { error: details.find(test => test.error && !test.canceled).error } : {}) };
  });
}

async function runBatch(options, batch, input) {
  if (typeof input !== 'string' || input.length > 10_000) throw new Error('표준 입력 크기 오류');
  return withBatch(options, [], batch, async ({ build, run, runtime, settings }) => {
    if (options.signal?.aborted) return { stage: 'run', canceled: true, runtime };
    if (!build.ok) return { stage: 'compile', exitCode: 1, stderr: build.output, runtime, ...(build.infrastructure ? { error: build.output } : {}) };
    return { stage: 'run', ...await run(build.launch({ batch: true }), build.work, input, settings.timeLimitMs), runtime };
  });
}

module.exports = { judgeBatch, runBatch };
