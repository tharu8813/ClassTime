import { PLAN_CODES, type Entitlements } from '../../../../packages/api-contract/src/index.ts';
import type { DbContext, SystemDbContext } from '../db/context.ts';
import { listEnabledPlanFeatures, listPlanRows, type PlanRow } from '../db/catalog.ts';
import { loadFreeLaunchPolicy, loadMyEntitlementRows, type EntitlementRow } from '../db/entitlements.ts';
import { readServiceFlag } from '../db/service-flags.ts';
import { ApiError } from '../errors.ts';
import { isoTimestamp } from '../db/upstream.ts';

/**
 * Effective entitlement summary (DATABASE_ACCESS.md 3.2). Display only: every online API re-checks on the server and
 * the DB limit triggers stay the final guard. Local (offline) features are never gated by this.
 *
 * Choice between the caller's billing accounts: highest `access_state` (active > organization_grace > free >
 * read_only); on a tie the individual account wins. No billing account at all => the `free` plan defaults.
 *
 * When `free_launch_mode` is enabled in `service_feature_flags`, `service_launch_policies` overrides free-tier
 * limits and enables the free-launch feature set without mutating `plans`, `plan_features`, or `subscriptions`.
 */

const ACCESS_RANK: Record<string, number> = { active: 3, organization_grace: 2, free: 1, read_only: 0 };
type PlanCode = (typeof PLAN_CODES)[number];
type AccessState = Entitlements['accessState'];

// Preserve the original seeded value for recognition without rewriting an archived migration.
const LEGACY_FREE_LAUNCH_NOTICE =
  '현재 ClassTime 2.0은 정식 출시 기념 무료 공개 기간으로 운영 중이며, 모든 주요 수업·채점·동기화 기능을 결제 없이 이용하실 수 있습니다. 서비스 안정화를 위해 계정별 저장 용량 및 동시 운영 수업 수에는 기본 한도가 적용됩니다. 추후 유료 요금제 또는 정책 변경이 도입될 경우 최소 30일 전에 공지하며, 로컬 수업 파일(.classtime/.classworkspace) 및 기존 학습 기록은 안전하게 보존됩니다.';

export const DEFAULT_FREE_LAUNCH_NOTICE =
  'ClassTime 2.0은 비공개 교육 운영을 목표로 안정화 중입니다. 온라인 기능은 별도 구독이나 결제 없이 제공하는 방향이며, 저장 용량과 사용량에는 안전 한도가 적용됩니다. 오프라인 수업 파일은 기존 방식으로 이용할 수 있습니다.';

// The historical free_open_launch identifier is a quota/feature override, not an access-control policy.
export function normalizeFreeLaunchNotice(notice?: string | null): string {
  const value = notice?.trim();
  return !value || value === LEGACY_FREE_LAUNCH_NOTICE ? DEFAULT_FREE_LAUNCH_NOTICE : value;
}

export const DEFAULT_FREE_LAUNCH_FEATURES = [
  'grading.hidden_tests',
  'grading.database_tests',
  'grading.custom_rules',
  'grading.resource_limit_settings',
  'authoring.database',
  'authoring.external_ide',
  'authoring.required_gui_controls',
  'cloud.schedule_publish',
  'cloud.schedule_unpublish',
  'history.workspace_history',
  'history.restore_version',
  'history.compare_versions',
  'history.student_history',
  'history.restore_student_code',
  'ai.lesson_generation',
  'ai.workspace_generation',
  'ai.code_relationship',
] as const;

export const DEFAULT_FREE_LAUNCH_LIMITS = {
  maxWorkspaces: null as number | null,
  maxPublishedWorkspaces: 5,
  maxStudentsPerWorkspace: 40,
  storageBytes: 200_000_000,
  maxWorkspaceStorageBytes: 50_000_000,
  maxFileBytes: 10_000_000,
  workspaceHistoryDays: 14,
  studentHistoryDays: 14,
  trashRetentionDays: 14,
  backupRetentionDays: 30,
  submissionRetentionDays: 180,
} as const;

export interface ResolvedFreeLaunchPolicy {
  launchNotice: string;
  features: readonly string[];
  limits: {
    maxWorkspaces: number | null;
    maxPublishedWorkspaces: number | null;
    maxStudentsPerWorkspace: number | null;
    storageBytes: number;
    maxWorkspaceStorageBytes: number | null;
    maxFileBytes: number | null;
    workspaceHistoryDays: number;
    studentHistoryDays: number;
    trashRetentionDays: number;
    backupRetentionDays: number;
    submissionRetentionDays: number | null;
  };
}

