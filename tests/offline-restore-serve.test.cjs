'use strict';
// Restored-backup serve mode: host-side pieces that run without the VM.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { Readable } = require('node:stream');
const { NAME, bridge, frames, parse } = require('../scripts/offline-restore/db-shim.cjs');
const { REVIEW, runKeys, sign } = require('../scripts/offline-restore/serve-run.cjs');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

test('the docker stand-in accepts only the two calls the integration tests make', () => {
  assert.deepEqual(parse(['ps', '--filter', 'name=supabase_db_', '--format', '{{.Names}}']), { ps: true });
  assert.deepEqual(parse(['exec', '-i', NAME, 'psql', '-U', 'postgres']), { psql: ['psql', '-U', 'postgres'] });
  for (const bad of [['exec', '-i', NAME, 'sh'], ['exec', '-i', 'other', 'psql'], ['run', 'x'], ['ps']]) {
    assert.throws(() => parse(bad), /Unsupported/);
  }
});

test('frames are reassembled across arbitrary chunk boundaries', () => {
  const seen = [];
  const feed = frames((kind, data) => seen.push([kind, data.toString()]));
  const wire = Buffer.concat([[1, 'out'], [2, 'err'], [3, '0']].map(([k, d]) => {
    const h = Buffer.alloc(5); h[0] = k; h.writeUInt32BE(Buffer.byteLength(d), 1); return Buffer.concat([h, Buffer.from(d)]);
  }));
  for (let i = 0; i < wire.length; i += 3) feed(wire.subarray(i, i + 3));
  assert.deepEqual(seen, [[1, 'out'], [2, 'err'], [3, '0']]);
});

test('bridge sends the token and stdin, relays output and returns the exit status', async () => {
  let header;
  let input = '';
  const server = net.createServer((socket) => {
    let buf = '';
    socket.on('data', (c) => {
      buf += c;
      const i = buf.indexOf('\n');
      if (header === undefined && i >= 0) { header = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); }
      if (header !== undefined) { input += buf; buf = ''; }
    });
    socket.on('end', () => {
      const f = (k, d) => { const h = Buffer.alloc(5); h[0] = k; h.writeUInt32BE(d.length, 1); return Buffer.concat([h, d]); };
      socket.end(Buffer.concat([f(1, Buffer.from('t\n')), f(3, Buffer.from('3'))]));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const out = [];
  const code = await bridge(['psql', '-At'], { port: server.address().port, token: 't'.repeat(64),
    stdin: Readable.from([Buffer.from('select 1;')]), stdout: { write: (b) => out.push(b) }, stderr: { write() {} } });
  server.close();
  assert.equal(code, 3);
  assert.equal(Buffer.concat(out).toString(), 't\n');
  assert.deepEqual(header, { token: 't'.repeat(64), args: ['psql', '-At'] });
  assert.equal(input, 'select 1;');
});

test('run keys sign ES256 tokens that verify only with this run\'s public key', () => {
  const keys = runKeys();
  assert.equal(keys.privateJwk.d !== undefined && keys.publicJwk.d === undefined, true);
  const token = sign(keys, { role: 'anon' });
  const [h, p, s] = token.split('.');
  assert.deepEqual(JSON.parse(Buffer.from(h, 'base64url')), { alg: 'ES256', typ: 'JWT', kid: keys.kid });
  const pub = crypto.createPublicKey({ key: keys.publicJwk, format: 'jwk' });
  const ok = (key) => crypto.verify('sha256', Buffer.from(h + '.' + p), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url'));
  assert.equal(ok(pub), true);
  assert.equal(ok(crypto.createPublicKey({ key: runKeys().publicJwk, format: 'jwk' })), false);
});

test('review SQL order matches the CI workflow exactly', () => {
  const wf = read('.github/workflows/worker-db-integration.yml');
  const list = wf.match(/for name in ([a-z_ ]+); do/)[1].trim().split(/\s+/);
  assert.deepEqual(REVIEW, ['student_progress_history_conflict_fix', ...list]);
  for (const name of REVIEW) assert.ok(fs.existsSync(path.join(root, 'supabase', 'review', name + '.sql')), name);
});

test('serve mode keeps the VM network restricted and the evidence mode unchanged', () => {
  const host = read('scripts/offline-restore/host.py');
  assert.match(host, /user,model=virtio-net-pci,restrict=on,hostfwd=tcp:127\.0\.0\.1:%d-:8000,hostfwd=tcp:127\.0\.0\.1:%d-:8001/);
  assert.match(host, /if serving else "none"/);
  const init = read('scripts/offline-restore/init.sh').replace(/\r/g, '');
  assert.match(init, /else\n {2}test ! -e \/sys\/class\/net\/eth0\n {2}test "\$\(ls \/sys\/class\/net\)" = lo\n {2}echo VM-ISOLATED\nfi/);
  const serve = read('scripts/offline-restore/serve.py');
  assert.match(serve, /require\(egress_blocked\(\)\)/);
  assert.match(serve, /os\.unlink\("\/serve\.json"\)/);
  const guest = read('scripts/offline-restore/guest.py');
  // Serving starts only after the final audit line, inside the same try block as the audits.
  assert.ok(guest.indexOf('if SERVE:') > guest.indexOf('"audit log"'));
});
