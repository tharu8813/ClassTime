import { z } from 'zod';

// A trusted server adapter must authenticate the account independently of the
// sending credential. Never accept this input from an HTTP request or webhook.
const usage = z.object({
  source: z.literal('resend'),
  account: z.string().min(1),
  environment: z.string().min(1),
  observedFrom: z.number().int().positive(),
  observedAt: z.number().int().positive(),
  daily: z.object({ used: z.number().int().min(0).max(100), limit: z.literal(100), resetAt: z.iso.datetime() }),
  monthly: z.object({ used: z.number().int().min(0).max(3000), limit: z.literal(3000), resetAt: z.iso.datetime() }),
});

export async function collectReviewUsage(
  read: () => Promise<unknown>,
  scope: {account:string; environment:string},
  clock: () => number = Date.now,
) {
  try {
    const result = usage.safeParse(await read());
    if (!result.success) return null;
    const {account, environment, observedFrom, observedAt, daily, monthly} = result.data;
    const now = clock();
    if (!Number.isSafeInteger(now) || account !== scope.account || environment !== scope.environment ||
        observedFrom > observedAt || observedAt > now || observedAt - observedFrom > 30_000 ||
        now - observedFrom >= 300_000) return null;
    const day = Date.parse(daily.resetAt);
    const month = Date.parse(monthly.resetAt);
    if (!Number.isFinite(day) || !Number.isFinite(month) || Math.min(day,month) <= now + 15_000 ||
        day - observedAt > 25*3600_000 || month - observedAt > 32*86400_000) return null;
    return {
      observed_from: new Date(observedFrom).toISOString(), observed_at: new Date(observedAt).toISOString(),
      daily_used: daily.used, monthly_used: monthly.used,
      daily_reset_at: daily.resetAt, monthly_reset_at: monthly.resetAt,
    };
  } catch {
    return null;
  }
}
