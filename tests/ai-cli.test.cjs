'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const cli = require('../core/ai/cli.cjs');
const fs = require('node:fs');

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

test('CLI abort waits for close before cleaning the work directory and ignores late output', async () => {
  const controller = new AbortController(), updates = [];
  let work, killed = false, child, begin;
  const ready = new Promise(resolve => { begin = resolve; });
  const running = cli.complete({ provider:'codex-cli', model:'default', effort:'medium', system:'test', messages:[],
    signal:controller.signal, onText:text=>updates.push(text), platform:'linux',
    spawnProcess: (_binary,_args,options) => {
      work=options.cwd; child=new EventEmitter(); child.stdin=new PassThrough(); child.stdout=new PassThrough(); child.stderr=new PassThrough();
      child.stdin.resume();
      child.kill=()=>{ killed=true; assert.equal(fs.existsSync(work),true); };
      begin(); return child;
    } });
  const rejected = assert.rejects(running, {name:'AbortError'});
  await ready; controller.abort();
  assert.equal(killed,true); assert.equal(fs.existsSync(work),true);
  child.stdout.write(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'late'}})+'\n');
  child.emit('close',1,null);
  await rejected;
  assert.deepEqual(updates,[]); assert.equal(fs.existsSync(work),false);
});

test('Windows CLI resolution ignores cwd and relative PATH and refuses unsafe shell inputs',()=>{
  const {resolveWindowsCli,safeShimArgs}=require('../core/ai/cli-process.cjs');
  const tried=[];
  const binary=resolveWindowsCli('codex',{Path:'.;relative;C:\\bad%path;C:\\Trusted Tools'},p=>{
    tried.push(p);return {isFile:()=>p.endsWith('.cmd')};
  });
  assert.equal(binary,'C:\\Trusted Tools\\codex.cmd');
  assert.deepEqual(tried,['C:\\Trusted Tools\\codex.exe','C:\\Trusted Tools\\codex.cmd']);
  assert.equal(safeShimArgs(['--model','gpt-5.6','']),true);
  for(const arg of ['&whoami','%PATH%','a!b','x|y','"','a b','<x>'])assert.equal(safeShimArgs([arg]),false);
});
test('CLI diagnostics never return raw stderr containing credentials',async()=>{
  await assert.rejects(cli.complete({provider:'codex-cli',model:'default',effort:'medium',system:'test',messages:[],
    platform:'linux',spawnProcess:()=>{
      const child=new EventEmitter();child.stdout=new PassThrough();child.stderr=new PassThrough();child.stdin=new PassThrough();
      child.stdin.resume();child.stdin.on('end',()=>{child.stderr.end('secret-token-123');child.stdout.end();child.emit('close',1);});
      return child;
    }}),error=>error.message.includes('실행 실패')&&!error.message.includes('secret-token'));
});
