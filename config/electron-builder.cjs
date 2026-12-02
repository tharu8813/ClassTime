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
  files: ['electron/**/*', 'core/**/*', 'dist/**/*', 'package.json'],
  extraResources: [
    { from: 'THIRD_PARTY_NOTICES.md', to: 'THIRD_PARTY_NOTICES.md' },
    { from: 'node_modules', to: 'licenses/npm', filter: npmNotices },
    { from: 'vendor/junit', to: 'junit', filter: ['**/*'] },
    { from: 'native-bin', to: 'native', filter: ['*.exe'] },
    { from: 'vendor/jdk', to: 'jdk', filter: ['**/*', '!.classtime-ready'] },
    ...(teacher ? [] : [
      { from: 'vendor/jdtls', to: 'jdtls', filter: ['**/*'] },
      { from: 'vendor/python', to: 'python', filter: ['**/*'] },
      { from: 'vendor/mingw', to: 'mingw', filter: ['**/*'] },
      { from: 'vendor/dotnet', to: 'dotnet', filter: ['**/*'] }
    ])
  ],
  win: { target: ['dir'], icon: `electron/icons/${role}.ico` }
};
