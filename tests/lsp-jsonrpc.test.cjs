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
test('JDT LS 가짜 세션으로 didOpen/didChange/complete 메시지 흐름 검증', async () => {
  const language = new JavaLanguageServer({ userData: path.join(os.tmpdir(), 'classtime-jdtls-test'),
    projectPath: '/nonexistent-classtime' });
  const notices = [];
  language.ready = true;
  language.rpc = {
    notify(method, params) { notices.push({ method, params }); },
    async request(method) { assert.equal(method, 'textDocument/completion'); return [{ label: 'println' }]; },
    close() {}
  };
  await language.open('class Main {}');
  await language.change('class Main { int value; }');
  const items = await language.complete({ text: 'class Main { int value; }', line: 0, character: 15 });
  assert.deepEqual(items, [{ label: 'println' }]);
  assert.deepEqual(notices.map(n => n.method), [
    'workspace/didChangeConfiguration', 'textDocument/didOpen', 'textDocument/didChange'
  ]);
  language.closeDocument();
  assert.equal(notices.at(-1).method, 'textDocument/didClose');
  language.stop();
});
