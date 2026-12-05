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

test('phase 6: adapter capability is not model verification; actual usage is not an estimate', async () => {
  const { modelCapabilities, reportedUsage } = require('../core/ai/model-contract.cjs');
  assert.equal(modelCapabilities('ollama', 'model').nativeToolCalling, 'model-dependent');
  assert.equal(modelCapabilities('ollama', 'model').modelVerified, false);
  assert.equal(modelCapabilities('anthropic', 'model').nativeToolCalling, 'unsupported-by-adapter');
  assert.equal(reportedUsage({ prompt_tokens: -1 }), null);
  assert.deepEqual(reportedUsage({ input_tokens: 12, output_tokens: 8 }), {
    inputTokens: 12, outputTokens: 8, totalTokens: 20, source: 'provider-reported'
  });
  const result = await complete({ provider: 'openai', apiKey: 'test', model: 'test-model', system: 'test', messages: [],
    clients: { openai: () => ({ chat: { completions: { create: async () => ({
      choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }], usage: { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 }
    }) } } }) } });
  assert.deepEqual(result.usage, { inputTokens: 7, outputTokens: 3, totalTokens: 10, source: 'provider-reported' });
});

test('phase 6: synthetic model probes verify output and tool arguments without executing tools', async () => {
  const { probeModel } = require('../core/ai/model-probe.cjs');
  const seen = [];
  const service = { run: async (target, request) => {
    seen.push(target.model);
    assert.equal(request.maxTokens, 512);
    return request.tools
      ? { toolCalls: [{ name: 'clio_probe', arguments: '{"value":"test"}' }] }
      : { json: { ok: true } };
  } };
  const report = await probeModel(service, { provider: 'ollama', model: 'model' }, { nativeTools: true });
  assert.equal(report.checksPassed, true);
  assert.deepEqual(report.results.map(r => r.status), ['passed', 'passed']);
  assert.deepEqual(seen, ['model', 'model']);
  const unsupported = await probeModel(service, { provider: 'anthropic', model: 'model' }, { nativeTools: true });
  assert.equal(unsupported.checksPassed, false);
  assert.equal(unsupported.results[1].status, 'unsupported-by-adapter');
  assert.equal(seen.length, 3);
});

test('phase 6: ChatGPT account refuses incomplete output and never retries after streaming text', async () => {
  const { completeWithPlan } = require('../core/ai/chatgpt-auth.cjs');
  let calls = 0;
  const options = { accessToken: 'test', model: 'test-model', effort: 'low', system: 'test', messages: [] };
  await assert.rejects(completeWithPlan({ ...options, client: { responses: { create: async () => {
    calls++;
    return (async function* () {
      yield { type: 'response.output_text.delta', delta: 'partial' };
      throw Object.assign(new Error('unsupported reasoning'), { status: 400 });
    })();
  } } } }));
  assert.equal(calls, 1);
  await assert.rejects(completeWithPlan({ ...options, client: { responses: { create: async () => (async function* () {
    yield { type: 'response.incomplete', response: { status: 'incomplete', output_text: 'partial' } };
  })() } } }), /완료되지 않았습니다/);
});

test('phase 6: request budget reserves output and stops before the next provider call', () => {
  const { createUsageTracker } = require('../core/ai/context.cjs');
  const tracker = createUsageTracker({ maxRequests: 2, maxInputTokens: 20, maxReservedTokens: 30 });
  tracker.add({ system: 'abcd', maxTokens: 10 }, 'answer');
  tracker.record({ usage: { source: 'provider-reported', totalTokens: 5 } });
  tracker.add({ system: 'abcd', maxTokens: 10 }, 'review');
  assert.throws(() => tracker.add({ system: 'abcd', maxTokens: 1 }, 'answer'), { code: 'AI_TURN_LIMIT' });
  assert.equal(tracker.summary().requests, 2);
  assert.equal(tracker.summary().reserved, 22);
  assert.equal(tracker.summary().reportedRequests, 1);
  assert.equal(tracker.summary().reportedTotal, 5);
  assert.throws(() => createUsageTracker({ maxInputTokens: 1 }).add({ system: '가나', maxTokens: 1 }), { code: 'AI_TURN_LIMIT' });
  assert.throws(() => createUsageTracker({ maxReservedTokens: 5 }).add({ system: 'abcd', maxTokens: 5 }), { code: 'AI_TURN_LIMIT' });
});

test('phase 6: an unsaved workspace acknowledgement stops subsequent changes and preserves the applied step', async () => {
  const agent = require('../core/ai/agent.cjs');
  const { createWorkspace } = require('../core/workspace.cjs');
  const w = createWorkspace('original');
  const events = [], commits = [];
  const action = title => ({ op: 'update_workspace', data: JSON.stringify({ title }) });
  await assert.rejects(agent.runAgent({
    workspace: w, message: '워크스페이스 제목 수정', getMode: () => 'always', modelTarget: { provider: 'ollama' },
    run: async () => ({ json: { actions: [action('first'), action('second')], done: true } }),
    emit: event => events.push(event),
    commitWorkspace: async event => { commits.push(event); return { applied: true, saved: false }; }
  }), /저장에 실패/);
  assert.equal(commits.length, 1);
  assert.equal(commits[0].workspace.title, 'first');
  assert.equal(w.title, 'original');
  assert.equal(events.filter(event => event.type === 'step' && event.status === 'done').length, 1);
});

test('phase 6: malformed plan selection cannot commit an unreviewed change', async () => {
  const agent = require('../core/ai/agent.cjs');
  const { createWorkspace } = require('../core/workspace.cjs');
  let commits = 0;
  await assert.rejects(agent.runAgent({
    workspace: createWorkspace('original'), message: '워크스페이스 제목 수정', plan: true,
    getMode: () => 'always', modelTarget: { provider: 'ollama' },
    run: async () => ({ json: { actions: [{ op: 'update_workspace', data: '{"title":"new"}' }], done: true } }),
    review: async () => ['not-an-approved-step'],
    commitWorkspace: async () => { commits++; return true; }
  }), /계획 검토 응답/);
  assert.equal(commits, 0);
});
