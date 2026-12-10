import type { DbContext } from './context.ts';
import { privilegedDb } from './privileged.ts';
import { ApiError } from '../errors.ts';

/** Service-role-only, no owner UUID returned. The argument is always the verified caller. */
export async function databaseOwnerMatches(ctx: DbContext): Promise<boolean> {
  const result = await privilegedDb(ctx).rpc<unknown>('classroom_owner_matches', {
    p_actor_id: ctx.actorId,
  }, { schema: 'api', readOnly: true });
  if (typeof result !== 'boolean') {
    throw new ApiError('upstream_unavailable', { status: 502, cause: new Error('Invalid owner agreement response') });
  }
  return result;
}
