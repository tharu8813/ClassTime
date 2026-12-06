'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');

test('all built-in languages use the same interactive console IPC in both roles', async () => {
  const { createProblemRunApi } = await import('../src/shared/run-console.mjs');
  const calls = [], cb = () => {};
  const bridge = { invoke: async (channel, payload) => { calls.push([channel, payload]); return true; }, onRunEvent: callback => { assert.equal(callback, cb); return () => {}; } };
  for (const language of ['java', 'python', 'csharp', 'c', 'cpp']) for (const ids of [{ problemId: 'p' }, { lessonId: 'l', problemId: 'p', source: 'reference' }]) {
    const api = createProblemRunApi(bridge, { language, payload: () => ids });
    assert.equal(api.batch, undefined);
    await api.start({ rebuild: true }); await api.input('r', '한글\n'); await api.eof('r'); await api.stop('r'); api.subscribe(cb);
    assert.deepEqual(calls.splice(0), [['run:start', { ...ids, config: { rebuild: true } }], ['run:input', { runId: 'r', text: '한글\n' }], ['run:eof', { runId: 'r' }], ['run:stop', { runId: 'r' }]]);
  }
});

test('preview and external projects retain batch execution and cancellation rather than invoking teacher run IPC', async () => {
  const { createProblemRunApi } = await import('../src/shared/run-console.mjs');
  const bridge = { invoke() { throw new Error('unexpected interactive IPC'); }, onRunEvent() {} };
  let stopped = false;
  const batch = async input => ({ stdout: input, exitCode: 0 });
  const stopBatch = async () => { stopped = true; };
  for (const language of ['java', 'python', 'csharp', 'c', 'cpp']) for (const options of [{ preview: true }, { external: true }]) {
    const api = createProblemRunApi(bridge, { language, ...options, batch, stopBatch });
    assert.equal(api.start, undefined);
    assert.deepEqual(await api.batch('한글'), { stdout: '한글', exitCode: 0 });
    await api.stop(); assert.equal(stopped, true); stopped = false;
  }
});

class Element extends EventTarget {
  constructor(tag) { super(); this.tag = tag; this.children = []; this.dataset = {}; this.value = ''; this.checked = false; this.disabled = false; this.textContent = ''; this.scrollTop = 0; this.scrollHeight = 0; this.clientHeight = 0; }
  append(...children) { this.children.push(...children); children.forEach(child => { child.parent = this; }); }
  replaceChildren(...children) { this.children = []; this.append(...children); }
  prepend(child) { this.children.unshift(child); child.parent = this; }
  setAttribute() {}
  focus() {}
  remove() { if (this.parent) this.parent.children = this.parent.children.filter(c => c !== this); }
  get lastChild() { return this.children.at(-1); }
  get firstChild() { return this.children[0]; }
  find(predicate) { return predicate(this) ? this : this.children.map(child => child.find(predicate)).find(Boolean); }
}
test('shared console displays batch output and errors, disables concurrent run, and supports stop', async t => {
  const original = global.document;
  t.after(() => { global.document = original; });
  global.document = { createElement: tag => new Element(tag), createElementNS: (_ns, tag) => new Element(tag) };
  const { createRunConsole } = await import('../src/shared/run-console.mjs');
  const host = new Element('div');
  let finish, calls = 0, stops = 0;
  const active = [];
  const panel = createRunConsole(host, { batch: input => { calls++; assert.equal(input, '한글'); return new Promise(resolve => { finish = resolve; }); }, stop: async () => { stops++; } }, { onActiveChange: value => active.push(value) });
  host.find(node => node.tag === 'textarea').value = '한글';
  const pending = panel.run(); await Promise.resolve();
  assert.equal(panel.running, true);
  assert.deepEqual(active, [true]);
  await panel.run(); assert.equal(calls, 1);
  assert.equal(panel.supportsRebuild, false);
  assert.equal(host.find(node => node.className === 'run-input code-input').disabled, true);
  await panel.stop(); assert.equal(stops, 1);
  finish({ stdout: 'hello', stderr: 'error', exitCode: 1, canceled: true });
  await pending;
  assert.equal(host.find(node => node.className === 'run-out').textContent, 'hello');
  assert.equal(host.find(node => node.className === 'run-err').textContent, 'error');
  assert.equal(panel.running, false);
  assert.deepEqual(active, [true, false]);
  panel.dispose();
  assert.deepEqual(active, [true, false]);
});


