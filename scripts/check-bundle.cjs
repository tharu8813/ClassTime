'use strict';
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..', 'vendor/jdk/bin');
const executables = process.platform === 'win32' ? ['java.exe', 'javac.exe'] : ['java', 'javac'];
const missing = executables.filter(name => !fs.existsSync(path.join(root, name)));
if (missing.length) {
  console.error('오프라인 배포 중단: vendor/jdk/bin에 Java JDK 실행 파일이 없습니다:', missing.join(', '));
  process.exit(1);
}
console.log('번들용 JDK 파일 확인 완료:', root);
