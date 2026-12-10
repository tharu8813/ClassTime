'use strict';
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { buildSandbox } = require('./build-sandbox.cjs');
const { version } = require('../package.json');
const { lockPackaging, verifyUnpackedSecurity } = require('./package-role-security.cjs');

const root = path.resolve(__dirname, '..');
const { parsePackageProfile } = require('./package-cloud-profile.cjs');
const { BUILD_CLOUD_MARKER } = require('../electron/cloud/config.cjs');

function findCompiler() {
  if (process.env.INNO_SETUP_COMPILER) {
    const compiler = path.resolve(process.env.INNO_SETUP_COMPILER);
    if (!fs.existsSync(compiler)) throw new Error(`ISCC.exe를 찾을 수 없습니다. ${compiler}`);
    return compiler;
  }
  const roots = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles,
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs')].filter(Boolean);
  const candidates = ['7', '6'].flatMap(major => roots.map(dir => path.join(dir, `Inno Setup ${major}`, 'ISCC.exe')));
  const compiler = candidates.find(file => fs.existsSync(file));
  if (!compiler) throw new Error('Inno Setup 7 또는 6의 ISCC.exe 경로를 INNO_SETUP_COMPILER 환경 변수에 지정하세요.');
  return compiler;
}

function run(command, args) {
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit', windowsHide: true });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${path.basename(command)} 실행 실패 (${result.status ?? result.signal})`);
}

async function main(role, args) {
  if (!['teacher', 'student', 'all'].includes(role)) throw new Error('Usage: node scripts/package-windows.cjs student|teacher|all [--private-config <absolute JSON>]');
  if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('Windows x64 환경에서 빌드하세요.');
  const cloudProfile = parsePackageProfile(args, root);
  const privateBuild = cloudProfile.profile === 'private-classroom';
  const unlock=lockPackaging(root);
  let wroteCloudMarker = false;
  const roleMarker = path.join(root, 'electron', 'build-role.json');
  try {
  fs.writeFileSync(BUILD_CLOUD_MARKER, JSON.stringify(cloudProfile) + '\n', { flag: 'wx' });
  wroteCloudMarker = true;
  const compiler = findCompiler();
  for (const file of ['bin/java.exe', 'bin/javac.exe', 'legal/java.base/LICENSE']) {
    if (!fs.existsSync(path.join(root, 'vendor', 'jdk', file))) {
      throw new Error(`내장 JDK 파일이 누락되었습니다. vendor/jdk/${file}\nnpm.cmd run fetch:java를 먼저 실행하세요.`);
    }
  }
  buildSandbox();
  const vite = path.join(root, 'node_modules', 'vite', 'bin', 'vite.js');
  run(process.execPath, [vite, 'build']);
  run(process.execPath, [path.join(root, 'scripts', 'check-ui-build.cjs')]);

  const { build, Platform, Arch } = require('electron-builder');
  const electronDist = path.dirname(require('electron'));
  for (const appRole of role === 'all' ? ['student', 'teacher'] : [role]) {
    process.env.CLASSTIME_APP = appRole;
    // electron/role.cjs reads this marker inside app.asar. Writing it per build means renaming the student
    // executable can no longer open the teacher IPC handlers.
    fs.writeFileSync(roleMarker, JSON.stringify({ role: appRole }) + '\n');
    const configPath = require.resolve('../config/electron-builder.cjs');
    delete require.cache[configPath];
    const config = require(configPath);
    const output = privateBuild ? path.join('release', 'private', appRole) : path.join('release', appRole);
    const unpacked = path.join(root, output, 'win-unpacked');
    await build({ projectDir: root, targets: Platform.WINDOWS.createTarget('dir', Arch.x64), config: { ...config, directories: { ...config.directories, output }, electronDist } });
    const files = [`${config.executableName}.exe`, 'resources/app.asar', 'resources/jdk/bin/javac.exe', 'resources/native/ClassTimeSandbox.exe'];
    for (const file of files) {
      if (!fs.existsSync(path.join(unpacked, file))) throw new Error(`앱 빌드 파일 누락: ${file}`);
    }
    await verifyUnpackedSecurity(unpacked,appRole,cloudProfile);
    console.log('[ClassTime] '+appRole+' ASAR 역할 및 Electron 보안 설정 검증 완료');
    run(compiler, ['/Qp', `/DAppRole=${appRole}`, `/DAppVersion=${version}`, ...(privateBuild ? ['/DPrivateClassroom=1'] : []), path.join(root, 'config', 'installer.iss')]);
  }
  } finally {
    try { if (wroteCloudMarker) fs.rmSync(BUILD_CLOUD_MARKER,{force:true}); } finally {
      try { fs.rmSync(roleMarker,{force:true}); } finally { unlock(); }
    }
  }
}

main(process.argv[2], process.argv.slice(3)).catch(error => { console.error(error.message); process.exitCode = 1; });
