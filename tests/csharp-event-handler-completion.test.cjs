'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { CSharpCompletionServer, frameworkReferenceFiles } = require('../core/csharp-completion.cjs');

test('event completion inserts a declaration as an additional edit, preserving indentation and CRLF', async () => {
  const { eventHandlerSuggestion } = await import('../src/csharp-completion.mjs');
  const source = 'class Form1 {\r\n    void Wire() { btn.Click += }\r\n}\r\n';
  const start = source.indexOf('+=') + 3, insertAt = source.lastIndexOf('}');
  const model = {
    uri: { toString: () => 'inmemory://form' }, getValue: () => source,
    getEOL: () => '\r\n', getOptions: () => ({ insertSpaces: true, tabSize: 4 }),
    getPositionAt(offset) { const lines = source.slice(0, offset).split('\n'); return { lineNumber: lines.length, column: lines.at(-1).length + 1 }; }
  };
  const monaco = { languages: { CompletionItemKind: { Method: 1 } }, editor: { registerCommand() {} } };
  const item = { label: 'btn_Click', detail: '생성', insertText: 'btn_Click;', eventEdit: {
    start, end: start, insertAt, typeStart: 0, signature: 'private void btn_Click(object sender, EventArgs e)', body: ''
  }};
  const suggestion = eventHandlerSuggestion(monaco, model, item);
  assert.equal(suggestion.insertText, 'btn_Click;');
  assert.equal(suggestion.additionalTextEdits[0].range.startLineNumber, 3);
  assert.match(suggestion.additionalTextEdits[0].text, /\r\n    private void btn_Click\(object sender, EventArgs e\)\r\n    \{\r\n        \r\n    \}\r\n/);
  assert.equal(suggestion.command.arguments[1], insertAt + 'btn_Click;'.length);
  const existing = eventHandlerSuggestion(monaco, model, { ...item, eventEdit: { start, end: start } });
  assert.equal(existing.additionalTextEdits, undefined);
  assert.equal(eventHandlerSuggestion(monaco, model, { ...item, eventEdit: { ...item.eventEdit, insertAt: start } }), null);
});

test('Roslyn event completion resolves partial types, signatures, collisions and ordinary +=', { skip: process.platform !== 'win32', timeout: 180000 }, async t => {
  const sdk = spawnSync('dotnet', ['--version'], { encoding: 'utf8', windowsHide: true });
  if (sdk.status !== 0 || Number(sdk.stdout.trim().split('.')[0]) < 8) return t.skip('.NET SDK 8+ 필요');
  const userData = await fs.mkdtemp(path.join(os.tmpdir(), 'classtime-roslyn-event-'));
  const server = new CSharpCompletionServer({ userData, getToolchains: () => ({}) });
  t.after(async () => {
    const child = server.process;
    const closed = child && new Promise(resolve => child.once('close', resolve));
    server.close();
    if (closed) await closed;
    await fs.rm(userData, { recursive: true, force: true, maxRetries: 5 });
  });
  await server.open({ libraries: [], nugetPackages: [] });
  const designer = 'partial class Form1 { public delegate void Changed(int value); public event Changed Change; private void Form1_Change(int value) {} }';
  const source = 'partial class Form1 { void Wire() { Change += ; } void Existing(int value) {} void Wrong(string s) {} }';
  const request = (source, marker, sources = [designer], prefix = '') =>
    server.complete({ source, sources, prefix, offset: source.indexOf(marker) + marker.length });
  const items = await request(source, 'Change += ');
  const generated = items.find(i => i.eventEdit?.signature);
  assert.equal(generated?.label, 'Form1_Change_1');
  assert.equal(generated.insertText, 'Form1_Change_1');
  assert.match(generated.eventEdit.signature, /private void Form1_Change_1\(int value\)/);
  assert.equal(generated.eventEdit.insertAt, source.lastIndexOf('}'));
  assert.ok(items.some(i => i.label === 'Existing' && !i.eventEdit.signature));
  assert.ok(!items.some(i => i.label === 'Wrong'));
  const plain = 'class C { void M() { int n = 0; n += ; } }';
  assert.ok(!(await request(plain, 'n += ', [])).some(i => i.eventEdit));
  const missingSemi = 'partial class Form1 { void Wire() { Change += } }';
  assert.equal((await request(missingSemi, 'Change += ')).find(i => i.eventEdit?.signature)?.insertText, 'Form1_Change_1;');
  const typed = 'partial class Form1 { void Wire() { Change += Ex; } void Existing(int value) {} }';
  assert.equal((await request(typed, 'Change += Ex', [designer], 'Ex')).find(i => i.label === 'Existing')?.insertText, 'Existing');
  const staticSource = 'class C { static event System.EventHandler Changed; static void Wire() { Changed += ; } }';
  assert.match((await request(staticSource, 'Changed += ', [])).find(i => i.eventEdit?.signature)?.eventEdit.signature, /private static void C_Changed\(object sender, EventArgs e\)/);
  if (frameworkReferenceFiles('v4.7.2').length) {
    await server.open({ libraries: [], nugetPackages: [], targetFramework: 'v4.7.2' });
    const form = 'using System.Windows.Forms; partial class Form1 : Form { void Wire() { btn.MouseDown += ; } }';
    const fields = 'partial class Form1 { private System.Windows.Forms.Button btn; }';
    const mouse = (await request(form, 'btn.MouseDown += ', [fields])).find(i => i.eventEdit?.signature);
    assert.match(mouse?.eventEdit.signature, /void btn_MouseDown\(object sender, MouseEventArgs e\)/);
  }
});

test('취소된 C# 자동완성 응답이 새 요청의 연결 상태를 해제하지 않는다', async () => {
  const { setupCSharpCompletion } = await import('../src/csharp-completion.mjs');
  let provider, rejectOld, resolveNew;
  const statuses = [];
  const model = { getVersionId: () => 1, getValue: () => 'Console.Wri', isDisposed: () => false,
    getWordUntilPosition: () => ({ word: 'Wri', startColumn: 9, endColumn: 12 }), getLineContent: () => 'Console.Wri', getOffsetAt: () => 11 };
  let count = 0;
  const api = { invoke(channel) {
    if (channel === 'csharp:completion:open') return Promise.resolve({ ready: true });
    if (channel === 'csharp:completion:complete') return ++count === 1
      ? new Promise((_, reject) => { rejectOld = reject; }) : new Promise(resolve => { resolveNew = resolve; });
    return Promise.resolve();
  } };
  const service = setupCSharpCompletion({ languages: { CompletionItemKind: { Method: 1 }, registerCompletionItemProvider(_id, p) { provider = p; } } }, api);
  await service.open(model, [], [], status => statuses.push(status));
  const token = { isCancellationRequested: false };
  const old = provider.provideCompletionItems(model, { lineNumber: 1, column: 12 }, {}, token);
  const fresh = provider.provideCompletionItems(model, { lineNumber: 1, column: 12 }, {});
  token.isCancellationRequested = true;
  rejectOld(new Error('old request'));
  resolveNew([{ label: 'WriteLine', kind: 'Method', insertText: 'WriteLine' }]);
  assert.deepEqual(await old, { suggestions: [] });
  assert.equal((await fresh).suggestions[0].label, 'WriteLine');
  assert.equal(service.isActive(), true);
  service.dispose();
});
