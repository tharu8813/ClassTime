'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { PassThrough } = require('node:stream');
const { LspJsonRpc } = require('../core/lsp-jsonrpc.cjs');
const { JavaLanguageServer, locateJdtls } = require('../core/java-language-server.cjs');
const os = require('node:os');
const path = require('node:path');

function frame(payload) {
  const b = Buffer.from(JSON.stringify(payload), 'utf8');
  return Buffer.concat([Buffer.from(`Content-Length: ${b.length}\r\n\r\n`), b]);
}
test('LSP framing: UTF-8 한글 메시지 분할 전달과 응답 일치', async () => {
  const send = new PassThrough(), receive = new PassThrough();
  const rpc = new LspJsonRpc(send, receive);
  const pending = rpc.request('textDocument/completion', { query: '짝수' });
  const wire = send.read();
  assert.ok(wire.includes(Buffer.from('짝수')));
  const result = frame({ jsonrpc: '2.0', id: 1, result: [{ label: '홀수' }] });
  receive.write(result.subarray(0, 7));
  receive.write(result.subarray(7, 24));
  receive.write(result.subarray(24, 30));
  receive.write(result.subarray(30));
  assert.deepEqual(await pending, [{ label: '홀수' }]);
  rpc.close(); send.destroy(); receive.destroy();
});
test('LSP: 응답 없이 스트림 종료되면 요청 정리', async () => {
  const send = new PassThrough(), receive = new PassThrough();
  const rpc = new LspJsonRpc(send, receive);
  const pending = rpc.request('initialize', {});
  rpc.close(new Error('Stopped'));
  await assert.rejects(pending, /Stopped/);
  assert.equal(rpc.pending.size, 0);
  send.destroy(); receive.destroy();
});
test('JDT LS 바이너리가 없으면 기본 자동완성으로 되돌아감', async () => {
  const language = new JavaLanguageServer({ userData: path.join(os.tmpdir(), 'classtime-jdtls-test'),
    projectPath: '/nonexistent-classtime' });
  const status = await language.ensureStarted();
  assert.equal(status.ready, false);
  assert.equal(status.available, false);
  language.stop();
});
test('JDT LS 디렉터리 유효성 검증', () => {
  assert.equal(locateJdtls('/nonexistent-classtime'), null);
});
test('JDT LS는 실제 파일명과 패키지의 여러 소스를 열고 다른 문제로 전환하면 이전 소스를 제거한다', async t => {
  const fs = require('node:fs/promises');
  const userData = await fs.mkdtemp(path.join(os.tmpdir(), 'classtime-java-project-test-'));
  t.after(() => fs.rm(userData, { recursive: true, force: true }));
  const language = new JavaLanguageServer({ userData,
    projectPath: '/nonexistent-classtime' });
  const notices = [];
  let completionUri;
  // The mocked server bypasses _start; reproduce its real cache preparation.
  t.mock.method(language, 'ensureStarted', async layout => {
    await language.prepareSourceCache(layout);
    language.ready = true;
    return language.status();
  });
  language.rpc = {
    notify(method, params) { notices.push({ method, params }); },
    async request(method, params) {
      assert.equal(method, 'textDocument/completion');
      completionUri = params.textDocument.uri;
      return [{ label: 'turnOn' }];
    },
    close() {}
  };
  const project = 'first', pathName = 'lesson/Microwave.java';
  const files = [
    { path: pathName, content: 'package lesson.device; public class Microwave implements Switchable {}' },
    { path: 'other/Switchable.java', content: 'package lesson.device; public interface Switchable {}' }
  ];
  await language.open({ project, files, libraries: [] });
  await assert.rejects(language.open({ project, files: [{ path: '../Bad.java', content: 'class Bad {}' }] }), /소스 파일 형식/);
  const docs = notices.filter(n => n.method === 'textDocument/didOpen').map(n => n.params.textDocument);
  assert.equal(docs.length, 2);
  assert.match(docs[0].uri, /\/lesson\/device\/Microwave\.java$/);
  assert.match(docs[1].uri, /\/lesson\/device\/Switchable\.java$/);
  const text = 'package lesson.device; public class Microwave implements Switchable { int value; }';
  const items = await language.complete({ project, path: pathName, text, line: 0, character: 15 });
  assert.deepEqual(items, [{ label: 'turnOn' }]);
  assert.equal(completionUri, docs[0].uri);
  assert.equal(notices.at(-1).params.textDocument.uri, docs[0].uri);
  await language.open({ project: 'second', files: [{ path: 'Main.java', content: 'class Main {}' }] });
  await assert.rejects(fs.access(require('node:url').fileURLToPath(docs[1].uri)), { code: 'ENOENT' });
  assert.deepEqual(await language.complete({ project, path: pathName, text, line: 0, character: 15 }), []);
  await language.closeDocument({ project: 'second' });
  assert.ok(notices.some(n => n.method === 'textDocument/didClose' && n.params.textDocument.uri.endsWith('/Main.java')));
  language.stop();
});
