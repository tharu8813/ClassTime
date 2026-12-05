'use strict';
// docs/RUNTIME_DESIGN.md §3.1–3.3: interactive run sessions.
//   idle ─start→ building ─ok→ running ─exit/stop→ finished
//                    └─fail→ build-failed (diagnostics)
// One session per manager (one student, one window); starting again stops the running one first.
// Events go out as { runId, seq, type, data }:
//   build-start {cached:false} · build-output {text} · diagnostics {items} · started {cached}
//   stdout {text} · stderr {text} · exit {exitCode, reason, cpuMs, peakMemoryMb, elapsedMs, diagnostics}
//   reason: normal | stopped | cpu-limit | memory-limit | idle-timeout | output-limit | build-failed | error
// Limits (interactive, not grading): CPU 10 s by default (settings.runCpuSeconds per problem) (input waits do not count), 30 min without
// input or output, 4 MiB/s of output. Output is batched every 16 ms.
const { randomUUID } = require('node:crypto');
const { parseDiagnostics } = require('./diagnostics.cjs');
const { DEFAULT_SETTINGS } = require('../workspace.cjs');

const DEFAULTS = Object.freeze({ cpuTimeMs: DEFAULT_SETTINGS.runCpuSeconds * 1000, idleMs: 30 * 60_000, outputRate: 4 * 1024 * 1024, batchMs: 16, wallLimitMs: 2 * 60 * 60_000, inputLimit: 100_000 });
const DIAGNOSTIC_TAIL = 64 * 1024;

