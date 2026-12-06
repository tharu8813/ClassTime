'use strict';
// Verify a pinned, deliberately limited cross-phase source snapshot. Never merge or push refs.
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { spawnSync } = require('node:child_process');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const MAX = 64 * 1024 * 1024;
const [base, p1, p2, p4, p6, p7] = process.argv.slice(2);
const refs = [base,p1,p2,p4,p6,p7];
if (refs.some(x => !/^[a-f0-9]{40}$/.test(x || ''))) throw new Error('Supply six exact commit SHAs: base, P1, P2, P4, P6, P7');
function run(cmd,args,opts={}) {
  const r = spawnSync(cmd,args,{cwd:root,maxBuffer:MAX,...opts});
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(cmd+' '+args[0]+': '+String(r.stderr || '').trim()+' (exit '+r.status+')');
  return r.stdout;
}
const git = (...args) => run('git',args);
const show = (ref,file) => git('show',ref+':'+file);
const temp = fs.mkdtempSync(path.join(os.tmpdir(),'classtime-qa-pinned-'));
function write(file,bytes) {
  const dest = path.join(temp,file);
  fs.mkdirSync(path.dirname(dest),{recursive:true}); fs.writeFileSync(dest,bytes);
}
function copy(ref,file,dest=file) { write(dest,show(ref,file)); }
function replaceOnce(text,old,next) {
  assert.equal(text.split(old).length,2,'expected one exact source match: '+old);
  return text.replace(old,next);
}
function mergePreview(file,a,b) {
  const files = ['left','base','right'].map((n,i) => {
    const p = path.join(temp,'.merge-'+n);
    fs.writeFileSync(p,show([a,base,b][i],file)); return p;
  });
  const r = spawnSync('git',['merge-file','--stdout','--diff3',...files],{cwd:root,maxBuffer:MAX});
  if (r.error) throw r.error;
  if (r.status === null || r.status < 0 || r.status > 127 || r.stderr.length) throw new Error('merge-file: '+String(r.stderr));
  console.log(JSON.stringify({file,status:r.status===0?'text-clean':'conflict',hunks:r.status}));
  return r;
}
try {
  for (const ref of refs) assert.equal(git('rev-parse','--verify',ref+'^{commit}').toString().trim(),ref);
  console.log(JSON.stringify({baseline:base,phase1:p1,phase2:p2,phase4:p4,phase6:p6,phase7:p7}));
  const archive = git('archive',base,'src/shared','electron/native-dialogs.cjs');
  run('tar',['-xf','-','-C',temp],{input:archive});
  const menu = 'src/shared/context-menu.mjs', original = show(base,menu).toString('utf8');
  const a = show(p1,menu).toString('utf8'), b = show(p4,menu).toString('utf8');
  const simple = '    if (event.isComposing) return;';
  const guard = '    if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;';
  const oldOpen = original.split('\n').find(l=>l.includes('if (event.defaultPrevented || event.target'));
  const newOpen = b.split('\n').find(l=>l.includes('if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.target'));
  assert.ok(oldOpen && newOpen);
  // Fail closed if Phase 4 changes anything other than these two known guards.
  const expected = replaceOnce(replaceOnce(original,"  menu.addEventListener('keydown', event => {\n","  menu.addEventListener('keydown', event => {\n"+guard+'\n'),oldOpen,newOpen);
  assert.equal(b,expected,'Phase 4 menu has new changes: review candidate before testing');
  mergePreview(menu,p1,p4);
  write(menu,replaceOnce(replaceOnce(a,simple,guard),oldOpen,newOpen));
  copy(p1,'src/shared/dom.mjs'); copy(p1,'src/shared/icons.mjs');
  for (const name of ['project-tree-actions.mjs','project-move.mjs','project-path-actions.mjs','file-types.mjs']) copy(p4,'src/shared/'+name);
  const css = 'src/styles/settings-and-base.css';
  const cssResult = mergePreview(css,p1,p6);
  assert.equal(cssResult.status,0,'Settings CSS requires explicit review');
  for (const file of ['src/shared/student-submission-summary.mjs','tests/student-submission-summary.test.cjs']) {
    const u=show(p2,file), v=show(p7,file);
    assert.ok(u.equals(v),file+' differs between Phase 2 and Phase 7');
    mergePreview(file,p2,p7); write(file,u);
  }
  const contextTest='tests/context-menu.test.cjs';
  mergePreview(contextTest,p1,p4);
  // Preserve both suites without overwriting either (duplicate baseline tests are intentional).
  copy(p1,contextTest,'tests/context-menu-phase1.test.cjs');
  copy(p4,contextTest,'tests/context-menu-phase4.test.cjs');
  write('scripts/qa-phase8-cross-phase.test.cjs',fs.readFileSync(path.join(root,'scripts/qa-phase8-cross-phase.test.cjs')));
  const tests=['tests/context-menu-phase1.test.cjs','tests/context-menu-phase4.test.cjs','tests/student-submission-summary.test.cjs','scripts/qa-phase8-cross-phase.test.cjs'];
  const result=spawnSync(process.execPath,['--test',...tests],{cwd:temp,stdio:'inherit'});
  if(result.error) throw result.error;
  if(result.status!==0) throw new Error('Pinned subset tests failed (exit '+result.status+')');
  console.log('Pinned subset tests PASS. Not a full application integration, GUI, or release approval.');
} finally { fs.rmSync(temp,{recursive:true,force:true}); }
