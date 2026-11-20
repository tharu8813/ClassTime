const role = process.env.CLASSTIME_APP === 'teacher' ? 'teacher' : 'student';
const teacher = role === 'teacher';
module.exports = {
  appId: teacher ? 'edu.classtime.teacher' : 'edu.classtime.student',
  productName: teacher ? 'ClassTime Editor' : 'ClassTime Student',
  executableName: teacher ? 'ClassTime Editor' : 'ClassTime Student',
  directories: { output: `release/${role}` },
  asar: true,
  files: ['electron/**/*', 'core/**/*', 'dist/**/*', 'package.json'],
  extraResources: teacher ? [{ from: 'vendor/jdk', to: 'jdk', filter: ['**/*'] }, { from: 'native-bin', to: 'native', filter: ['*.exe'] }, { from: 'vendor/junit', to: 'junit', filter: ['**/*'] }] : [
    { from: 'vendor/junit', to: 'junit', filter: ['**/*'] },
    { from: 'native-bin', to: 'native', filter: ['*.exe'] },
    { from: 'vendor/jdk', to: 'jdk', filter: ['**/*'] },
    { from: 'vendor/jdtls', to: 'jdtls', filter: ['**/*'] },
    { from: 'vendor/python', to: 'python', filter: ['**/*'] },
    { from: 'vendor/mingw', to: 'mingw', filter: ['**/*'] },
    { from: 'vendor/dotnet', to: 'dotnet', filter: ['**/*'] }
  ],
  win: { target: ['nsis'], signAndEditExecutable: false },
  nsis: { oneClick: false, allowToChangeInstallationDirectory: true }
};
