import { createMiddleware } from 'hono/factory';
import type { AppEnv } from '../context.ts';
import { dbContext } from '../db/context.ts';
import { reviewStaffAccess,type ReviewStaffScope } from '../db/review-staff-access.ts';
import { ApiError } from '../errors.ts';
import { parseUuidParam } from '../http/headers.ts';

/** Unmounted candidate. Call after signed JWT + live session middleware.
 * Explicitly select action at route definition, not from a client parameter.
 * Never use on mixed student/staff routes; those need separate scope review.
 * Place before idempotency/cache lookup and keep existing DB authorization.
 */
export function requireReviewStaff(enabled:boolean,action:ReviewStaffScope['action']){
 return createMiddleware<AppEnv>(async(c,next)=>{
   c.header('Cache-Control','no-store');
   if(enabled!==true) throw new ApiError('not_found');
   const scope:ReviewStaffScope=action==='staff'?{action}:{action,workspaceId:parseUuidParam(c.req.param('wsId'),'wsId')};
   if(!await reviewStaffAccess(dbContext(c),scope)) throw new ApiError(action==='staff'?'role_required':'not_found');
   return next();
 });
}
