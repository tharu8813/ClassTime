/**
 * Small helpers around the Workers Cache API (`caches.default`). Best effort: a cache miss or a cache error only
 * costs an upstream call. The Cache API is a no-op on `*.workers.dev` hosts (custom domains only).
 */

export type WaitUntil = (promise: Promise<unknown>) => void;

function sharedCache(): Cache | undefined {
  return typeof caches === 'undefined' ? undefined : (caches as unknown as { default?: Cache }).default;
}

/** Synthetic cache key under a reserved host so it can never collide with a real URL. */
export const cacheKey = (namespace: string, name: string) =>
  new Request(`https://${namespace}.classtime.invalid/${encodeURIComponent(name)}`);

export async function cacheGetJson<T>(key: Request): Promise<T | undefined> {
  const cache = sharedCache();
  if (!cache) return undefined;
  try {
    const hit = await cache.match(key);
    return hit ? ((await hit.json()) as T) : undefined;
  } catch {
    return undefined;
  }
}

export function cachePutJson(key: Request, value: unknown, ttlSeconds: number, waitUntil: WaitUntil): void {
  const cache = sharedCache();
  if (!cache) return;
  const response = new Response(JSON.stringify(value), {
    headers: { 'Content-Type': 'application/json', 'Cache-Control': `max-age=${ttlSeconds}` },
  });
  waitUntil(cache.put(key, response).catch(() => undefined));
}

/** Returns the cached value or loads, stores and returns it. Loader errors are never cached. */
export async function cachedJson<T>(key: Request, ttlSeconds: number, waitUntil: WaitUntil, load: () => Promise<T>): Promise<T> {
  const hit = await cacheGetJson<T>(key);
  if (hit !== undefined) return hit;
  const value = await load();
  cachePutJson(key, value, ttlSeconds, waitUntil);
  return value;
}
