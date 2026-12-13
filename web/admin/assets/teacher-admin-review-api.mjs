// Isolated review adapter. Auth keeps credentials in memory and injects its authorized transport.
// Local review or separately opted-in fixed online candidate.
import {allowsOnlineAdmin} from './teacher-admin-online-profile.mjs';
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const id=v=>typeof v==='string'&&UUID.test(v)&&v!=='00000000-0000-0000-0000-000000000000';
const fail=code=>({ok:false,code});
const ok=data=>({ok:true,data});
const isRow=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const date=v=>typeof v==='string'&&Number.isFinite(Date.parse(v));
export const restorePhases=Object.freeze({
  reserved:'예약', staging:'저장 중', frozen:'쓰기 중지', prepared:'확정 준비',
  expired_held:'만료 후 보류', inspect_put:'저장 결과 확인 필요',
  inspect_cleanup:'정리 결과 확인 필요', inspect_release:'해제 확인 필요',
  cleaned:'정리 완료', restored:'복구 완료',
});
function operation(row){
  if(!isRow(row))return null;
  const {jobId,sourceId,targetId,phase,createdAt,lastEventAt,expiresAt,expired,reservedBytes,heldBytes,
    objectCount,createdCount,pendingPuts,conditionFailures}=row;
  if(![jobId,sourceId,targetId].every(id)||!Object.hasOwn(restorePhases,phase)||
    ![createdAt,lastEventAt].every(v=>v===null||date(v))||!date(expiresAt)||typeof expired!=='boolean'||
    typeof reservedBytes!=='string'||!/^\d{1,19}$/.test(reservedBytes)||
    typeof heldBytes!=='string'||!/^\d{1,19}$/.test(heldBytes)||
    (['cleaned','restored','inspect_release'].includes(phase)?heldBytes!=='0':heldBytes!==reservedBytes)||
    ![objectCount,createdCount,pendingPuts,conditionFailures].every(n=>Number.isSafeInteger(n)&&n>=0&&n<=100)||
    objectCount<1||objectCount>10||createdCount>objectCount)return null;
  return {jobId,sourceId,targetId,phase,createdAt,lastEventAt,expiresAt,expired,reservedBytes,heldBytes,
    objectCount,createdCount,pendingPuts,conditionFailures};
}
function summary(row){
  if(!isRow(row)||!id(row.id)||typeof row.displayName!=='string'||
    !['pending','active','rejected','suspended','revoked','awaiting_review','withdrawn'].includes(row.status))return null;
  const {id:teacherId,displayName,status}=row;
  return {id:teacherId,displayName,status};
}
const errors={401:'unauthorized',403:'forbidden',404:'unavailable',409:'conflict',429:'rate_limited'};
function origin(base){
  try {
    const u=new URL(base);
    return ['http:','https:'].includes(u.protocol)&&['localhost','127.0.0.1','[::1]'].includes(u.hostname)&&
      !u.username&&!u.password&&!u.search&&!u.hash&&u.pathname==='/'?u.origin:null;
  } catch{return null;}
}
export function createAdminTeacherReviewApi({auth,base,review=false,now=Date.now,onlineConfig,documentOrigin}){
  const online=allowsOnlineAdmin(onlineConfig,documentOrigin)&&base===onlineConfig.apiBaseUrl;
  const host=auth?.kind==='live'&&typeof auth.authorizedFetch==='function'?(online?base:review===true?origin(base):null):null;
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
    proof:()=>request('/email/status','GET',undefined,r=>
      r.status==='ok'&&Number.isSafeInteger(r.expiresAtMs)&&r.expiresAtMs>now()?{expiresAtMs:r.expiresAtMs}:null),
    restores:filters=>request('/restores/list','POST',filters,r=>{
      if(!Array.isArray(r.items)||r.items.length>20||!(r.nextCursor===null||id(r.nextCursor)))return null;
      const items=r.items.map(operation);
      return items.every(Boolean)?{items,nextCursor:r.nextCursor}:null;
    }),
    restore:jobId=>id(jobId)?request('/restores/'+jobId,'GET',undefined,r=>
      r.jobId===jobId?operation(r):null):Promise.resolve(fail('invalid_request')),
    directory:filters=>request('/teachers/list','POST',filters,r=>
      r.status==='ok'&&Array.isArray(r.items)&&r.items.length<=20&&
      r.items.every(summary)&&(r.nextCursor===null||id(r.nextCursor))?
        {items:r.items.map(summary),nextCursor:r.nextCursor}:null),
    detail:teacherId=>id(teacherId)?request('/teachers/'+teacherId,'GET',undefined,r=>{
      const teacher=summary(r.teacher);
      if(r.status!=='ok'||!teacher||teacher.id!==teacherId||!Array.isArray(r.audit)||r.audit.length>50)return null;
      const {applicationId,requestedAt,decidedAt,statusChangedAt,actions}=r.teacher;
      if(applicationId!==null&&!id(applicationId)||![requestedAt,decidedAt,statusChangedAt].every(v=>v===null||date(v))||
        !Array.isArray(actions)||actions.length>2||!actions.every(v=>['approved','rejected','active','suspended','revoked'].includes(v))||
        !r.audit.every(v=>isRow(v)&&typeof v.action==='string'&&date(v.at)))return null;
      return {teacher:{...teacher,applicationId,requestedAt,decidedAt,statusChangedAt,actions},audit:r.audit.map(({action,at})=>({action,at}))};
    }):Promise.resolve(fail('invalid_request')),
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
// The server checks live session and proof again on each protected operation.
export function createAdminTeacherReviewSession({auth,api,now=Date.now,onChange=()=>{}}){
  let epoch=0,signedIn=false,busy=false,challenge=null,proofUntil=0,detail=null,error=null,notice=null;
  let items=[],nextCursor=null,cursors=[undefined],filters={query:''},checkingProof=false;
  let recovery=null,selected=null;
  const proven=()=>signedIn&&!auth.isExpired?.()&&proofUntil>now();
  const snapshot=()=>({signedIn,busy,verified:proven(),challenge:challenge&&challenge.expiresAtMs>now()?{...challenge}:null,
    recovery:proven()?recovery:null,selected:proven()?selected:null,
    items:proven()?items:[],detail:proven()?detail:null,next:!!nextCursor,previous:cursors.length>1,error,notice});
  const emit=()=>onChange(snapshot());
  const current=g=>g===epoch;
  function clearProof(){
    recovery=null;selected=null;
    challenge=null;proofUntil=0;items=[];detail=null;nextCursor=null;cursors=[undefined];filters={query:''};notice=null;
  }
  function failure(code){
    error=code||'unavailable';
    if(['unauthorized','forbidden','proof_required'].includes(error)){
      clearProof();
      if(error==='unauthorized'){signedIn=false;auth.clear?.();}
    }
  }
  function protectedResult(g,result){
    if(!current(g))return false;
    if(!result.ok){failure(result.code);return false;}
    if(!proven()){failure('proof_required');return false;}
    return true;
  }
  async function run(work){
    if(busy)return false;
    const g=epoch;busy=true;
    error=null;notice=null;emit();
    try{return await work(g);}
    catch{if(current(g))failure('unavailable');return false;}
    finally{if(current(g)){busy=false;emit();}}
  }
  async function load(g,criteria=filters,pages=cursors){
    const cursor=pages.at(-1);
    const r=await api.directory({...criteria,cursor});
    if(!protectedResult(g,r))return false;
    filters=criteria;cursors=pages;items=r.data.items;nextCursor=r.data.nextCursor;detail=null;
    return true;
  }
  return Object.freeze({
    snapshot,
    tick(){
      if(signedIn&&auth.isExpired?.()){failure('unauthorized');emit();}
      else if(proofUntil&&!proven()){failure('proof_required');emit();}
      else if(challenge&&challenge.expiresAtMs<=now()){challenge=null;emit();}
    },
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
        const r=await api.verify(challenge.challengeId,code);if(!current(g))return false;
        if(!r.ok){failure(r.code);return false;}
        if(r.data.verified!==true){failure('incorrect');return false;}
        challenge=null;
        const proof=await api.proof();if(!current(g))return false;
        if(!proof.ok){failure(proof.code);return false;}
        proofUntil=proof.data.expiresAtMs;
        return load(g);
      });
    },
    async checkProof(){
      if(busy||checkingProof||!proven())return false;
      const g=epoch,checkedProof=proofUntil;
      checkingProof=true;
      try{
        const r=await api.proof();
        if(!current(g)||proofUntil!==checkedProof)return false;
        if(!r.ok&&['forbidden','unauthorized'].includes(r.code)){
          failure(r.code);emit();
        }
        return r.ok;
      }finally{checkingProof=false;}
    },
    loadRestores(phase='',more=false){
      if(!proven()||(phase&&!Object.hasOwn(restorePhases,phase)))return Promise.resolve(false);
      const cursor=more?recovery?.nextCursor:undefined;
      if(more&&!cursor)return Promise.resolve(false);
      return run(async g=>{
        recovery=null;selected=null;emit();
        const result=await api.restores({phase:phase||undefined,cursor});
        if(!protectedResult(g,result))return false;
        recovery=result.data;return true;
      });
    },
    inspectRestore(jobId){
      if(!proven()||!recovery?.items.some(row=>row.jobId===jobId))return Promise.resolve(false);
      return run(async g=>{
        selected=null;emit();
        const result=await api.restore(jobId);
        if(!protectedResult(g,result))return false;
        selected=result.data;return true;
      });
    },
    refresh(){
      if(!proven())return Promise.resolve(false);
      return run(g=>load(g));
    },
    search(query,status){
      if(!proven())return Promise.resolve(false);
      return run(g=>load(g,{query,status:status||undefined},[undefined]));
    },
    page(direction){
      if(!proven())return Promise.resolve(false);
      if(direction==='next'&&nextCursor)return run(g=>load(g,filters,[...cursors,nextCursor]));
      if(direction==='previous'&&cursors.length>1)return run(g=>load(g,filters,cursors.slice(0,-1)));
      return Promise.resolve(false);
    },
    open(teacherId){
      if(!proven()||!items.some(x=>x.id===teacherId))return Promise.resolve(false);
      return run(async g=>{
        const r=await api.detail(teacherId);
        if(!protectedResult(g,r))return false;
        detail=r.data;return true;
      });
    },
    apply(action){
      const teacher=detail?.teacher;
      if(!proven()||!teacher?.actions.includes(action))return Promise.resolve(false);
      return run(async g=>{
        const r=action==='approved'||action==='rejected'?
          await api.decide(teacher.applicationId,action):await api.changeStatus(teacher.id,action);
        if(!protectedResult(g,r))return false;
        notice=action;detail=null;items=[];
        return load(g);
      });
    },
  });
}
