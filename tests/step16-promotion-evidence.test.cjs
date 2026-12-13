'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { GATES, checkEvidence } = require('../scripts/check-step16-evidence.cjs');
const now = Date.parse('2026-12-13T00:00:00.000Z');
const expected = {commit:'a'.repeat(40),environmentId:'11111111-1111-4111-8111-111111111111'};
function fixture() {
  return {format:'classtime.promotion-evidence.v1',...expected,gates:GATES.map(id=>({
    id,state:'verified',reference:'synthetic-review/'+id,
    checkedAt:'2026-12-12T23:00:00.000Z',expiresAt:'2026-12-13T01:00:00.000Z',
  }))};
}
const check = (input, identity=expected) => checkEvidence(input,identity,now);
test('complete evidence is not deployment approval or restore permission',()=>{
  assert.deepEqual(check(fixture()),{status:'evidence_complete',blockers:[],deploymentAuthorized:false,canRestore:false});
});
test('missing, pending, repeated and unknown gates are rejected',()=>{
  const input=fixture();
  input.gates.pop();
  input.gates[0].state='pending';
  input.gates.push({...input.gates[1]},{...input.gates[1],id:'unknown'});
  const report=check(input);
  for(const blocker of ['missing:release_review','unverified:review_ci','duplicate:migration_rehearsal','invalid_gate'])
    assert.ok(report.blockers.includes(blocker));
  assert.equal(report.status,'incomplete');
});
test('commit and environment must match independent expected identity',()=>{
  for(const identity of [{...expected,commit:'b'.repeat(40)},{...expected,environmentId:'22222222-2222-4222-8222-222222222222'}])
    assert.ok(check(fixture(),identity).blockers.includes('identity_mismatch'));
  assert.ok(check(fixture(),{...expected,environmentId:'00000000-0000-0000-0000-000000000000'}).blockers.includes('invalid_expected_identity'));
});
test('expired, future and impossible timestamps fail closed',()=>{
  for(const change of [
    {expiresAt:'2026-12-13T00:00:00.000Z'},
    {checkedAt:'2026-12-13T00:01:00.000Z'},
    {checkedAt:'2026-02-30T00:00:00.000Z'},
    {checkedAt:'2026-12-12'},
    {expiresAt:'2026-12-12T22:00:00.000Z'},
  ]){
    const input=fixture();
    Object.assign(input.gates[0],change);
    assert.ok(check(input).blockers.includes('invalid_or_expired:review_ci'));
  }
});
test('strict input shape and opaque reference never leak arbitrary content',()=>{
  const input=fixture();
  input.gates[0].reference='secret with spaces';
  input.gates[1].unexpected='synthetic private value';
  const report=check(input);
  assert.ok(report.blockers.includes('missing_reference:review_ci'));
  assert.ok(report.blockers.includes('invalid_gate'));
  assert.ok(!JSON.stringify(report).includes('synthetic private value'));
  assert.ok(!JSON.stringify(report).includes('secret with spaces'));
  assert.equal(check(null).status,'incomplete');
  assert.equal(check({...fixture(),approvalId:'invented'}).status,'incomplete');
});
