'use strict';
// Test-only Chromium driver; not ClassTime's production Electron entrypoint.
const {app,BrowserWindow,session}=require('electron');
const readline=require('node:readline');
const assert=require('node:assert/strict');
if(process.env.GITHUB_ACTIONS!=='true'||process.env.CLASSTIME_BROWSER_REVIEW!=='1'||!process.env.CLASSTIME_REVIEW_PROFILE)process.exit(1);
app.setPath('userData',process.env.CLASSTIME_REVIEW_PROFILE);
const lines=readline.createInterface({input:process.stdin,crlfDelay:Infinity})[Symbol.asyncIterator]();
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
let stage='setup';
async function until(win,expression){
 for(let i=0;i<100;i++){
  if(await win.webContents.executeJavaScript(expression))return;
  await delay(100);
 }
 throw Error('UI state timeout');
}
async function run(){
 const input=JSON.parse((await lines.next()).value);
 const origin=new URL(input.origin);
 assert.match(origin.origin,/^http:\/\/127\.0\.0\.1:\d+$/);
 assert.equal(origin.href,origin.origin+'/');
 assert.match(input.email,/@example\.invalid$/);
 const partition='review-'+require('node:crypto').randomUUID();
 const isolated=session.fromPartition(partition);
 isolated.setPermissionRequestHandler((_wc,_permission,callback)=>callback(false));
 const sdk='https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.0/dist/umd/supabase.js';
 isolated.webRequest.onBeforeRequest({urls:['<all_urls>']},(details,cb)=>{
  if(details.url===sdk)return cb({redirectURL:origin.origin+'/__review/sdk.js'});
  try{if(new URL(details.url).origin===origin.origin)return cb({});}catch{}
  cb({cancel:true});
 });
 const win=new BrowserWindow({show:false,webPreferences:{partition,contextIsolation:true,nodeIntegration:false,sandbox:true,backgroundThrottling:false}});
 win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
 win.webContents.on('will-navigate',(event,url)=>{if(new URL(url).origin!==origin.origin)event.preventDefault();});
 try{
  stage='load';
  await win.loadURL(origin.origin+'/account/teacher/');
  await until(win,"!document.querySelector('[data-view=signin]').hidden && !document.getElementById('signin-email').disabled");
  stage='login';
  await win.webContents.executeJavaScript(`(() => {
   document.getElementById('signin-email').value=${JSON.stringify(input.email)};
   document.getElementById('signin-password').value=${JSON.stringify(input.password)};
   document.getElementById('signin-form').requestSubmit();
  })()`);
  await until(win,"!document.querySelector('[data-view=application]').hidden && !document.getElementById('apply-btn').disabled");
  assert.equal(await win.webContents.executeJavaScript("document.querySelector('[data-teacher-preview-controls]').hidden && document.getElementById('preview-state').disabled && document.getElementById('signin-password').value===''"),true);
  stage='apply';
  await win.webContents.executeJavaScript("document.getElementById('apply-btn').click()");
  await until(win,"document.querySelector('[data-teacher-title]').textContent==='승인 대기 중' && document.getElementById('apply-btn').disabled && !document.getElementById('refresh-btn').disabled");
  process.stdout.write('REVIEW_PENDING\n');
  stage='approval';
  assert.equal((await lines.next()).value,'approved');
  await win.webContents.executeJavaScript("document.getElementById('refresh-btn').click()");
  await until(win,"document.querySelector('[data-teacher-title]').textContent==='교사 승인 완료' && document.getElementById('apply-btn').disabled");
  stage='logout';
  await win.webContents.executeJavaScript("document.getElementById('signout-btn').click()");
  await until(win,"!document.querySelector('[data-view=signin]').hidden");
  assert.equal(await win.webContents.executeJavaScript("!Object.keys(localStorage).some(k=>k.includes('auth-token')) && !Object.keys(sessionStorage).some(k=>k.includes('auth-token'))"),true);
  process.stdout.write('REVIEW_COMPLETE\n');
 }finally{win.destroy();await isolated.clearStorageData();}
}
app.whenReady().then(run).then(()=>app.exit(0),()=>{process.stdout.write('REVIEW_FAILED '+stage+'\n');app.exit(1);});
