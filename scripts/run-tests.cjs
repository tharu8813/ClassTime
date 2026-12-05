'use strict';
// Windows hosted runners can start multiple dotnet builds/Roslyn helpers at once.
// Serialize test files there to avoid competing for cold-start CPU and disk I/O.
// Keep the application's execution and grading deadlines unchanged.
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const files = fs.readdirSync(path.join(root, 'tests')).filter(name => name.endsWith('.test.cjs')).sort().map(name => path.join('tests', name));
if (!files.length) throw new Error('No test files found');
const result = spawnSync(process.execPath, ['--test', '--test-concurrency=' + (process.platform === 'win32' ? '1' : '2'), ...files], { cwd: root, stdio: 'inherit', windowsHide: true });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
