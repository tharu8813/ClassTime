import type { Hono } from 'hono';
import type { AppEnv } from './context.ts';
import { defaultDeps, type AppDeps } from './deps.ts';
import { createOnlineCandidate } from './online-candidate.ts';
import { onlinePromotionAllowed, promotionIdentity } from './db/online-promotion.ts';
import { onlineBuildCommit } from './online-build-identity.ts';

/**
 * Separate online candidate. Never mount it from the default entry.
 * A valid secret is necessary but not sufficient: every request checks
 * the exact deployment identity against the owner-only database approval.
 * Real mail and scheduled jobs remain disabled.
 */
const unavailable=()=>Response.json({error:{code:'upstream_unavailable'}},
  {status:503,headers:{'Cache-Control':'no-store'}});

export function createOnlineEntry(overrides:Partial<AppDeps>={},bundleCommit:string=onlineBuildCommit) {
  const deps:AppDeps={...defaultDeps,...overrides};
  let cached:{secret:string;app:Hono<AppEnv>}|null=null;
  function appFor(env:Env):Hono<AppEnv>|null {
    const secret=(env as unknown as Record<string,unknown>).REVIEW_ADMIN_CHALLENGE_SECRET;
    if(typeof secret!=='string'||!/^[a-f0-9]{64}$/.test(secret)||/^0+$/.test(secret))return null;
    if(cached?.secret!==secret){
      cached={secret,app:createOnlineCandidate(deps,{secretHex:secret,send:async()=>false})};
    }
    return cached.app;
  }
  return {
    async fetch(request,env,ctx) {
      const app=appFor(env);
      if(!app||!promotionIdentity(env,bundleCommit))return unavailable();
      // This extra candidate-only rate limit protects the DB approval probe.
      // Fail closed on a missing binding or limiter outage; no raw IP logged.
      try{
        if(!env.RATE_LIMIT_PROMOTION)return unavailable();
        const ip=request.headers.get('CF-Connecting-IP')??'unknown';
        const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode('classtime-promotion:'+ip));
        const key=Array.from(new Uint8Array(digest).slice(0,16),b=>b.toString(16).padStart(2,'0')).join('');
        if(!(await env.RATE_LIMIT_PROMOTION.limit({key})).success){
          return Response.json({error:{code:'rate_limited'}},{status:429,
            headers:{'Cache-Control':'no-store','Retry-After':'60'}});
        }
      }catch{return unavailable();}
      if(!await onlinePromotionAllowed({env,deps,requestId:crypto.randomUUID()},bundleCommit))return unavailable();
      // Revocation blocks the next request. It cannot undo an already
      // dispatched write; route-level session/permission checks still apply.
      return app.fetch(request,env,ctx);
    },
    scheduled:(_controller,_env,_ctx)=>{
      // Never fall back to the legacy mail outbox, even with stale triggers.
    },
  } satisfies ExportedHandler<Env>;
}

export default createOnlineEntry();
