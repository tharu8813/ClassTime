'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {lockPackaging,verifyPackagedRole}=require('../scripts/package-role-security.cjs');
const {canServeAppResource}=require('../electron/app-page.cjs');
const {guardTeacherIpc}=require('../electron/ipc-security.cjs');
test('packaging refuses concurrent builds and releases its own lock',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'ct-role-lock-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const unlock=lockPackaging(root);
 try{assert.throws(()=>lockPackaging(root),/패키징 작업/);}finally{unlock();}
 const next=lockPackaging(root);next();next();
});
test('actual ASAR role marker is checked before packaging installer',async t=>{
 const asar=require(require.resolve('@electron/asar',{paths:[path.dirname(require.resolve('app-builder-lib'))]}));
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'ct-role-asar-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const source=path.join(root,'source'),archive=path.join(root,'app.asar');
 for(const file of ['electron/main.cjs','electron/role.cjs','electron/preload.cjs','dist/src/student.html','dist/src/teacher.html']){
   const target=path.join(source,file);fs.mkdirSync(path.dirname(target),{recursive:true});fs.writeFileSync(target,'fixture');
 }
 fs.writeFileSync(path.join(source,'electron/build-role.json'),JSON.stringify({role:'student'}));
 await asar.createPackage(source,archive);
 assert.equal(verifyPackagedRole(archive,'student',asar.extractFile),'student');
 assert.throws(()=>verifyPackagedRole(archive,'teacher',asar.extractFile),/역할 불일치/);
});
test('student scheme cannot serve teacher HTML but teacher preview can serve student HTML',()=>{
 const root=path.resolve('dist');
 assert.equal(canServeAppResource('student',root,path.join(root,'src','TEACHER.HTML')),false);
 assert.equal(canServeAppResource('student',root,path.join(root,'src','student.html')),true);
 assert.equal(canServeAppResource('teacher',root,path.join(root,'src','student.html')),true);
 assert.equal(canServeAppResource('teacher',root,path.join(root,'src','teacher.html')),true);
});
test('one-shot IPC uses the same page/role checks, event listeners are rejected',()=>{
 const handlers=new Map(),ipc={handleOnce:(channel,handler)=>handlers.set(channel,handler)};
 const frame={url:'classtime://app/src/student.html'},sender={mainFrame:frame};
 const pages=new WeakMap([[sender,'student']]),trusted=new WeakSet();
 const guarded=guardTeacherIpc(ipc,'student',trusted,pages);
 guarded.handleOnce('teacher:gradebook',()=>{throw Error('must not execute');});
 assert.throws(()=>handlers.get('teacher:gradebook')({sender,senderFrame:frame}),/승인된 창/);
 guarded.handleOnce('student:current',()=>42);
 assert.equal(handlers.get('student:current')({sender,senderFrame:frame}),42);
 assert.throws(()=>handlers.get('student:current')({sender,senderFrame:{url:frame.url}}),/최상위/);
 assert.throws(()=>guarded.on('teacher:gradebook',()=>{}),/보호된 IPC/);
});
