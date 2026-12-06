const role = process.env.CLASSTIME_APP === 'teacher' ? 'teacher' : 'student';
const teacher = role === 'teacher';
const npmNotices = Object.entries(require('../package-lock.json').packages)
  .filter(([dir, pkg]) => dir && !pkg.dev)
  .flatMap(([dir]) => {
    // electron-builder appends a slash when filtering nested node_modules directories.
    const folder = dir.slice('node_modules/'.length).replaceAll('/node_modules/', '/node_modules/**/');
    return ['LICENSE*', 'COPYING*', 'NOTICE*', 'ThirdPartyNotices*'].map(file => `${folder}/${file}`);
  });

module.exports = {
  appId: teacher ? 'edu.classtime.teacher' : 'edu.classtime.student',
  productName: teacher ? 'ClassTime Editor' : 'ClassTime Student',
  executableName: teacher ? 'ClassTime Editor' : 'ClassTime Student',
  directories: { output: `release/${role}` },
  asar: true,
  // Tamper resistance of the installed app: the executable cannot be run as plain Node
  // (ELECTRON_RUN_AS_NODE), take NODE_OPTIONS or --inspect, or load a changed / unpacked app.asar
  // (e.g. with the attempt limit or answer check patched out).
  electronFuses: {
    runAsNode: false,
    enableNodeOptionsEnvironmentVariable: false,
    enableNodeCliInspectArguments: false,
    enableEmbeddedAsarIntegrityValidation: true,
    onlyLoadAppFromAsar: true,
    enableCookieEncryption: true
  },
  // electronDist copies Electron's own fallback app. The fuses only load app.asar, and the release check
  // rejects any alternative app path, so drop it from the packaged resources.
  afterPack: async context => {
    require('node:fs').rmSync(require('node:path').join(context.appOutDir, 'resources', 'default_app.asar'), { force: true });
  },
  files: ['electron/**/*', 'core/**/*', 'dist/**/*', 'package.json'],
  extraResources: [
    { from: 'LICENSE', to: 'LICENSE.ClassTime.txt' },
    { from: 'THIRD_PARTY_NOTICES.md', to: 'THIRD_PARTY_NOTICES.md' },
    { from: 'node_modules', to: 'licenses/npm', filter: npmNotices },
    { from: 'vendor/junit', to: 'junit', filter: ['**/*'] },
    { from: 'native-bin', to: 'native', filter: ['*.exe'] },
    { from: 'vendor/jdk', to: 'jdk', filter: ['**/*', '!.classtime-ready'] },
    // Both builds edit code and the teacher build regrades student submissions, so both need the language
    // server and every bundled runtime. Leaving them out of the teacher build made Python/C/C# regrading and
    // teacher-side test runs fail on a clean, offline PC.
    { from: 'vendor/jdtls', to: 'jdtls', filter: ['**/*'] },
    { from: 'vendor/python', to: 'python', filter: ['**/*'] },
    { from: 'vendor/mingw', to: 'mingw', filter: ['**/*'] },
    { from: 'vendor/dotnet', to: 'dotnet', filter: ['**/*'] }
  ],
  win: { target: ['dir'], icon: `electron/icons/${role}.ico` }
};
