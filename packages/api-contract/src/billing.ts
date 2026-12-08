import { z } from 'zod';
import { Timestamp, Uuid } from './common.ts';

/** `components.schemas.Subscription` (`public.subscriptions`, no provider references). */
export const Subscription = z.object({
  id: Uuid,
  planCode: z.string(),
  source: z.enum(['paid', 'trial', 'beta', 'manual']),
  billingCycle: z.enum(['monthly', 'annual', 'none']).optional(),
  status: z.enum(['active', 'past_due', 'ended', 'revoked']),
  periodStart: Timestamp.optional(),
  periodEnd: Timestamp.optional(),
  cancelAtPeriodEnd: z.boolean().optional(),
});
export type Subscription = z.infer<typeof Subscription>;
