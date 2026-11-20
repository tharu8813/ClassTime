'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
function buildSandbox() {
  if (process.platform !== 'win32') throw new Error('Windows 실행 격리 도우미는 Windows에서 빌드하세요.');
  const root = path.resolve(__dirname, '..'), output = path.join(root, 'native-bin'); fs.mkdirSync(output, { recursive: true });
  const compiler = path.join(process.env.SystemRoot || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  const target = path.join(output, 'ClassTimeSandbox.exe');
  if (fs.existsSync(target) && fs.statSync(target).mtimeMs >= fs.statSync(path.join(root, 'native', 'ClassTimeSandbox.cs')).mtimeMs) return target;
  const result = spawnSync(compiler, ['/nologo', '/target:exe', '/platform:x64', '/optimize+', '/reference:System.Web.Extensions.dll', `/out:${target}`, path.join(root, 'native', 'ClassTimeSandbox.cs')], { windowsHide: true, encoding: 'utf8' });
  if (result.error || result.status !== 0) throw new Error(result.error?.message || result.stdout || result.stderr);
  return target;
}
if (require.main === module) { try { console.log(buildSandbox()); } catch (error) { console.error(error.message); process.exitCode = 1; } }
module.exports = { buildSandbox };