export async function resolveFreeLaunchPolicy(ctx: SystemDbContext): Promise<ResolvedFreeLaunchPolicy> {
  const { policy, features } = await loadFreeLaunchPolicy(ctx);
  return {
    launchNotice: normalizeFreeLaunchNotice(policy?.launch_notice),
    features: features.length > 0 ? features : DEFAULT_FREE_LAUNCH_FEATURES,
    limits: {
      maxWorkspaces: policy ? limitValue(policy.max_workspaces) : DEFAULT_FREE_LAUNCH_LIMITS.maxWorkspaces,
      maxPublishedWorkspaces: policy
        ? limitValue(policy.max_published_workspaces)
        : DEFAULT_FREE_LAUNCH_LIMITS.maxPublishedWorkspaces,
      maxStudentsPerWorkspace: policy
        ? limitValue(policy.max_students_per_workspace)
        : DEFAULT_FREE_LAUNCH_LIMITS.maxStudentsPerWorkspace,
      storageBytes: (policy ? limitValue(policy.storage_bytes) : null) ?? DEFAULT_FREE_LAUNCH_LIMITS.storageBytes,
      maxWorkspaceStorageBytes: policy
        ? limitValue(policy.max_workspace_storage_bytes)
        : DEFAULT_FREE_LAUNCH_LIMITS.maxWorkspaceStorageBytes,
      maxFileBytes: policy ? limitValue(policy.max_file_bytes) : DEFAULT_FREE_LAUNCH_LIMITS.maxFileBytes,
      workspaceHistoryDays:
        (policy ? limitValue(policy.workspace_history_days) : null) ?? DEFAULT_FREE_LAUNCH_LIMITS.workspaceHistoryDays,
      studentHistoryDays:
        (policy ? limitValue(policy.student_history_days) : null) ?? DEFAULT_FREE_LAUNCH_LIMITS.studentHistoryDays,
      trashRetentionDays:
        (policy ? limitValue(policy.trash_retention_days) : null) ?? DEFAULT_FREE_LAUNCH_LIMITS.trashRetentionDays,
      backupRetentionDays:
        (policy ? limitValue(policy.backup_retention_days) : null) ?? DEFAULT_FREE_LAUNCH_LIMITS.backupRetentionDays,
      submissionRetentionDays: policy
        ? limitValue(policy.submission_retention_days)
        : DEFAULT_FREE_LAUNCH_LIMITS.submissionRetentionDays,
    },
  };
}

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

/** numeric/integer column => safe integer or null (PostgREST may send numeric as a number or a string). */
export function limitValue(value: number | string | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const number = typeof value === 'number' ? value : Number(value);
  return Number.isSafeInteger(number) ? number : null;
}

function isPlanCode(value: string): value is PlanCode {
  return (PLAN_CODES as readonly string[]).includes(value);
}

export async function buildMyEntitlements(ctx: DbContext): Promise<Entitlements> {
  const [rows, freeLaunchFlag] = await Promise.all([
    loadMyEntitlementRows(ctx),
    readServiceFlag(ctx, 'free_launch_mode'),
  ]);
  const freeLaunchEnabled = freeLaunchFlag === true;
  const chosen = chooseEntitlement(rows);
  const planCode = chosen?.effective_plan_code ?? 'free';
  if (!isPlanCode(planCode)) throw new ApiError('internal', { cause: new Error('Unknown plan code in billing_entitlements') });

  const [plans, features, launchPolicy] = await Promise.all([
    listPlanRows(ctx, planCode),
    listEnabledPlanFeatures(ctx, planCode),
    freeLaunchEnabled ? resolveFreeLaunchPolicy(ctx) : Promise.resolve(null),
  ]);
  const plan: PlanRow | undefined = plans[0];
  if (!plan) throw new ApiError('internal', { cause: new Error('Plan missing from catalog') });

  const accessState = (chosen?.access_state ?? 'free') as AccessState;
  const canWrite = chosen ? chosen.can_write === true : true;
  const isIndividualFree = !chosen || (chosen.scope === 'individual' && accessState === 'free');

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

  let effectiveFeatures = features.map((row) => row.feature_code);

  if (freeLaunchEnabled && launchPolicy) {
    if (canWrite) {
      effectiveFeatures = [...new Set([...effectiveFeatures, ...launchPolicy.features])].sort();
    }
    if (isIndividualFree) {
      limits.maxWorkspaces = launchPolicy.limits.maxWorkspaces;
      limits.maxPublishedWorkspaces = launchPolicy.limits.maxPublishedWorkspaces;
      limits.maxStudentsPerWorkspace = launchPolicy.limits.maxStudentsPerWorkspace;
      limits.storageBytes = launchPolicy.limits.storageBytes;
      limits.maxWorkspaceStorageBytes = launchPolicy.limits.maxWorkspaceStorageBytes;
      limits.maxFileBytes = launchPolicy.limits.maxFileBytes;
      limits.workspaceHistoryDays = launchPolicy.limits.workspaceHistoryDays;
      limits.studentHistoryDays = launchPolicy.limits.studentHistoryDays;
      limits.trashRetentionDays = launchPolicy.limits.trashRetentionDays;
      limits.backupRetentionDays = launchPolicy.limits.backupRetentionDays;
      limits.submissionRetentionDays = launchPolicy.limits.submissionRetentionDays;
    }
  }

  return {
    billingAccountId: chosen?.billing_account_id ?? null,
    planCode,
    accessState,
    accessEnd: chosen?.access_end ? isoTimestamp(chosen.access_end) : null,
    canWrite,
    serviceMode: freeLaunchEnabled ? 'free_open_launch' : 'standard',
    launchNotice: freeLaunchEnabled && launchPolicy ? launchPolicy.launchNotice : null,
    features: effectiveFeatures,
    limits,
  };
}
