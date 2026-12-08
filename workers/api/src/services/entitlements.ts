import { PLAN_CODES, type Entitlements } from '../../../../packages/api-contract/src/index.ts';
import type { DbContext } from '../db/context.ts';
import { listEnabledPlanFeatures, listPlanRows, type PlanRow } from '../db/catalog.ts';
import { loadMyEntitlementRows, type EntitlementRow } from '../db/entitlements.ts';
import { ApiError } from '../errors.ts';
import { isoTimestamp } from '../db/upstream.ts';

/**
 * Effective entitlement summary (DATABASE_ACCESS.md 3.2). Display only: every online API re-checks on the server and
 * the DB limit triggers stay the final guard. Local (offline) features are never gated by this.
 *
 * Choice between the caller's billing accounts: highest `access_state` (active > organization_grace > free >
 * read_only); on a tie the individual account wins. No billing account at all ⇒ the `free` plan defaults.
 */

const ACCESS_RANK: Record<string, number> = { active: 3, organization_grace: 2, free: 1, read_only: 0 };
type PlanCode = (typeof PLAN_CODES)[number];
type AccessState = Entitlements['accessState'];

export function chooseEntitlement(rows: readonly EntitlementRow[]): EntitlementRow | undefined {
  let best: EntitlementRow | undefined;
  for (const row of rows) {
    if (!(row.access_state in ACCESS_RANK)) continue;
    if (!best) {
      best = row;
      continue;
    }
    const diff = (ACCESS_RANK[row.access_state] ?? -1) - (ACCESS_RANK[best.access_state] ?? -1);
    if (diff > 0 || (diff === 0 && row.scope === 'individual' && best.scope !== 'individual')) best = row;
  }
  return best;
}

/** numeric/integer column → safe integer or null (PostgREST may send numeric as a number or a string). */
export function limitValue(value: number | string | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const number = typeof value === 'number' ? value : Number(value);
  return Number.isSafeInteger(number) ? number : null;
}

function isPlanCode(value: string): value is PlanCode {
  return (PLAN_CODES as readonly string[]).includes(value);
}

export async function buildMyEntitlements(ctx: DbContext): Promise<Entitlements> {
  const rows = await loadMyEntitlementRows(ctx);
  const chosen = chooseEntitlement(rows);
  const planCode = chosen?.effective_plan_code ?? 'free';
  if (!isPlanCode(planCode)) throw new ApiError('internal', { cause: new Error('Unknown plan code in billing_entitlements') });

  const [plans, features] = await Promise.all([listPlanRows(ctx, planCode), listEnabledPlanFeatures(ctx, planCode)]);
  const plan: PlanRow | undefined = plans[0];
  if (!plan) throw new ApiError('internal', { cause: new Error('Plan missing from catalog') });

  const limits: Record<string, number | null> = chosen
    ? {
        teacherSeats: limitValue(chosen.teacher_seats),
        maxWorkspaces: limitValue(plan.max_workspaces),
        maxPublishedWorkspaces: limitValue(chosen.max_published_workspaces),
        maxStudentsPerWorkspace: limitValue(chosen.max_students_per_workspace),
        maxLessonsPerWorkspace: limitValue(plan.max_lessons_per_workspace),
        maxProblemsPerLesson: limitValue(plan.max_problems_per_lesson),
        storageBytes: limitValue(chosen.storage_bytes),
        workspaceHistoryDays: limitValue(chosen.workspace_history_days),
        studentHistoryDays: limitValue(chosen.student_history_days),
        trashRetentionDays: limitValue(chosen.trash_retention_days),
        backupRetentionDays: limitValue(chosen.backup_retention_days),
        submissionRetentionDays: limitValue(chosen.submission_retention_days),
      }
    : {
        teacherSeats: limitValue(plan.teacher_seats),
        maxWorkspaces: limitValue(plan.max_workspaces),
        maxPublishedWorkspaces: limitValue(plan.max_published_workspaces),
        maxStudentsPerWorkspace: limitValue(plan.max_students_per_workspace),
        maxLessonsPerWorkspace: limitValue(plan.max_lessons_per_workspace),
        maxProblemsPerLesson: limitValue(plan.max_problems_per_lesson),
        storageBytes: limitValue(plan.storage_bytes),
        workspaceHistoryDays: limitValue(plan.workspace_history_days),
        studentHistoryDays: limitValue(plan.student_history_days),
        trashRetentionDays: limitValue(plan.trash_retention_days),
        backupRetentionDays: limitValue(plan.backup_retention_days),
        submissionRetentionDays: limitValue(plan.submission_retention_days),
      };

  return {
    billingAccountId: chosen?.billing_account_id ?? null,
    planCode,
    accessState: (chosen?.access_state ?? 'free') as AccessState,
    accessEnd: chosen?.access_end ? isoTimestamp(chosen.access_end) : null,
    canWrite: chosen ? chosen.can_write === true : true,
    features: features.map((row) => row.feature_code),
    limits,
  };
}
