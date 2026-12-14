import { Hono } from 'hono';
import type { AppEnv } from '../../src/context.ts';
import { defaultDeps, type AppDeps } from '../../src/deps.ts';
import { bodyLimit } from '../../src/middleware/body-limit.ts';
import { clientVersion } from '../../src/middleware/client-version.ts';
import { accountCors } from '../../src/middleware/account-cors.ts';
import { onError, onNotFound } from '../../src/middleware/errors.ts';
import { requestContext } from '../../src/middleware/request-id.ts';
import { legacyBillingTrialRoutes } from '../../src/routes/billing-trial.ts';

/** Only for historical commercial regressions. Never imported by the production Worker. */
export function makeLegacyBillingApp(overrides: Partial<AppDeps> = {}): Hono<AppEnv> {
  const app = new Hono<AppEnv>({ strict: true });
  app.use('*', requestContext({ ...defaultDeps, ...overrides }));
  app.use('/v1/*', accountCors);
  app.use('*', bodyLimit());
  app.use('*', clientVersion);
  app.route('/', legacyBillingTrialRoutes);
  app.notFound(onNotFound);
  app.onError(onError);
  return app;
}
