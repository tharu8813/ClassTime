const fs = require('node:fs'), path = require('node:path');
if (process.platform === 'win32') {
  const source = path.resolve(__dirname, '..', 'native', 'ClassTimeSandbox.cs'), binary = path.resolve(__dirname, '..', 'native-bin', 'ClassTimeSandbox.exe');
  if (!fs.existsSync(binary) || fs.statSync(binary).mtimeMs < fs.statSync(source).mtimeMs) require('./build-sandbox.cjs').buildSandbox();
}
