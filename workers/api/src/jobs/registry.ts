import type { SystemDbContext } from '../db/context.ts';
import { finishAutomationRun, startAutomationRun } from '../db/email.ts';

export interface JobContext {
  db: SystemDbContext;
  scheduledTime: number;
  cron: string;
}

export interface ScheduledJobResult {
  processedCount: number;
}

export interface ScheduledJob {
  readonly code: string;
  readonly leaseSeconds?: number;
  idempotencyKey(scheduledTime: number): string;
  run(ctx: JobContext): Promise<ScheduledJobResult>;
}

export interface JobRunOutcome {
  jobCode: string;
  idempotencyKey: string;
  status: 'succeeded' | 'failed' | 'skipped_duplicate';
  processedCount: number;
  errorCode?: string;
}

/**
 * Sequential Cron job registry backed by `public.automation_runs`.
 * Other phases (e.g., Phase 8A R2 cleanup, Phase 8C usage aggregation) register jobs here.
 */
export class JobRegistry {
  private readonly jobs: ScheduledJob[] = [];

  register(job: ScheduledJob): this {
    if (this.jobs.some((existing) => existing.code === job.code)) {
      throw new Error(`Duplicate scheduled job code: ${job.code}`);
    }
    this.jobs.push(job);
    return this;
  }

  list(): readonly ScheduledJob[] {
    return this.jobs;
  }

  async runAll(ctx: JobContext): Promise<JobRunOutcome[]> {
    const outcomes: JobRunOutcome[] = [];

    for (const job of this.jobs) {
      const idempotencyKey = job.idempotencyKey(ctx.scheduledTime);
      const leaseSeconds = job.leaseSeconds ?? 240;

      let runRow;
      try {
        runRow = await startAutomationRun(ctx.db, job.code, idempotencyKey, leaseSeconds);
      } catch (error) {
        outcomes.push({
          jobCode: job.code,
          idempotencyKey,
          status: 'failed',
          processedCount: 0,
          errorCode: error instanceof Error ? error.name.slice(0, 100) : 'start_failed',
        });
        continue;
      }

      if (!runRow.acquired || !runRow.run_id) {
        outcomes.push({
          jobCode: job.code,
          idempotencyKey,
          status: 'skipped_duplicate',
          processedCount: 0,
        });
        continue;
      }

      try {
        const result = await job.run(ctx);
        await finishAutomationRun(ctx.db, runRow.run_id, 'succeeded', result.processedCount, null);
        outcomes.push({
          jobCode: job.code,
          idempotencyKey,
          status: 'succeeded',
          processedCount: result.processedCount,
        });
      } catch (error) {
        const errorCode = error instanceof Error ? error.name.slice(0, 100) : 'job_failed';
        try {
          await finishAutomationRun(ctx.db, runRow.run_id, 'failed', 0, errorCode);
        } catch {
          // Best-effort failure recording; lease_until will expire if DB is unreachable.
        }
        outcomes.push({
          jobCode: job.code,
          idempotencyKey,
          status: 'failed',
          processedCount: 0,
          errorCode,
        });
      }
    }

    return outcomes;
  }
}
