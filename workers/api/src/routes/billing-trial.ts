import { Hono } from 'hono';
import { z } from 'zod';
import { Subscription } from '../../../../packages/api-contract/src/index.ts';
import { claimMyProTrial, loadMyIndividualSubscription } from '../db/billing.ts';
import { dbContext } from '../db/context.ts';
import { readServiceFlag } from '../db/service-flags.ts';
import { isoTimestamp } from '../db/upstream.ts';
import { ApiError } from '../errors.ts';
import { readJsonBody } from '../http/body.ts';
import { requireAuth } from '../middleware/auth.ts';
import { userRateLimit } from '../middleware/rate-limit.ts';
import { parseIdempotencyKey, withIdempotency } from '../services/idempotency.ts';
import { waitUntilFor } from '../services/wait-until.ts';
import type { AppEnv } from '../context.ts';

/**
 * POST /v1/billing/trial:claim — one-time Pro trial for teachers (grade R `public.claim_pro_trial`).
 * No payment is involved. Teacher role, one claim per user and open subscriptions are checked inside the DB function;
 * its guard messages map to 403 `role_required` / 409 `state_conflict` (db/errors.ts).
 */
export const billingTrialRoutes = new Hono<AppEnv>();

// Archived commercial behavior. Intentionally NOT mounted by createApp; retained for isolated historical regression tests.
export const legacyBillingTrialRoutes = new Hono<AppEnv>();

/** The body is optional; when sent it must be an empty object (no client-chosen plan, user or period). */
const TrialClaimBody = z.strictObject({});

billingTrialRoutes.post('/v1/billing/trial:claim', requireAuth({ liveSession: true }), userRateLimit, async (c) => {
  parseIdempotencyKey(c.req.header('Idempotency-Key'));
  const hasBody = c.req.raw.body !== null && c.req.header('Content-Length') !== '0';
  if (hasBody) await readJsonBody(c, TrialClaimBody);
  // Private classroom policy supersedes the historical quota flag. No claim RPC or cached success can run.
  throw new ApiError('trial_disabled_during_free_launch');
});

legacyBillingTrialRoutes.post('/v1/billing/trial:claim', requireAuth({ liveSession: true }), userRateLimit, async (c) => {
  const key = parseIdempotencyKey(c.req.header('Idempotency-Key'));
  const hasBody = c.req.raw.body !== null && c.req.header('Content-Length') !== '0';
  if (hasBody) await readJsonBody(c, TrialClaimBody);
  const ctx = dbContext(c);
  if ((await readServiceFlag(ctx, 'free_launch_mode')) === true) {
    throw new ApiError('trial_disabled_during_free_launch');
  }

  const result = await withIdempotency(
    { actorId: ctx.actorId, operation: 'billing.trial_claim', key, body: '{}', waitUntil: waitUntilFor(c) },
    async () => {
      const subscriptionId = await claimMyProTrial(ctx);
      const row = await loadMyIndividualSubscription(ctx, subscriptionId);
      if (!row) throw new ApiError('internal', { cause: new Error('Claimed subscription not visible to its owner') });
      const data = Subscription.parse({
        id: row.id,
        planCode: row.plan_code,
        source: row.source,
        billingCycle: row.billing_cycle,
        status: row.status,
        periodStart: isoTimestamp(row.period_start),
        periodEnd: isoTimestamp(row.period_end),
        cancelAtPeriodEnd: row.cancel_at_period_end,
      });
      return { status: 200, data };
    },
  );
  return c.json({ data: result.data }, 200, result.replayed ? { 'Idempotent-Replayed': 'true' } : {});
});
