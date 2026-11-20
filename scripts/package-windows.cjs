'use strict';
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const role = process.argv[2];
if (!['teacher','student'].includes(role)) { console.error('Usage: node scripts/package-windows.cjs student|teacher'); process.exit(2); }
if (process.platform !== 'win32') { console.error('Windows 패키징은 Windows에서 진행해야 합니다.'); process.exit(1); }
if (role === 'student') {
  const files = ['jdk/bin/java.exe', 'jdk/bin/javac.exe', 'python/python.exe',
    'mingw/bin/gcc.exe', 'mingw/bin/g++.exe', 'dotnet/dotnet.exe'];
  const missing = files.filter(file => !fs.existsSync(path.join('vendor', file)));
  if (missing.length) {
    console.error('오프라인 실행 도구가 누락되어 학생용 패키징을 중단합니다:\n'+missing.map(f=>'  vendor/'+f).join('\n'));
    process.exit(1);
  }
  // Checking file existence alone does not prove that a toolchain works offline.
}
const runner = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const build = spawnSync(runner, ['run', 'build:ui'], { stdio: 'inherit', shell: true });
if (build.status !== 0) process.exit(build.status || 1);
const electronBuilder = path.join('node_modules', '.bin', 'electron-builder.cmd');
const pack = spawnSync(electronBuilder, ['--win', 'nsis', '--config', 'config/electron-builder.cjs'],
  { stdio: 'inherit', shell: true, env: { ...process.env, CLASSTIME_APP: role } });
if (pack.error) console.error(pack.error.message);
process.exit(pack.status ?? 1);
