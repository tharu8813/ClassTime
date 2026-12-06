'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const files = [
  'core/multi-runner.cjs', 'core/sandboxed-runner.cjs', 'core/java-engine.cjs', 'core/windows-sandbox.cjs',
  'core/external-ide/judge.cjs', 'core/external-ide/adapters/eclipse.cjs', 'core/external-ide/adapters/visualstudio.cjs',
  'core/runtime/judge.cjs', 'core/runtime/batch-adapter.cjs', 'core/runtime/batch-test-harness.cjs',
  'core/runtime/build-cache.cjs', 'core/runtime/run-session.cjs', 'core/runtime/problem-execution.cjs',
  'core/runtime/adapters/java.cjs', 'core/runtime/adapters/python.cjs', 'core/runtime/adapters/native.cjs', 'core/runtime/adapters/csharp.cjs',
  'core/runtime/process-runner.cjs', 'core/runtime/tool-resolver.cjs', 'core/runtime/csharp-support.cjs', 'core/runtime/cache-lock.cjs',
  'core/runtime/java-test-harness.cjs', 'core/runtime/grading-rules.cjs', 'core/runtime/process-outcome.cjs',
  'core/runtime/diagnostics.cjs', 'core/runtime/run-event-contract.mjs', 'core/runtime/source-location.mjs', 'core/runtime/language-contract.cjs', 'core/runtime/run-request-contract.cjs'
];
const normalize = value => value.split(path.sep).join('/');
function dependencies(file) {
  const source = fs.readFileSync(path.join(root, file), 'utf8');
  return [...source.matchAll(/\brequire\(\s*['"](\.[^'"]+)['"]\s*\)|\bfrom\s*['"](\.[^'"]+)['"]/g)]
    .map(match => normalize(path.relative(root, path.resolve(root, path.dirname(file), match[1] || match[2]))));
}

test('selected runtime dependency graph has no literal-import cycle', () => {
  const known = new Set(files), done = new Set(), active = [];
  function visit(file) {
    assert.ok(!active.includes(file), 'dependency cycle: ' + [...active, file].join(' -> '));
    if (done.has(file)) return;
    active.push(file);
    for (const next of dependencies(file)) if (known.has(next)) visit(next);
    active.pop();
    done.add(file);
  }
  for (const file of files) visit(file);
  assert.equal(done.size, files.length);
});

test('shared runtime and external IDE do not import the legacy execution facades', () => {
  for (const file of files.filter(file => !['core/multi-runner.cjs', 'core/sandboxed-runner.cjs'].includes(file))) {
    const deps = dependencies(file);
    for (const legacy of ['core/multi-runner.cjs', 'core/sandboxed-runner.cjs']) {
      assert.ok(!deps.includes(legacy), file + ' -> ' + legacy);
    }
  }
  assert.deepEqual(dependencies('core/runtime/process-runner.cjs'), ['core/runtime/process-outcome.cjs', 'core/official-security.cjs', 'core/process-environment.cjs']);
  assert.deepEqual(dependencies('core/runtime/tool-resolver.cjs'), []);
  assert.deepEqual(dependencies('core/runtime/process-outcome.cjs'), []);
});

test('C# legacy helpers retain identity with common support module', () => {
  const legacy = require('../core/sandboxed-runner.cjs');
  const common = require('../core/runtime/csharp-support.cjs');
  for (const name of ['csharpToolchain', 'csharpBootstrap', 'cleanPaths', 'IMPLICIT_USINGS']) assert.equal(legacy[name], common[name]);
  assert.match(common.csharpBootstrap(), /Console.InputEncoding = utf8/);
  assert.ok(common.IMPLICIT_USINGS.includes('System.Linq'));
});
