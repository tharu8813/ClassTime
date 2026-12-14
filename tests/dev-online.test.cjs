'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { parseArgs, loadProfile, cloudEnv, dataDir, electronArgs, PORTS } = require('../scripts/dev-online.cjs');
const { ENV_NAMES } = require('../electron/cloud/config.cjs');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ct-dev-online-'));
const profile = {
  profile: 'private-classroom',
  endpoints: {
    apiBaseUrl: 'https://api.example.test',
    supabaseUrl: 'https://auth.example.test',
    publishableKey: 'sb_publishable_example_only_000000',
    webAccountUrl: 'https://account.example.test'
  }
};

describe('dev-online launcher', () => {
  it('parses roles and flags', () => {
    assert.deepEqual(parseArgs(['both', '--watch']), { roles: ['teacher', 'student'], watch: true, fresh: false });
    assert.deepEqual(parseArgs(['student', '--fresh']).roles, ['student']);
    assert.throws(() => parseArgs(['admin']));
  });

  it('reads a private-classroom profile from outside the repository only', () => {
    const dir = tmp(); const file = path.join(dir, 'p.json');
    fs.writeFileSync(file, JSON.stringify(profile));
    assert.equal(loadProfile({ CLASSTIME_DEV_PROFILE: file }).endpoints.apiBaseUrl, 'https://api.example.test');
    assert.throws(() => loadProfile({ CLASSTIME_DEV_PROFILE: path.join(dir, 'missing.json') }), /없습니다/);
    assert.throws(() => loadProfile({ CLASSTIME_DEV_PROFILE: path.join(__dirname, '..', 'package.json') }), /저장소 밖/);
  });

  it('refuses a secret key', () => {
    const dir = tmp(); const file = path.join(dir, 'p.json');
    fs.writeFileSync(file, JSON.stringify({ ...profile, endpoints: { ...profile.endpoints, publishableKey: 'sb_secret_xxxxxxxxxxxx' } }));
    assert.throws(() => loadProfile({ CLASSTIME_DEV_PROFILE: file }));
  });

  it('passes endpoints only through the development env names', () => {
    const env = cloudEnv(profile.endpoints, {});
    assert.equal(env[ENV_NAMES.apiBaseUrl], 'https://api.example.test');
    assert.equal(env[ENV_NAMES.publishableKey], profile.endpoints.publishableKey);
  });

  it('keeps each role in its own data folder, away from the installed apps', () => {
    const root = tmp();
    const t = dataDir('teacher', { env: { CLASSTIME_DEV_DATA: root } });
    const s = dataDir('student', { env: { CLASSTIME_DEV_DATA: root } });
    assert.notEqual(t, s);
    assert.ok(fs.existsSync(t) && fs.existsSync(s));
    assert.notEqual(dataDir('student', { fresh: true, env: { CLASSTIME_DEV_DATA: root } }), s);
    const args = electronArgs('teacher', t);
    assert.ok(args.includes('--teacher') && args.includes(`--classtime-data=${t}`));
    assert.notEqual(PORTS.teacher, PORTS.student);
    assert.ok(args.includes(`--remote-debugging-port=${PORTS.teacher}`) && args.includes('--remote-debugging-address=127.0.0.1'));
  });

  it('uses debug ports apart from the VS Code launch, so both can run at once', () => {
    const { ports } = require('../scripts/vscode-debug-session.cjs');
    const vscode = ['student', 'teacher'].flatMap(role => Object.values(ports(role)));
    for (const port of Object.values(PORTS)) assert.ok(!vscode.includes(port), `port ${port} is also a VS Code debug port`);
  });
});
