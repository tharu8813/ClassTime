import { collectReviewUsage } from './review-usage.ts';

// Unmounted collector candidate. Never import this into the sending Worker,
// HTTP routes or browser bundles. GET /usage requires a full-access Resend
// credential; provision an isolated collector and independently verify its
// account before binding the credential fingerprint. The API response itself
// does not attest the account label.
export type UsageScope = Readonly<{account:string; environment:string}>;
export type UsageSample = NonNullable<Awaited<ReturnType<typeof collectReviewUsage>>>;
export interface UsageWriter {
  // Each call must be a separate committed owner-only DB transaction.
  begin(scope:UsageScope, credentialSha256:string):Promise<string|null>;
  finish(generation:string, sample:UsageSample):Promise<boolean>;
}
// The isolated collector uses a credential-omitting fetch contract. Workers'
// generated RequestInit omits the browser credentials member, so model it
// explicitly here without broadening the general Worker fetch type.
export type UsageRequestInit = RequestInit & {credentials:'omit'};
type UsageFetch = (url:string, options:UsageRequestInit)=>Promise<Response>;
interface RefreshOptions {
  scope:UsageScope;
  credential:string;
  credentialSha256:string;
  fetchUsage:UsageFetch;
  writer:UsageWriter;
  clock?:()=>number;
}
const scopeLabel=/^[A-Za-z0-9_-]{1,100}$/;
const generationId=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
async function fingerprint(value:string) {
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest),v=>v.toString(16).padStart(2,'0')).join('');
}
function row(value:unknown):Record<string,unknown>|null {
  return value!==null&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:null;
}
function period(value:unknown) {
  const v=row(value);
  return v&&{used:v.used,limit:v.limit,resetAt:v.resets_at};
}
export async function refreshReviewUsage(options:RefreshOptions):Promise<boolean> {
  const scope=Object.freeze({...options.scope});
  const expected=options.credentialSha256;
  const credential=options.credential;
  const clock=options.clock??Date.now;
  try {
    // Begin first: even a missing/mismatched credential or failed provider read
    // must not let an older sample remain usable. No automatic write retry.
    const generation=await options.writer.begin(scope,expected);
    if(!generation||!generationId.test(generation)||
       !scopeLabel.test(scope.account)||!scopeLabel.test(scope.environment)||
       !/^[0-9a-f]{64}$/.test(expected)||typeof credential!=='string'||
       !/^re_[A-Za-z0-9_-]{8,300}$/.test(credential)||
       await fingerprint(credential)!==expected) return false;
    const sample=await collectReviewUsage(async()=>{
      const observedFrom=clock();
      const response=await options.fetchUsage('https://api.resend.com/usage',{
        method:'GET',headers:{Authorization:'Bearer '+credential,Accept:'application/json'},
        redirect:'error',credentials:'omit',cache:'no-store',signal:AbortSignal.timeout(10000),
      });
      if(response.status!==200||response.redirected)throw Error('usage_unavailable');
      const data=row(await response.json());
      const emails=row(data?.emails);
      if(data?.object!=='usage'||!emails)throw Error('invalid_usage');
      return {source:'resend',...scope,observedFrom,observedAt:clock(),
        daily:period(emails.daily),monthly:period(emails.monthly)};
    },scope,clock);
    if(!sample)return false;
    return await options.writer.finish(generation,sample)===true;
  } catch { return false; }
}
