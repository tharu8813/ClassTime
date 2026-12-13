import { defaultDeps, type AppDeps } from '../deps.ts';
import type { SystemDbContext } from '../db/context.ts';
import { emailDispatchJob } from './email-dispatch.ts';
import { JobRegistry, type JobRunOutcome } from './registry.ts';
import { isWriteFrozen } from '../middleware/write-freeze.ts';

export function createDefaultJobRegistry(): JobRegistry {
  return new JobRegistry().register(emailDispatchJob);
}

export async function handleScheduled(
  controller: Pick<ScheduledController, 'scheduledTime' | 'cron'>,
  env: Env,
  _execCtx?: Pick<ExecutionContext, 'waitUntil'>,
  overrides: { deps?: Partial<AppDeps>; registry?: JobRegistry } = {},
): Promise<JobRunOutcome[]> {
  // Even job bookkeeping (automation_runs) is a database write, so a frozen deployment runs nothing.
  if (isWriteFrozen(env as { WRITE_FREEZE?: string })) return [];
  const deps: AppDeps = { ...defaultDeps, ...overrides.deps };
  const db: SystemDbContext = {
    requestId: crypto.randomUUID(),
    env,
    deps,
  };
  const registry = overrides.registry ?? createDefaultJobRegistry();
  return registry.runAll({
    db,
    scheduledTime: controller.scheduledTime,
    cron: controller.cron,
  });
}
