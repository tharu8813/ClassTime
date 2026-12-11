import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {teacherPageMode} from '../assets/js/teacher-page-mode.mjs';
import {resolveConfig} from '../assets/js/config.mjs';
const base='http://127.0.0.1:4178';
const raw={mode:'live',supabaseUrl:base,apiUrl:base,siteUrl:base,supabasePublishableKey:['sb','publishable','TESTONLY'].join('_'),features:{teacherReview:'local'}};
const config=(changes={})=>resolveConfig({...raw,...changes},{siteRoot:base+'/'}); 
test('teacher page local mode requires explicit opt-in and actual same loopback origin',()=>{
 assert.equal(teacherPageMode(config(),base),'local');
 assert.equal(teacherPageMode(config({features:{}}),base),'disabled');
 assert.equal(teacherPageMode(config(), 'https://account-dev.class-time.app'),'disabled');
 assert.equal(teacherPageMode(config({apiUrl:'http://127.0.0.1:8787'}),base),'disabled');
 assert.equal(teacherPageMode(config({supabaseUrl:'https://example.supabase.co'}),base),'disabled');
 assert.equal(teacherPageMode(config({apiUrl:base+'/path'}),base),'disabled');
 assert.equal(teacherPageMode(config({apiUrl:base+'/?x=1'}),base),'disabled');
 assert.equal(teacherPageMode(config({apiUrl:'http://a:b@127.0.0.1:4178'}),base),'disabled');
 assert.equal(teacherPageMode(config({mode:'mock'}),base),'mock');
 assert.equal(teacherPageMode(config({mode:'live',supabasePublishableKey:''}),base),'disabled');
});
test('teacher login form never defaults to GET and starts with disabled credential fields and submit',()=>{
 const html=readFileSync(new URL('../teacher/index.html',import.meta.url),'utf8');
 const form=html.match(/<form id="signin-form"[^>]*>[\s\S]*?<\/form>/)[0];
 assert.match(form,/<form[^>]*method="post"/);
 for(const name of ['email','password']){
  const tag=form.match(new RegExp('<input[^>]*name="'+name+'"[^>]*>'))[0];
  assert.match(tag,/\bdisabled\b/);
 }
 assert.match(form,/<button[^>]*type="submit"[^>]*disabled/);
 assert.match(html,/<fieldset[^>]*data-teacher-preview-controls hidden/);
});
