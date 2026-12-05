'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');
const { zipStore } = require('../core/external-ide/eclipse-import.cjs');
const { lockedPackages, managedLibraries, resolveLockedNuget } = require('../core/external-ide/nuget-offline.cjs');

const hash = bytes => createHash('sha512').update(bytes).digest('base64');
const zip = entries => zipStore(entries.map(([name, data]) => ({ name, data })));
const declared = [{ id: 'Example.Root', version: '1.2.3' }];
const framework = 'v4.7.2';
const root = zip([['lib/net45/Root.dll', 'older'], ['lib/net472/Root.dll', 'chosen'], ['lib/net48/Root.dll', 'too-new']]);
const transitive = zip([['lib/net46/Dependency.dll', 'dep']]);
const makeLock = () => ({ version: 1, dependencies: { '.NETFramework,Version=v4.7.2': {
  'Example.Root': { type: 'Direct', resolved: '1.2.3', contentHash: hash(root), dependencies: { 'Example.Dependency': '2.0.0' } },
  'Example.Dependency': { type: 'Transitive', resolved: '2.0.0', contentHash: hash(transitive) }
} } });
const request = lock => ({ lockText: JSON.stringify(lock), framework, declared, env: {} });

async function cached(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ct-nuget-lock-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  for (const [id, version, bytes] of [['example.root', '1.2.3', root], ['example.dependency', '2.0.0', transitive]]) {
    const folder = path.join(dir, id, version);
    await fs.mkdir(folder, { recursive: true });
    await fs.writeFile(path.join(folder, id + '.' + version + '.nupkg'), bytes);
  }
  return dir;
}

test('offline cache restores exact locked transitive dependencies and closest compatible framework', async t => {
  const result = await resolveLockedNuget({ ...request(makeLock()), packageRoots: [await cached(t)] });
  assert.deepEqual(result.libraries.map(d => [d.name, d.bytes.toString()]), [['Dependency.dll', 'dep'], ['Root.dll', 'chosen']]);
  assert.equal(result.dependencies.length, 2);
  assert.ok(result.libraries.every(d => /^[a-f0-9]{64}$/.test(d.sha256)));
});

test('cache misses, modified archives, wrong lock versions and incomplete graphs fail explicitly', async t => {
  await assert.rejects(resolveLockedNuget({ ...request(makeLock()), packageRoots: [] }), /로컬 캐시/);
  const dir = await cached(t);
  await fs.writeFile(path.join(dir, 'example.root', '1.2.3', 'example.root.1.2.3.nupkg'), Buffer.from('corrupted'));
  await assert.rejects(resolveLockedNuget({ ...request(makeLock()), packageRoots: [dir] }), /해시 불일치/);
  const lock = makeLock(), group = lock.dependencies['.NETFramework,Version=v4.7.2'];
  group['Example.Root'].resolved = '1.2.4';
  assert.throws(() => lockedPackages(JSON.stringify(lock), framework, declared), /지정 버전/);
  group['Example.Root'].resolved = '1.2.3';
  delete group['Example.Dependency'];
  assert.throws(() => lockedPackages(JSON.stringify(lock), framework, declared), /전이 의존성/);
});

test('unsupported native, package build targets and incompatible assets are not loaded', () => {
  assert.throws(() => managedLibraries(zip([['build/Example.targets', '<Project/>'], ['lib/net45/A.dll', 'a']]), framework, 'Example'), /별도 빌드/);
  assert.throws(() => managedLibraries(zip([['runtimes/win/native/A.dll', 'a']]), framework, 'Example'), /별도 빌드/);
  assert.throws(() => managedLibraries(zip([['lib/net48/A.dll', 'a']]), framework, 'Example'), /호환되는/);
});
