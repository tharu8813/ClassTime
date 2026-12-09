import type { SystemDbContext } from './context.ts';
import { privilegedDb } from './privileged.ts';

/**
 * Grade S read of `public.service_feature_flags` (server-only table, no user data). Codes on the dev DB
 * (2026-12-08): maintenance_mode, ai_support, email_dispatch, payment_checkout, automatic_storage_cleanup,
 * plus free_launch_mode (Phase 8A).
 */
export type ServiceFlagCode =
  | 'maintenance_mode'
  | 'ai_support'
  | 'email_dispatch'
  | 'payment_checkout'
  | 'automatic_storage_cleanup'
  | 'free_launch_mode';

/** Returns null when the flag row does not exist. */
export async function readServiceFlag(ctx: SystemDbContext, code: ServiceFlagCode): Promise<boolean | null> {
  const rows = await privilegedDb(ctx).select<{ enabled: boolean }>('service_feature_flags', {
    select: 'enabled',
    code: `eq.${code}`,
    limit: '1',
  });
  const row = rows[0];
  return row ? row.enabled === true : null;
}
