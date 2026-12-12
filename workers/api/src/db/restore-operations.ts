import { z } from 'zod';
import { ApiError } from '../errors.ts';
import type { DbContext } from './context.ts';
import { privilegedDb } from './privileged.ts';

const id = z.uuid();
const phase = z.enum(['reserved','staging','frozen','prepared','expired_held','inspect_put',
  'inspect_cleanup','inspect_release','cleaned','restored']);
export const restoreFilter = z.strictObject({cursor:id.optional(),phase:phase.optional()});
const timestamp = z.iso.datetime({offset:true});
const operation = z.strictObject({
  jobId:id,sourceId:id,targetId:id,phase,createdAt:timestamp.nullable(),expiresAt:timestamp,
  expired:z.boolean(),reservedBytes:z.string().regex(/^\d{1,19}$/),heldBytes:z.string().regex(/^\d{1,19}$/),objectCount:z.int().min(1).max(10),
  createdCount:z.int().nonnegative(),pendingPuts:z.int().min(0).max(100),
  conditionFailures:z.int().min(0).max(100),lastEventAt:timestamp.nullable(),
}).refine(row=>row.createdCount<=row.objectCount &&
  (['cleaned','restored','inspect_release'].includes(row.phase) ? row.heldBytes==='0' : row.heldBytes===row.reservedBytes));
const response = z.strictObject({
  status:z.literal('ok'),items:z.array(operation).max(20),nextCursor:id.nullable(),
});

export async function readRestoreOperations(ctx:DbContext,filter:z.infer<typeof restoreFilter>,jobId?:string) {
  if (!ctx.actorId || ctx.actorId!==ctx.env.PRIVATE_CLASSROOM_OWNER_ID?.toLowerCase())
    throw new ApiError('forbidden');
  const raw=await privilegedDb(ctx).rpc<unknown>('review_admin_restore_operations',{
    p_actor_id:ctx.actorId,p_session_id:ctx.sessionId,p_job_id:jobId??null,
    p_cursor:filter.cursor??null,p_phase:filter.phase??null,
  },{schema:'api',readOnly:true});
  if (z.strictObject({status:z.literal('denied')}).safeParse(raw).success) throw new ApiError('forbidden');
  const parsed=response.safeParse(raw);
  if (!parsed.success) throw new ApiError('upstream_unavailable');
  const {items,nextCursor}=parsed.data;
  if (jobId) {
    if (!items.length) throw new ApiError('not_found');
    if (items.length!==1 || items[0]?.jobId!==jobId || nextCursor) throw new ApiError('upstream_unavailable');
    return items[0]!;
  }
  if (items.some((row,i)=>(filter.phase && row.phase!==filter.phase) ||
      row.jobId<=(items[i-1]?.jobId??filter.cursor??'')) ||
      (nextCursor && (items.length!==20 || items.at(-1)?.jobId!==nextCursor)))
    throw new ApiError('upstream_unavailable');
  return {items,nextCursor};
}
