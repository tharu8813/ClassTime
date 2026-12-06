'use strict';
// Windows Job containment, not a filesystem/network sandbox. The CLI needs its
// signed-in user profile. Never run an uncontained Windows CLI as a fallback.
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { readRegularFile } = require('../file-security.cjs');
const { createHostMetadata } = require('../temp-recovery.cjs');

function helperPath() {
  const bundled = process.resourcesPath && path.join(process.resourcesPath,'native','ClassTimeSandbox.exe');
  return bundled && fsSync.existsSync(bundled) ? bundled : path.resolve(__dirname,'../../native-bin/ClassTimeSandbox.exe');
}
function safeWindowsPath(value) {
  return typeof value === 'string' && /^[A-Za-z]:\\/.test(value) && !/[%!&|<>^"\x00-\x1f]/.test(value) && !value.slice(2).includes(':');
}
// Search only absolute PATH entries, never the working directory, and never invoke
// where.exe from the caller's current directory. .cmd is the normal npm launcher.
function resolveWindowsCli(command, env = process.env, file = fsSync.statSync) {
  if (!/^[a-z][a-z0-9-]*$/.test(command)) throw new Error('잘못된 CLI 실행 이름입니다.');
  const search = Object.entries(env).find(([k])=>k.toLowerCase()==='path')?.[1] || '';
  for (const directory of search.split(';').map(s=>s.trim().replace(/^"|"$/g,''))) {
    if (!safeWindowsPath(directory)) continue;
    for (const extension of ['.exe','.cmd']) {
      const candidate = path.win32.join(directory,command+extension);
      try { if (safeWindowsPath(candidate) && file(candidate).isFile()) return candidate; } catch {}
    }
  }
  return null;
}
function safeShimArgs(args) {
  // The model ID and flags are fixed by the CLI adapter. Prompt text never enters
  // the command line; reject every shell metacharacter, including percent expansion.
  return Array.isArray(args) && args.every(arg=>typeof arg==='string' && /^[\w.:/=-]*$/.test(arg));
}
async function prepareWindowsCli({command,args,workDir,env,helper=helperPath(),resolve=resolveWindowsCli,spawnProcess=spawn}) {
  if (!fsSync.existsSync(helper)) throw new Error('AI CLI 프로세스 보호 도우미가 없습니다. ClassTime을 다시 설치하세요.');
  const binary = resolve(command,env);
  if (!binary) throw new Error('설치된 AI CLI 실행 파일을 찾지 못했습니다.');
  const shim = /\.cmd$/i.test(binary) ? binary : null;
  if (!safeWindowsPath(binary) || !safeShimArgs(args)) throw new Error('안전하지 않은 AI CLI 실행 경로 또는 인수입니다.');
  const cmd = path.win32.join(env.SystemRoot || env.SYSTEMROOT || process.env.SystemRoot || 'C:\\Windows','System32','cmd.exe');
  if (shim && !safeWindowsPath(cmd)) throw new Error('Windows 명령 실행 경로 오류');
  const metadata = await createHostMetadata('ct-ai-host-');
  const request = path.join(metadata,'request.json'), status = path.join(metadata,'status.json'), cancel = path.join(metadata,'cancel');
  try {
    await fs.writeFile(request,JSON.stringify({
      binary:shim?cmd:binary,shim,args,cwd:workDir,roots:[path.win32.dirname(shim?cmd:binary)],
      language:'native',mode:'interactive',isolation:'job',ownerPid:process.pid,
      timeLimitMs:600000,memoryMb:4096,cancelFile:cancel
    }),{flag:'wx'});
  } catch(error) { await fs.rm(metadata,{recursive:true,force:true});throw error; }
  return {
    spawn:()=>spawnProcess(helper,['--ai-cli',request,status],{cwd:metadata,env,shell:false,windowsHide:true,stdio:['pipe','pipe','pipe']}),
    cancel:()=>fsSync.writeFileSync(cancel,'cancel',{flag:'w'}),
    async verify() {
      const result=JSON.parse((await readRegularFile(status,65536)).toString('utf8').replace(/^\uFEFF/,''));
      if (result.created!==true || result.isolation!=='job' || result.mode!=='ai-cli' || result.jobDrained!==true)
        throw new Error('AI CLI 프로세스 종료를 확인하지 못했습니다.');
      return result;
    },
    async cleanup() { await fs.rm(metadata,{recursive:true,force:true,maxRetries:3,retryDelay:100}); }
  };
}
module.exports={prepareWindowsCli,resolveWindowsCli,safeWindowsPath,safeShimArgs};
