'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os'), path = require('node:path');
const { readRegularFile, projectPath } = require('../core/file-security.cjs');
const { materializeProject } = require('../core/external-ide/project.cjs');
async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),'ct-files-test-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  return dir;
}
test('bounded regular file read preserves data and refuses directories and oversized files',async t=>{
  const dir=await fixture(t), file=path.join(dir,'test');
  await fs.writeFile(file,Buffer.from([0,1,255]));
  assert.deepEqual(await readRegularFile(file,3),Buffer.from([0,1,255]));
  await assert.rejects(readRegularFile(file,2),/크기 제한/);
  await assert.rejects(readRegularFile(dir,100),/일반 파일/);
});
test('project path rejects symlink/junction, hard link and traversal, and does not write outside root',async t=>{
  const dir=await fixture(t), root=path.join(dir,'project'), outside=path.join(dir,'outside');
  await fs.mkdir(root); await fs.mkdir(outside);
  await fs.writeFile(path.join(outside,'secret.txt'),'unchanged');
  await fs.symlink(outside,path.join(root,'linked'),process.platform==='win32'?'junction':'dir');
  await assert.rejects(projectPath(root,'linked/secret.txt'),/링크/);
  await assert.rejects(projectPath(root,'linked/new/deep/file.txt'),/링크/);
  await assert.rejects(materializeProject({files:[{path:'linked/new.txt',data:'no'}],open:'linked/new.txt'},root),/링크/);
  await fs.link(path.join(outside,'secret.txt'),path.join(root,'hard.txt'));
  await assert.rejects(projectPath(root,'hard.txt'),/링크/);
  await assert.rejects(projectPath(root,'../outside/secret.txt'),/경로/);
  assert.equal(await fs.readFile(path.join(outside,'secret.txt'),'utf8'),'unchanged');
  assert.deepEqual(await fs.readdir(outside),['secret.txt']);
  const safe=await projectPath(root,'src/normal.txt'); await fs.writeFile(safe,'yes');
  assert.equal(await fs.readFile(path.join(root,'src','normal.txt'),'utf8'),'yes');
});
