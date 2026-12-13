import {describe,expect,it} from 'vitest';
import {refreshReviewUsage,type UsageSample} from '../../src/email/review-usage-collector.ts';
const now=Date.parse('2026-12-13T06:00:00Z');
const scope={account:'synthetic-account',environment:'review'};
const credential='re_'+'x'.repeat(32);
const generation='d1000000-0000-4000-8000-000000000001';
async function hash(s:string) {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s))),v=>v.toString(16).padStart(2,'0')).join('');
}
const daily={used:12,limit:100,resets_at:'2026-12-14T00:00:00Z'};
const monthly={used:0,limit:3000,resets_at:'2027-01-07T00:00:00Z'};
const body={object:'usage',emails:{daily,monthly}};
function fixture(){
  const calls:string[]=[];
  const samples:UsageSample[]=[];
  const writer={
    async begin(s:typeof scope,h:string){expect(s).toEqual(scope);expect(h).toMatch(/^[0-9a-f]{64}$/);calls.push('begin');return generation;},
    async finish(g:string,s:UsageSample){expect(g).toBe(generation);calls.push('finish');samples.push(s);return true;},
  };
  return {calls,samples,writer};
}
describe('isolated provider usage refresh',()=>{
  it('invalidates first, reads fixed GET only, then writes normalized counts and actual reset times',async()=>{
    const {calls,samples,writer}=fixture();
    expect(await refreshReviewUsage({scope,credential,credentialSha256:await hash(credential),writer,clock:()=>now,
      fetchUsage:async(url,options)=>{
        calls.push('read');expect(url).toBe('https://api.resend.com/usage');
        expect(options.method).toBe('GET');expect(options.body).toBeUndefined();
        expect(options.redirect).toBe('error');expect(options.credentials).toBe('omit');
        expect(new Headers(options.headers).get('Authorization')).toBe('Bearer '+credential);
        return Response.json(body);
      }})).toBe(true);
    expect(calls).toEqual(['begin','read','finish']);
    expect(samples).toEqual([{observed_from:new Date(now).toISOString(),observed_at:new Date(now).toISOString(),
      daily_used:12,monthly_used:0,daily_reset_at:daily.resets_at,monthly_reset_at:monthly.resets_at}]);
  });
  it('denies mismatched credential and generation before network',async()=>{
    const {calls,writer}=fixture();
    expect(await refreshReviewUsage({scope,credential,credentialSha256:'0'.repeat(64),writer,clock:()=>now,
      fetchUsage:async()=>{throw Error('unexpected network');}})).toBe(false);
    expect(calls).toEqual(['begin']);
    expect(await refreshReviewUsage({scope,credential,credentialSha256:await hash(credential),
      writer:{...writer,begin:async()=>null},clock:()=>now,fetchUsage:async()=>{throw Error('unexpected network');}})).toBe(false);
  });
  it('never finishes or retries on unavailable, malformed, expired or changed-plan usage',async()=>{
    for(const response of [
      ()=>new Response(null,{status:429}),
      ()=>Response.json({object:'usage',emails:{daily:{...daily,limit:101},monthly}}),
      ()=>Response.json({object:'usage',emails:{daily:{...daily,resets_at:new Date(now+1000).toISOString()},monthly}}),
      ()=>Response.json({object:'usage',emails:{}}),
      ()=>{throw Error('synthetic timeout');},
    ]){
      const {calls,writer}=fixture();
      expect(await refreshReviewUsage({scope,credential,credentialSha256:await hash(credential),writer,clock:()=>now,
        fetchUsage:async()=>{calls.push('read');return response();}})).toBe(false);
      expect(calls).toEqual(['begin','read']);
    }
  });
  it('does not retry an uncertain DB write',async()=>{
    const {calls,writer}=fixture();
    expect(await refreshReviewUsage({scope,credential,credentialSha256:await hash(credential),clock:()=>now,
      writer:{...writer,finish:async()=>{calls.push('finish');throw Error('synthetic transport loss');}},
      fetchUsage:async()=>{calls.push('read');return Response.json(body);}})).toBe(false);
    expect(calls).toEqual(['begin','read','finish']);
  });
});
