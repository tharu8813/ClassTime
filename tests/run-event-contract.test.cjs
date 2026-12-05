'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createRunEventSource, createRunEventCursor, isRunEvent } = require('../core/runtime/run-event-contract.mjs');
const { sourcePath } = require('../core/runtime/source-location.mjs');

test('run event source assigns increasing sequence and suppresses events after exit', () => {
  const events = [], source = createRunEventSource('one', e => events.push(e));
  assert.equal(source.send('build-start'), true);
  assert.equal(source.send('stdout', { text: '한글' }), true);
  assert.throws(() => source.send('stdout', { text: 5 }), /Invalid run event/);
  assert.equal(source.send('exit', { reason: 'normal', exitCode: 0 }), true);
  assert.equal(source.send('exit', { reason: 'error', exitCode: null }), false);
  assert.equal(source.send('stderr', { text: 'late' }), false);
  assert.deepEqual(events.map(e => e.seq), [1, 2, 3]);
  assert.equal(source.ended, true);
});

test('renderer cursor ignores invalid, stale, duplicate and post-terminal events', () => {
  const cursor = createRunEventCursor('one');
  const event = (seq, type, data, runId = 'one') => ({ runId, seq, type, data });
  assert.equal(cursor.accept(event(1, 'build-start', {})), true);
  assert.equal(cursor.accept(event(2, 'stdout', { text: 42 })), false);
  assert.equal(cursor.accept(event(2, 'stdout', { text: 'other' }, 'two')), false);
  assert.equal(cursor.accept(event(3, 'stdout', { text: 'current' })), true);
  assert.equal(cursor.accept(event(3, 'stdout', { text: 'duplicate' })), false);
  assert.equal(cursor.accept(event(2, 'stdout', { text: 'out of order' })), false);
  assert.equal(cursor.accept(event(4, 'exit', { reason: 'normal', exitCode: 0 })), true);
  assert.equal(cursor.accept(event(5, 'stderr', { text: 'late' })), false);
  for (const invalid of [null, {}, event(-1, 'started', {}), event(1, 'unknown', {}), event(1, 'diagnostics', {}), event(1, 'exit', { reason: 'normal' })]) {
    assert.equal(isRunEvent(invalid), false);
  }
});

test('shared source resolver selects only unambiguous problem paths', () => {
  const files = ['Program.cs', 'src/Program.cs', 'app/Main.java', 'other/Main.java'];
  assert.equal(sourcePath('Z:\\src\\PROGRAM.cs', files), 'src/Program.cs');
  assert.equal(sourcePath('Main.java', files, 'app'), 'app/Main.java');
  assert.equal(sourcePath('Main.java', files, 'missing'), null);
  assert.equal(sourcePath('Main.java', files, ''), null);
  assert.equal(sourcePath('Main.java', [{ path: 'src/Main.java' }], ''), 'src/Main.java');
  assert.equal(sourcePath('missing.cs', files), null);
});
