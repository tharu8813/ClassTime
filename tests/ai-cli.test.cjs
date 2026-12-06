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

test('Windows AI CLI job drains descendants on normal exit and cancel, including npm-style CMD launcher', {skip:process.platform!=='win32',timeout:60000},async t=>{
  const path=require('node:path'),os=require('node:os');
  const {spawnSync}=require('node:child_process');
  const {prepareWindowsCli}=require('../core/ai/cli-process.cjs');
  const helper=require('../scripts/build-sandbox.cjs').buildSandbox();
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'ct-cli-job-test-'));
  const bin=path.join(root,'Trusted Tools'),work=path.join(root,'work');
  fs.mkdirSync(bin);fs.mkdirSync(work);
  t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
  const source=path.join(bin,'Test.cs'),exe=path.join(bin,'testcli.exe');
  fs.writeFileSync(source,'using System; using System.Diagnostics; using System.Threading; class Test { static void Main(string[] args) { if(args.Length>0 && args[0]=="child"){Thread.Sleep(60000);return;} var p=Process.Start(new ProcessStartInfo(System.Reflection.Assembly.GetExecutingAssembly().Location,"child"){UseShellExecute=false,CreateNoWindow=true}); Console.WriteLine(p.Id); Console.Out.Flush(); if(args.Length>0&&args[0]=="wait")Thread.Sleep(60000); } }');
  const csc=path.join(process.env.SystemRoot||'C:\\Windows','Microsoft.NET','Framework64','v4.0.30319','csc.exe');
  assert.equal(spawnSync(csc,['/nologo','/out:'+exe,source],{windowsHide:true,encoding:'utf8'}).status,0);
  fs.writeFileSync(path.join(bin,'testshim.cmd'),'@echo off\r\n"%~dp0testcli.exe" %*\r\n');
  const env={...require('../core/process-environment.cjs').inheritedEnvironment(process.env,{login:true})};
  for(const key of Object.keys(env))if(key.toLowerCase()==='path')delete env[key];
  env.Path=bin+';'+(process.env.Path||process.env.PATH||'');
  for(const [command,args,cancel] of [['testcli',[],false],['testshim',['wait'],true]]){
    const managed=await prepareWindowsCli({command,args,workDir:work,env,helper});
    const child=managed.spawn();let out='',err='',canceled=false;
    const closed=new Promise((resolve,reject)=>{child.once('close',resolve);child.once('error',reject)});
    t.after(async()=>{if(child.exitCode===null){try{managed.cancel();}catch{} await closed.catch(()=>{});}await managed.cleanup();});
    child.stdout.on('data',data=>{out+=data.toString();if(cancel&&!canceled&&/\d+\r?\n/.test(out)){canceled=true;managed.cancel();}});
    child.stderr.on('data',data=>{err+=data.toString()});
    child.stdin.end();
    await closed;
    const result=await managed.verify();
    assert.equal(result.jobDrained,true);
    assert.equal(result.canceled,cancel,JSON.stringify(result));
    assert.match(out.trim(),/^\d+$/,err);
    const pid=Number(out.trim());
    assert.throws(()=>process.kill(pid,0),error=>error.code==='ESRCH','descendant must not remain after job completion');
    await managed.cleanup();
  }
});