function createRunSessionManager({ cache, emit, getToolchains = () => ({}), runner = null, limits = {} }) {
  limits = { ...DEFAULTS, ...limits };
  const sandbox = runner || {
    batch: options => { const t = getToolchains(); return require('../windows-sandbox.cjs').runInSandbox({ ...options, helper: t.sandboxHelper }); },
    spawn: options => { const t = getToolchains(); return require('../windows-sandbox.cjs').spawnInSandbox({ ...options, helper: t.sandboxHelper }); }
  };
  let current = null;
  let transition = Promise.resolve();
  // Serialize start/stopAll transitions, not the lifetime of a running program.
  function serialize(operation) {
    const next = transition.then(operation);
    transition = next.catch(() => {});
    return next;
  }

  function makeSession(runId) {
    let seq = 0, pending = [], timer = null;
    const session = { runId, state: 'building', process: null, stopRequested: false, reason: null, startedAt: Date.now(), lastActivity: Date.now(), stderrTail: '', aborted: new AbortController() };
    const flush = () => {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      for (const [type, text] of pending) emit({ runId, seq: ++seq, type, data: { text } });
      pending = [];
    };
    session.send = (type, data = {}) => { flush(); emit({ runId, seq: ++seq, type, data }); };
    session.output = (type, text) => {
      if (!text || session.state === 'finished') return;
      const last = pending[pending.length - 1];
      if (last && last[0] === type) last[1] += text; else pending.push([type, text]);
      if (!timer) timer = setTimeout(flush, limits.batchMs);
    };
    session.flush = flush;
    return session;
  }

  function stopSession(session, reason = 'stopped') {
    if (!session || session.state === 'finished') return false;
    if (session.stopRequested) return true;
    session.stopRequested = true; session.reason ||= reason;
    session.aborted.abort();
    session.process?.stop();
    return true;
  }

  /**
   * @param request { owner, problemId, language, files, libraries, settings, config: { args, mainClass, entry, input, rebuild } }
   *                config.input: text fed at start and then closed (실행 구성 › 입력 파일에서 읽기)
   */
  function start(request) { return serialize(() => startNext(request)); }

  async function startNext(request) {
    if (current && current.state !== 'finished') { stopSession(current, 'stopped'); await current.done?.catch(() => {}); }
    const session = makeSession(randomUUID());
    current = session;
    session.done = run(session, request).catch(error => {
      session.send('exit', { exitCode: null, reason: session.reason || 'error', ...(session.reason && session.reason !== 'error' ? {} : { message: error.message }), elapsedMs: Date.now() - session.startedAt });
    }).finally(() => { session.state = 'finished'; session.flush(); });
    return { runId: session.runId };
  }

  async function run(session, { owner, problemId, language, files, libraries, settings = {}, gui = false, config = {}, externalRun = null }) {
    const toolchains = getToolchains();
    // Let the renderer receive { runId } before the first event.
    await new Promise(resolve => setImmediate(resolve));
    session.send('build-start', {});
    if (session.stopRequested) { session.send('exit', { exitCode: null, reason: session.reason || 'stopped', elapsedMs: Date.now() - session.startedAt }); return; }
    const context = { language, files, settings, gui, config };
    if (externalRun) return externalRun({ signal: session.aborted.signal, launch: built => runBuilt(session, context, built) });
    const built = await cache.prepare({ owner, problemId, language, files, libraries, settings, toolchains, rebuild: config.rebuild === true, batch: sandbox.batch, signal: session.aborted.signal, consoleShim: true });
    return runBuilt(session, context, built);
  }

  async function runBuilt(session, { language, files, settings, gui, config }, built) {
    const diagnostics = built.diagnostics || parseDiagnostics(language, built.output, files);
    if (built.output && !built.cached) session.send('build-output', { text: built.output });
    session.send('diagnostics', { items: diagnostics });
    if (session.stopRequested) { session.send('exit', { exitCode: null, reason: 'stopped', elapsedMs: Date.now() - session.startedAt }); return; }
    if (!built.ok) { session.send('exit', { exitCode: null, reason: 'build-failed', infrastructure: !!built.infrastructure, elapsedMs: Date.now() - session.startedAt, diagnostics }); return; }
    const target = built.launch({ args: config.args, mainClass: config.mainClass, entry: config.entry });
    session.state = 'running';
    // The teacher sets the limit per problem (settings.runCpuSeconds, inherited); the student cannot change it.
    const configuredCpuMs = settings.runCpuSeconds == null ? limits.cpuTimeMs : settings.runCpuSeconds * 1000;
    const cpuTimeMs = Math.max(1000, Math.min(configuredCpuMs, 600_000));
    const proc = await sandbox.spawn({ ...target, cwd: built.work, cpuTimeMs,
      // Swing needs an interactive desktop, like the existing C6 GUI sandbox. The flag comes from the opened problem, not renderer config.
      ...(gui && language === 'java' ? { isolation: 'lowintegrity' } : {}),
      wallLimitMs: limits.wallLimitMs, memoryMb: Math.max(512, (settings.memoryMb || 128) + 512) });
    session.process = proc;
    session.startedAt = Date.now();
    session.lastActivity = session.startedAt;
    session.send('started', { cached: built.cached, toolchain: built.toolchain });

    // Output: UTF-8 across chunk boundaries, rate limit, idle watch.
    const decoders = { stdout: new TextDecoder('utf-8'), stderr: new TextDecoder('utf-8') };
    let windowStart = Date.now(), windowBytes = 0;
    const onData = type => chunk => {
      session.lastActivity = Date.now();
      if (Date.now() - windowStart >= 1000) { windowStart = Date.now(); windowBytes = 0; }
      windowBytes += chunk.length;
      if (windowBytes > limits.outputRate) { if (!session.stopRequested) stopSession(session, 'output-limit'); return; }
      const text = decoders[type].decode(chunk, { stream: true });
      if (type === 'stderr') session.stderrTail = (session.stderrTail + text).slice(-DIAGNOSTIC_TAIL);
      session.output(type, text);
    };
    const streams = ['stdout', 'stderr'];
    const listeners = Object.fromEntries(streams.map(name => [name, onData(name)]));
    const closed = Promise.all(streams.map(name => new Promise(resolve => {
      const stream = proc[name];
      if (stream.readableEnded || stream.destroyed) { resolve(); return; }
      stream.once('end', resolve); stream.once('close', resolve); stream.once('error', resolve);
    })));
    for (const name of streams) proc[name].on('data', listeners[name]);
    const idle = setInterval(() => { if (Date.now() - session.lastActivity >= limits.idleMs) stopSession(session, 'idle-timeout'); }, Math.min(30_000, limits.idleMs / 2));
    let result, drainTimer;
    try {
      if (session.stopRequested) proc.stop();
      else if (typeof config.input === 'string') { proc.stdin.write(config.input.slice(0, limits.inputLimit)); proc.stdin.end(); }
      result = await proc.result;
      await Promise.race([closed, new Promise(resolve => { drainTimer = setTimeout(resolve, 500); })]);
    } catch (error) {
      stopSession(session, 'error');
      // If input/stream setup failed, wait for the process to terminate before allowing a new run.
      await proc.result.catch(() => {});
      throw error;
    } finally {
      clearInterval(idle);
      clearTimeout(drainTimer);
      for (const type of streams) {
        proc[type].removeListener('data', listeners[type]);
        const tail = decoders[type].decode();
        if (type === 'stderr') session.stderrTail = (session.stderrTail + tail).slice(-DIAGNOSTIC_TAIL);
        session.output(type, tail);
      }
    }
    const reason = session.reason || (result.cpuLimited ? 'cpu-limit' : result.memoryLimited ? 'memory-limit' : result.canceled ? 'stopped' : result.error ? 'error' : 'normal');
    const runtimeItems = language === 'python' || language === 'java' || language === 'csharp' ? runtimeDiagnostics(language, session.stderrTail, files) : [];
    session.send('exit', { exitCode: result.exitCode ?? null, reason, cpuMs: result.cpuMs ?? null, cpuLimitMs: cpuTimeMs, peakMemoryMb: result.peakMemoryMb ?? null,
      elapsedMs: Date.now() - session.startedAt, ...(result.error ? { message: result.error } : {}), diagnostics: runtimeItems });
  }

  const find = runId => (current && current.runId === runId && current.state !== 'finished' ? current : null);
  return {
    start,
    input(runId, text) {
      const session = find(runId);
      if (!session?.process || session.state !== 'running' || session.stopRequested || session.process.stdin.writableEnded || session.process.stdin.destroyed) return false;
      const value = String(text ?? '');
      if (value.length > limits.inputLimit) throw new Error('입력이 너무 깁니다.');
      session.lastActivity = Date.now();
      try { session.process.stdin.write(value); return true; } catch { return false; }
    },
    eof(runId) { const session = find(runId); if (!session?.process || session.stopRequested || session.process.stdin.writableEnded || session.process.stdin.destroyed) return false; try { session.process.stdin.end(); return true; } catch { return false; } },
    stop(runId) { const session = runId ? find(runId) : current; return stopSession(session, 'stopped'); },
    stopAll() { return serialize(async () => { if (current && current.state !== 'finished') { stopSession(current, 'stopped'); await current.done?.catch(() => {}); } }); },
    get running() { return !!current && current.state !== 'finished'; },
    get current() { return current && current.state !== 'finished' ? { runId: current.runId, state: current.state } : null; }
  };
}

