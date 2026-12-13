'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { fixture } = require('../scripts/online-candidate-profile.cjs');
const { createOnlineFetch } = require('../electron/cloud/online-contract.cjs');
const { validateBuildCloudProfile, allowsPackagedCollaboration, resolveCloudConfig } = require('../electron/cloud/config.cjs');

test('only the fixed installed marker can grant access to the packaged collaboration client', t => {
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'ct-installed-'));
  t.after(() => fs.rmSync(root, {recursive:true,force:true}));
  const file = path.join(root, 'cloud', 'config.cjs');
  fs.mkdirSync(path.dirname(file));
  fs.copyFileSync(require.resolve('../electron/cloud/config.cjs'), file);
  const config = require(file);
  const marker = path.join(root, 'build-cloud.json');
  fs.writeFileSync(marker, JSON.stringify(fixture));
  const installed = config.safeResolveCloudConfig({packaged:true,env:{CLASSTIME_API_URL:'http://localhost'}});
  assert.equal(installed.apiBaseUrl, fixture.endpoints.apiBaseUrl);
  assert.equal(config.allowsPackagedCollaboration(installed),true);
  assert.equal(config.allowsPublicAppUpdates(),false);
  assert.equal(config.allowsPackagedCollaboration({...installed}),false);
  assert.equal(config.allowsPackagedCollaboration(config.safeResolveCloudConfig({packaged:false,env:{}})),false);
  assert.equal(allowsPackagedCollaboration(resolveCloudConfig({defaults:fixture.endpoints})),false);
  for (const profile of ['private-classroom','offline','unknown']) {
    fs.writeFileSync(marker, JSON.stringify({...fixture,profile}));
    assert.equal(config.allowsPackagedCollaboration(config.safeResolveCloudConfig()),false);
  }
  for (const key of Object.keys(fixture.endpoints)) {
    const endpoints = {...fixture.endpoints,[key]: key === 'publishableKey' ? 'sb_publishable_unapproved' : 'https://other.invalid'};
    assert.throws(() => validateBuildCloudProfile({...fixture,endpoints}));
  }
});

test('legacy, redirected or unavailable services receive no authentication payload', async () => {
  const { apiBaseUrl, supabaseUrl } = fixture.endpoints;
  for (const [status, value, redirected] of [[404,fixture.profile,false],[200,null,false],[200,fixture.profile,true],[200,fixture.profile,false]]) {
    const calls = [];
    const transport = async (url, init) => {
      calls.push({url,init});
      return {status, redirected, headers:new Headers(value ? {'X-ClassTime-Classroom':value} : {})};
    };
    const send = createOnlineFetch(fixture.endpoints,transport);
    await assert.rejects(send('https://other.invalid'));
    assert.equal(calls.length,0);
    const request = send(supabaseUrl+'/auth/v1/token',{method:'POST',body:'synthetic',redirect:'follow'});
    if (status===200 && value && !redirected) {
      await request;
      assert.equal(calls[1].init.redirect,'error');
      assert.equal(calls[1].init.body,'synthetic');
    } else {
      await assert.rejects(request);
      assert.equal(calls.length,1);
    }
    assert.equal(calls[0].url,apiBaseUrl+'/v1/health');
    assert.equal(calls[0].init.headers,undefined);
    assert.equal(calls[0].init.body,undefined);
    assert.equal(calls[0].init.credentials,'omit');
    assert.equal(calls[0].init.redirect,'error');
  }
});

test('installed Editor collaboration requires the fixed marker, packaged teacher and probing transport', () => {
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'ct-installed-collab-'));
  try {
    const file = path.join(root, 'cloud', 'config.cjs');
    fs.mkdirSync(path.dirname(file));
    fs.copyFileSync(require.resolve('../electron/cloud/config.cjs'), file);
    fs.writeFileSync(path.join(root, 'build-cloud.json'), JSON.stringify(fixture));
    const isolated = require(file);
    const installed = isolated.safeResolveCloudConfig({packaged:true,env:{}});
    const { allowsInstalledCollaboration } = require('../electron/cloud/sync/collaboration-review-bootstrap.cjs');
    const { createCollaborationReviewSessionPort } = require('../electron/cloud/sync/collaboration-review-session.cjs');
    // The bootstrap uses the repository config module, whose WeakSet never saw the isolated object.
    const services = { config: installed, api: {}, onlineFetch: async () => {} };
    assert.equal(allowsInstalledCollaboration({packaged:true,role:'teacher',services}), false);
    const repoConfig = resolveCloudConfig({defaults:fixture.endpoints});
    for (const gate of [
      {packaged:true,role:'teacher',services:{config:repoConfig,api:{},onlineFetch:async()=>{}}},
      {packaged:false,role:'teacher',services},
      {packaged:true,role:'student',services},
      {packaged:true,role:'teacher',services:{...services,onlineFetch:null}},
    ]) assert.equal(allowsInstalledCollaboration(gate), false);
    const auth = { captureReviewSession: () => null, getLoginGeneration: () => 1 };
    assert.equal(createCollaborationReviewSessionPort({review:true,installed:true,config:repoConfig,auth,fetch:async()=>{}}), null);
    assert.equal(createCollaborationReviewSessionPort({review:true,installed:false,config:installed,auth,fetch:async()=>{}}), null);
  } finally { fs.rmSync(root,{recursive:true,force:true}); }
});
