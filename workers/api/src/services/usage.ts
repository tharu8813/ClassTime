import type { AdminUsageCollectResult } from '../../../../packages/api-contract/src/index.ts';
import {
  enqueueOperatorBudgetAlert,
  insertAuditLog,
  listUsageBudgets,
  readUsageInputsForCollection,
  upsertUsageSample,
} from '../db/admin.ts';
import type { DbContext, SystemDbContext } from '../db/context.ts';

export const DAILY_USAGE_JOB_CODE = 'daily_usage_collect';

function utcDayWindow(now: Date): { periodStart: string; periodEnd: string; dayKey: string } {
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0));
  const end = new Date(start.getTime() + 24 * 60 * 60 * 1000);
  const dayKey = start.toISOString().slice(0, 10);
  return { periodStart: start.toISOString(), periodEnd: end.toISOString(), dayKey };
}

async function deterministicUuid(seed: string): Promise<string> {
  const bytes = new TextEncoder().encode(seed);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  digest[6] = (digest[6]! & 0x0f) | 0x40;
  digest[8] = (digest[8]! & 0x3f) | 0x80;
  const hex = [...digest.slice(0, 16)].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/**
 * Collects daily usage samples (`service_usage_samples`) for R2 storage, DB row estimates,
 * and daily email count, and queues an idempotent operator alert (`email_deliveries`)
 * when any budget in `service_budget_status` reaches warning (80%) or exceeded.
 *
 * Designed for both Phase 7A's Cron job registry and manual admin trigger (`POST /v1/admin/usage:collect`).
 */
export async function collectDailyUsageMetrics(
  ctx: SystemDbContext | DbContext,
  now: Date = new Date(),
): Promise<AdminUsageCollectResult> {
  const collectedAt = now.toISOString();
  const { periodStart, periodEnd, dayKey } = utcDayWindow(now);
  const inputs = await readUsageInputsForCollection(ctx);

  const samples: Array<{
    componentCode: string;
    metric: string;
    unit: string;
    amount: number;
    source: 'internal' | 'estimate';
  }> = [
    { componentCode: 'storage', metric: 'storage_bytes', unit: 'bytes', amount: inputs.storageBytes, source: 'internal' },
    { componentCode: 'database', metric: 'profiles_count', unit: 'rows', amount: inputs.profilesCount, source: 'estimate' },
    { componentCode: 'database', metric: 'workspaces_count', unit: 'rows', amount: inputs.workspacesCount, source: 'estimate' },
    { componentCode: 'database', metric: 'publications_count', unit: 'rows', amount: inputs.publicationsCount, source: 'estimate' },
    { componentCode: 'email', metric: 'daily_emails_sent', unit: 'emails', amount: inputs.dailyEmailCount, source: 'internal' },
  ];

  for (const s of samples) {
    await upsertUsageSample(ctx, {
      componentCode: s.componentCode,
      metric: s.metric,
      unit: s.unit,
      periodStart,
      periodEnd,
      amount: s.amount,
      source: s.source,
      collectedAt,
    });
  }

  const budgets = await listUsageBudgets(ctx);
  let alertsQueued = 0;
  if (inputs.firstAdminUserId) {
    for (const budget of budgets) {
      if (budget.budget_status === 'warning' || budget.budget_status === 'exceeded') {
        const alertRequestId = await deterministicUuid(`ops_budget_alert:${budget.id}:${dayKey}:${budget.budget_status}`);
        await enqueueOperatorBudgetAlert(ctx, {
          recipientUserId: inputs.firstAdminUserId,
          requestId: alertRequestId,
          relatedEntityId: budget.id,
        });
        alertsQueued += 1;
      }
    }
  }

  const actorId = 'actorId' in ctx ? ctx.actorId : null;
  await insertAuditLog(ctx, {
    actorKind: actorId ? 'admin' : 'system',
    actorUserId: actorId,
    action: 'usage.collect',
    targetType: 'service_usage_samples',
    targetId: null,
    result: 'success',
    details: { count: samples.length, size_bytes: inputs.storageBytes, success: true },
  });

  return {
    collectedAt,
    samplesWritten: samples.length,
    alertsQueued,
    storageBytes: inputs.storageBytes,
    dailyEmails: inputs.dailyEmailCount,
  };
}
