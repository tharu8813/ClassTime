import type { DbContext, SystemDbContext } from './context.ts';
import { privilegedDb } from './privileged.ts';
import { inList } from './upstream.ts';

/**
 * Grade S repository for `GET /v1/me/entitlements` (DATABASE_ACCESS.md 3.2). Every query is scoped to `ctx.actorId`:
 *  - the caller's individual billing account (`billing_entitlements.owner_user_id = actor`)
 *  - organization billing accounts where the caller holds an active teacher seat (`licenses.user_id = actor`,
 *    `revoked_at is null`) AND an active owner/admin/teacher membership of the organization that uses that account.
 * The choice between them is made in `services/entitlements.ts`.
 */

export interface EntitlementRow {
  billing_account_id: string;
  scope: 'individual' | 'organization';
  subscription_id: string | null;
  access_state: string;
  effective_plan_code: string;
  access_end: string | null;
  source: string | null;
  teacher_seats: number | string | null;
  max_published_workspaces: number | string | null;
  max_students_per_workspace: number | string | null;
  storage_bytes: number | string | null;
  workspace_history_days: number | string | null;
  student_history_days: number | string | null;
  trash_retention_days: number | string | null;
  backup_retention_days: number | string | null;
  submission_retention_days: number | string | null;
  can_write: boolean;
}

const ENTITLEMENT_COLUMNS = [
  'billing_account_id', 'scope', 'subscription_id', 'access_state', 'effective_plan_code', 'access_end', 'source',
  'teacher_seats', 'max_published_workspaces', 'max_students_per_workspace', 'storage_bytes', 'workspace_history_days',
  'student_history_days', 'trash_retention_days', 'backup_retention_days', 'submission_retention_days', 'can_write',
].join(',');

const STAFF_ROLES = 'in.(owner,admin,teacher)';
/** A user holds few seats; the bound keeps the follow-up `in.(…)` filter short. */
const MAX_ORG_ACCOUNTS = 50;

export async function loadMyEntitlementRows(ctx: DbContext): Promise<EntitlementRow[]> {
  const db = privilegedDb(ctx);
  const [personal, licenses, memberships] = await Promise.all([
    db.select<EntitlementRow>('billing_entitlements', {
      select: ENTITLEMENT_COLUMNS,
      owner_user_id: `eq.${ctx.actorId}`,
      scope: 'eq.individual',
      limit: '1',
    }),
    db.select<{ billing_account_id: string }>('licenses', {
      select: 'billing_account_id',
      user_id: `eq.${ctx.actorId}`,
      revoked_at: 'is.null',
      limit: String(MAX_ORG_ACCOUNTS),
    }),
    db.select<{ organization_id: string }>('organization_members', {
      select: 'organization_id',
      user_id: `eq.${ctx.actorId}`,
      revoked_at: 'is.null',
      role: STAFF_ROLES,
      limit: String(MAX_ORG_ACCOUNTS),
    }),
  ]);

  const licensed = unique(licenses.map((row) => row.billing_account_id));
  const memberOf = unique(memberships.map((row) => row.organization_id));
  if (licensed.length === 0 || memberOf.length === 0) return personal;

  const organizations = await db.select<{ billing_account_id: string }>('organizations', {
    select: 'billing_account_id',
    id: inList(memberOf),
    billing_account_id: inList(licensed),
    limit: String(MAX_ORG_ACCOUNTS),
  });
  const eligible = unique(organizations.map((row) => row.billing_account_id));
  if (eligible.length === 0) return personal;

  const organizationRows = await db.select<EntitlementRow>('billing_entitlements', {
    select: ENTITLEMENT_COLUMNS,
    billing_account_id: inList(eligible),
    scope: 'eq.organization',
  });
  return [...personal, ...organizationRows];
}

export interface FreeLaunchPolicyRow {
  code: string;
  active: boolean;
  launch_notice: string;
  max_workspaces: number | string | null;
  max_published_workspaces: number | string | null;
  max_students_per_workspace: number | string | null;
  storage_bytes: number | string;
  max_workspace_storage_bytes: number | string | null;
  max_file_bytes: number | string | null;
  workspace_history_days: number | string;
  student_history_days: number | string;
  trash_retention_days: number | string;
  backup_retention_days: number | string;
  submission_retention_days: number | string | null;
}

export interface FreeLaunchPolicyData {
  policy: FreeLaunchPolicyRow | null;
  features: string[];
}

const LAUNCH_POLICY_COLUMNS = [
  'code', 'active', 'launch_notice', 'max_workspaces', 'max_published_workspaces', 'max_students_per_workspace',
  'storage_bytes', 'max_workspace_storage_bytes', 'max_file_bytes', 'workspace_history_days',
  'student_history_days', 'trash_retention_days', 'backup_retention_days', 'submission_retention_days',
].join(',');

export async function loadFreeLaunchPolicy(ctx: SystemDbContext): Promise<FreeLaunchPolicyData> {
  const db = privilegedDb(ctx);
  const [policies, features] = await Promise.all([
    db.select<FreeLaunchPolicyRow>('service_launch_policies', {
      select: LAUNCH_POLICY_COLUMNS,
      code: 'eq.free_open_launch',
      active: 'is.true',
      limit: '1',
    }),
    db.select<{ feature_code: string }>('service_launch_policy_features', {
      select: 'feature_code',
      policy_code: 'eq.free_open_launch',
      enabled: 'is.true',
      order: 'feature_code.asc',
      limit: '500',
    }),
  ]);
  return {
    policy: policies[0] ?? null,
    features: features.map((row) => row.feature_code),
  };
}

const unique = (values: string[]) => [...new Set(values)].slice(0, MAX_ORG_ACCOUNTS);
