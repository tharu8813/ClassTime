// Memory-only admin authentication. Separate local and fixed online review gates.
import {allowsOnlineAdmin,probeOnlineAdmin,ONLINE_ADMIN_ENDPOINTS} from './teacher-admin-online-profile.mjs';
function root(value){
 try{const u=new URL(value);return ['http:','https:'].includes(u.protocol)&&['localhost','127.0.0.1','[::1]'].includes(u.hostname)&&u.pathname==='/'&&!u.username&&!u.password&&!u.search&&!u.hash?u.origin:null;}catch{return null;}
}
const unauth=()=>new Response(null,{status:401});
export function createAdminLocalAuth(options={}){return createAdminAuth(options,false);}
export function createAdminOnlineAuth(options={}){return createAdminAuth(options,true);}
function createAdminAuth({config,documentOrigin,fetchImpl=globalThis.fetch,now=Date.now}={},online){
 const base=online?ONLINE_ADMIN_ENDPOINTS.api:root(documentOrigin);
 const authBase=online?ONLINE_ADMIN_ENDPOINTS.auth:base;
 const key=config?.publishableKey;
 if(typeof fetchImpl!=='function'||(online?!allowsOnlineAdmin(config,documentOrigin):
   config?.teacherReview!=='local'||!base||root(config.apiBaseUrl)!==base||root(config.authBaseUrl)!==base||
   typeof key!=='string'||!/^sb_publishable_[A-Za-z0-9_-]{8,200}$/.test(key)))return null;
 const pinned=online?Object.freeze({...config}):null;
 const ready=()=>!online||probeOnlineAdmin(pinned,documentOrigin,fetchImpl);
 let token=null,expires=0,epoch=0,signing=false;
 const clear=()=>{epoch++;token=null;expires=0;};
 const failed=code=>({ok:false,error:{code}});
 const authPost=(path,body,bearer)=>fetchImpl(authBase+'/auth/v1/'+path,{
  method:'POST',headers:{apikey:key,'Content-Type':'application/json',...(bearer?{Authorization:'Bearer '+bearer}:{})},
  body:JSON.stringify(body),cache:'no-store',redirect:'error',credentials:'omit',signal:AbortSignal.timeout(10000),
 });
 return Object.freeze({
  kind:'live',
  isExpired:()=>token!==null&&expires<=now(),
  clear,
  async signInWithPassword({email,password}={}){
   if(signing||token)return failed('busy');
   if(typeof email!=='string'||email.length>254||!email.includes('@')||typeof password!=='string'||!password||password.length>1024)return failed('invalid_request');
   clear();const generation=epoch;const started=now();signing=true;
   try{
    if(!await ready()||generation!==epoch)return failed('unavailable');
    const r=await authPost('token?grant_type=password',{email:email.trim(),password});
    if(!r.ok)return failed(r.status===429?'rate_limited':'unauthorized');
    const v=await r.json();
    if(generation!==epoch)return failed('unauthorized');
    if(typeof v?.access_token!=='string'||!v.access_token||v.access_token.length>16384||
      !Number.isFinite(v.expires_in)||v.expires_in<=0||v.expires_in>86400)return failed('invalid_response');
    if(started+v.expires_in*1000<=now())return failed('unauthorized');
    token=v.access_token;expires=started+v.expires_in*1000;
    return {ok:true};
   }catch{return failed('unavailable');}
   finally{signing=false;}
  },
  async signOut(){
   const old=token;clear();
   if(!old)return {ok:true};
   try{const r=await authPost('logout?scope=local',{},old);return r.ok||r.status===401?{ok:true}:failed('unavailable');}
   catch{return failed('unavailable');}
  },
  async authorizedFetch(url,options={}){
   const u=new URL(url);
   const restoreRead=options.method==='POST'&&u.pathname==='/v1/multi-teacher/admin/restores/list'||
     (options.method??'GET')==='GET'&&/^\/v1\/multi-teacher\/admin\/restores\/[0-9a-f-]{36}$/.test(u.pathname);
   if(u.origin!==base||u.username||u.password||u.search||u.hash||
      !restoreRead&&!/^\/v1\/multi-teacher\/admin\/(?:email\/(?:issue|verify|status)|applications(?:\/[0-9a-f-]{36}\/decision)?|teachers\/(?:list|[0-9a-f-]{36}(?:\/status)?))$/.test(u.pathname))throw Error('invalid review endpoint');
   if(!token||expires<=now()){clear();return unauth();}
   const generation=epoch;
   if(online){
     const method=options.method??'GET';
     const route=u.pathname.slice('/v1/multi-teacher/admin/'.length);
     const allowed=method==='GET'&&(/^(?:email\/status|applications|teachers\/[0-9a-f-]{36}|restores\/[0-9a-f-]{36})$/.test(route))||
       method==='POST'&&(/^(?:email\/(?:issue|verify)|teachers\/list|applications\/[0-9a-f-]{36}\/decision|restores\/list)$/.test(route))||
       method==='PATCH'&&/^teachers\/[0-9a-f-]{36}\/status$/.test(route);
     if(!allowed)throw Error('invalid review method');
     if(!await ready())return new Response(null,{status:503});
     if(generation!==epoch||!token||expires<=now())return unauth();
   }
   const headers=new Headers(options.headers);
   headers.set('Authorization','Bearer '+token);
   const r=await fetchImpl(u.href,{...options,headers,redirect:'error',credentials:'omit',cache:'no-store'});
   if(generation!==epoch)return unauth();
   if(r.status===401)clear();
   return r;
  },
 });
}
