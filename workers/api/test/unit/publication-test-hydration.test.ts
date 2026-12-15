import { describe, expect, it } from 'vitest';
import type { WorkspaceDraft } from '../../../../packages/api-contract/src/index.ts';
import type { ActorStorageObjectRow } from '../../src/db/storage.ts';
import { hydratePublicPublicationTests } from '../../src/services/publication-test-hydration.ts';

const ws = '22222222-3333-4444-8555-666666666666';
const account = '11111111-2222-4333-8444-555555555555';
async function fixture(n: number) {
  const bodies = new Map<string, ArrayBuffer>();
  const rows = new Map<string, ActorStorageObjectRow>();
  const tests: Record<string, unknown>[] = [];
  for (let i = 0; i < n; i++) {
    const id = crypto.randomUUID();
    const bytes = new TextEncoder().encode(JSON.stringify({input: String(i), expected: String(i+1)}));
    const sha256 = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(b=>b.toString(16).padStart(2,'0')).join('');
    const key = 'test/'+id;
    bodies.set(key, bytes.buffer as ArrayBuffer);
    rows.set(id, {request_id:id, object_key:key, billing_account_id:account, workspace_id:ws, purpose:'test', status:'ready', reserved_bytes:bytes.byteLength, size_bytes:bytes.byteLength, sha256, reservation_expires_at:'2026-12-15T00:00:00Z'});
    tests.push({id:crypto.randomUUID(), problemId:'learning', visibility:'public', officialOnly:false, objectRequestId:id, sha256, sizeBytes:bytes.byteLength});
  }
  const hidden = {id:crypto.randomUUID(), problemId:'learning', visibility:'hidden', objectRequestId:crypto.randomUUID()};
  const official = {id:crypto.randomUUID(), problemId:'learning', visibility:'public', officialOnly:true, objectRequestId:crypto.randomUUID()};
  const exam = {id:crypto.randomUUID(), problemId:'exam', visibility:'public', objectRequestId:crypto.randomUUID()};
  const draft = { problems:[{id:'learning',assessmentMode:'learning'},{id:'exam',assessmentMode:'assessment'}], tests:[...tests,hidden,official,exam] } as unknown as WorkspaceDraft;
  let reads=0, active=0, maxActive=0;
  const batchSizes:number[]=[];
  const bucket = {get: async (key:string) => {
    reads++; active++; maxActive=Math.max(maxActive,active);
    await Promise.resolve();
    active--;
    const bytes=bodies.get(key);
    return bytes ? {size:bytes.byteLength, arrayBuffer:async()=>bytes} : null;
  }} as unknown as Pick<R2Bucket,'get'>;
  const lookup=async (ids:string[])=>{batchSizes.push(ids.length);return ids.flatMap(id=>rows.has(id)?[rows.get(id)!]:[]);};
  return {draft,rows,bodies,bucket,lookup,batchSizes,counts:()=>({reads,maxActive}),hidden,official,exam};
}

describe('publication test hydration',()=>{
  it('hydrates 130 public objects in one DB lookup with bounded parallel reads, excluding private tests',async()=>{
    const f=await fixture(130);
    const result=await hydratePublicPublicationTests(f.draft,ws,f.bucket,f.lookup);
    expect(f.batchSizes).toEqual([130]);
    expect(f.counts()).toEqual({reads:130,maxActive:4});
    expect(result[129]?.['config']).toEqual({input:'129',expected:'130'});
    expect(result.slice(130)).toEqual([f.hidden,f.official,f.exam]);
  });
  it('rejects a missing or out-of-scope object before reading R2',async()=>{
    const f=await fixture(2);
    f.rows.values().next().value!.workspace_id=crypto.randomUUID();
    await expect(hydratePublicPublicationTests(f.draft,ws,f.bucket,f.lookup)).rejects.toMatchObject({code:'upstream_unavailable'});
    expect(f.counts().reads).toBe(0);
  });
  it('rejects corrupted bytes instead of publishing an empty test',async()=>{
    const f=await fixture(1);
    const key=f.bodies.keys().next().value!;
    const original=f.bodies.get(key)!;
    const damaged=original.slice(0); const damagedBytes=new Uint8Array(damaged); damagedBytes[0]=damagedBytes[0]! ^ 1;
    f.bodies.set(key,damaged);
    await expect(hydratePublicPublicationTests(f.draft,ws,f.bucket,f.lookup)).rejects.toMatchObject({code:'upstream_unavailable'});
  });
});
