// Verify archived original bytes. This does not execute SQL.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const root = path.resolve(__dirname, '..');
const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, 'migration-manifest.json'), 'utf8'));
let failed = false;
for (const migration of manifest.remote_migrations) {
  const bytes = fs.readFileSync(path.join(root, migration.path));
  const md5 = crypto.createHash('md5').update(bytes).digest('hex');
  if (bytes.length !== migration.bytes || md5 !== migration.md5) {
    console.error('Mismatch:', migration.path); failed = true;
  }
}
if (!fs.existsSync(path.join(root, manifest.reconstructed_baseline))) { console.error('Missing reconstructed baseline'); failed = true; }
if (failed) process.exitCode = 1;
else console.log('Verified', manifest.remote_migrations.length, 'original migration files; reconstructed baseline exists (not an original).');