test('execution chrome stays active through startup and interactive execution, then clears on exit, failure and disposal', async t => {
  const original = global.document;
  t.after(() => { global.document = original; });
  global.document = { createElement: tag => new Element(tag), createElementNS: (_ns, tag) => new Element(tag) };
  const { createRunConsole } = await import('../src/shared/run-console.mjs');
  const active = []; let event, fail = false;
  const host = new Element('div');
  const panel = createRunConsole(host, {
    subscribe: callback => { event = callback; return () => {}; },
    start: async () => { if (fail) throw new Error('failed'); return { runId: 'r' }; },
    stop: async () => {}
  }, { onActiveChange: value => active.push(value) });
  const pending = panel.run();
  assert.deepEqual(active, [true]);
  await pending;
  event({ runId: 'r', seq: 1, type: 'build-start', data: {} });
  event({ runId: 'r', seq: 2, type: 'started', data: {} });
  assert.deepEqual(active, [true]);
  assert.equal(host.find(node => node.className === 'run-sys'), undefined, '실시간 실행 시작 시 안내문을 출력하지 않음');
  assert.equal(host.find(node => node.className === 'run-input code-input').disabled, false);
  event({ runId: 'r', seq: 3, type: 'exit', data: { reason: 'normal', exitCode: 0 } });
  assert.deepEqual(active, [true, false]);
  fail = true; await panel.run();
  assert.deepEqual(active, [true, false, true, false]);
  fail = false; await panel.run(); panel.dispose();
  assert.deepEqual(active, [true, false, true, false, true, false]);
});


test('stack trace links resolve sandbox C# paths and Java packages without guessing ambiguous files', async () => {
  const { stackTraceLinks } = await import('../src/shared/run-console.mjs');
  const cs = 'Unhandled exception. System.IndexOutOfRangeException\n   at Program.Main(String[] args) in Z:\\Program.cs:line 10\n   at Helper.Run() in Z:\\lib\\Helper.cs:line 2\n';
  const locations = stackTraceLinks(cs, 'csharp', [{ path: 'Program.cs' }, { path: 'lib/Helper.cs' }]);
  assert.deepEqual(locations.map(d => [cs.slice(d.start, d.end), d.file, d.line]), [['Z:\\Program.cs:line 10', 'Program.cs', 10], ['Z:\\lib\\Helper.cs:line 2', 'lib/Helper.cs', 2]]);
  const java = '\tat app.Main.main(Main.java:10)\n\tat java.base/java.lang.Thread.run(Thread.java:1)';
  assert.deepEqual(stackTraceLinks(java, 'java', ['app/Main.java', 'other/Main.java']).map(d => [java.slice(d.start, d.end), d.file, d.line]), [['Main.java:10', 'app/Main.java', 10]]);
  assert.equal(stackTraceLinks('\tat Main.main(Main.java:10)', 'java', ['app/Main.java', 'other/Main.java']).length, 0);
  assert.equal(stackTraceLinks(cs, 'csharp', ['Other.cs']).length, 0);
});


test('interactive console links a fragmented runtime stack frame and opens its source on click', async t => {
  const original = global.document;
  t.after(() => { global.document = original; });
  global.document = { createElement: tag => new Element(tag), createElementNS: (_ns, tag) => new Element(tag) };
  const { createRunConsole } = await import('../src/shared/run-console.mjs');
  const host = new Element('div'), revealed = [];
  let event;
  const panel = createRunConsole(host, {
    subscribe: cb => { event = cb; return () => {}; }, start: async () => ({ runId: 'r' }), stop: async () => {}
  }, { language: 'csharp', sourceContext: () => ({ files: [{ path: 'Program.cs' }], reveal: (...args) => revealed.push(args) }) });
  await panel.run();
  event({ runId: 'r', seq: 4, type: 'stderr', data: { text: '   at Program.Main() in Z:\\Pro' } });
  event({ runId: 'r', seq: 5, type: 'stderr', data: { text: 'gram.cs:line 10\n' } });
  event({ runId: 'r', seq: 6, type: 'exit', data: { reason: 'normal', exitCode: 1 } });
  const link = host.find(node => node.className === 'run-source-link');
  assert.equal(link.textContent, 'Z:\\Program.cs:line 10');
  link.dispatchEvent(new Event('click'));
  assert.deepEqual(revealed, [['Program.cs', 10, 1]]);
  panel.dispose();
});


