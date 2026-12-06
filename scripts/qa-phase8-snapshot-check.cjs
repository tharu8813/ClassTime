'use strict';
// Assemble a disposable full source snapshot from exact commits. No git merge, ref writes, or publication.
const fs=require('node:fs'), os=require('node:os'), path=require('node:path');
const {spawnSync}=require('node:child_process');
const assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..'), MAX=256*1024*1024;
function run(cmd,args,opts={}) {
  const r=spawnSync(cmd,args,{cwd:root,maxBuffer:MAX,...opts});
  if(r.error) throw r.error;
  if(r.status!==0) throw new Error(cmd+' '+args[0]+': '+String(r.stderr||'').trim()+' (exit '+r.status+')');
  return r.stdout;
}
const git=(...args)=>run('git',args);
const show=(ref,file)=>git('show',ref+':'+file);
const sha=(ref,file)=>git('rev-parse','--verify',ref+':'+file).toString().trim();
const guards={
  'src/shared/command-palette.mjs':['796fc14aa56ccaa08f5857b8c51767b1bb76326b','0d2106ae484fdab300063036f5e6e09d0ba64114','4e1e3a17fc2e33096dd26845eca05eedffa4102e'],
  'src/shared/context-menu.mjs':['935bb0cae4e3d56643a084bf42a28929cb6a0a0c','0232b1d259eedce70cc5491b4b52a4b2dc12e84d','7b07ab04ca019dbb84c59c780fac17e6bb7bfef6'],
  'tests/context-menu.test.cjs':['0c27715c5aa0f650827e09c101559c9ba5c11248','8244087ad569a67f594536b87b87062db6c40cd6','257ae9255ff2897cc7f8016039aa6b551927efb1'],
  'tests/ide-shell.test.cjs':['164def2d41748609d46469cb7e23fdcb9125005f','ca379b9873f0b722c3ee22a09d57efe5b0700e63','89fd1125968f8b19e987a71fd175ea88a3c3ffef'],
  'src/styles/commands.css':['001ea4e65e067a787084ef09f8acd7fb81729704','4d26517ea7fb9543b206cc98927abbd453a8da5f','00d33a2ade8e47d434be2a171552b0c59ed723b2'],
  'src/styles/ide-frame.css':['84f03e4d82ee7086fd070e896d679124836ae54c','fdc3226723226cec4c4ba8b67fd88d13f68f121a','d0efaae55aaf2658fc911ca8a9241368421e0b89']
};
function replaceOnce(s,old,next) {assert.equal(s.split(old).length,2,'expected one source match: '+old);return s.replace(old,next);}
function resolveKnown(file,base,owners) {
  assert.deepEqual(owners.map(x=>x.phase),[1,4],'unknown owners for '+file);
  const refs=[base,...owners.map(x=>x.ref)];
  assert.deepEqual(refs.map(ref=>sha(ref,file)),guards[file],'source changed: manual review required: '+file);
  const [original,a,b]=refs.map(ref=>show(ref,file).toString('utf8'));
  if(file==='src/shared/command-palette.mjs') {
    // Phase 1 already incorporates Phase 4's selection preservation, disabled navigation
    // and preventScroll focus restoration; adds explicit close and ARIA state.
    // Preserve the new Phase 4 command revision and stale-row guards as well.
    let result=replaceOnce(a,'recent = readRecent(), previousFocus = null;','recent = readRecent(), previousFocus = null, commandRevision = 0;');
    result=replaceOnce(result,"row.addEventListener('click', () => run(index));","row.addEventListener('click', () => { if (matches[index] === command) run(index); });");
    result=replaceOnce(result,`    if (!command || isCommandDisabled(command)) { highlight(); return; }
    recent = [commandId(command), ...recent.filter(id => id !== commandId(command))].slice(0, RECENT_LIMIT);
    writeRecent(recent);
    close();
    Promise.resolve().then(() => { if (!isCommandDisabled(command)) return command.run(); }).catch(showError);`,`    if (overlay.hidden || !command) return;
    if (isCommandDisabled(command)) { highlight(); return; }
    const revision = commandRevision;
    close();
    Promise.resolve().then(() => {
      if (revision !== commandRevision || isCommandDisabled(command)) return;
      recent = [commandId(command), ...recent.filter(id => id !== commandId(command))].slice(0, RECENT_LIMIT);
      writeRecent(recent);
      return command.run();
    }).catch(showError);`);
    const oldGuard='if (event.isComposing || event.keyCode === 229) return;';
    assert.equal(result.split(oldGuard).length,3);
    result=result.replaceAll(oldGuard,'if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;');
    result=replaceOnce(result,'setCommands(next) { commands =','setCommands(next) { commandRevision++; commands =');
    return Buffer.from(result);
  }
  if(file==='src/shared/context-menu.mjs') {
    const oldOpen=original.split('\n').find(l=>l.includes('if (event.defaultPrevented || event.target'));
    const newOpen=b.split('\n').find(l=>l.includes('if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.target'));
    assert.ok(oldOpen&&newOpen);
    return Buffer.from(replaceOnce(replaceOnce(a,'    if (event.isComposing) return;','    if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;'),oldOpen,newOpen));
  }
  if(file==='src/styles/commands.css') {
    assert.ok(b.startsWith(original),'Phase 4 CSS changes not append-only');
    // Keep both compact viewport rules, with Phase 1 tokens winning at <=440px.
    const anchor='\n@media (max-height: 440px) {';
    return Buffer.from(replaceOnce(a,anchor,b.slice(original.length)+anchor));
  }
  if(file==='src/styles/ide-frame.css') {
    let result=replaceOnce(a,'  min-width: 250px; padding: var(--menu-padding);','  min-width: min(250px, calc(100vw - 8px)); max-width: calc(100vw - 8px);\n  max-height: calc(100vh - 43px); overflow: auto; overscroll-behavior: contain; padding: var(--menu-padding);');
    result=replaceOnce(result,'.ide-menu-separator { height: 1px;', '.ide-menu-item { flex: none; }\n.ide-menu-label { min-width: 0; overflow-wrap: anywhere; }\n.ide-menu-shortcut { flex: none; }\n.ide-menu-separator { height: 1px;');
    const tail=b.indexOf('/* Shared IDE chrome only:');
    assert.ok(tail>=0);
    return Buffer.from(result+'\n'+b.slice(tail));
  }
  assert.ok(b.startsWith(original),'Phase 4 test changes not append-only');
  return Buffer.from(a+b.slice(original.length)); // keep Phase 1 assertions and append Phase 4 additions
}
function fileMode(ref,file) {
  const entry=git('ls-tree',ref,'--',file).toString();
  const match=/^(100644|100755) blob [0-9a-f]{40}\t/.exec(entry);
  assert.ok(match,'non-regular or missing file: '+file);return match[1];
}
function assemble(out,base,refs) {
  assert.equal(refs.length,7);
  for(const ref of [base,...refs]) {
    assert.match(ref,/^[a-f0-9]{40}$/);assert.equal(git('rev-parse','--verify',ref+'^{commit}').toString().trim(),ref);
  }
  assert.ok(!fs.existsSync(out),'output must not exist');
  const groups=new Map();
  for(const [i,ref] of refs.entries()) {
    const list=git('diff','--name-status','--no-renames','-z',base,ref,'--').toString().split('\0').filter(Boolean);
    assert.equal(list.length%2,0);
    for(let j=0;j<list.length;j+=2) {
      const [status,file]=list.slice(j,j+2);
      assert.ok(['A','M'].includes(status),'unsupported change: '+status+' '+file);
      assert.ok(!path.isAbsolute(file)&&!file.split('/').includes('..')&&!file.includes('\\'),'unsafe path');
      if(!groups.has(file))groups.set(file,[]);
      groups.get(file).push({phase:i+1,ref,status,mode:fileMode(ref,file)});
    }
  }
  fs.mkdirSync(out,{recursive:true});
  run('tar',['-xf','-','-C',out],{input:git('archive',base)});
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'classtime-phase8-merge-'));
  const records=[];
  try {
    for(const [file,owners] of groups) {
      const values=owners.map(x=>show(x.ref,file));
      assert.ok(owners.every(x=>x.mode===owners[0].mode),'file mode conflict: '+file);
      let bytes=values[0], method='single', hunks=0;
      if(owners.length>1) {
        if(values.every(x=>x.equals(bytes))) method='identical';
        else {
          assert.equal(owners.length,2,'unsupported multiway conflict');
          assert.ok(owners.every(x=>x.status==='M'),'overlapping additions need review');
          const original=show(base,file);
          const files=['left','base','right'].map((n,i)=>{const p=path.join(tmp,n);fs.writeFileSync(p,[values[0],original,values[1]][i]);return p;});
          const r=spawnSync('git',['merge-file','--stdout','--diff3',...files],{cwd:root,maxBuffer:MAX});
          if(r.error)throw r.error;
          if(r.status===null||r.status<0||r.status>127||r.stderr.length)throw new Error('merge-file: '+String(r.stderr));
          hunks=r.status;
          if(hunks===0 && !['src/styles/commands.css','src/styles/ide-frame.css'].includes(file)) {bytes=r.stdout;method='text-clean';}
          else {assert.ok(guards[file],'unreviewed conflict '+file);bytes=resolveKnown(file,base,owners);method='reviewed-resolution';}
        }
      }
      const dest=path.join(out,file);
      fs.mkdirSync(path.dirname(dest),{recursive:true});fs.writeFileSync(dest,bytes);
      fs.chmodSync(dest,owners[0].mode==='100755'?0o755:0o644);
      records.push({file,phases:owners.map(x=>x.phase),method,hunks});
      if(owners.length>1)console.log(JSON.stringify(records.at(-1)));
    }
    const qa='scripts/qa-phase8-cross-phase.test.cjs';
    fs.copyFileSync(path.join(root,qa),path.join(out,qa));
    fs.copyFileSync(path.join(root,'scripts/qa-phase8-capture.cjs'),path.join(out,'scripts/qa-phase8-capture.cjs'));
    const tests=[...records.map(x=>x.file).filter(x=>/^tests\/.*\.test\.cjs$/.test(x)),qa].sort();
    fs.writeFileSync(path.join(out,'phase8-snapshot.json'),JSON.stringify({base,refs,records,tests},null,2));
    console.log(JSON.stringify({unique:records.length,overlaps:records.filter(x=>x.phases.length>1).length,reviewed:records.filter(x=>x.method==='reviewed-resolution').length,targetedTests:tests.length}));
  } finally {fs.rmSync(tmp,{recursive:true,force:true});}
}
const [mode,dir,base,...refs]=process.argv.slice(2);
assert.ok(dir,'snapshot directory required');const out=path.resolve(dir);
if(mode==='assemble') assemble(out,base,refs);
else if(mode==='test') {
  const {tests}=JSON.parse(fs.readFileSync(path.join(out,'phase8-snapshot.json'),'utf8'));
  assert.ok(tests.length>1&&tests.every(x=>/^(tests\/.*\.test\.cjs|scripts\/qa-phase8-cross-phase\.test\.cjs)$/.test(x)));
  const result=spawnSync(process.execPath,['--test','--test-concurrency='+(process.platform==='win32'?'1':'2'),...tests],{cwd:out,stdio:'inherit'});
  if(result.error)throw result.error;
  if(result.status!==0)throw new Error('Targeted integrated tests failed: '+result.status);
} else throw new Error('Usage: assemble <new directory> <base> <P1> ... <P7> | test <directory>');
