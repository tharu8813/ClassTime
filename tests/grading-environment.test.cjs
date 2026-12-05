'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {hashFile,captureEnvironment,captureDeploymentEnvironments}=require('../core/grading-environment.cjs');
const {createWorkspace}=require('../core/workspace.cjs');
test('교사 실행 환경 지문은 설치 위치가 아니라 실제 JDK 파일 내용에 따라 바뀐다',async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'ct-grading-fingerprint-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 const make=async(name)=>{
 const root=path.join(dir,name),bin=path.join(root,'bin'),lib=path.join(root,'lib');await fs.mkdir(bin,{recursive:true});await fs.mkdir(lib);
 for(const n of ['java','javac'])await fs.writeFile(path.join(bin,n+(process.platform==='win32'?'.exe':'')),n);
 await fs.writeFile(path.join(root,'release'),'JAVA_VERSION="21"\n');await fs.writeFile(path.join(lib,'modules'),'module-v1');return root;
 };
 const root=await make('a'),second=await make('b');
 const w=createWorkspace(),lesson={id:'l',title:'수업',settings:{},problems:[]},problem={id:'p',type:'console',settings:{},tests:[],libraryIds:[]};
 lesson.problems.push(problem);w.lessons.push(lesson);
 const opts={workspace:w,lesson,problem,settings:{language:'java'}};
 const first=await captureEnvironment({...opts,toolchains:{jdk:root}});
 const same=await captureEnvironment({...opts,toolchains:{jdk:second}});
 assert.equal(first.fingerprint,same.fingerprint);
 await fs.writeFile(path.join(second,'lib','modules'),'module-v2');
 const changed=await captureEnvironment({...opts,toolchains:{jdk:second}});
 assert.notEqual(first.fingerprint,changed.fingerprint);assert.ok(!JSON.stringify(first).includes(root));
 const records=await captureDeploymentEnvironments(w,{},{capture:async()=>{throw Error('not installed')}});
 assert.equal(records.p.status,'unavailable');
});
