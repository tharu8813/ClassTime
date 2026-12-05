'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const path = require('node:path');
const monaco = {
  languages: {
    CompletionItemKind: { Method: 1, Class: 2, Text: 3 },
    CompletionItemInsertTextRule: { InsertAsSnippet: 4 }
  },
  MarkerSeverity: { Error: 8, Warning: 4, Info: 2, Hint: 1 }
};
test('JDT 추천의 치환 범위/스니펫/자동 import 변환', async () => {
  const { convertCompletion } = await import(pathToFileURL(path.join(__dirname, '../src/java-lsp.mjs')));
  const suggestion = convertCompletion(monaco, {
    label: 'println(Object x)', kind: 2, insertTextFormat: 2,
    textEdit: { range: { start: { line: 3, character: 8 }, end: { line: 3, character: 10 } }, newText: 'println(${1:value})' },
    additionalTextEdits: [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } }, newText: 'import java.util.Scanner;\n' }]
  }, {});
  assert.equal(suggestion.insertText, 'println(${1:value})');
  assert.equal(suggestion.kind, 1);
  assert.equal(suggestion.range.startLineNumber, 4);
  assert.equal(suggestion.additionalTextEdits[0].range.startLineNumber, 1);
  assert.equal(suggestion.insertTextRules, 4);
});
test('JDT 오류 위치를 Monaco 마커로 변환', async () => {
  const { diagnosticsToMarkers } = await import(pathToFileURL(path.join(__dirname, '../src/java-lsp.mjs')));
  const markers = diagnosticsToMarkers(monaco, [{ message: 'cannot resolve', severity: 1,
    range: { start: { line: 2, character: 4 }, end: { line: 2, character: 8 } } }]);
  assert.equal(markers[0].severity, 8);
  assert.equal(markers[0].startColumn, 5);
  assert.equal(markers[0].startLineNumber, 3);
});
test('Java 편집기는 같은 문제의 모든 파일을 보내고 해당 파일에만 진단을 표시한다', async () => {
  const { setupJavaLsp } = await import('../src/java-lsp.mjs');
  const calls = [], painted = [];
  let diagnostics;
  const api = {
    async invoke(channel, payload) { calls.push({ channel, payload }); return { ready: true }; },
    onJavaDiagnostics(fn) { diagnostics = fn; }
  };
  const main = { getValue: () => 'public class Microwave implements Switchable {}', isDisposed: () => false };
  const other = { getValue: () => 'public interface Switchable {}', isDisposed: () => false };
  const files = [{ path: 'Microwave.java', content: main.getValue() }, { path: 'Switchable.java', content: other.getValue() }];
  const models = new Map([['Microwave.java', main]]);
  const service = setupJavaLsp({ ...monaco, languages: { registerCompletionItemProvider() {} },
    editor: { setModelMarkers(model, _owner, markers) { painted.push({ model, markers }); } } }, api);
  const context = { id: 'project', files: () => files, libraries: [], modelForPath: name => models.get(name) };
  service.open(main, () => {}, context, 'Microwave.java');
  assert.deepEqual(calls[0].payload.files, files);
  await new Promise(resolve => setImmediate(resolve));
  const marker = { message: 'test', severity: 1, range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } } };
  diagnostics({ project: 'earlier-project', path: 'Microwave.java', diagnostics: [marker] });
  diagnostics({ project: 'project', path: 'Switchable.java', diagnostics: [marker] });
  assert.ok(painted.every(item => item.markers.length === 0));
  models.set('Switchable.java', other);
  service.open(other, () => {}, context, 'Switchable.java');
  assert.equal(calls.length, 1);
  assert.equal(painted.at(-1).model, other);
  assert.equal(painted.at(-1).markers[0].message, 'test');
  service.disposeModel({ id: 'earlier-project' });
  assert.equal(calls.length, 1);
  service.dispose();
  assert.deepEqual(calls.at(-1), { channel: 'java:lsp:close', payload: { project: 'project' } });
});

