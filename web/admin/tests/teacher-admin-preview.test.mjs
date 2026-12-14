import test from 'node:test';
import assert from 'node:assert/strict';
import { createTeacherAdminPreview, PREVIEW_CODE } from '../assets/teacher-admin-preview.mjs';
import { readFileSync } from 'node:fs';
function fixture(){let t=1000000;return {m:createTeacherAdminPreview({now:()=>t}),advance:ms=>{t+=ms;}};}
test('synthetic admin requires proof, hides all rows and blocks operations before verification',()=>{
 const {m}=fixture();
 assert.equal(m.issue().ok,false);assert.deepEqual(m.snapshot().rows,[]);
 m.signIn();assert.equal(m.decide('application-1','approved').ok,false);
 assert.equal(m.issue().ok,true);assert.equal(m.issue().code,'cooldown');
 assert.equal(m.verify(PREVIEW_CODE).ok,true);assert.equal(m.snapshot().verified,true);
 assert.equal(m.snapshot().rows.length,5);
 assert.equal(m.verify(PREVIEW_CODE).ok,false);
});
test('expiry, five incorrect attempts, reissue and stale password preview',()=>{
 const {m,advance}=fixture();m.signIn();m.issue();
 for(let i=0;i<4;i++)assert.equal(m.verify('000000').code,'incorrect');
 assert.equal(m.verify('000000').code,'locked');assert.equal(m.verify(PREVIEW_CODE).ok,false);
 advance(60000);assert.equal(m.issue().ok,true);advance(300000);
 assert.equal(m.verify(PREVIEW_CODE).code,'expired');advance(900000);
 assert.equal(m.issue().code,'reauthenticate');
});
test('teacher approval, rejection, suspension, restoration, irrevocable revocation and audit',()=>{
 const {m,advance}=fixture();m.signIn();m.issue();m.verify(PREVIEW_CODE);
 assert.equal(m.decide('application-1','approved').ok,true);
 assert.equal(m.decide('application-1','rejected').ok,false);
 assert.equal(m.decide('application-2','rejected').ok,true);
 assert.equal(m.changeStatus('application-1','suspended').ok,true);
 assert.equal(m.changeStatus('application-1','active').ok,true);
 assert.equal(m.changeStatus('application-1','revoked').ok,true);
 assert.equal(m.changeStatus('application-1','active').ok,false);
 assert.equal(m.changeStatus('teacher-5','active').ok,false);
 assert.equal(m.snapshot().audit.length,5);
 advance(1800000);assert.equal(m.snapshot().verified,false);assert.deepEqual(m.snapshot().rows,[]);
 assert.equal(m.changeStatus('teacher-3','suspended').ok,false);
 m.signOut();m.signIn();m.issue();m.verify(PREVIEW_CODE);
 assert.equal(m.snapshot().audit.length,0);assert.equal(m.snapshot().rows[0].status,'pending');
});
test('preview is explicitly synthetic with network and form submission disabled',()=>{
 const html=readFileSync(new URL('../teacher-review/index.html',import.meta.url),'utf8');
 assert.match(html,/connect-src 'none'/);assert.match(html,/form-action 'none'/);
 assert.match(html,/가상 운영자 로그인/);assert.doesNotMatch(html,/type="password"/);
 assert.match(html,/id="teachers-panel"[^>]*hidden/);
 for(const asset of ['teacher-admin-page.mjs','teacher-admin-preview.mjs']){
  const src=readFileSync(new URL('../assets/'+asset,import.meta.url),'utf8');
  assert.doesNotMatch(src,/\bfetch\s*\(|\bXMLHttpRequest\b|\bWebSocket\b/);
 }
});
