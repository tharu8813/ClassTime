/**
 * Exponential backoff schedule for retryable email failures (429 / 5xx / network timeout).
 * Spec: EMAIL_ARCHITECTURE.md 4 — 1m, 5m, 30m, 2h, max 5 total attempts.
 */

export const MAX_EMAIL_ATTEMPTS = 5;
export const BACKOFF_DELAYS_SECONDS = [60, 300, 1800, 7200] as const;
const MAX_RETRY_AFTER_SECONDS = 86400;

export function backoffSecondsForAttempt(attemptCount: number): number {
  const index = Math.max(0, Math.min(attemptCount - 1, BACKOFF_DELAYS_SECONDS.length - 1));
  return BACKOFF_DELAYS_SECONDS[index] ?? 7200;
}

export function computeNextAttemptAt(
  attemptCount: number,
  now: Date = new Date(),
  retryAfterSeconds?: number | null,
): string | null {
  if (attemptCount >= MAX_EMAIL_ATTEMPTS) return null;
  let delaySeconds = backoffSecondsForAttempt(attemptCount);
  if (typeof retryAfterSeconds === 'number' && Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0) {
    delaySeconds = Math.min(Math.max(delaySeconds, Math.ceil(retryAfterSeconds)), MAX_RETRY_AFTER_SECONDS);
  }
  return new Date(now.getTime() + delaySeconds * 1000).toISOString();
}