test('실제 JDT LS가 여러 Java 소스를 함께 진단하고 인터페이스 수정과 문제 전환을 반영한다', { timeout: 45000 }, async t => {
  const fs = require('node:fs/promises');
  const { JavaLanguageServer } = require('../core/java-language-server.cjs');
  const userData = await fs.mkdtemp(path.join(require('node:os').tmpdir(), 'classtime-jdt-project-'));
  const server = new JavaLanguageServer({ userData, projectPath: path.join(__dirname, '..') });
  t.after(async () => {
    server.stop();
    await fs.rm(userData, { recursive: true, force: true, maxRetries: 5 });
  });
  if (!server.status().available) { t.skip('JDT LS와 JDK 25+가 필요합니다.'); return; }
  const mainPath = 'lesson/Microwave.java', interfacePath = 'shared/Switchable.java';
  const main = 'package appliance.kitchen;\nimport java.util.ArrayList;\npublic class Microwave implements Switchable {\n  public void turnOn() { }\n  int size() { return new ArrayList<String>().size(); }\n}';
  const iface = 'package appliance.kitchen;\npublic interface Switchable { void turnOn(); }';
  const files = [{ path: mainPath, content: main }, { path: interfacePath, content: iface }];
  const diagnostics = [];
  server.on('diagnostics', event => diagnostics.push(event));
  async function checkDiagnostics(project, file, predicate) {
    for (let index = 0; index < 60; index++) {
      const latest = diagnostics.findLast(item => item.project === project && item.path === file);
      if (latest && predicate(latest.diagnostics.filter(item => item.severity === 1))) return;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.fail(JSON.stringify(diagnostics));
  }
  assert.equal((await server.open({ project: 'lesson', files, libraries: [] })).ready, true);
  await checkDiagnostics('lesson', mainPath, errors => errors.length === 0);
  await checkDiagnostics('lesson', interfacePath, errors => errors.length === 0);
  const request = { project: 'lesson', path: mainPath, text: main };
  const local = await server.definition({ ...request, line: 2, character: main.split('\n')[2].indexOf('Switchable') + 1 });
  assert.equal(local?.path, interfacePath);
  const external = await server.definition({ ...request, line: 4, character: main.split('\n')[4].lastIndexOf('size') + 1 });
  assert.equal(external?.name, 'ArrayList.java');
  diagnostics.length = 0;
  await server.open({ project: 'lesson', files: [files[0], { path: interfacePath, content: iface.replace('turnOn', 'turnOff') }] });
  await checkDiagnostics('lesson', mainPath, errors => errors.some(item => item.message.includes('turnOff')));
  diagnostics.length = 0;
  await server.open({ project: 'lesson', files });
  await checkDiagnostics('lesson', mainPath, errors => errors.length === 0);
  await server.open({ project: 'next', files: [files[0]], libraries: [] });
  await checkDiagnostics('next', mainPath, errors => errors.some(item => item.message.includes('Switchable')));
  const wrongPath = 'lesson/Main.java';
  await server.open({ project: 'next', files: [{ path: wrongPath, content: main }, files[1]] });
  await checkDiagnostics('next', wrongPath, errors => errors.some(item => String(item.code) === '16777541'));
});

test('Java 언어 서버 시작 전에 두 소스 루트와 실제 소스를 준비하고 오래된 분석용 파일을 제거한다', async t => {
  const fs = require('node:fs/promises');
  const { JavaLanguageServer } = require('../core/java-language-server.cjs');
  const userData = await fs.mkdtemp(path.join(require('node:os').tmpdir(), 'classtime-jdt-roots-'));
  const server = new JavaLanguageServer({ userData, projectPath: path.join(__dirname, '..') });
  t.after(() => fs.rm(userData, { recursive: true, force: true, maxRetries: 5 }));
  const main = 'import java.util.Scanner;\npublic class Main {}';
  const old = path.join(server.workspace, 'sources', 'swap', 'Old.java');
  await fs.mkdir(path.dirname(old), { recursive: true });
  await fs.writeFile(old, 'class Old {}');
  const roots = ['sources/main', 'sources/swap'];
  const layout = { sourcePaths: roots, documents: [{ location: 'sources/main/Main.java', content: main }] };
  await server.prepareSourceCache(layout);
  for (const root of roots) assert.ok((await fs.stat(path.join(server.workspace, root))).isDirectory());
  assert.equal(await fs.readFile(path.join(server.workspace, 'sources/main/Main.java'), 'utf8'), main);
  await assert.rejects(fs.access(old), { code: 'ENOENT' });
  assert.deepEqual(server.settings.java.project.sourcePaths, roots);
  // A subsequent sync must not replace the already registered roots.
  await fs.writeFile(old, 'class Old {}');
  await server.prepareSourceCache(layout);
  assert.equal(await fs.readFile(old, 'utf8'), 'class Old {}');
});

test('실제 JDT LS에서 기본 패키지 Scanner 코드와 문제 전환 후 문법 오류를 정상 진단한다', { timeout: 45000 }, async t => {
  const fs = require('node:fs/promises');
  const { JavaLanguageServer } = require('../core/java-language-server.cjs');
  const userData = await fs.mkdtemp(path.join(require('node:os').tmpdir(), 'classtime-jdt-default-package-'));
  const server = new JavaLanguageServer({ userData, projectPath: path.join(__dirname, '..') });
  t.after(async () => {
    server.stop();
    await fs.rm(userData, { recursive: true, force: true, maxRetries: 5 });
  });
  if (!server.status().available) { t.skip('JDT LS와 JDK 25+가 필요합니다.'); return; }
  const content = [
    'import java.util.Scanner;',
    'public class Main {',
    '  public static void main(String[] args) {',
    '    Scanner sc = new Scanner(System.in);',
    '    int age = sc.nextInt();',
    '  }',
    '}'
  ].join('\n');
  const diagnostics = [];
  server.on('diagnostics', event => diagnostics.push(event));
  async function check(project, predicate) {
    for (let i = 0; i < 100; i++) {
      const latest = diagnostics.findLast(item => item.project === project && item.path === 'Main.java');
      if (latest && predicate(latest.diagnostics.filter(item => item.severity === 1))) return;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.fail(JSON.stringify(diagnostics));
  }
  for (const project of ['first', 'second', 'third']) {
    diagnostics.length = 0;
    assert.equal((await server.open({ project, files: [{ path: 'Main.java', content }], libraries: [] })).ready, true);
    await check(project, errors => errors.length === 0);
    const scanner = await server.definition({ project, path: 'Main.java', text: content, line: 4,
      character: content.split('\n')[4].indexOf('nextInt') + 1 });
    assert.equal(scanner?.name, 'Scanner.java');
  }
  diagnostics.length = 0;
  await server.open({ project: 'third', files: [{ path: 'Main.java', content: content.replace('sc.nextInt();', 'sc.nextInt()') }] });
  await check('third', errors => errors.length > 0 && errors.every(item => !/declared package|expected package/i.test(item.message)));
});

test('Java 서버 연결을 기다리는 동안 모델이 변경되면 오래된 커서의 요청을 보내지 않는다', async () => {
  const { setupJavaLsp } = await import('../src/java-lsp.mjs');
  let provider, resolveOpen, version = 1;
  const calls = [];
  const model = { isDisposed: () => false, getVersionId: () => version, getValue: () => 'class Main {}',
    getWordUntilPosition: () => ({ startColumn: 1, endColumn: 1 }) };
  const api = { invoke(channel) { calls.push(channel); return channel === 'java:lsp:open'
    ? new Promise(resolve => { resolveOpen = resolve; }) : Promise.resolve([]); } };
  const service = setupJavaLsp({ ...monaco, languages: { ...monaco.languages, registerCompletionItemProvider(_id, p) { provider = p; } },
    editor: { setModelMarkers() {} } }, api);
  service.open(model, () => {}, { id: 'p', files: () => [{ path: 'Main.java', content: model.getValue() }], libraries: [], modelForPath: () => model }, 'Main.java');
  const pending = provider.provideCompletionItems(model, { lineNumber: 1, column: 1 });
  version++; resolveOpen({ ready: true });
  assert.deepEqual(await pending, { suggestions: [] });
  assert.equal(calls.includes('java:lsp:complete'), false);
  service.dispose();
});
