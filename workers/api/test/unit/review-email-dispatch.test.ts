import {describe,expect,it,vi} from 'vitest';
import {createReviewEmailDispatchJob} from '../../src/jobs/review-email-dispatch.ts';
import {emailDispatchJob} from '../../src/jobs/email-dispatch.ts';
import {JobRegistry} from '../../src/jobs/registry.ts';
import type {JobContext} from '../../src/jobs/registry.ts';
import type {processEmailOutbox} from '../../src/email/outbox.ts';
const ctx={db:{},scheduledTime:Date.parse('2026-12-13T06:00:00Z'),cron:'*/5 * * * *'} as JobContext;
describe('unmounted quota-aware job',()=>{
 it('uses the shared permit path and same automation idempotency key',async()=>{
  const processor=vi.fn<typeof processEmailOutbox>().mockResolvedValue({
    dispatched:true,leased:4,sent:1,retried:1,failed:1,cancelled:1,sentToday:1,
  });
  const job=createReviewEmailDispatchJob(processor);
  expect(job.code).toBe(emailDispatchJob.code);
  expect(job.idempotencyKey(ctx.scheduledTime)).toBe(emailDispatchJob.idempotencyKey(ctx.scheduledTime));
  expect(await job.run(ctx)).toEqual({processedCount:4});
  expect(processor).toHaveBeenCalledExactlyOnceWith(ctx.db,{},true);
  expect(()=>new JobRegistry().register(emailDispatchJob).register(job)).toThrow();
 });
 it('never falls back after review failure',async()=>{
  const processor=vi.fn<typeof processEmailOutbox>().mockRejectedValue(Error('synthetic failure'));
  await expect(createReviewEmailDispatchJob(processor).run(ctx)).rejects.toThrow();
  expect(processor).toHaveBeenCalledExactlyOnceWith(ctx.db,{},true);
 });
});
