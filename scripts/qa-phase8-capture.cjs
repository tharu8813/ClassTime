'use strict';
// Opt-in Windows development smoke capture. No packaged-app/debug bypass.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn, spawnSync } = require('node:child_process');
const { performance } = require('node:perf_hooks');
const root = path.resolve(__dirname, '..');
function pngSize(buffer) {
  const signature = Buffer.from([137,80,78,71,13,10,26,10]);
  if (buffer.length < 33 || !buffer.subarray(0,8).equals(signature) ||
      buffer.readUInt32BE(8) !== 13 || buffer.toString('ascii',12,16) !== 'IHDR') throw new Error('Invalid PNG header');
  const width = buffer.readUInt32BE(16), height = buffer.readUInt32BE(20);
  if (!width || !height) throw new Error('Invalid PNG dimensions');
  return { width, height };
}
async function capture(role, output, temp, electron) {
  const screenshot = path.join(output, role + '.png');
  const logPath = path.join(output, role + '.log');
  const profile = path.join(temp, role);
  const start = performance.now();
  const fd = fs.openSync(logPath, 'wx');
  let child;
  try {
    const env = { ...process.env, CLASSTIME_TOOLCHAINS: path.join(profile, 'toolchains'), CLASSTIME_CAPTURE_DELAY_MS: '5000' };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.NODE_OPTIONS;
    child = spawn(electron, ['.', '--' + role, '--classtime-data=' + path.join(profile,'data'),
      '--classtime-documents=' + path.join(profile,'documents'), '--capture=' + screenshot],
      { cwd: root, env, stdio: ['ignore', fd, fd], windowsHide: false });
    await new Promise((resolve,reject) => {
      const timer = setTimeout(() => {
        if (child.pid) spawnSync('taskkill', ['/F','/T','/PID',String(child.pid)], { stdio:'ignore', timeout:10000, windowsHide:true });
        reject(new Error(role + ' capture timed out'));
      }, 90000);
      child.once('error', error => { clearTimeout(timer); reject(error); });
      child.once('exit', (code, signal) => {
        clearTimeout(timer);
        if (code === 0) resolve(); else reject(new Error(role + ' exited: ' + (code ?? signal)));
      });
    });
    const log = fs.readFileSync(logPath,'utf8');
    if (!log.includes('[ClassTime] UI loaded') || !log.includes('[ClassTime] UI capture saved') || /\[renderer stopped\]|\[page load failed\]|\[ClassTime\] UI capture failed/.test(log))
      throw new Error(role + ' capture did not complete cleanly; see ' + logPath);
    if (log.split(/\r?\n/).some(line => line.includes('[renderer]'))) throw new Error(role + ' renderer reported an error; see ' + logPath);
    return { role, screenshot: path.basename(screenshot), log: path.basename(logPath),
      ...pngSize(fs.readFileSync(screenshot)), elapsedProcessMs: Math.round(performance.now()-start),
      rendererErrors: log.split(/\r?\n/).filter(line => line.includes('[renderer]')).length };
  } finally { fs.closeSync(fd); }
}
async function main() {
  if (process.platform !== 'win32') throw new Error('Run on an interactive Windows desktop or Windows GUI runner; no simulated pass.');
  if (!process.argv[2] || process.argv.length !== 3) throw new Error('Usage: node scripts/qa-phase8-capture.cjs <new-output-directory>');
  for (const role of ['student','teacher']) if (!fs.existsSync(path.join(root,'dist','src',role+'.html'))) throw new Error('Run npm run build:ui first');
  const electron = require('electron');
  const output = path.resolve(process.argv[2]);
  fs.mkdirSync(output, { recursive:false }); // Never overwrite previous evidence.
  const temp = fs.mkdtempSync(path.join(os.tmpdir(),'classtime-phase8-'));
  const results = [];
  try {
    for (const role of ['student','teacher']) {
      try { results.push({ status:'captured', ...await capture(role,output,temp,electron) }); }
      catch(error) { results.push({ role, status:'failed', error:error.message }); process.exitCode=1; }
    }
  } finally {
    fs.writeFileSync(path.join(output,'report.json'), JSON.stringify({ platform:process.platform,
      captureDelayMs:5000, limitations:'Fresh-profile capture only. Not a visual pass or startup latency measurement. Inspect PNGs and logs manually.',
      results },null,2));
    // Preserve profiles if a capture failed; do not delete a potentially running app's files.
    if (!process.exitCode) fs.rmSync(temp,{recursive:true,force:true});
    else console.error('Temporary QA profiles retained: ' + temp);
  }
  console.log('Evidence: ' + output);
}
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode=1; });
module.exports = { pngSize };
