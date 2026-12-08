import type { SystemDbContext } from './context.ts';
import { selectPublic } from './user-client.ts';

/** Grade P repository: public catalog tables, publishable key, `anon` RLS (no secret key, no user token). */

export interface PlanRow {
  code: string;
  name: string;
  billing_scope: 'individual' | 'organization';
  monthly_price: number;
  annual_price: number;
  teacher_seats: number;
  max_workspaces: number | null;
  max_published_workspaces: number | null;
  max_students_per_workspace: number | null;
  max_lessons_per_workspace: number | null;
  max_problems_per_lesson: number | null;
  storage_bytes: number;
  trash_retention_days: number;
  backup_retention_days: number;
  workspace_history_days: number;
  student_history_days: number;
  submission_retention_days: number | null;
}

export interface FeatureRow {
  code: string;
  category: string;
  name_ko: string;
}

export interface AddonRow {
  code: string;
  name_ko: string;
  metric: string;
  increment: number;
  monthly_price: number;
  annual_price: number;
}

const PLAN_COLUMNS = [
  'code', 'name', 'billing_scope', 'monthly_price', 'annual_price', 'teacher_seats', 'max_workspaces',
  'max_published_workspaces', 'max_students_per_workspace', 'max_lessons_per_workspace', 'max_problems_per_lesson',
  'storage_bytes', 'trash_retention_days', 'backup_retention_days', 'workspace_history_days', 'student_history_days',
  'submission_retention_days',
].join(',');

/** Catalog sizes are small and fixed (3 plans, 101 features, 17 add-ons); the limit is a guard, not paging. */
const CATALOG_LIMIT = '500';

export const listPlanRows = (ctx: SystemDbContext, planCode?: string) =>
  selectPublic<PlanRow>(ctx, 'plans', {
    select: PLAN_COLUMNS,
    order: 'sort_order.asc,code.asc',
    limit: CATALOG_LIMIT,
    ...(planCode ? { code: `eq.${planCode}` } : {}),
  });

export const listEnabledPlanFeatures = (ctx: SystemDbContext, planCode?: string) =>
  selectPublic<{ plan_code: string; feature_code: string }>(ctx, 'plan_features', {
    select: 'plan_code,feature_code',
    enabled: 'is.true',
    order: 'plan_code.asc,feature_code.asc',
    limit: '5000',
    ...(planCode ? { plan_code: `eq.${planCode}` } : {}),
  });

export const listPlanAddons = (ctx: SystemDbContext) =>
  selectPublic<{ plan_code: string; addon_code: string }>(ctx, 'plan_addons', {
    select: 'plan_code,addon_code',
    order: 'plan_code.asc,addon_code.asc',
    limit: '5000',
  });

export const listFeatureRows = (ctx: SystemDbContext) =>
  selectPublic<FeatureRow>(ctx, 'features', { select: 'code,category,name_ko', order: 'sort_order.asc,code.asc', limit: CATALOG_LIMIT });

export const listActiveAddonRows = (ctx: SystemDbContext) =>
  selectPublic<AddonRow>(ctx, 'addons', {
    select: 'code,name_ko,metric,increment,monthly_price,annual_price',
    active: 'is.true',
    order: 'code.asc',
    limit: CATALOG_LIMIT,
  });
