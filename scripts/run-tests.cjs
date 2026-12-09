'use strict';
// Hosted CI runners can start competing dotnet builds/Roslyn helpers and other tool processes.
// Serialize test files on GitHub Actions (including Ubuntu) and on Windows to reduce
// cold-start CPU/disk contention. Keep application execution and grading deadlines unchanged.
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const allFiles = fs.readdirSync(path.join(root, 'tests')).filter(name => name.endsWith('.test.cjs')).sort().map(name => path.join('tests', name));
if (!allFiles.length) throw new Error('No test files found');
// Each CI shard has its own runner. Preserve parallel shards while serializing
// test files within each hosted runner.
const shard = process.env.CLASSTIME_TEST_SHARD || '1/1';
const match = /^(\d+)\/(\d+)$/.exec(shard);
if (!match) throw new Error('Invalid CLASSTIME_TEST_SHARD (expected index/count)');
const index = Number(match[1]), count = Number(match[2]);
if (!Number.isSafeInteger(index) || !Number.isSafeInteger(count) || index < 1 || index > count || count > allFiles.length) throw new Error('Invalid test shard bounds');
const files = allFiles.filter((_file, i) => i % count === index - 1);
console.log('ClassTime test shard ' + shard + ': ' + files.length + '/' + allFiles.length + ' files');
const serial = process.platform === 'win32' || process.env.GITHUB_ACTIONS === 'true';
const result = spawnSync(process.execPath, ['--test', '--test-concurrency=' + (serial ? '1' : '2'), ...files], { cwd: root, stdio: 'inherit', windowsHide: true });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
