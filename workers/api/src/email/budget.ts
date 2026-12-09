/**
 * Daily email budget guard (Resend free tier: 100/day, shared with Supabase Auth SMTP).
 * Default outbox cap is 85/day (leaving headroom for Auth SMTP).
 * At >=90% of cap: defer non-critical notifications to next UTC day, allow critical security/deletion emails.
 * At >=100% of cap: pause all outbox sends until next UTC day.
 */

export const DEFAULT_DAILY_BUDGET_LIMIT = 85;
export const BUDGET_WARNING_RATIO = 0.9;

export interface BudgetEvaluation {
  limit: number;
  sentToday: number;
  allowAny: boolean;
  allowNonCritical: boolean;
  dayStart: string;
  dayEnd: string;
}

export function utcDayWindow(now: Date = new Date()): { dayStart: string; dayEnd: string } {
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0, 0));
  const end = new Date(start.getTime() + 24 * 60 * 60 * 1000);
  return { dayStart: start.toISOString(), dayEnd: end.toISOString() };
}

export function parseDailyBudgetLimit(raw?: string): number {
  if (!raw) return DEFAULT_DAILY_BUDGET_LIMIT;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100000) {
    return DEFAULT_DAILY_BUDGET_LIMIT;
  }
  return parsed;
}

export function evaluateDailyBudget(
  sentToday: number,
  rawLimit?: string,
  now: Date = new Date(),
): BudgetEvaluation {
  const limit = parseDailyBudgetLimit(rawLimit);
  const { dayStart, dayEnd } = utcDayWindow(now);
  const safeSent = Math.max(0, sentToday);
  const warningThreshold = Math.ceil(limit * BUDGET_WARNING_RATIO);

  return {
    limit,
    sentToday: safeSent,
    allowAny: safeSent < limit,
    allowNonCritical: safeSent < warningThreshold,
    dayStart,
    dayEnd,
  };
}