/** Run-time errors with a location in a student file: Python tracebacks, Java/C# stack traces. */
function runtimeDiagnostics(language, stderr, files) {
  if (!stderr) return [];
  if (language === 'python') return parseDiagnostics('python', stderr, files).slice(-1);
  const list = [];
  const exception = /(?:Exception in thread "[^"]*"\s*|Unhandled exception\.\s*)?([\w.$]+(?:Exception|Error)(?::[^\r\n]*)?)/.exec(stderr)?.[1] || '실행 중 오류';
  const java = language === 'java';
  const pattern = java ? /^[ \t]*at[ \t]+([^\s(]+)\(([^():\r\n]+\.java):(\d+)\)/gm : /^[ \t]*at[ \t]+.+?[ \t]+in[ \t]+(.+?\.cs):line[ \t]+(\d+)/gim;
  for (const m of stderr.matchAll(pattern)) {
    const name = (java ? m[2] : m[1]).replace(/\\/g, '/');
    const line = Number(java ? m[3] : m[2]);
    if (!Number.isSafeInteger(line) || line < 1) continue;
    const windows = /^[A-Za-z]:\//.test(name) || name.startsWith('//');
    const key = value => windows ? value.toLowerCase() : value;
    const target = key(name);
    const entries = files.map(file => ({ file, path: key(file.path.replace(/\\/g, '/')) }));
    let matches;
    if (java) {
      const pkg = m[1].split('/').at(-1).split('.').slice(0, -2).join('/');
      const qualified = pkg ? pkg + '/' + target : target;
      matches = entries.filter(entry => entry.path === qualified || (pkg && entry.path.endsWith('/' + qualified)));
      if (!pkg && !matches.length) matches = entries.filter(entry => entry.path.endsWith('/' + target));
    } else {
      matches = entries.filter(entry => entry.path === target || target.endsWith('/' + entry.path));
      if (matches.length) {
        const longest = Math.max(...matches.map(entry => entry.path.length));
        matches = matches.filter(entry => entry.path.length === longest);
      } else if (!target.includes('/')) matches = entries.filter(entry => entry.path.endsWith('/' + target));
    }
    if (matches.length === 1) { list.push({ file: matches[0].file.path, line, column: 1, severity: 'error', message: exception.trim() }); break; }
  }
  return list;
}

module.exports = { createRunSessionManager, runtimeDiagnostics, DEFAULTS };
