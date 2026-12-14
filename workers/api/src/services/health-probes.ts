import type { ServiceComponent, ServiceComponentStatus } from '../../../../packages/api-contract/src/index.ts';
import type { AppDeps } from '../deps.ts';

/**
 * Automatic component status for GET /v1/service-status (like a public status page: measured, not chosen).
 * Each request of the public status route reuses one probe round for CACHE_MS per isolate, so the page
 * cannot be used to hammer Supabase or R2. Probes never return upstream bodies or error text.
 */
export const PROBE_TIMEOUT_MS = 4_000;
export const PROBE_SLOW_MS = 1_500;
const CACHE_MS = 30_000;
const STORAGE_PROBE_KEY = 'system/health-probe';

export const PROBED_COMPONENTS = Object.freeze({
  api: 'ClassTime API',
  database: '데이터베이스',
  auth: '로그인·계정',
  storage: '파일 저장소',
} as const);

type Probed = 'auth' | 'storage';
let cache: { at: number; results: Record<Probed, ServiceComponent> } | null = null;

export function resetProbeCache(): void {
  cache = null;
}

/** Turns a measured duration and outcome into a component status. */
export function statusFromProbe(ok: boolean, ms: number): ServiceComponentStatus {
  if (!ok) return 'outage';
  return ms > PROBE_SLOW_MS ? 'degraded' : 'operational';
}

async function timed(run: () => Promise<boolean>, now: () => number): Promise<{ ok: boolean; ms: number }> {
  const start = now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), PROBE_TIMEOUT_MS);
    });
    const ok = await Promise.race([run().catch(() => false), timeout]);
    return { ok, ms: now() - start };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function component(code: keyof typeof PROBED_COMPONENTS, status: ServiceComponentStatus, at: number): ServiceComponent {
  return { code, name: PROBED_COMPONENTS[code], status, observedAt: new Date(at).toISOString() };
}

/** Supabase Auth health and an R2 HEAD; cached for CACHE_MS. */
export async function probeExternal(env: Env, deps: AppDeps, now: () => number = Date.now): Promise<ServiceComponent[]> {
  const at = now();
  if (cache && at - cache.at < CACHE_MS) return Object.values(cache.results);
  const [auth, storage] = await Promise.all([
    timed(async () => {
      if (!env.SUPABASE_URL) return false;
      const res = await deps.fetch(`${env.SUPABASE_URL.replace(/\/+$/, '')}/auth/v1/health`, {
        headers: { apikey: env.SUPABASE_PUBLISHABLE_KEY ?? '' },
      });
      await res.body?.cancel();
      return res.ok;
    }, now),
    timed(async () => {
      if (!env.CLASSTIME_STORAGE) return false;
      // HEAD of a key that need not exist: a null result still proves the bucket answered.
      await env.CLASSTIME_STORAGE.head(STORAGE_PROBE_KEY);
      return true;
    }, now),
  ]);
  const results = {
    auth: component('auth', statusFromProbe(auth.ok, auth.ms), at),
    storage: component('storage', statusFromProbe(storage.ok, storage.ms), at),
  };
  cache = { at, results };
  return Object.values(results);
}

/**
 * The public component list: measured api/database/auth/storage. An operator row only adds a planned
 * `maintenance` state; other operator-chosen states and never-measured rows (`unknown`) are not shown.
 */
export function mergeComponents(
  measured: ServiceComponent[],
  operatorRows: ServiceComponent[],
): ServiceComponent[] {
  const maintenance = new Set(operatorRows.filter((row) => row.status === 'maintenance').map((row) => row.code));
  const out = measured.map((row) => (maintenance.has(row.code) ? { ...row, status: 'maintenance' as const } : row));
  const order = Object.keys(PROBED_COMPONENTS);
  return out.sort((a, b) => order.indexOf(a.code) - order.indexOf(b.code));
}

export { component as measuredComponent };
