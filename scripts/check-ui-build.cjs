'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { appPageFile, appPageUrl } = require('../electron/app-page.cjs');
const dist = path.resolve(__dirname, '..', 'dist');
for (const role of ['student', 'teacher']) {
  const file = appPageFile(dist, role);
  if (!fs.existsSync(file)) {
    console.error(`[ClassTime] Missing ${role} UI at ${file} (URL: ${appPageUrl(role)})`);
    process.exitCode = 1;
  }
}
if (!process.exitCode) console.log('[ClassTime] Student and Teacher UI entry files verified.');