test('Framework console uses streaming IPC, while GUI and preview still use batch', async () => {
  const { createProblemRunApi } = await import('../src/shared/run-console.mjs');
  const calls = [], bridge = { invoke: async (...args) => { calls.push(args); }, onRunEvent() {} };
  const opts = { language: 'csharp', external: true, externalConsole: true, payload: () => ({ problemId: 'p' }), batch: async () => {} };
  const api = createProblemRunApi(bridge, opts);
  assert.equal(api.batch, undefined);
  await api.start({}); await api.input('r', '2\n');
  assert.deepEqual(calls, [['run:start', { problemId: 'p', config: {} }], ['run:input', { runId: 'r', text: '2\n' }]]);
  for (const extra of [{ preview: true }, { externalConsole: false }, { language: 'java' }]) assert.equal(createProblemRunApi(bridge, { ...opts, ...extra }).batch, opts.batch);
});


test('source links choose exact paths and ignore unrelated qualified Java library frames', async () => {
  const { stackTraceLinks } = await import('../src/shared/run-console.mjs');
  const files = ['Program.cs', 'sub/Program.cs', 'A/Helper.cs', 'B/Helper.cs'];
  const cs = name => '   at Program.Main() in ' + name + ':line 10\r\n';
  assert.equal(stackTraceLinks(cs('Z:\\Program.cs'), 'csharp', files)[0].file, 'Program.cs');
  assert.equal(stackTraceLinks(cs('z:\\SUB\\PROGRAM.CS'), 'csharp', files)[0].file, 'sub/Program.cs');
  assert.equal(stackTraceLinks(cs('Helper.cs'), 'csharp', files).length, 0);
  assert.equal(stackTraceLinks('\tat java.base/java.lang.Thread.run(Thread.java:1)', 'java', ['Thread.java']).length, 0);
  assert.equal(stackTraceLinks('\tat library.Main.run(Main.java:1)', 'java', ['app/Main.java']).length, 0);
  assert.equal(stackTraceLinks('\tat app.Main$Nested.run(Main.java:5)', 'java', ['src/app/Main.java', 'other/Main.java'])[0].file, 'src/app/Main.java');
  assert.equal(stackTraceLinks('  File "Z:\\main.py", line 3, in <module>', 'python', ['main.py'])[0].line, 3);
});

test('compiler output links source locations with exact columns', async () => {
  const { stackTraceLinks } = await import('../src/shared/run-console.mjs');
  for (const [language, output, path, line, column] of [
    ['csharp', 'Z:\\src\\Program.cs(10,8): error CS1002: ; expected', 'src/Program.cs', 10, 8],
    ['java', 'Z:\\src\\Main.java:4: error: expected', 'src/Main.java', 4, 1],
    ['cpp', 'Z:\\src\\main.cpp:5:6: error: expected', 'src/main.cpp', 5, 6],
    ['python', '  File "Z:\\main.py", line 3\nSyntaxError: invalid syntax', 'main.py', 3, 1]
  ]) {
    const links = stackTraceLinks(output, language, [path], { build: true });
    assert.deepEqual(links.map(x => [x.file, x.line, x.column]), [[path, line, column]]);
  }
});

test('stderr source locations survive interleaved stdout and retain original output order', async t => {
  const original = global.document;
  t.after(() => { global.document = original; });
  global.document = { createElement: tag => new Element(tag), createElementNS: (_ns, tag) => new Element(tag) };
  const { createRunConsole } = await import('../src/shared/run-console.mjs');
  const host = new Element('div'), revealed = [];
  let event;
  const panel = createRunConsole(host, {
    subscribe: cb => { event = cb; return () => {}; }, start: async () => ({ runId: 'r' }), stop: async () => {}
  }, { language: 'csharp', sourceContext: () => ({ files: ['Program.cs'], reveal: (...args) => revealed.push(args) }) });
  await panel.run();
  event({ runId: 'r', seq: 7, type: 'stderr', data: { text: '   at Program.Main() in Z:\\Pro' } });
  event({ runId: 'r', seq: 8, type: 'stdout', data: { text: 'hello\n' } });
  event({ runId: 'r', seq: 9, type: 'stderr', data: { text: 'gram.cs:line 10\n' } });
  event({ runId: 'r', seq: 10, type: 'exit', data: { reason: 'normal', exitCode: 1 } });
  const output = host.find(node => node.className === 'run-output');
  assert.equal(output.children[1].textContent, 'hello\n');
  const links = output.children.flatMap(node => node.children.filter(child => child.className === 'run-source-link'));
  assert.deepEqual(links.map(link => link.textContent), ['Z:\\Pro', 'gram.cs:line 10']);
  for (const link of links) link.dispatchEvent(new Event('click'));
  assert.deepEqual(revealed, [['Program.cs', 10, 1], ['Program.cs', 10, 1]]);
  panel.dispose();
});

