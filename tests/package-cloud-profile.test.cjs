'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { DEFAULT_ENDPOINTS, OFFLINE_PROFILE, validateBuildCloudProfile, readPackagedCloudProfile, allowsPublicAppUpdates, resolveCloudConfig } = require('../electron/cloud/config.cjs');
const { parsePackageProfile, verifyPackagedCloudProfile } = require('../scripts/package-cloud-profile.cjs');
const { selectUpdate } = require('../electron/app-update.cjs');
const privateProfile = { profile: 'private-classroom', endpoints: {
  apiBaseUrl: 'https://api.example.test', supabaseUrl: 'https://auth.example.test',
  webAccountUrl: 'https://account.example.test', publishableKey: 'sb_publishable_testfixture'
} };
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-package-profile-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, 'checkout'); fs.mkdirSync(root);
  const filename = path.join(dir, 'profile.json');
  fs.writeFileSync(filename, JSON.stringify(privateProfile));
  return { dir, root, filename };
}
test('public packages stay offline, private builds require complete explicit public config outside checkout', t => {
  const { root, filename } = fixture(t);
  assert.deepEqual(parsePackageProfile([], root), OFFLINE_PROFILE);
  assert.deepEqual(parsePackageProfile(['--private-config', filename], root), privateProfile);
  const inRepo = path.join(root, 'private.json');
  fs.copyFileSync(filename, inRepo);
  assert.throws(() => parsePackageProfile(['--private-config', inRepo], root), /저장소 밖/);
  assert.throws(() => parsePackageProfile(['--private-config', 'relative.json'], root));
  assert.throws(() => parsePackageProfile(['--private-config'], root));
  assert.throws(() => parsePackageProfile(['--unknown', filename], root));
  for (const patch of [
    { publishableKey: 'sb_secret_testfixture' },
    { publishableKey: 'x.' + Buffer.from(JSON.stringify({ role: 'service_role' })).toString('base64url') + '.x' },
    { apiBaseUrl: 'http://api.example.test' }, { apiBaseUrl: 'https://api.example.test/private' },
    { apiBaseUrl: 'https://api.example.test/?token=secret' }, { apiBaseUrl: 'https://name:pass@api.example.test' },
    { apiBaseUrl: 'https://127.0.0.1' }, { apiBaseUrl: 'https://api.example.test:8443' },
    { apiBaseUrl: privateProfile.endpoints.supabaseUrl }, { webAccountUrl: '' },
    { supabaseUrl: null }, { resendApiKey: 'unexpected' }
  ]) assert.throws(() => validateBuildCloudProfile({ ...privateProfile, endpoints: { ...privateProfile.endpoints, ...patch } }));
  assert.throws(() => validateBuildCloudProfile({ ...privateProfile, ownerId: 'unexpected' }));
  assert.throws(() => validateBuildCloudProfile({ profile: 'offline', endpoints: privateProfile.endpoints }));
  assert.deepEqual(DEFAULT_ENDPOINTS, { apiBaseUrl: '', supabaseUrl: '', publishableKey: '', webAccountUrl: '' });
});

test('installed private profile ignores development overrides and disables the public updater', t => {
  const { filename, dir } = fixture(t);
  const profile = readPackagedCloudProfile(filename);
  const config = resolveCloudConfig({ packaged: true, defaults: profile.endpoints, env: {
    CLASSTIME_API_URL: 'http://localhost:1234', CLASSTIME_SUPABASE_PUBLISHABLE_KEY: 'sb_secret_test'
  } });
  assert.equal(config.apiBaseUrl, privateProfile.endpoints.apiBaseUrl);
  assert.equal(config.publishableKey, privateProfile.endpoints.publishableKey);
  assert.equal(config.authConfigured, true);
  assert.equal(allowsPublicAppUpdates(filename), false);
  assert.equal(allowsPublicAppUpdates(path.join(dir, 'legacy-missing.json')), true);
  fs.writeFileSync(filename, JSON.stringify(OFFLINE_PROFILE));
  assert.equal(allowsPublicAppUpdates(filename), true);
  fs.writeFileSync(filename, '{broken');
  assert.throws(() => readPackagedCloudProfile(filename));
  assert.equal(allowsPublicAppUpdates(filename), false);
  const privateAsset = 'ClassTime-Student-Private-2.0.0-x64-Setup.exe';
  assert.equal(selectUpdate([{ tag_name: '2.0.0', assets: [{ name: privateAsset, state: 'uploaded', size: 123,
    digest: 'sha256:' + 'a'.repeat(64), browser_download_url: 'https://github.com/tharu8813/ClassTime/releases/download/2.0.0/' + privateAsset }] }], '1.0.1', 'student'), null);
});

test('actual ASAR profile is verified against explicit expected values, never inferred from file name', async t => {
  const { root, dir } = fixture(t);
  const asar = require(require.resolve('@electron/asar', { paths: [path.dirname(require.resolve('app-builder-lib'))] }));
  const marker = path.join(root, 'electron', 'build-cloud.json'); fs.mkdirSync(path.dirname(marker));
  // @electron/asar caches headers by archive path. Each simulated package
  // must have its own path, just as the distinct role/profile outputs do.
  let archive, serial = 0;
  const pack = async value => {
    fs.writeFileSync(marker, JSON.stringify(value));
    archive = path.join(dir, 'fixture-' + (++serial) + '.asar');
    await asar.createPackage(root, archive);
  };
  await pack(privateProfile);
  assert.equal(verifyPackagedCloudProfile(archive, asar.extractFile, privateProfile), 'private-classroom');
  assert.throws(() => verifyPackagedCloudProfile(archive, asar.extractFile), /요청한 설정/);
  assert.throws(() => verifyPackagedCloudProfile(archive, asar.extractFile, { ...privateProfile, endpoints: { ...privateProfile.endpoints, apiBaseUrl: 'https://other.example.test' } }), /요청한 설정/);
  await pack(OFFLINE_PROFILE);
  assert.equal(verifyPackagedCloudProfile(archive, asar.extractFile), 'offline');
  await pack({ ...privateProfile, endpoints: { ...privateProfile.endpoints, publishableKey: 'sb_secret_fixture' } });
  assert.throws(() => verifyPackagedCloudProfile(archive, asar.extractFile, privateProfile), /검증 실패/);
  fs.rmSync(marker); archive = path.join(dir, 'missing.asar'); await asar.createPackage(root, archive);
  assert.throws(() => verifyPackagedCloudProfile(archive, asar.extractFile), /누락/);
});
