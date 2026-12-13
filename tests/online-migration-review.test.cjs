'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {buildReview,buildVersionedCandidate}=require('../scripts/build-online-migration-review.cjs');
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

test('populated fixture checks the stored legacy identifier, not the RPC DTO alias',()=>{
  const archived=read('supabase/migrations/20261207145639_classtime_workspace_lesson_problem_drafts.sql').toString('utf8');
  const workspace=archived.match(/create table public\.workspaces\(([\s\S]*?)\n\);/i)?.[1];
  assert.ok(workspace);
  assert.match(workspace,/\blegacy_id text\b/);
  assert.doesNotMatch(workspace,/\blocal_workspace_id\b/);
  for(const file of [
    'supabase/review/promotion-candidates/online_populated_before.sql',
    'supabase/review/promotion-candidates/online_populated_after.sql',
    '.github/workflows/worker-db-integration.yml',
  ]){
    const source=read(file).toString('utf8');
    assert.match(source,/w\.legacy_id='it_ws_1'/,file);
    assert.doesNotMatch(source,/w\.local_workspace_id\b/,file);
  }
});

test('versioned schema candidate contains the identical reviewed schema body without fixture SQL',()=>{
  const review=buildReview(inventory);
  const versioned=buildVersionedCandidate(inventory);
  const body=sql=>sql.match(/^-- BEGIN PINNED SCHEMA BODY\n([\s\S]*?)^-- END PINNED SCHEMA BODY$/m)?.[1];
  assert.ok(body(review));
  assert.equal(body(review),body(versioned));
  assert.match(versioned,/^-- UNAPPROVED VERSIONED SCHEMA CANDIDATE:/);
  assert.match(versioned,/COMMIT;\n$/);
  assert.doesNotMatch(versioned,/^-- FIXTURE (PRECONDITIONS|PRESERVATION CHECK)$/m);
  assert.doesNotMatch(versioned,/online_legacy_rows|online_fixture_digest|it_ws_1|@example\.test/);
  assert.doesNotMatch(versioned,/^\s*ROLLBACK;\s*$/mi);
  assert.equal(versioned,buildVersionedCandidate(inventory));
  const changed=structuredClone(inventory);
  changed.deploymentAuthorized=true;
  assert.throws(()=>buildVersionedCandidate(changed));
});

test('owner succession storage digest uses the archived primary key',()=>{
  const archived=read('supabase/migrations/20261207150926_classtime_storage_registry_and_retention_schema.sql').toString('utf8');
  const storage=archived.match(/create table public\.storage_objects\(([\s\S]*?)\n\);/i)?.[1];
  assert.ok(storage);
  assert.match(storage,/\bobject_key text primary key\b/);
  assert.doesNotMatch(storage,/(?:^|\n)\s*id\s/);
  const succession=read('supabase/review/promotion-candidates/online_populated_owner_succession_regression.sql').toString('utf8');
  assert.equal((succession.match(/ORDER BY x\.object_key\) FROM public\.storage_objects x/g)||[]).length,2);
  assert.doesNotMatch(succession,/ORDER BY x\.id\) FROM public\.storage_objects x/);
  assert.match(succession,/^ROLLBACK;\s*$/m);
});
