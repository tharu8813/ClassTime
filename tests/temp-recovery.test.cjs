'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path'),os=require('node:os');
const {createHostMetadata,recoverHostMetadata,GRACE}=require('../core/temp-recovery.cjs');
async function fixture(t){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'ct-recovery-test-'));
 t.after(()=>fs.rm(root,{recursive:true,force:true}));
 return root;
}
async function metadata(root,prefix='ct-host-',extra={}){
 const dir=await createHostMetadata(prefix,root);
 await fs.writeFile(path.join(dir,'owner.json'),JSON.stringify({version:1,pid:123,createdAt:Date.now()-GRACE-10000,...extra}));
 await fs.writeFile(path.join(dir,'request.json'),'{}');
 await fs.writeFile(path.join(dir,'status.json'),JSON.stringify({created:true,jobDrained:true}));
 return dir;
}
test('startup removes only old, marked, completed host metadata from dead owners',async t=>{
 const root=await fixture(t);
 const old=await metadata(root),ai=await metadata(root,'ct-ai-host-');
 const live=await metadata(root,'ct-host-',{pid:456});
 const recent=await metadata(root,'ct-host-',{createdAt:Date.now()});
 const unknown=await fs.mkdtemp(path.join(root,'ct-host-'));
 const journal=await metadata(root);
 await fs.writeFile(path.join(journal,'recovery.jsonl'),'keep');
 const unfinished=await metadata(root);
 await fs.writeFile(path.join(unfinished,'status.json'),JSON.stringify({created:false}));
 const missing=await metadata(root);await fs.unlink(path.join(missing,'status.json'));
 const unexpected=await metadata(root);await fs.mkdir(path.join(unexpected,'user-project'));
 const actual=await recoverHostMetadata({root,gone:pid=>pid===123});
 assert.deepEqual(actual,{removed:2,retained:7});
 for(const dir of [old,ai])await assert.rejects(fs.stat(dir),{code:'ENOENT'});
 for(const dir of [live,recent,unknown,journal,unfinished,missing,unexpected])assert.ok((await fs.stat(dir)).isDirectory());
});
test('startup does not follow links or remove hardlinked files',async t=>{
 const root=await fixture(t),dir=await metadata(root);
 const outside=path.join(root,'private.txt');
 await fs.writeFile(outside,'preserve');
 await fs.unlink(path.join(dir,'request.json'));
 await fs.link(outside,path.join(dir,'request.json'));
 const outcome=await recoverHostMetadata({root,gone:()=>true});
 assert.equal(outcome.removed,0);
 assert.equal(await fs.readFile(outside,'utf8'),'preserve');
});