test('pending EOF input cannot close or disable the next console run', async t => {
  const original = global.document;
  t.after(() => { global.document = original; });
  global.document = { createElement: tag => new Element(tag), createElementNS: (_ns, tag) => new Element(tag) };
  const { createRunConsole } = await import('../src/shared/run-console.mjs');
  const host = new Element('div'), eofCalls = [], inputs = [];
  let event, release, count = 0;
  const panel = createRunConsole(host, {
    subscribe: cb => { event = cb; return () => {}; }, start: async () => ({ runId: 'r' + ++count }),
    input: (id, text) => { inputs.push([id, text]); return new Promise(resolve => { release = resolve; }); },
    eof: async id => { eofCalls.push(id); return true; }, stop: async () => {}
  });
  try {
    await panel.run();
    event({ runId: 'r1', seq: 1, type: 'started', data: {} });
    const input = host.find(node => node.className === 'run-input code-input');
    input.value = 'last input';
    input.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key: 'd', ctrlKey: true }));
    assert.equal(input.disabled, true);
    assert.deepEqual(inputs, [['r1', 'last input']]);
    event({ runId: 'r1', seq: 2, type: 'exit', data: { reason: 'normal', exitCode: 0 } });
    await panel.run();
    event({ runId: 'r2', seq: 1, type: 'started', data: {} });
    input.value = 'new input';
    release(true);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(eofCalls, []);
    assert.equal(input.disabled, false);
    assert.equal(input.value, 'new input');
    event({ runId: 'r2', seq: 2, type: 'exit', data: { reason: 'normal', exitCode: 0 } });
  } finally { panel.dispose(); }
});

test('console reports input rejection without leaving the next input disabled', async t => {
  const original = global.document;
  t.after(() => { global.document = original; });
  global.document = { createElement: tag => new Element(tag), createElementNS: (_ns, tag) => new Element(tag) };
  const { createRunConsole } = await import('../src/shared/run-console.mjs');
  const host = new Element('div');
  let event;
  const panel = createRunConsole(host, {
    subscribe: cb => { event = cb; return () => {}; }, start: async () => ({ runId: 'r' }),
    input: async () => { throw Error('input transport failed'); }, eof: async () => assert.fail('unexpected EOF'), stop: async () => {}
  });
  try {
    await panel.run();
    event({ runId: 'r', seq: 1, type: 'started', data: {} });
    const input = host.find(node => node.className === 'run-input code-input');
    input.value = 'text';
    input.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key: 'z', ctrlKey: true }));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(input.disabled, false);
    assert.match(host.find(node => node.className === 'run-sys').textContent, /input transport failed/);
    event({ runId: 'r', seq: 2, type: 'exit', data: { reason: 'normal', exitCode: 0 } });
  } finally { panel.dispose(); }
});


test('large single-stream output keeps its tail and one truncation marker', async t => {
  const original = global.document; t.after(() => { global.document = original; });
  global.document = { createElement: tag => new Element(tag), createElementNS: (_ns, tag) => new Element(tag) };
  const { createRunConsole } = await import('../src/shared/run-console.mjs');
  const host = new Element('div'); let event;
  const panel = createRunConsole(host, { subscribe: cb => { event = cb; return () => {}; }, start: async () => ({ runId: 'r' }), stop: async () => {} });
  t.after(() => panel.dispose());
  await panel.run();
  event({ runId: 'r', seq: 1, type: 'started', data: {} });
  for (let seq = 2; seq < 5; seq++) event({ runId: 'r', seq, type: 'stdout', data: { text: '가'.repeat(1100000) + 'TAIL' } });
  const output = host.find(node => node.className === 'run-output');
  assert.equal(output.children.filter(node => node.dataset.kind === 'trim').length, 1);
  const stdout = output.children.filter(node => node.dataset.kind === 'out').map(node => node.textContent).join('');
  assert.ok(stdout.length > 800000 && stdout.length <= 1024 * 1024);
  assert.ok(stdout.endsWith('TAIL'));
});

