import type { DbContext } from './context.ts';
import { privilegedDb } from './privileged.ts';
import { ApiError } from '../errors.ts';

export type ReviewStaffScope = { action:'staff' } | {
  action:'read'|'edit'|'grade'|'enrollments'|'owner'; workspaceId:string;
};
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
function valid(v:string){return typeof v==='string'&&uuid.test(v)&&v!=='00000000-0000-0000-0000-000000000000';}

/** Candidate only. Actor/session from requireAuth, never from request JSON.
 * This is a preflight, not a substitute for transactional business RPC checks. */
export async function reviewStaffAccess(ctx:DbContext, scope:ReviewStaffScope):Promise<boolean>{
  const workspaceId='workspaceId' in scope?scope.workspaceId:null;
  if(!valid(ctx.actorId)||!valid(ctx.sessionId)) return false;
  if(workspaceId!==null&&!valid(workspaceId)) throw new ApiError('invalid_request');
  const result=await privilegedDb(ctx).rpc<unknown>('review_worker_staff_access',{
    p_actor_id:ctx.actorId,p_session_id:ctx.sessionId,p_workspace_id:workspaceId,p_action:scope.action,
  },{schema:'api',readOnly:true});
  if(typeof result!=='boolean') throw new ApiError('upstream_unavailable',{status:502});
  return result;
}
