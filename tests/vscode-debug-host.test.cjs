'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs');const path=require('node:path');
const {isClassTimePage}=require('../scripts/vscode-debug-host.cjs');const {ports,stateFile,BUILD_LOCK_PORT}=require('../scripts/vscode-debug-session.cjs');
const root=path.resolve(__dirname,'..');const read=name=>JSON.parse(fs.readFileSync(path.join(root,'.vscode',name),'utf8'));
test('role-specific page targets',()=>{const page=role=>({type:'page',url:`classtime://app/src/${role}.html`,webSocketDebuggerUrl:'ws://127.0.0.1/devtools/page/id'});assert.equal(isClassTimePage(page('student'),'student'),true);assert.equal(isClassTimePage(page('teacher'),'teacher'),true);assert.equal(isClassTimePage(page('student'),'teacher'),false);assert.equal(isClassTimePage({...page('student'),type:'other'},'student'),false);assert.equal(isClassTimePage({...page('student'),webSocketDebuggerUrl:null},'student'),false);});
test('separate ports, state, prelaunch and cleanup',()=>{const launch=read('launch.json'),{tasks}=read('tasks.json');const all=[...Object.values(ports('student')),...Object.values(ports('teacher')),BUILD_LOCK_PORT];assert.equal(new Set(all).size,all.length);assert.notEqual(stateFile('student'),stateFile('teacher'));assert.throws(()=>ports('other'));for(const [i,role] of ['student','teacher'].entries()){const c=launch.compounds[i];assert.equal(c.stopAll,true);assert.equal(c.postDebugTask,undefined);const [main,renderer]=c.configurations.map(n=>launch.configurations.find(x=>x.name===n));assert.equal(main.port,ports(role).main);assert.equal(renderer.port,ports(role).renderer);assert.equal(main.type,'pwa-node');assert.equal(renderer.type,'pwa-chrome');assert.ok(main.presentation.hidden&&renderer.presentation.hidden);const start=tasks.find(t=>t.label===c.preLaunchTask),stop=tasks.find(t=>t.label===main.postDebugTask);assert.deepEqual(start.args,['scripts/vscode-debug-host.cjs',role]);assert.deepEqual(stop.args,['scripts/vscode-debug-stop.cjs',role]);assert.equal(start.isBackground,true);assert.equal(start.problemMatcher.background.endsPattern,'^CLASSTIME_DEBUG_READY$');assert.equal(start.problemMatcher.pattern.kind,'file');assert.equal(renderer.sourceMapPathOverrides['classtime://app/src/*'],'${workspaceFolder}/src/*');assert.ok(renderer.resolveSourceMapLocations.includes('classtime://**'));assert.ok(renderer.resolveSourceMapLocations.includes('${workspaceFolder}/**'));}});
test('portable npm tasks and explicit test runner',()=>{const launch=read('launch.json'),{tasks}=read('tasks.json');assert.deepEqual(tasks.filter(t=>!t.hide).map(t=>[t.type,t.script]),[['npm','test'],['npm','build:ui']]);const debug=launch.configurations.find(c=>!c.presentation?.hidden);assert.ok(debug.runtimeArgs[0].endsWith('/scripts/vscode-debug-tests.cjs'));assert.equal(debug.program,undefined);assert.equal(debug.autoAttachChildProcesses,true);});
test('current file associations and build outputs visible',()=>{const s=read('settings.json');assert.deepEqual(Object.keys(s['files.associations']).sort(),['*.classresult','*.classtime','*.classworkspace']);assert.deepEqual(s['files.exclude'],{'**/node_modules':true});});
test('debug launch uses the dev:online server profile and data folder',()=>{
 // Before: the VS Code launch passed no CLASSTIME_* variables, so sign-in was hidden.
 const os=require('node:os');const {debugLaunch}=require('../scripts/vscode-debug-host.cjs');const {ENV_NAMES}=require('../electron/cloud/config.cjs');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ct-vscode-debug-'));
 try{
  const file=path.join(dir,'p.json'),data=path.join(dir,'data');
  const endpoints={apiBaseUrl:'https://api.example.test',supabaseUrl:'https://auth.example.test',publishableKey:'sb_publishable_example_only_000000',webAccountUrl:'https://account.example.test'};
  const env={CLASSTIME_DEV_PROFILE:file,CLASSTIME_DEV_DATA:data,KEEP:'1'};
  const offline=debugLaunch('student',env);
  assert.equal(offline.online,false);assert.deepEqual(offline.args,[]);assert.equal(offline.env[ENV_NAMES.apiBaseUrl],undefined);assert.equal(offline.env.KEEP,'1');assert.equal(offline.env.ELECTRON_ENABLE_LOGGING,'1');
  fs.writeFileSync(file,JSON.stringify({profile:'private-classroom',endpoints}));
  const online=debugLaunch('teacher',env);
  assert.equal(online.online,true);
  for(const [key,name] of Object.entries(ENV_NAMES))assert.equal(online.env[name],endpoints[key]);
  // Its own folder: sharing dev:online's would trip the student single-instance lock and share a rotating login.
  assert.deepEqual(online.args,[`--classtime-data=${path.join(data,'teacher-vscode')}`]);assert.equal(online.env.KEEP,'1');
  fs.writeFileSync(file,JSON.stringify({profile:'private-classroom',endpoints:{...endpoints,publishableKey:'sb_secret_xxxxxxxxxxxx'}}));
  assert.throws(()=>debugLaunch('student',env));
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
