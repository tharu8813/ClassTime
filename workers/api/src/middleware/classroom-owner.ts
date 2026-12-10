import { createMiddleware } from 'hono/factory';
import type { AppEnv } from '../context.ts';
import { ApiError } from '../errors.ts';
import { dbContext, type DbContext } from '../db/context.ts';
import { databaseOwnerMatches } from '../db/classroom-owner.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A server binding, never a request value or editable Auth metadata. Fail closed for missing/invalid configuration. */
export function isClassroomOwner(env: Pick<Env, 'PRIVATE_CLASSROOM_OWNER_ID'>, actorId: string): boolean {
  const owner = env.PRIVATE_CLASSROOM_OWNER_ID;
  return typeof owner === 'string' && UUID.test(owner)
    && owner !== '00000000-0000-0000-0000-000000000000'
    && UUID.test(actorId) && owner.toLowerCase() === actorId.toLowerCase();
}

/** An additional restriction: existing role, workspace ownership and session checks must still run. */
export function assertClassroomOwner(env: Pick<Env, 'PRIVATE_CLASSROOM_OWNER_ID'>, actorId: string): void {
  if (!isClassroomOwner(env, actorId)) throw new ApiError('role_required');
}

/** Verify both independent owner configurations. Never cache agreement across requests. */
export async function hasClassroomOwnerAgreement(ctx: DbContext): Promise<boolean> {
  return isClassroomOwner(ctx.env, ctx.actorId) && await databaseOwnerMatches(ctx);
}

export async function assertClassroomOwnerAgreement(ctx: DbContext): Promise<void> {
  if (!await hasClassroomOwnerAgreement(ctx)) throw new ApiError('role_required');
}

/** Apply only to staff-only routes, after verified auth/live session and user rate limiting. */
export const requireClassroomOwner = createMiddleware<AppEnv>(async (c, next) => {
  await assertClassroomOwnerAgreement(dbContext(c));
  return next();
});
