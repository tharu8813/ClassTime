'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const cli = require('../core/ai/cli.cjs');

function fakeSpawn(events, calls) {
  return (binary, args, options) => {
    calls.push({ binary, args, options });
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.stdin = new PassThrough();
    let prompt = '';
    child.stdin.on('data', chunk => { prompt += chunk.toString(); });
    child.stdin.on('end', () => {
      child.prompt = prompt;
      setImmediate(() => {
        child.stdout.end(events.map(event => JSON.stringify(event)).join('\n') + '\n');
        child.stderr.end();
        child.emit('close', 0, null);
      });
    });
    child.kill = () => true;
    return child;
  };
}

test('Claude Code CLI: requests partial messages and streams cumulative text with tools disabled', async () => {
  const calls = [], updates = [];
  const result = await cli.complete({
    provider: 'claude-code-cli', model: 'sonnet', effort: 'high', system: 'system prompt',
    messages: [{ role: 'user', content: 'question' }], schema: { type: 'object' },
    onText: text => updates.push(text), platform: 'linux',
    spawnProcess: fakeSpawn([
      { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: '{"answer":' } } },
      { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: '"ok"}' } } },
      { type: 'result', result: '{"answer":"ok"}' }
    ], calls)
  });
  assert.equal(calls[0].binary, 'claude');
  assert.ok(calls[0].args.includes('--tools'));
  assert.ok(calls[0].args.includes('--include-partial-messages'));
  assert.ok(calls[0].args.includes(''));
  assert.equal(calls[0].options.shell, false);
  assert.equal(result.text, '{"answer":"ok"}');
  assert.deepEqual(result.json, { answer: 'ok' });
  assert.deepEqual(updates, ['{"answer":', '{"answer":"ok"}']);
});

test('Codex CLI: runs read-only and parses the completed assistant message', async () => {
  const calls = [], updates = [];
  const result = await cli.complete({
    provider: 'codex-cli', model: 'default', effort: 'medium', system: 'system prompt',
    messages: [{ role: 'user', content: 'question' }], schema: { type: 'object' },
    onText: text => updates.push(text), platform: 'linux',
    spawnProcess: fakeSpawn([
      { type: 'item.delta', delta: { type: 'text_delta', text: '{"answer":' } },
      { type: 'item.delta', delta: { type: 'text_delta', text: '"ok"}' } },
      { type: 'item.completed', item: { type: 'agent_message', text: '{"answer":"ok"}' } }
    ], calls)
  });
  assert.equal(calls[0].binary, 'codex');
  assert.deepEqual(calls[0].args.slice(0, 3), ['--ask-for-approval', 'never', 'exec']);
  assert.ok(calls[0].args.includes('read-only'));
  assert.ok(calls[0].args.includes('--ephemeral'));
  assert.equal(calls[0].args.includes('--model'), false, 'Codex CLI 기본 모델은 별도 모델 ID를 넘기지 않는다');
  assert.equal(Object.hasOwn(calls[0].options.env, 'OPENAI_API_KEY'), false, 'CLI 로그인 대신 API 키 환경변수로 바뀌지 않게 한다');
  assert.equal(result.json.answer, 'ok');
  assert.deepEqual(updates, ['{"answer":', '{"answer":"ok"}']);
});

test('Gemini and Copilot send request content through stdin and parse assistant events', async () => {
  const request = '파이썬 힌트 설명';
  for (const [provider, events] of [
    ['gemini-cli', [{ type: 'message', role: 'assistant', delta: true, content: '{"hint":' }, { type: 'message', role: 'assistant', delta: true, content: '"좋아요"}' }]],
    ['github-copilot-cli', [{ type: 'assistant.message', data: { content: '{"hint":"좋아요"}' } }]]
  ]) {
    const calls = [];
    const result = await cli.complete({ provider, model: 'default', effort: 'high', system: 'help',
      messages: [{ role: 'user', content: request }], schema: { type: 'object' },
      platform: 'win32', spawnProcess: fakeSpawn(events, calls) });
    assert.equal(calls[0].args.some(arg => arg.includes(request)), false);
    assert.equal(calls[0].args.includes('--allow-all-tools'), false);
    assert.deepEqual(result.json, { hint: '좋아요' });
  }
});
