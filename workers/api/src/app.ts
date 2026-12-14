import { Hono } from 'hono';
import { defaultDeps, type AppDeps } from './deps.ts';
import { bodyLimit } from './middleware/body-limit.ts';
import { clientVersion } from './middleware/client-version.ts';
import { accountCors } from './middleware/account-cors.ts';
import { onError, onNotFound } from './middleware/errors.ts';
import { requestContext } from './middleware/request-id.ts';
import { writeFreeze } from './middleware/write-freeze.ts';
import { billingTrialRoutes } from './routes/billing-trial.ts';
import { catalogRoutes } from './routes/catalog.ts';
import { enrollmentRoutes } from './routes/enrollments.ts';
import { announcementRoutes } from './routes/announcements.ts';
import { gradingRoutes } from './routes/grading.ts';
import { meRoutes } from './routes/me.ts';
import { privacyRoutes } from './routes/privacy.ts';
import { progressRoutes } from './routes/progress.ts';
import { liveLearningRoutes } from './routes/live-learning.ts';
import { publicationRoutes } from './routes/publications.ts';
import { storageRoutes } from './routes/storage.ts';
import { submissionRoutes } from './routes/submissions.ts';
import { systemRoutes } from './routes/system.ts';
import { resendWebhookRoutes } from './routes/webhooks-resend.ts';
import { workspaceRoutes } from './routes/workspaces.ts';
import { serviceStatusRoutes } from './routes/service-status.ts';
import { supportRoutes } from './routes/support.ts';
import { adminRoutes } from './routes/admin.ts';
import type { AppEnv } from './context.ts';

/**
 * Builds the API. Route modules are registered here, one line each (roadmap 2.1: other phases add
 * their own line and nothing else). Middleware order: request context → account CORS → body limit → client version.
 * Auth and rate limiting are per route.
 */
export function createApp(overrides: Partial<AppDeps> = {}, workspaceRouter: Hono<AppEnv> = workspaceRoutes,
  reviewRouters: Partial<{publication:Hono<AppEnv>;enrollment:Hono<AppEnv>;grading:Hono<AppEnv>;submission:Hono<AppEnv>;announcement:Hono<AppEnv>;storage:Hono<AppEnv>;admin:Hono<AppEnv>;resendWebhook:Hono<AppEnv>}> = {}): Hono<AppEnv> {
  const deps: AppDeps = { ...defaultDeps, ...overrides };
  const app = new Hono<AppEnv>({ strict: true });

  app.use('*', requestContext(deps));
  app.use('/v1/*', accountCors);
  app.use('*', writeFreeze); // before body/version checks: every write is refused the same way
  app.use('*', bodyLimit());
  app.use('*', clientVersion);

  // --- routes (Phase 1) ---
  app.route('/', systemRoutes);
  app.route('/', meRoutes);
  // --- routes added by later phases go below, one line each ---
  app.route('/', catalogRoutes); // Phase 3
  app.route('/', billingTrialRoutes); // Phase 3
  app.route('/', workspaceRouter); // Phase 4A (default singleton; injected only for isolated review)
  app.route('/', reviewRouters.storage ?? storageRoutes); // Phase 4A
  app.route('/', reviewRouters.publication ?? publicationRoutes); // Phase 5A
  app.route('/', reviewRouters.enrollment ?? enrollmentRoutes); // Phase 5A
  app.route('/', progressRoutes); // Phase 6A
  app.route('/', liveLearningRoutes); // 실시간 학습 현황 (LIVE_LEARNING_MONITOR.md)
  app.route('/', reviewRouters.submission ?? submissionRoutes); // Phase 6A
  app.route('/', reviewRouters.grading ?? gradingRoutes); // Phase 6A
  app.route('/', reviewRouters.announcement ?? announcementRoutes); // Phase 6A
  app.route('/', reviewRouters.resendWebhook ?? resendWebhookRoutes); // Phase 7A
  app.route('/', privacyRoutes); // Phase 7B

  app.route('/', serviceStatusRoutes); // Phase 8C
  app.route('/', supportRoutes); // Phase 8C
  app.route('/', reviewRouters.admin ?? adminRoutes); // Phase 8C

  app.notFound(onNotFound);
  app.onError(onError);
  return app;
}
