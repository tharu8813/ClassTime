import { processEmailOutbox } from '../email/outbox.ts';
import type { ScheduledJob } from './registry.ts';

/** 5-minute UTC window key so duplicate triggers in the same slot are skipped by `automation_runs`. */
export function fiveMinuteWindowKey(jobCode: string, scheduledTime: number): string {
  const bucketMs = Math.floor(scheduledTime / (5 * 60 * 1000)) * (5 * 60 * 1000);
  const iso = new Date(bucketMs).toISOString().slice(0, 16);
  return `${jobCode}:${iso}`;
}

export const emailDispatchJob: ScheduledJob = {
  code: 'email_dispatch',
  leaseSeconds: 240,
  idempotencyKey(scheduledTime: number): string {
    return fiveMinuteWindowKey('email_dispatch', scheduledTime);
  },
  async run(ctx) {
    const result = await processEmailOutbox(ctx.db, { now: new Date(ctx.scheduledTime) });
    return { processedCount: result.sent + result.retried + result.failed + result.cancelled };
  },
};
