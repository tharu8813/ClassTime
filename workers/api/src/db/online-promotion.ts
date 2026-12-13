import type { SystemDbContext } from './context.ts';
import { privilegedDb } from './privileged.ts';

// Fixed development project only. Require the immutable-in-bundle commit
// as well as the configured value. Independent artifact verification and
// deployment authorization remain necessary.
const devOrigin='https://ubwtikzzocuusknonxwp.supabase.co';
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export function promotionIdentity(env:Env,bundleCommit:string) {
  const commit=env.BUILD_COMMIT;
  const approval=env.ONLINE_PROMOTION_APPROVAL_ID;
  if(env.SUPABASE_URL!==devOrigin||
     typeof commit!=='string'||!/^[0-9a-f]{40}$/.test(commit)||/^0+$/.test(commit)||
     commit!==bundleCommit||
     typeof approval!=='string'||!uuid.test(approval)||approval==='00000000-0000-0000-0000-000000000000')return null;
  return {commit,approval};
}

export async function onlinePromotionAllowed(ctx:SystemDbContext,bundleCommit:string):Promise<boolean> {
  const identity=promotionIdentity(ctx.env,bundleCommit);
  if(!identity)return false;
  try{
    // Preserve the privileged DB boundary. Never follow redirects carrying
    // the server credential. No request-supplied identity or cached verdict.
    const db=privilegedDb({...ctx,deps:{...ctx.deps,fetch:async(input,init)=>{
      const result=await ctx.deps.fetch(input,{...init,redirect:'manual',headers:{...Object.fromEntries(new Headers(init?.headers)), 'Cache-Control':'no-store'}});
      if(result.redirected||result.status>=300&&result.status<400)throw Error('promotion_redirect');
      return result;
    }}});
    const result=await db.rpc<unknown>('multi_teacher_promotion_allowed',{
      p_deployment_commit:identity.commit,p_approval_id:identity.approval,
    },{schema:'api',readOnly:true});
    return result===true;
  }catch{return false;}
}
