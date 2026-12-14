'use strict';
// Connection state (electron/cloud/status.cjs): a brief "no network" from Windows must not flip a reachable
// server to offline or stop sync, while a real network failure is still reported at once.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createCloudStatus, REACHED_TRUST_MS } = require('../electron/cloud/status.cjs');

function setup() {
  const clock = { now: 1_000_000 }, os = { online: true }, changes = [], logs = [];
  const status = createCloudStatus({ config: { authConfigured: true, apiConfigured: true }, isOnline: () => os.online,
    now: () => clock.now, onChange: snapshot => changes.push(snapshot.connectivity), log: line => logs.push(line) });
  return { status, clock, os, changes, logs };
}

test('a recent server answer outranks a brief Windows "no network" signal', () => {
  const { status, clock, os, changes } = setup();
  status.reportOnline();
  os.online = false;
  assert.equal(status.systemOffline(), false, 'sync and token refresh keep working');
  assert.equal(status.snapshot().connectivity, 'online');
  // Every request that succeeds while the OS signal flickers keeps the state steady: no online/offline flapping.
  for (let i = 0; i < 10; i++) { clock.now += 1000; os.online = i % 2 === 0; status.reportOnline(); assert.equal(status.snapshot().connectivity, 'online'); }
  assert.deepEqual(changes, ['online']);
});

test('without a recent server answer the Windows signal still means offline', () => {
  const { status, clock, os } = setup();
  status.reportOnline();
  clock.now += REACHED_TRUST_MS + 1;
  os.online = false;
  assert.equal(status.systemOffline(), true);
  assert.equal(status.snapshot().connectivity, 'offline');
  os.online = true;
  assert.equal(status.snapshot().connectivity, 'online');
});

test('a real network failure is offline at once, even right after a successful answer', () => {
  const { status, os } = setup();
  status.reportOnline();
  status.reportOffline('network_unavailable');
  assert.equal(status.snapshot().connectivity, 'offline');
  os.online = false;
  assert.equal(status.systemOffline(), true, 'the failure cleared the trusted answer');
});

test('connection changes are logged with their cause', () => {
  const { status, clock, os, logs } = setup();
  status.reportOnline();
  status.reportOffline('network_timeout');
  status.reportOnline();
  clock.now += REACHED_TRUST_MS + 1;
  os.online = false; status.snapshot();
  assert.ok(logs.some(line => /unknown → online/.test(line)));
  assert.ok(logs.some(line => /online → offline \(network_timeout\)/.test(line)));
  assert.ok(logs.some(line => /online → offline \(Windows 네트워크 감지\)/.test(line)));
});
