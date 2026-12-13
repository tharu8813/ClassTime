'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {buildReview}=require('../scripts/build-online-migration-review.cjs');
const inventory=require('../docs/backend/ONLINE_RELEASE_SQL.json');
const root=path.resolve(__dirname,'..');
const read=file=>fs.readFileSync(path.join(root,file));
test('review candidate emits exact ordered 36 sources in a rollback-only fixture',()=>{
  const candidate=buildReview(inventory);
  const expected=[...inventory.disposableReview,inventory.separateQuotaReview,inventory.separateCollectorReview,inventory.separatePromotionReview];
  const markers=[...candidate.matchAll(/^-- SOURCE: (\S+) SHA-256 ([0-9a-f]{64})$/gm)].map(m=>({path:m[1],sha256:m[2]}));
  assert.equal(expected.length,36);
  assert.deepEqual(markers,expected);
  assert.match(candidate,/^BEGIN ISOLATION LEVEL REPEATABLE READ;$/m);
  assert.match(candidate,/ROLLBACK;\n$/);
  assert.doesNotMatch(candidate,/^\s*COMMIT;\s*$/mi);
  assert.doesNotMatch(candidate,/^-- SOURCE: supabase\/migrations\//m);
  assert.ok(candidate.indexOf('-- FIXTURE PRECONDITIONS')<candidate.indexOf('-- SOURCE:'));
  assert.ok(candidate.lastIndexOf('-- SOURCE:')<candidate.indexOf('-- FIXTURE PRESERVATION CHECK'));
  assert.equal(candidate,buildReview(inventory));
});
test('builder uses already checked bytes and rejects invalid inputs',()=>{
  const calls=new Map();
  const result=buildReview(inventory,file=>{
    calls.set(file,(calls.get(file)??0)+1);
    return read(file);
  });
  assert.ok(result.length>1000);
  for(const count of calls.values())assert.equal(count,1);
  for(const change of [
    plan=>{plan.deploymentAuthorized=true;},
    plan=>{plan.canRestore=true;},
    plan=>{plan.disposableReview.reverse();},
    plan=>{plan.separateCollectorReview.sha256='0'.repeat(64);},
  ]){
    const plan=structuredClone(inventory);change(plan);
    assert.throws(()=>buildReview(plan));
  }
  assert.throws(()=>buildReview(inventory,file=>file===inventory.disposableReview[0].path
    ?Buffer.concat([read(file),Buffer.from('\n-- unexpected change')]):read(file)),/SHA-256/);
});