test('console ignores legacy IME Enter and restores the draft after history navigation', async t => {
  const original = global.document; t.after(() => { global.document = original; });
  global.document = { createElement: tag => new Element(tag), createElementNS: (_ns, tag) => new Element(tag) };
  const { createRunConsole } = await import('../src/shared/run-console.mjs');
  const host = new Element('div'); let event; const sent = [];
  const panel = createRunConsole(host, { subscribe: cb => { event = cb; return () => {}; }, start: async () => ({ runId: 'r' }), input: async (_id, value) => { sent.push(value); return true; }, stop: async () => {} });
  t.after(() => panel.dispose()); await panel.run();
  event({ runId: 'r', seq: 1, type: 'started', data: {} });
  const input = host.find(node => node.className === 'run-input code-input');
  const key = (key, props = {}) => input.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key, ...props }));
  input.value = '한글'; key('Enter', { keyCode: 229 }); assert.deepEqual(sent, []); assert.equal(input.value, '한글');
  key('Enter'); assert.deepEqual(sent, ['한글\n']);
  input.value = 'draft'; key('ArrowUp'); assert.equal(input.value, '한글');
  key('ArrowDown'); assert.equal(input.value, 'draft');
});


test('runtime hints distinguish known exceptions and never guess unknown or unsupported failures', async () => {
  const { runtimeErrorHint } = await import('../src/shared/run-console.mjs');
  assert.match(runtimeErrorHint('java', 'java.lang.ArrayIndexOutOfBoundsException: Index 3'), /인덱스/);
  assert.match(runtimeErrorHint('csharp', 'Unhandled exception. System.NullReferenceException'), /null/);
  assert.match(runtimeErrorHint('python', 'Traceback\nZeroDivisionError: division by zero'), /0/);
  assert.equal(runtimeErrorHint('cpp', 'unrecognized message'), '');
  assert.equal(runtimeErrorHint('python', 'my custom output mentions IndexError: text'), '');
});

test('runtime hint supplements raw output and clears before the next run', async t => {
  const original = global.document; t.after(() => { global.document = original; });
  global.document = { createElement: tag => new Element(tag), createElementNS: (_ns, tag) => new Element(tag) };
  const { createRunConsole } = await import('../src/shared/run-console.mjs');
  const host = new Element('div'); let event, run = 0;
  const panel = createRunConsole(host, { subscribe: cb => { event = cb; return () => {}; }, start: async () => ({ runId: 'r' + ++run }), stop: async () => {} }, { language: 'csharp' });
  t.after(() => panel.dispose());
  await panel.run();
  event({ runId: 'r1', seq: 1, type: 'started', data: {} });
  const raw = 'Unhandled exception. System.IndexOutOfRangeException';
  event({ runId: 'r1', seq: 2, type: 'stderr', data: { text: raw } });
  event({ runId: 'r1', seq: 3, type: 'exit', data: { reason: 'normal', exitCode: 1 } });
  const summary = host.find(node => node.className === 'small-muted run-error-summary');
  assert.equal(summary.hidden, false); assert.match(summary.textContent, /인덱스/);
  assert.equal(host.find(node => node.className === 'run-err').textContent, raw);
  await panel.run(); assert.equal(summary.hidden, true);
  event({ runId: 'r2', seq: 1, type: 'started', data: {} });
  event({ runId: 'r2', seq: 2, type: 'stdout', data: { text: raw } });
  event({ runId: 'r2', seq: 3, type: 'exit', data: { reason: 'normal', exitCode: 0 } });
  assert.equal(summary.hidden, true);
});


