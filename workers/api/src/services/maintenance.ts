import type { SystemDbContext } from '../db/context.ts';
import { readServiceFlag } from '../db/service-flags.ts';

/**
 * Maintenance state for `GET /v1/client-compat` (API_CONTRACT.md 2.1): the Worker var `MAINTENANCE_MODE` OR the DB
 * flag `public.service_feature_flags.maintenance_mode`. The DB read needs the server key; if it is missing or the
 * DB is unreachable the var alone decides (the public endpoint keeps answering). Cached 30 s per isolate.
 */

export const MAINTENANCE_CACHE_MS = 30 * 1000;
let cached: { value: boolean; at: number } | undefined;

export async function isMaintenance(ctx: SystemDbContext, now: number = Date.now()): Promise<boolean> {
  if (ctx.env.MAINTENANCE_MODE === 'true') return true;
  if (cached && now - cached.at < MAINTENANCE_CACHE_MS) return cached.value;
  try {
    const value = (await readServiceFlag(ctx, 'maintenance_mode')) === true;
    cached = { value, at: now };
    return value;
  } catch {
    return cached?.value ?? false;
  }
}

/** Test hook. */
export function resetMaintenanceCache(): void {
  cached = undefined;
}
