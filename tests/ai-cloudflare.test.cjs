'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const cloudflare = require('../core/ai/cloudflare.cjs');
const { createAiService } = require('../electron/ai-ipc.cjs');

const endpoint = 'https://classtime-ai.example.com/ai';
const key = 'a'.repeat(64);

test('학교 Workers AI 설정은 학생에게 키를 노출하지 않고 인증된 Worker로 요청한다', async () => {
  const { default: worker } = await import('../cloudflare/worker.mjs');
  const calls = [];
  const env = {
    CLASSROOM_KEY: key,
    AI: { run: async (model, input) => { calls.push({ model, input }); return { response: { message: '힌트' } }; } }
  };
  const handle = (url, options) => worker.fetch(new Request(url, options), env);
  const config = cloudflare.readConfig(endpoint, key);
  assert.equal(cloudflare.readConfig('http://example.com/ai', key), null);
  const options = {
    userData: __dirname, role: 'student', owner: () => 'student:aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
    completeWorkersAi: (config, request) => cloudflare.complete(config, request, handle)
  };
  assert.throws(() => createAiService(options).resolve({ provider: 'cloudflare' }), /설정되지 않았습니다/);
  const service = createAiService({ ...options, workersAi: config });
  assert.equal(service.status().providers.find(p => p.id === 'cloudflare').loggedIn, true);
  assert.equal(JSON.stringify(service.status()).includes(key), false);
  assert.throws(() => service.resolve({ provider: 'cloudflare', model: 'other' }), /학교에서 설정한 모델/);
  const target = service.resolve({ provider: 'cloudflare' });
  const response = await service.run(target, {
    system: '정답 대신 힌트를 주세요.', messages: [{ role: 'user', content: '어디부터 시작할까요?' }],
    schema: { type: 'object' }, maxTokens: 8000
  });
  assert.deepEqual(response.json, { message: '힌트' });
  assert.equal(calls[0].input.max_tokens, 4096);
  assert.equal(calls[0].input.response_format.type, 'json_schema');
  assert.equal((await handle(endpoint, { method: 'POST' })).status, 401);
  assert.equal((await handle(endpoint, {
    method: 'POST', headers: { Authorization: `Bearer ${key}` }, body: ' '.repeat(140000)
  })).status, 400);
  assert.equal(calls.length, 1);
});
