import type { DbContext } from './context.ts';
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

const unique = (values: string[]) => [...new Set(values)].slice(0, MAX_ORG_ACCOUNTS);
