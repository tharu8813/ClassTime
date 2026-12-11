// Test-only entrypoint, never referenced by the production Wrangler config.
// It accepts only an explicitly configured local synthetic issuer key and DB.
import { createLocalJWKSet } from 'jose';
import { createApp } from '../../src/app.ts';
import { issuerFor,verifyWithKeySet } from '../../src/auth/jwt.ts';
import { createWorkspaceRoutes } from '../../src/routes/workspaces.ts';
import { createStorageRoutes } from '../../src/routes/storage.ts';
import { createGradingRoutes } from '../../src/routes/grading.ts';
import { createMultiTeacherReviewRoutes } from '../../src/routes/multi-teacher-review.ts';
type ReviewEnv=Env & {REVIEW_FIXTURE:string;REVIEW_PUBLIC_JWK:string};

export default {
 async fetch(request:Request,env:ReviewEnv,ctx:ExecutionContext):Promise<Response>{
  if(env.REVIEW_FIXTURE!=='disposable-ci-only'||!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(env.SUPABASE_URL)||
     !env.SUPABASE_SECRET_KEY||!env.SUPABASE_PUBLISHABLE_KEY)return new Response(null,{status:404});
  const jwk=JSON.parse(env.REVIEW_PUBLIC_JWK);
  if(jwk.kty!=='EC'||jwk.crv!=='P-256'||jwk.d!==undefined)return new Response(null,{status:404});
  const keySet=createLocalJWKSet({keys:[jwk]});
  const app=createApp({
   async verifyAccessToken(token,bindings){return verifyWithKeySet(token,keySet,issuerFor(bindings.SUPABASE_URL));},
   rateLimit:async()=>true,
   fetch(input,init){
    const u=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url);
    if(u.origin!==env.SUPABASE_URL||u.username||u.password)throw Error('Non-local fixture upstream denied');
    return fetch(input,{...init,redirect:'error'});
   }
  },createWorkspaceRoutes(true),{storage:createStorageRoutes(true),grading:createGradingRoutes(true)});
  // Approval/challenge flow was already exercised against real local Auth.
  // The runtime phase has no mail capability at all.
  app.route('/',createMultiTeacherReviewRoutes({enabled:true,secretHex:'01'.repeat(32),send:async()=>false}));
  if(new URL(request.url).pathname.startsWith('/v1/multi-teacher/admin/email/'))return new Response(null,{status:404});
  return app.fetch(request,env,ctx);
 }
};
