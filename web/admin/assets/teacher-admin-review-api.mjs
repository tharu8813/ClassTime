// Unmounted review adapter. A real auth implementation must keep credentials
// in memory and inject its authorized transport; never accept pasted tokens.
// Only a disposable loopback Worker may be targeted by this candidate.
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const id=v=>typeof v==='string'&&UUID.test(v)&&v!=='00000000-0000-0000-0000-000000000000';
const fail=code=>({ok:false,code});
const ok=data=>({ok:true,data});
const isRow=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const errors={401:'unauthorized',403:'forbidden',404:'unavailable',409:'conflict',429:'rate_limited'};
function origin(base){
  try {
    const u=new URL(base);
    return ['http:','https:'].includes(u.protocol)&&['localhost','127.0.0.1','[::1]'].includes(u.hostname)&&
      !u.username&&!u.password&&!u.search&&!u.hash&&u.pathname==='/'?u.origin:null;
  } catch{return null;}
}
export function createAdminTeacherReviewApi({auth,base,review=false,now=Date.now}){
  const host=review===true&&auth?.kind==='live'&&typeof auth.authorizedFetch==='function'?origin(base):null;
  async function request(path,method,body,parse){
    if(!host)return fail('unavailable');
    try{
      const response=await auth.authorizedFetch(host+'/v1/multi-teacher/admin'+path,{
        method,cache:'no-store',redirect:'error',credentials:'omit',
        signal:AbortSignal.timeout(10000),
        headers:{Accept:'application/json',...(body===undefined?{}:{'Content-Type':'application/json'})},
        ...(body===undefined?{}:{body:JSON.stringify(body)}),
      });
      if(!response.ok)return fail(errors[response.status]||'unavailable');
      const envelope=await response.json();
      const row=envelope?.data;
      if(!isRow(row))return fail('invalid_response');
      const value=parse(row);
      return value===null?fail('invalid_response'):ok(value);
    }catch{return fail('unavailable');}
  }
  return Object.freeze({
    issue:()=>request('/email/issue','POST',{},r=>{
      const t=now();
      return id(r.challengeId)&&Number.isSafeInteger(r.expiresAtMs)&&r.expiresAtMs>t&&r.expiresAtMs-t<=300000?
        {challengeId:r.challengeId,expiresAtMs:r.expiresAtMs}:null;
    }),
    verify:(challengeId,code)=>id(challengeId)&&typeof code==='string'&&code.length<=128?
      request('/email/verify','POST',{challengeId,code},r=>typeof r.verified==='boolean'?{verified:r.verified}:null):Promise.resolve(fail('invalid_request')),
    applications:()=>request('/applications','GET',undefined,r=>{
      if(r.status!=='ok'||!Array.isArray(r.items)||r.items.length>100)return null;
      const seen=new Set(),items=[];
      for(const x of r.items){
        if(!isRow(x)||!id(x.id)||!id(x.applicantId)||seen.has(x.id)||typeof x.displayName!=='string'||
           x.displayName.length>100||typeof x.requestedAt!=='string'||!Number.isFinite(Date.parse(x.requestedAt)))return null;
        seen.add(x.id);items.push({id:x.id,applicantId:x.applicantId,displayName:x.displayName,requestedAt:x.requestedAt});
      }
      return {items};
    }),
    decide:(applicationId,decision)=>id(applicationId)&&['approved','rejected'].includes(decision)?
      request('/applications/'+applicationId+'/decision','POST',{decision},r=>r.status===decision?{status:r.status}:null):Promise.resolve(fail('invalid_request')),
    changeStatus:(teacherId,status)=>id(teacherId)&&['active','suspended','revoked'].includes(status)?
      request('/teachers/'+teacherId+'/status','PATCH',{status},r=>r.status===status?{status:r.status}:null):Promise.resolve(fail('invalid_request')),
  });
}

// Controller for the future real login form. UI status is never a server
// authorization boundary. Each server operation rechecks live session/proof.
// No retry of writes. Losing the session discards any in-flight results.
export function createAdminTeacherReviewSession({auth,api,now=Date.now,onChange=()=>{}}){
  let epoch=0,signedIn=false,busy=false,challenge=null,proofUntil=0,items=[],error=null;
  const proven=()=>signedIn&&proofUntil>now();
  const snapshot=()=>({signedIn,busy,verified:proven(),challenge:challenge&&challenge.expiresAtMs>now()?{...challenge}:null,items:proven()&&!busy?items.map(x=>({...x})):[],error});
  const emit=()=>onChange(snapshot());
  const current=g=>g===epoch;
  function clearProof(){challenge=null;proofUntil=0;items=[];}
  function failure(code){
    error=code||'unavailable';items=[];
    if(['unauthorized','forbidden'].includes(error)){clearProof();if(error==='unauthorized')signedIn=false;}
  }
  async function run(work){
    if(busy)return false;
    const g=epoch;busy=true;error=null;emit();
    try{return await work(g);}
    catch{if(current(g))failure('unavailable');return false;}
    finally{if(current(g)){busy=false;emit();}}
  }
  async function load(g){
    const r=await api.applications();
    if(!current(g))return false;
    if(!r.ok){failure(r.code);return false;}
    if(!proven()){clearProof();failure('proof_required');return false;}
    items=r.data.items;return true;
  }
  return Object.freeze({
    snapshot,
    async signIn(email,password){
      if(signedIn||busy)return false;
      return run(async g=>{
        const r=await auth.signInWithPassword({email,password});
        if(!current(g))return false;
        clearProof();
        if(!r.ok){failure(r.error?.code||'unauthorized');return false;}
        signedIn=true;return true;
      });
    },
    async signOut(){
      if(!signedIn)return false;
      epoch++;const g=epoch;signedIn=false;clearProof();error=null;busy=true;emit();
      try{const r=await auth.signOut();if(!r?.ok){if(current(g))error='unavailable';return false;}return true;}
      catch{if(current(g))error='unavailable';return false;}
      finally{if(current(g)){busy=false;emit();}}
    },
    issue(){
      if(!signedIn)return Promise.resolve(false);
      return run(async g=>{
        clearProof();
        const r=await api.issue();if(!current(g))return false;
        if(!r.ok){failure(r.code);return false;}
        challenge=r.data;return true;
      });
    },
    verify(code){
      if(!signedIn||!challenge||challenge.expiresAtMs<=now())return Promise.resolve(false);
      return run(async g=>{
        const started=now();
        const r=await api.verify(challenge.challengeId,code);if(!current(g))return false;
        if(!r.ok){failure(r.code);return false;}
        if(r.data.verified!==true){failure('incorrect');return false;}
        challenge=null;proofUntil=started+30*60000;
        return load(g);
      });
    },
    refresh(){
      if(!proven())return Promise.resolve(false);
      return run(load);
    },
    decide(applicationId,decision){
      if(!proven()||!items.some(x=>x.id===applicationId)||!['approved','rejected'].includes(decision))return Promise.resolve(false);
      return run(async g=>{
        items=[];
        const r=await api.decide(applicationId,decision);if(!current(g))return false;
        if(!r.ok){failure(r.code);return false;}
        return load(g);
      });
    },
  });
}
