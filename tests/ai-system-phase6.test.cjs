'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { redactCredentials, protectRequest, REDACTED } = require('../core/ai/request-privacy.cjs');
const { cliEnvironment } = require('../core/ai/cli.cjs');
const { compressHistory, BUDGET } = require('../core/ai/context.cjs');
const { createSession } = require('../core/ai/skill-engine.cjs');
const { runModel } = require('../core/ai/request.cjs');
const { complete } = require('../core/ai/providers.cjs');

test('phase 6: credentials are removed from outbound copies without changing original history', async () => {
  const key = 'sk-' + 'a'.repeat(30);
  const request = { system: 'Source: ' + key, messages: [{ role: 'user', content: 'const key = "' + key + '";\nnext line' }] };
  const copy = protectRequest(request);
  assert.equal(copy.system, 'Source: ' + REDACTED);
  assert.match(copy.messages[0].content, /next line$/);
  assert.equal(copy.messages[0].content.split('\n').length, 2);
  assert.ok(!JSON.stringify(copy).includes(key));
  assert.ok(JSON.stringify(request).includes(key));
  assert.equal(redactCredentials('int value = 42;'), 'int value = 42;');
  const privateKey = '-----BEGIN PRIVATE KEY-----\nsecret1\nsecret2\n-----END PRIVATE KEY-----';
  const redacted = redactCredentials(privateKey);
  assert.ok(!redacted.includes('secret1'));
  assert.equal(redacted.split('\n').length, 4);
  await runModel({ run: async (_, sent) => {
    assert.ok(!JSON.stringify(sent).includes(key));
    return { text: 'ok' };
  } }, { provider: 'openai', model: 'test-model' }, request);
});

test('phase 6: CLI subprocess inherits only explicit OS and login-location variables', () => {
  const result = cliEnvironment({
    Path: 'bin', HOME: 'home', SystemRoot: 'Windows', APPDATA: 'data',
    openai_api_key: 'private', AWS_SECRET_ACCESS_KEY: 'private', NODE_OPTIONS: '--require evil',
    HTTPS_PROXY: 'http://user:password@proxy', COPILOT_ALLOW_ALL: 'true'
  });
  assert.deepEqual(result, { Path: 'bin', HOME: 'home', SystemRoot: 'Windows', APPDATA: 'data' });
});

test('phase 6: oversized recent history remains inside estimated budget', () => {
  const packed = compressHistory([
    { role: 'user', content: 'old' },
    { role: 'assistant', content: '가'.repeat(30000) },
    { role: 'user', content: '나'.repeat(30000) + ' latest' }
  ]);
  assert.equal(packed.compressed, true);
  assert.ok(packed.used <= BUDGET);
  assert.ok(packed.history.at(-1).content.endsWith(' latest'));
});

test('phase 6: skill dependencies load atomically and version information is inspectable', () => {
  const small = createSession('teacher', { maxSkillTokens: 1 });
  assert.equal(small.load(['test-authoring']).added.length, 0);
  assert.deepEqual(small.names(), []);
  assert.equal(small.usage().estimatedTokens, 0);
  const session = createSession('teacher');
  assert.deepEqual(session.load(['test-authoring']).added, ['problem-authoring', 'test-authoring']);
  assert.match(session.manifest()[1].version, /^\d+\.\d+\.\d+$/);
  assert.deepEqual(session.manifest()[1].dependencies, ['problem-authoring']);
  assert.ok(session.usage().estimatedTokens > 0);
});

test('phase 6: unsupported native tool calls are rejected instead of being silently dropped', async () => {
  for (const provider of ['anthropic', 'cloudflare', 'codex-cli']) {
    await assert.rejects(complete({ provider, model: 'test-model', tools: [{ type: 'function', function: { name: 'noop' } }] }),
      { code: 'UNSUPPORTED_TOOL_CALLING' });
  }
});
