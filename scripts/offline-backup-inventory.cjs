'use strict';
// Metadata only. Keep the synthetic rehearsal CLI closed to real inputs.
const fs = require('node:fs');
const path = require('node:path');

const required = [
  'database/postgres.dump', 'database/archive-toc.txt', 'database/roles-no-passwords.sql',
  'summary.json', 'sha256-manifest.json', 'r2-inventory-before.json', 'r2-inventory-after.json',
];
const logs = ['before', 'after', 'size-before', 'size-after', 'copy', 'check']
  .map(name => 'rclone-' + name + '.log');

function inventory(root) {
  if (!path.isAbsolute(root) || /^[/\\]{2}/.test(root)) throw Error('Expected local absolute path');
  const base = path.resolve(root);
  const sizes = new Map();
  let objects = 0;
  let bytes = 0;
  function walk(dir, prefix) {
    for (const name of fs.readdirSync(dir)) {
      const file = path.join(dir, name);
      const key = prefix + name;
      const stat = fs.lstatSync(file);
      if (stat.isDirectory()) {
        walk(file, key + '/');
      } else if (!stat.isFile() || stat.nlink !== 1) {
        throw Error('Unsafe entry');
      } else if (key.startsWith('r2/')) {
        objects++;
        bytes += stat.size;
        if (!Number.isSafeInteger(bytes)) throw Error('Size overflow');
      } else {
        sizes.set(key, stat.size);
      }
    }
  }
  if (!fs.lstatSync(base).isDirectory() || fs.realpathSync.native(base) !== base) {
    throw Error('Unsafe directory');
  }
  walk(base, '');
  if (!objects || required.some(key => !sizes.get(key)) || logs.some(key => !sizes.has(key))) {
    throw Error('Incomplete layout');
  }
  const unexpectedFiles = sizes.size - required.length - logs.length;
  return {
    metadataOnly: true, objects, bytes, unexpectedFiles,
    emptyLogs: logs.filter(key => sizes.get(key) === 0).length,
    writeFreezeVerified: false, restoreVerified: false, canRestore: false,
    deploymentAuthorized: false, backupStatus: 'PRELIMINARY_ONLY',
  };
}

if (require.main === module) {
  try {
    if (process.argv.length !== 3) throw Error('Invalid arguments');
    const report = inventory(process.argv[2]);
    console.log(JSON.stringify(report));
    if (report.unexpectedFiles) process.exitCode = 1;
  } catch {
    console.error('Offline inventory failed. Check local path, file layout and permissions.');
    process.exitCode = 1;
  }
}
module.exports = { inventory };
