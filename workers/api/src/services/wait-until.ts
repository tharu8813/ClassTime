import type { Context } from 'hono';
import type { AppEnv } from '../context.ts';
import type { WaitUntil } from './cache.ts';

/** `executionCtx.waitUntil`, or a detached promise when there is no execution context (unit tests). */
export function waitUntilFor(c: Context<AppEnv>): WaitUntil {
  return (promise) => {
    try {
      c.executionCtx.waitUntil(promise);
    } catch {
      promise.catch(() => undefined);
    }
  };
}