test('console follow mode pauses when scrolling up and resumes on explicit request', async t => {
  const original = global.document; t.after(() => { global.document = original; });
  global.document = { createElement: tag => new Element(tag), createElementNS: (_ns, tag) => new Element(tag) };
  const { createRunConsole } = await import('../src/shared/run-console.mjs');
  const host = new Element('div'); let event;
  const panel = createRunConsole(host, { subscribe: cb => { event = cb; return () => {}; }, start: async () => ({ runId: 'r' }), stop: async () => {} });
  t.after(() => panel.dispose()); await panel.run();
  const output = host.find(node => node.className === 'run-output');
  const follow = host.find(node => node.textContent === '자동 스크롤 켜짐');
  event({ runId: 'r', seq: 1, type: 'started', data: {} });
  output.scrollHeight = 500; output.clientHeight = 100; output.scrollTop = 50;
  output.dispatchEvent(new Event('scroll'));
  assert.equal(follow.textContent, '자동 스크롤 꺼짐');
  event({ runId: 'r', seq: 2, type: 'stdout', data: { text: 'next' } });
  assert.equal(output.scrollTop, 50);
  follow.dispatchEvent(new Event('click')); await Promise.resolve();
  assert.equal(follow.textContent, '자동 스크롤 켜짐');
  assert.equal(output.scrollTop, 500);
  output.clientHeight = 0; output.scrollTop = 0; output.dispatchEvent(new Event('scroll'));
  assert.equal(follow.textContent, '자동 스크롤 켜짐', 'hidden geometry must not disable following');
  output.scrollHeight = 600; output.clientHeight = 100;
  event({ runId: 'r', seq: 3, type: 'stdout', data: { text: 'last' } });
  assert.equal(output.scrollTop, 600);
});


test('alternating output streams keep the DOM span count bounded while retaining the latest text', async t => {
  const original = global.document; t.after(() => { global.document = original; });
  global.document = { createElement: tag => new Element(tag), createElementNS: (_ns, tag) => new Element(tag) };
  const { createRunConsole } = await import('../src/shared/run-console.mjs');
  const host = new Element('div'); let event;
  const panel = createRunConsole(host, { subscribe: cb => { event = cb; return () => {}; }, start: async () => ({ runId: 'r' }), stop: async () => {} });
  t.after(() => panel.dispose()); await panel.run();
  event({ runId: 'r', seq: 1, type: 'started', data: {} });
  for (let seq = 2; seq <= 10001; seq++) {
    event({ runId: 'r', seq, type: seq % 2 ? 'stdout' : 'stderr', data: { text: String(seq) + '\n' } });
  }
  const output = host.find(node => node.className === 'run-output');
  assert.ok(output.children.length <= 2048);
  assert.equal(output.children.filter(node => node.dataset.kind === 'trim').length, 1);
  assert.equal(output.lastChild.textContent, '10001\n');
});

test('pre-start output retains control events and bounded recent output', async t => {
  const original = global.document; t.after(() => { global.document = original; });
  global.document = { createElement: tag => new Element(tag), createElementNS: (_ns, tag) => new Element(tag) };
  const { createRunConsole } = await import('../src/shared/run-console.mjs');
  const host = new Element('div'); let event, release;
  const diagnostics = [];
  const panel = createRunConsole(host, { subscribe: cb => { event = cb; return () => {}; }, start: () => new Promise(resolve => { release = resolve; }), stop: async () => {} },
    { onDiagnostics: items => diagnostics.push(items) });
  t.after(() => panel.dispose());
  const pending = panel.run(); await Promise.resolve();
  event({ runId: 'r', seq: 1, type: 'started', data: {} });
  event({ runId: 'r', seq: 2, type: 'diagnostics', data: { items: [{ message: 'keep' }] } });
  for (let seq = 3; seq < 605; seq++) {
    event({ runId: 'r', seq, type: 'stdout', data: { text: 'x'.repeat(4096) + String(seq) } });
  }
  event({ runId: 'r', seq: 605, type: 'stdout', data: { text: 'TAIL' } });
  event({ runId: 'r', seq: 606, type: 'exit', data: { reason: 'normal', exitCode: 0 } });
  release({ runId: 'r' }); await pending;
  const output = host.find(node => node.className === 'run-output');
  const stdout = output.children.filter(node => node.dataset.kind === 'out').map(node => node.textContent).join('');
  assert.ok(stdout.length <= 1024 * 1024);
  assert.ok(stdout.endsWith('TAIL'));
  assert.equal(output.children.filter(node => node.dataset.kind === 'trim').length, 1);
  assert.ok(diagnostics.some(items => items[0]?.message === 'keep'));
  assert.equal(panel.running, false);
});
