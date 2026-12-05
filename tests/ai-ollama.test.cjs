'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createOllamaManager, recommendModel, normalizeBaseUrl, parseTags, parsePullLine } = require('../core/ai/ollama.cjs');

const tempDir = () => fs.mkdtemp(path.join(os.tmpdir(), 'classtime-ollama-'));

test('recommends a model tier from VRAM and RAM and explains why', () => {
  assert.equal(recommendModel({ vramGB: 24, ramGB: 64 }).tier, 5);
  assert.equal(recommendModel({ vramGB: 16, ramGB: 32 }).tier, 4);
  assert.equal(recommendModel({ vramGB: 8, ramGB: 16 }).tier, 3);
  assert.equal(recommendModel({ vramGB: 5, ramGB: 16 }).tier, 2);
  assert.equal(recommendModel({ vramGB: 0, ramGB: 8 }).tier, 1);
  assert.equal(recommendModel({ vramGB: 0, ramGB: 32, cores: 8 }).tier, 2);
  assert.equal(recommendModel({ vramGB: 24, ramGB: 64 }, 5_000_000_000).tier, 2);
  assert.equal(recommendModel({ vramGB: 24, ramGB: 64 }, 2_000_000_000).model, null);
  assert.equal(recommendModel({ vramGB: 24, ramGB: 12 }).tier, 2);
  const low = recommendModel({ vramGB: 0, ramGB: 8 });
  assert.equal(low.cpuOnly, true);
  assert.match(low.reason, /CPU/);
  assert.match(recommendModel({ vramGB: 16, ramGB: 32 }).reason, /VRAM 16 GiB/);
});

test('normalizes an Ollama server address and rejects unsafe ones', () => {
  assert.equal(normalizeBaseUrl('127.0.0.1:11434'), 'http://127.0.0.1:11434/v1');
  assert.equal(normalizeBaseUrl('http://192.168.0.10:11434/v1'), 'http://192.168.0.10:11434/v1');
  assert.equal(normalizeBaseUrl('https://ai.school.example'), 'https://ai.school.example/v1');
  assert.throws(() => normalizeBaseUrl('ftp://example.com'), /http/);
  assert.throws(() => normalizeBaseUrl('http://example.com:80'), /https/);
});

test('parses model tags and pull progress lines', () => {
  assert.deepEqual(parseTags({ models: [{ name: 'qwen3.5:2b', size: 10, details: { family: 'qwen3' } }, {}] }),
    [{ id: 'qwen3.5:2b', size: 10, modified: null, family: 'qwen3' }]);
  assert.deepEqual(parsePullLine('{"status":"pulling","total":100,"completed":25}'),
    { status: 'pulling', total: 100, completed: 25, percent: 25 });
  assert.deepEqual(parsePullLine('{"error":"not found"}'), { error: 'not found' });
  assert.equal(parsePullLine('not json'), null);
  assert.deepEqual(parsePullLine('{"status":"success"}'), { status: 'success', total: 0, completed: 0, percent: null });
});

test('pulls a model from a configured school/personal server and reports progress', async t => {
  const directory = await tempDir();
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const requests = [], events = [];
  let installed = [{ name: 'qwen3.5:2b', size: 1000 }];
  const lines = [
    { status: 'pulling manifest' },
    { status: 'downloading', total: 1000, completed: 250 },
    { status: 'downloading', total: 1000, completed: 1000 },
    { status: 'success' }
  ];
  const fetchImpl = async (url, options = {}) => {
    const pathname = new URL(url).pathname;
    requests.push({ pathname, method: options.method || 'GET' });
    if (pathname === '/api/version') return Response.json({ version: '0.11.0' });
    if (pathname === '/api/tags') return Response.json({ models: installed });
    if (pathname === '/api/pull') {
      installed = [{ name: 'qwen3.5:2b', size: 1000 }, { name: 'qwen3.5:4b', size: 2000 }];
      return new Response(new ReadableStream({
        start(controller) {
          const encoder = new TextEncoder();
          for (const line of lines) controller.enqueue(encoder.encode(`${JSON.stringify(line)}\n`));
          controller.close();
        }
      }));
    }
    if (pathname === '/api/delete') { installed = [{ name: 'qwen3.5:2b', size: 1000 }]; return Response.json({}); }
    return new Response('', { status: 404 });
  };
  const manager = createOllamaManager({ directory, fetchImpl, platform: 'win32', arch: 'x64', onProgress: event => events.push(event) });
  const configured = await manager.setExternal('192.168.0.10:11434');
  assert.equal(configured.source, 'external');
  assert.equal(configured.baseURL, 'http://192.168.0.10:11434/v1');
  const before = await manager.refresh();
  assert.deepEqual(before.models.map(model => model.id), ['qwen3.5:2b']);
  const after = await manager.pull('qwen3.5:4b');
  assert.ok(after.models.some(model => model.id === 'qwen3.5:4b'));
  assert.ok(events.some(event => event.type === 'model-pull' && event.percent === 25));
  assert.ok(events.some(event => event.type === 'model-pull' && event.done === true));
  const removed = await manager.remove('qwen3.5:4b');
  assert.deepEqual(removed.models.map(model => model.id), ['qwen3.5:2b']);
  assert.ok(requests.some(request => request.pathname === '/api/pull' && request.method === 'POST'));
  assert.ok(requests.some(request => request.pathname === '/api/delete' && request.method === 'DELETE'));
});

test('a managed runtime reports its own separate port without touching an external install', async t => {
  const directory = await tempDir();
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const manager = createOllamaManager({ directory, fetchImpl: async () => new Response('', { status: 404 }), platform: 'win32', arch: 'x64' });
  const state = manager.state();
  assert.equal(state.source, 'managed');
  assert.equal(state.baseURL, 'http://127.0.0.1:11535/v1');
  assert.equal(state.installed, false);
  assert.match(state.modelsDir, /models$/);
  await manager.setExternal('');
  assert.equal(manager.state().source, 'managed');
});
