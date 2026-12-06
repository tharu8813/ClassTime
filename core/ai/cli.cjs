'use strict';
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { StringDecoder } = require('node:string_decoder');
const { inheritedEnvironment } = require('../process-environment.cjs');
const { prepareWindowsCli, resolveWindowsCli } = require('./cli-process.cjs');

const CLI = Object.freeze({
  'claude-code-cli': Object.freeze({ binary: 'claude', label: 'Claude Code CLI' }),
  'codex-cli': Object.freeze({ binary: 'codex', label: 'Codex CLI' }),
  'gemini-cli': Object.freeze({ binary: 'gemini', label: 'Gemini CLI' }),
  'github-copilot-cli': Object.freeze({ binary: 'copilot', label: 'GitHub Copilot CLI' })
});
const MAX_OUTPUT = 8_000_000;

function isInstalled(provider) {
  const command = CLI[provider]?.binary;
  if (!command) return false;
  if (process.platform === 'win32') return !!resolveWindowsCli(command);
  const finder = 'which';
  const result = spawnSync(finder, [command], { encoding: 'utf8', timeout: 2000, windowsHide: true, env: inheritedEnvironment(), stdio: ['ignore', 'pipe', 'ignore'] });
  return !result.error && result.status === 0;
}

function promptText({ system, messages, schema }) {
  const transcript = messages.map(message => `${message.role === 'assistant' ? 'Assistant' : 'User'}:\n${message.content}`).join('\n\n');
  return [
    system,
    schema ? `Return exactly one JSON object matching this schema. Do not use Markdown fences:\n${JSON.stringify(schema)}` : '',
    transcript
  ].filter(Boolean).join('\n\n');
}

function textFromEvent(provider, event) {
  if (provider === 'claude-code-cli') {
    const item = event.type === 'stream_event' ? event.event : event;
    if (item?.type === 'content_block_delta' && item.delta?.type === 'text_delta') return item.delta.text;
    if (event.type === 'result' && typeof event.result === 'string') return event.result;
    if (event.type === 'assistant') {
      return (event.message?.content || []).filter(block => block.type === 'text').map(block => block.text).join('');
    }
    return '';
  }
  if (event.type === 'item.completed' && event.item?.type === 'agent_message') return event.item.text || '';
  if (event.type === 'item.delta' && event.delta?.type === 'text_delta') return event.delta.text || '';
  // Gemini CLI JSON output and Copilot CLI JSON events.
  if (event.type === 'message' && event.role === 'assistant') return event.content?.map?.(part => part.text || '').join('') || event.content || '';
  if (event.type === 'assistant.message' && typeof event.data?.content === 'string') return event.data.content;
  if (event.type === 'response' && typeof event.response === 'string') return event.response;
  return '';
}

function stopChild(child, platform) {
  if (platform === 'win32' && child.pid) {
    const taskkill = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe');
    const killer = spawn(taskkill, ['/T', '/F', '/PID', String(child.pid)], { windowsHide: true, stdio: 'ignore', shell: false, env: inheritedEnvironment() });
    killer.on('error', () => child.kill());
    killer.on('close', code => { if (code !== 0) child.kill(); });
    return;
  }
  if (child.pid && platform !== 'win32') { try { process.kill(-child.pid, 'SIGKILL'); return; } catch {} }
  child.kill('SIGTERM');
}

