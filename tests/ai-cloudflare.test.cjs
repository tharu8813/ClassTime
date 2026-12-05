'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const cloudflare = require('../core/ai/cloudflare.cjs');
const providers = require('../core/ai/providers.cjs');
const { createAiService } = require('../electron/ai-ipc.cjs');
const accountId = 'a'.repeat(32), apiKey = 'test-token-'.repeat(4), model = cloudflare.MODEL;
test('개인 Cloudflare 모델 목록 및 스트리밍은 공식 계정 API로만 요청한다', async () => {
  const calls = [], drafts = [];
  const fetchImpl = async (url, options) => {
    calls.push(url);
    assert.equal(options.headers.Authorization, 'Bearer ' + apiKey);
    assert.equal(options.redirect, 'error');
    assert.ok(url.startsWith('https://api.cloudflare.com/client/v4/accounts/' + accountId + '/ai/'));
    if (url.includes('/models/search')) return Response.json({ success: true, result: [{ name: model }, { name: '@cf/meta/llama-guard' }, { name: 'invalid' }] });
    const body = JSON.parse(options.body);
    assert.equal(body.model, model); assert.equal(body.max_tokens, 4096); assert.equal(body.stream, true);
    assert.match(body.messages[0].content, /JSON object/);
    return new Response('data: {"choices":[{"delta":{"content":"{\\"hint\\":\\"ok\\"}"}}]}\n\ndata: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
  };
  assert.deepEqual(await cloudflare.listModels({ accountId, apiKey }, fetchImpl), [model]);
  const result = await cloudflare.complete({ accountId, apiKey, model, system: 'hint', messages: [], schema: { type: 'object' }, maxTokens: 32000, onText: text => drafts.push(text) }, fetchImpl);
  assert.deepEqual(result.json, { hint: 'ok' }); assert.equal(drafts.length, 1); assert.equal(calls.length, 2);
  await assert.rejects(cloudflare.listModels({ accountId: 'https://evil.invalid', apiKey }, fetchImpl), /Account ID/);
  assert.throws(() => providers.checkModel('classroom', 'cloudflare'), /모델 이름/);
});
test('Cloudflare 개인 연결은 학생 프로필과 보호 저장소에 귀속되고 모델 목록을 보존한다', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'classtime-cf-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  let owner = 'student:aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  const safeStorage = { isEncryptionAvailable: () => true, encryptString: v => Buffer.from(v), decryptString: v => v.toString() };
  const calls = [];
  const options = { userData: dir, role: 'student', owner: () => owner, safeStorage,
    listModels: async data => { assert.equal(data.accountId, accountId); assert.equal(data.apiKey, apiKey); return [model, '@cf/openai/gpt-oss-120b']; },
    complete: async data => { calls.push(data); return { text: 'ok' }; } };
  const service = createAiService(options);
  await assert.rejects(service.login({ provider: 'cloudflare', apiKey, accountId: 'bad' }), /Account ID/);
  const result = await service.login({ provider: 'cloudflare', apiKey, accountId });
  assert.equal(result.status.providers.find(p => p.id === 'cloudflare').loggedIn, true);
  assert.equal(result.status.providers.find(p => p.id === 'cloudflare').category, 'key');
  assert.equal(JSON.stringify(result.status).includes(apiKey), false);
  const again = createAiService(options);
  const target = again.resolve({ provider: 'cloudflare' });
  assert.equal(JSON.stringify(target).includes(apiKey), false);
  await again.run(target, { system: 's', messages: [] });
  assert.equal(calls[0].accountId, accountId); assert.equal(calls[0].apiKey, apiKey);
  assert.deepEqual(again.status().providers.find(p => p.id === 'cloudflare').models.map(([id]) => id), result.models);
  owner = 'student:bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
  assert.equal(again.status().providers.find(p => p.id === 'cloudflare').loggedIn, false);
  assert.throws(() => again.resolve({ provider: 'cloudflare' }), /로그인하지 않았습니다/);
});
