import { Hono } from 'hono';
import { defaultDeps, type AppDeps } from './deps.ts';
import { bodyLimit } from './middleware/body-limit.ts';
import { clientVersion } from './middleware/client-version.ts';
import { onError, onNotFound } from './middleware/errors.ts';
import { requestContext } from './middleware/request-id.ts';
import { billingTrialRoutes } from './routes/billing-trial.ts';
import { catalogRoutes } from './routes/catalog.ts';
import { enrollmentRoutes } from './routes/enrollments.ts';
import { meRoutes } from './routes/me.ts';
import { publicationRoutes } from './routes/publications.ts';
import { storageRoutes } from './routes/storage.ts';
import { systemRoutes } from './routes/system.ts';
import { workspaceRoutes } from './routes/workspaces.ts';
import type { AppEnv } from './context.ts';

/**
 * Builds the API. Route modules are registered here, one line each (roadmap 2.1: other phases add
 * their own line and nothing else). Middleware order: request context → body limit → client version.
 * Auth and rate limiting are per route.
 */
export function createApp(overrides: Partial<AppDeps> = {}): Hono<AppEnv> {
  const deps: AppDeps = { ...defaultDeps, ...overrides };
  const app = new Hono<AppEnv>({ strict: true });

  app.use('*', requestContext(deps));
  app.use('*', bodyLimit());
  app.use('*', clientVersion);

  // --- routes (Phase 1) ---
  app.route('/', systemRoutes);
  app.route('/', meRoutes);
  // --- routes added by later phases go below, one line each ---
  app.route('/', catalogRoutes); // Phase 3
  app.route('/', billingTrialRoutes); // Phase 3
  app.route('/', workspaceRoutes); // Phase 4A
  app.route('/', storageRoutes); // Phase 4A
  app.route('/', publicationRoutes); // Phase 5A
  app.route('/', enrollmentRoutes); // Phase 5A

  app.notFound(onNotFound);
  app.onError(onError);
  return app;
}