async function complete({ provider, model, effort, system, messages, schema = null, signal, onText = null, spawnProcess = spawn, platform = process.platform }) {
  const command = CLI[provider];
  if (!command) throw new Error('지원하지 않는 CLI입니다.');
  if (!/^[\w][\w.:/-]{0,99}$/.test(model) || !['low', 'medium', 'high'].includes(effort)) throw new Error('CLI 모델 또는 추론 설정을 확인하세요.');
  signal?.throwIfAborted();
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'classtime-ai-cli-'));
  let cleanupSafe = true, managed = null;
  try {
    signal?.throwIfAborted();
    const prompt = promptText({ system, messages, schema });
    const toolArgs = platform === 'win32' && spawnProcess !== spawn ? '""' : '';
    // Keep prompt text in stdin, including when Windows needs cmd.exe to launch an npm shim.
    let args;
    if (provider === 'claude-code-cli') {
      args = ['-p', '--output-format', 'stream-json', '--verbose',
        ...(typeof onText === 'function' ? ['--include-partial-messages'] : []),
        '--model', model, '--effort', effort, '--tools', toolArgs, '--strict-mcp-config'];
    } else if (provider === 'gemini-cli') {
      args = ['-p', 'Answer-the-request-from-stdin', '--output-format', 'stream-json', '--approval-mode', 'default'];
      if (model !== 'default') args.push('--model', model);
    } else if (provider === 'github-copilot-cli') {
      args = ['--output-format=json', '--available-tools=ask_user', '--no-ask-user',
        '--disable-builtin-mcps', '--no-custom-instructions', '--no-auto-update'];
      if (model !== 'default') args.push('--model', model);
    } else {
      args = ['--ask-for-approval', 'never', 'exec', '--json', '--ephemeral', '--sandbox', 'read-only', '--skip-git-repo-check',
        ...(model === 'default' ? [] : ['--model', model]), '-c', `model_reasoning_effort=${effort}`, '-'];
    }
    if (platform === 'win32' && spawnProcess === spawn) managed = await prepareWindowsCli({command:command.binary,args,workDir,env:cliEnvironment()});
    signal?.throwIfAborted();
    return await new Promise((resolve, reject) => {
      let child, timer, stopTimer, stopping = null, stdoutSize = 0, pending = '', latestText = '', settled = false;
      const utf8 = new StringDecoder('utf8');
      const finish = (error, result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer); clearTimeout(stopTimer);
        signal?.removeEventListener('abort', abort);
        if (error) reject(error); else resolve(result);
      };
      const emit = text => {
        if (stopping || settled || !text || text === latestText) return;
        latestText = text;
        if (typeof onText === 'function') onText(text);
      };
      const consume = line => {
        if (!line.trim()) return;
        let event;
        try { event = JSON.parse(line); } catch {
          // Copilot CLI prints its answer as plain text unless a JSON output format is requested.
          if (provider === 'github-copilot-cli' && !/^\s*\[/.test(line)) emit(latestText ? `${latestText}\n${line}` : line);
          return;
        }
        const text = textFromEvent(provider, event);
        const claudeDelta = provider === 'claude-code-cli' &&
          (event.type === 'content_block_delta' || (event.type === 'stream_event' && event.event?.type === 'content_block_delta'));
        const delta = (provider === 'codex-cli' && event.type === 'item.delta') ||
          (provider === 'gemini-cli' && event.type === 'message' && event.delta === true);
        if (claudeDelta || delta) emit(latestText + text);
        else emit(text);
      };
      const requestStop = error => {
        if (stopping || settled) return;
        stopping = error;
        clearTimeout(timer);
        // No further output is accepted and the directory stays until the process closes.
        stopTimer = setTimeout(() => {
          cleanupSafe = false;
          finish(new Error('AI CLI 종료를 확인하지 못했습니다. 남은 CLI 프로세스를 종료한 뒤 다시 시도하세요.'));
        }, managed ? 20000 : 5000);
        try { if (managed) managed.cancel(); else if (child) stopChild(child, platform); else finish(error); } catch { cleanupSafe = false; finish(error); }
      };
      const abort = () => {
        const error = new Error('AI 요청을 취소했습니다.');
        error.name = 'AbortError';
        requestStop(error);
      };
      try {
        child = managed ? managed.spawn() : spawnProcess(command.binary, args, {
            cwd: workDir, env: cliEnvironment(), shell: platform === 'win32', detached: platform !== 'win32', windowsHide: true, stdio: ['pipe', 'pipe', 'pipe']
        });
      } catch (error) {
        finish(error);
        return;
      }
      signal?.addEventListener('abort', abort, { once: true });
      timer = setTimeout(() => {
        requestStop(new Error(`${command.label} 응답 시간이 초과되었습니다.`));
      }, 10 * 60 * 1000);
      child.stdout.on('data', chunk => {
        if (stopping || settled) return;
        stdoutSize += chunk.length;
        if (stdoutSize > MAX_OUTPUT) {
          requestStop(new Error(`${command.label} 응답이 너무 큽니다.`));
          return;
        }
        pending += utf8.write(chunk);
        const lines = pending.split(/\r?\n/);
        pending = lines.pop() || '';
        lines.forEach(consume);
      });
      // Provider stderr may contain credentials or local paths. Drain, do not forward it.
      child.stderr.on('data', () => {});
      child.on('error', error => { if (!child.pid) finish(stopping || error); else requestStop(error); });
      child.on('close', async (code, exitSignal) => {
        if (managed) {
          try {
            const status = await managed.verify();
            if (!stopping && (status.timedOut || status.canceled || status.ownerExited || status.memoryLimited)) throw new Error('AI CLI 제한 또는 취소로 실행을 종료했습니다.');
            code = status.exitCode;
          } catch (error) { cleanupSafe = false; finish(error); return; }
        }
        if (stopping) { finish(stopping); return; }
        pending += utf8.end();
        if (pending) consume(pending);
        if (code !== 0) {
          finish(new Error(`${command.label} 실행 실패 (${code ?? exitSignal}). CLI 로그인 및 실행 환경을 확인하세요.`));
          return;
        }
        const text = latestText.trim();
        if (!text) {
          finish(new Error(`${command.label}에서 응답을 받지 못했습니다.`));
          return;
        }
        try {
          finish(null, { text, json: schema ? JSON.parse(text.replace(/^```(?:json)?\s*|\s*```$/gi, '')) : null, model, refused: false });
        } catch {
          finish(new Error('CLI 응답이 올바른 JSON 형식이 아닙니다. 다시 시도하세요.'));
        }
      });
      child.stdin.on('error', error => {
        if (error.code !== 'EPIPE') requestStop(error);
      });
      if (signal?.aborted) abort();
      else child.stdin.end(prompt);
    });
  } finally {
    if (cleanupSafe) {
      if (managed) await managed.cleanup();
      await fs.rm(workDir, { recursive: true, force: true });
    }
  }
}

function cliEnvironment() {
  // The signed-in CLI still needs its normal profile/config directories; unrelated API keys,
  // database credentials, runtime injection variables, and approval overrides are not inherited.
  // This is environment minimization, NOT an OS filesystem/network sandbox.
  return inheritedEnvironment(process.env, { login: true });
}

module.exports = { CLI, isInstalled, complete };
