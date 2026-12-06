'use strict';
// Windows hosted runners can start multiple dotnet builds/Roslyn helpers at once.
// Serialize test files there to avoid competing for cold-start CPU and disk I/O.
// Keep the application's execution and grading deadlines unchanged.
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const allFiles = fs.readdirSync(path.join(root, 'tests')).filter(name => name.endsWith('.test.cjs')).sort().map(name => path.join('tests', name));
if (!allFiles.length) throw new Error('No test files found');
// Each CI shard has its own runner. Keep the single-process Windows execution
// order within each shard to avoid contention between cold .NET builds.
const shard = process.env.CLASSTIME_TEST_SHARD || '1/1';
const match = /^(\d+)\/(\d+)$/.exec(shard);
if (!match) throw new Error('Invalid CLASSTIME_TEST_SHARD (expected index/count)');
const index = Number(match[1]), count = Number(match[2]);
if (!Number.isSafeInteger(index) || !Number.isSafeInteger(count) || index < 1 || index > count || count > allFiles.length) throw new Error('Invalid test shard bounds');
const files = allFiles.filter((_file, i) => i % count === index - 1);
console.log('ClassTime test shard ' + shard + ': ' + files.length + '/' + allFiles.length + ' files');
const result = spawnSync(process.execPath, ['--test', '--test-concurrency=' + (process.platform === 'win32' ? '1' : '2'), ...files], { cwd: root, stdio: 'inherit', windowsHide: true });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
