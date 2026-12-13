import { processEmailOutbox } from '../email/outbox.ts';
import { fiveMinuteWindowKey } from './email-dispatch.ts';
import type { ScheduledJob } from './registry.ts';

// Candidate only. Neither default nor online entry registers this job.
// The shared quota/lease/payload permit is mandatory, with no legacy fallback.
// The same job code prevents registering both processors in one registry.
export function createReviewEmailDispatchJob(process:typeof processEmailOutbox=processEmailOutbox):ScheduledJob {
  return {
    code:'email_dispatch',leaseSeconds:240,
    idempotencyKey:time=>fiveMinuteWindowKey('email_dispatch',time),
    async run(ctx){
      const result=await process(ctx.db,{},true);
      return {processedCount:result.sent+result.retried+result.failed+result.cancelled};
    },
  };
}
