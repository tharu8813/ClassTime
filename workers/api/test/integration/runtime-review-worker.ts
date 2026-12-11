// Test-only entrypoint, never referenced by the production Wrangler config.
// It accepts only an explicitly configured local synthetic issuer key and DB.
import { createLocalJWKSet } from 'jose';
import { createApp } from '../../src/app.ts';
import { issuerFor,verifyWithKeySet } from '../../src/auth/jwt.ts';
import { supabaseLiveSessionVerifier } from '../../src/db/live-session.ts';
import { createWorkspaceRoutes } from '../../src/routes/workspaces.ts';
import { createStorageRoutes } from '../../src/routes/storage.ts';
import { createGradingRoutes } from '../../src/routes/grading.ts';
import { createMultiTeacherReviewRoutes } from '../../src/routes/multi-teacher-review.ts';
type ReviewEnv=Env & {REVIEW_FIXTURE:string;REVIEW_PUBLIC_JWK:string};

export default {
 async fetch(request:Request,env:ReviewEnv,ctx:ExecutionContext):Promise<Response>{
  if(env.REVIEW_FIXTURE!=='disposable-ci-only'||!/^http:\/\/127\.0\.0\.1:\d+$/.test(env.SUPABASE_URL)||
     !env.SUPABASE_SECRET_KEY||!env.SUPABASE_PUBLISHABLE_KEY)return new Response(null,{status:404});
  const jwk=JSON.parse(env.REVIEW_PUBLIC_JWK);
  if(jwk.kty!=='EC'||jwk.crv!=='P-256'||jwk.d!==undefined)return new Response(null,{status:404});
  const keySet=createLocalJWKSet({keys:[jwk]});
  if(request.method==='GET'&&new URL(request.url).pathname==='/__review/ready'){
   return new Response('classtime-workerd-review-ready',{headers:{'Cache-Control':'no-store'}});
  }
  // Per-request diagnostic states only: no credentials, URLs, upstream
  // response bodies, account IDs or error messages enter the test output.
  let jwtState='not-run',sessionState='not-run',upstreamState='not-run';
  const app=createApp({
   async verifyAccessToken(token,bindings){
    try{const verified=await verifyWithKeySet(token,keySet,issuerFor(bindings.SUPABASE_URL));jwtState='verified';return verified;}
    catch(error){jwtState='rejected';throw error;}
   },
   liveSession:{async isLive(input){
    try{const live=await supabaseLiveSessionVerifier.isLive(input);sessionState=live?'live':'revoked';return live;}
    catch(error){sessionState='error';throw error;}
   }},
   rateLimit:async()=>true,
   async fetch(input,init){
    const u=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url);
    if(u.origin!==env.SUPABASE_URL||u.username||u.password||u.hash||!/^\/rest\/v1\/(?:rpc\/)?[a-z_][a-z0-9_]*$/.test(u.pathname)){upstreamState='origin-denied';throw Error('Non-local fixture upstream denied');}
    try{
     // Compatibility date 2026-12-07 predates default support for
     // redirect:'error'. Manual mode never follows a redirect; reject
     // the redirect explicitly before any credential can be forwarded.
     const response=await globalThis.fetch(u.href,{...init,redirect:'manual'});
     if([301,302,303,307,308].includes(response.status)){
      await response.body?.cancel();
      throw new Error('Fixture upstream redirect denied');
     }
     upstreamState='http-'+response.status;
     return response;
    }catch(error){
     const message=error instanceof Error?error.message:'';
     upstreamState=/network connection lost/i.test(message)?'network-lost':
      /private|prohibited|not allowed|disallowed/i.test(message)?'network-denied':
      /refused|ECONNREFUSED/i.test(message)?'connection-refused':
      error instanceof Error&&['TimeoutError','AbortError'].includes(error.name)?'timeout':
      /duplex|Request object|invalid URL|parse URL/i.test(message)?'request-shape-error':'fetch-error';
     throw error;
    }
   }
  },createWorkspaceRoutes(true),{storage:createStorageRoutes(true),grading:createGradingRoutes(true)});
  // Approval/challenge flow was already exercised against real local Auth.
  // The runtime phase has no mail capability at all.
  app.route('/',createMultiTeacherReviewRoutes({enabled:true,secretHex:'01'.repeat(32),send:async()=>false}));
  if(new URL(request.url).pathname.startsWith('/v1/multi-teacher/admin/email/'))return new Response(null,{status:404});
  const response=await app.fetch(request,env,ctx);
  const headers=new Headers(response.headers);
  headers.set('X-Review-JWT',jwtState);
  headers.set('X-Review-Session',sessionState);
  headers.set('X-Review-Upstream',upstreamState);
  return new Response(response.body,{status:response.status,headers});
 }
};
