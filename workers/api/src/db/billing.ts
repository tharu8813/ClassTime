import { ApiError } from '../errors.ts';
import type { DbContext } from './context.ts';
import { privilegedDb } from './privileged.ts';

/** Grade R/S repository for the caller's own benefits (Pro trial). */

export interface SubscriptionRow {
  id: string;
  plan_code: string;
  source: 'paid' | 'trial' | 'beta' | 'manual';
  billing_cycle: 'monthly' | 'annual' | 'none';
  status: 'active' | 'past_due' | 'ended' | 'revoked';
  period_start: string;
  period_end: string;
  cancel_at_period_end: boolean;
}

const SUBSCRIPTION_COLUMNS = 'id,plan_code,source,billing_cycle,status,period_start,period_end,cancel_at_period_end';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * `public.claim_pro_trial(p_user_id)` with the verified actor. The function checks the teacher role, one claim per
 * user, open subscriptions and unresolved payments in one transaction (guard messages → errors.ts).
 */
export async function claimMyProTrial(ctx: DbContext): Promise<string> {
  const id = await privilegedDb(ctx).rpc<unknown>('claim_pro_trial', { p_user_id: ctx.actorId }, { schema: 'public', readOnly: false });
  if (typeof id !== 'string' || !UUID.test(id)) {
    throw new ApiError('upstream_unavailable', { status: 502, cause: new Error('claim_pro_trial returned no id') });
  }
  return id.toLowerCase();
}

/** One subscription of the caller's own individual billing account (other accounts' ids return null). */
export async function loadMyIndividualSubscription(ctx: DbContext, subscriptionId: string): Promise<SubscriptionRow | null> {
  const db = privilegedDb(ctx);
  const accounts = await db.select<{ id: string }>('billing_accounts', {
    select: 'id',
    owner_user_id: `eq.${ctx.actorId}`,
    scope: 'eq.individual',
    limit: '1',
  });
  const account = accounts[0];
  if (!account) return null;
  const rows = await db.select<SubscriptionRow>('subscriptions', {
    select: SUBSCRIPTION_COLUMNS,
    id: `eq.${subscriptionId}`,
    billing_account_id: `eq.${account.id}`,
    limit: '1',
  });
  return rows[0] ?? null;
}
