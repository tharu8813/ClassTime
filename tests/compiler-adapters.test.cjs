'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const java = require('../core/runtime/adapters/java.cjs');
const python = require('../core/runtime/adapters/python.cjs');
const native = require('../core/runtime/adapters/native.cjs');
const csharp = require('../core/runtime/adapters/csharp.cjs');
const cache = require('../core/runtime/build-cache.cjs');

async function fixture(t) {
  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'ct-adapter-'));
  t.after(() => fs.rm(work, { recursive: true, force: true }));
  const internal = path.join(work, '.classtime'), out = path.join(internal, 'out');
  await fs.mkdir(out, { recursive: true });
  const calls = [], result = { exitCode: 0, stdout: '', stderr: '' };
  const run = async (...args) => { calls.push(args); return result; };
  return { work, internal, out, calls, result, run, libPaths: [] };
}

test('Java adapter retains release flags, launcher and compatibility exports', async t => {
  const f = await fixture(t);
  const files = [{ path: 'app/Main.java', content: 'package app; class Main { public static void main(String[] args) {} }' }];
  const toolchain = { javac: 'javac', java: 'java', root: 'jdk' };
  const settings = { javaVersion: 17, memoryMb: 256 };
  assert.equal((await java.compile({ ...f, files, toolchain, settings })).ran, f.result);
  assert.equal(f.calls[0][0], 'javac');
  assert.equal(f.calls[0][2], 768);
  assert.ok(f.calls[0][1].includes('-proc:none'));
  assert.deepEqual(f.calls[0][1].slice(f.calls[0][1].indexOf('--release'), f.calls[0][1].indexOf('--release') + 2), ['--release', '17']);
  assert.ok((await fs.readFile(path.join(f.internal, 'Launcher.java'), 'utf8')).includes('Launcher'));
  const target = java.launch({ ...f, language: 'java', files, settings, toolchain, config: {}, args: ['한글'] });
  assert.deepEqual(target.args.slice(-3), ['classtime.internal.Launcher', 'app.Main', '한글']);
  assert.equal(cache.pickJavaMain, java.pickJavaMain);
});

test('Python syntax check and launch preserve interactive versus batch buffering', async t => {
  const f = await fixture(t), files = [{ path: 'main.py', content: 'print(1)' }], toolchain = { python: 'python', root: 'py' };
  assert.equal((await python.compile({ ...f, files, toolchain })).ran, f.result);
  assert.deepEqual(f.calls[0][1].slice(0, 5), ['-I', '-B', '-X', 'utf8', '-c']);
  assert.equal(f.calls[0][2], 512);
  assert.equal((await python.compile({ ...f, files: [], toolchain })).failure.ok, false);
  const opts = { ...f, files, toolchain, language: 'python', args: [] };
  assert.ok(python.launch({ ...opts, config: {} }).args.includes('-u'));
  assert.ok(!python.launch({ ...opts, config: { batch: true } }).args.includes('-u'));
  assert.equal(cache.pythonEntry, python.pythonEntry);
});

test('native C and C++ keep distinct compiler standards and diagnosis-only mode', async t => {
  const f = await fixture(t);
  for (const [language, filename, standard] of [['c', 'main.c', '-std=c17'], ['cpp', 'main.cpp', '-std=c++17']]) {
    const options = { ...f, language, files: [{ path: filename }], toolchain: { compiler: 'gcc' }, consoleShim: true };
    assert.equal((await native.compile({ ...options, diagnosticsOnly: false })).ran, f.result);
    const args = f.calls.at(-1)[1];
    assert.ok(args.includes(standard));
    assert.ok(args.includes('-include'));
    assert.ok(args.includes('-static'));
    assert.equal(f.calls.at(-1)[2], 1024);
    await native.compile({ ...options, diagnosticsOnly: true });
    assert.ok(f.calls.at(-1)[1].includes('-fsyntax-only'));
    assert.ok(!f.calls.at(-1)[1].includes('-static'));
  }
  assert.deepEqual(native.launch({ work: f.work, args: ['a'] }), { binary: path.join(f.out, 'program.exe'), roots: [], language: 'native', args: ['a'] });
});

test('C# compiler preserves response file cleanup, runtimeconfig and compatibility export', async t => {
  const f = await fixture(t), assembly = path.join(f.out, 'app.dll');
  const toolchain = { dotnet: 'dotnet', csc: 'csc.dll', references: ['System.dll'], refDir: 'refs', tfm: 'net8.0', runtimeVersion: '8.0.0', root: 'sdk' };
  const result = await csharp.compileCsharp({ ...f, toolchain, assembly, sources: [path.join(f.work, 'Program.cs')], target: 'library',
    run: async (binary, args, memory) => {
      assert.equal(binary, 'dotnet');
      assert.ok(args.includes('-target:library'));
      assert.equal(memory, 1024);
      assert.match(await fs.readFile(assembly.replace(/\.dll$/, '.rsp'), 'utf8'), /Program\.cs/);
      return f.result;
    } });
  assert.equal(result, f.result);
  await assert.rejects(fs.stat(assembly.replace(/\.dll$/, '.rsp')), { code: 'ENOENT' });
  const config = JSON.parse(await fs.readFile(assembly.replace(/\.dll$/, '.runtimeconfig.json'), 'utf8'));
  assert.equal(config.runtimeOptions.framework.version, '8.0.0');
  assert.equal(cache.compileCsharp, csharp.compileCsharp);
  assert.equal(csharp.launch({ ...f, language: 'csharp', toolchain, args: [] }).args[0], assembly);
});
