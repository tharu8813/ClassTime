import type { Addon, Feature, Plan } from '../../../../packages/api-contract/src/index.ts';
import type { SystemDbContext } from '../db/context.ts';
import {
  listActiveAddonRows,
  listEnabledPlanFeatures,
  listFeatureRows,
  listPlanAddons,
  listPlanRows,
} from '../db/catalog.ts';
import { cacheKey, cachedJson, type WaitUntil } from './cache.ts';

/** Catalog responses are public and change only by migration: 5 minutes in the Cache API and on clients. */
export const CATALOG_MAX_AGE_SECONDS = 300;
/** Bump when the response shape changes so old cache entries are ignored. */
const CACHE_VERSION = 'v1';

const key = (name: string) => cacheKey('catalog-cache', `${CACHE_VERSION}:${name}`);

export async function getPlans(ctx: SystemDbContext, waitUntil: WaitUntil): Promise<Plan[]> {
  return cachedJson(key('plans'), CATALOG_MAX_AGE_SECONDS, waitUntil, async () => {
    const [plans, features, addons] = await Promise.all([listPlanRows(ctx), listEnabledPlanFeatures(ctx), listPlanAddons(ctx)]);
    return plans.map((plan) => ({
      code: plan.code,
      name: plan.name,
      billingScope: plan.billing_scope,
      monthlyPrice: plan.monthly_price,
      annualPrice: plan.annual_price,
      teacherSeats: plan.teacher_seats,
      storageBytes: plan.storage_bytes,
      maxWorkspaces: plan.max_workspaces,
      maxPublishedWorkspaces: plan.max_published_workspaces,
      maxStudentsPerWorkspace: plan.max_students_per_workspace,
      features: features.filter((row) => row.plan_code === plan.code).map((row) => row.feature_code),
      addons: addons.filter((row) => row.plan_code === plan.code).map((row) => row.addon_code),
    }));
  });
}

export async function getFeatures(ctx: SystemDbContext, waitUntil: WaitUntil): Promise<Feature[]> {
  return cachedJson(key('features'), CATALOG_MAX_AGE_SECONDS, waitUntil, async () =>
    (await listFeatureRows(ctx)).map((row) => ({ code: row.code, category: row.category, nameKo: row.name_ko })));
}

export async function getAddons(ctx: SystemDbContext, waitUntil: WaitUntil): Promise<Addon[]> {
  return cachedJson(key('addons'), CATALOG_MAX_AGE_SECONDS, waitUntil, async () =>
    (await listActiveAddonRows(ctx)).map((row) => ({
      code: row.code,
      nameKo: row.name_ko,
      metric: row.metric,
      increment: row.increment,
      monthlyPrice: row.monthly_price,
      annualPrice: row.annual_price,
    })));
}
