import { cors } from 'hono/cors';
import { createApp } from './app.ts';
import type { AppDeps } from './deps.ts';
import { accountCors } from './middleware/account-cors.ts';
import { createAdminRoutes } from './routes/admin.ts';
import { createAnnouncementRoutes } from './routes/announcements.ts';
import { createEnrollmentRoutes } from './routes/enrollments.ts';
import { createGradingRoutes } from './routes/grading.ts';
import { createMultiTeacherReviewRoutes, type ReviewRouteOptions } from './routes/multi-teacher-review.ts';
import { createPublicationRoutes } from './routes/publications.ts';
import { createStorageRoutes } from './routes/storage.ts';
import { createSubmissionRoutes } from './routes/submissions.ts';
import { createResendWebhookRoutes } from './routes/webhooks-resend.ts';
import { createWorkspaceRoutes } from './routes/workspaces.ts';

const account = 'https://account-dev.class-time.app';
const admin = 'https://admin-dev.class-time.app';
const health = '/v1/health';
const application = '/v1/multi-teacher/application';
const candidateCors = cors({
  origin: (origin, c) => {
    const path = c.req.path;
    if (origin === admin && (path === health || path.startsWith('/v1/multi-teacher/admin/'))) return admin;
    if (origin === account && (path === health || path === application)) return account;
    return null;
  },
  allowMethods: ['GET', 'POST', 'PATCH', 'OPTIONS'],
  allowHeaders: ['Authorization', 'Content-Type', 'Accept'],
  exposeHeaders: ['X-ClassTime-Classroom', 'X-ClassTime-Admin-Auth'],
  credentials: false,
});
const browserCors: typeof accountCors = async (c, next) => {
  if (c.req.path === health && c.req.method === 'GET') {
    c.header('Cache-Control', 'no-store');
    c.header('X-ClassTime-Classroom', 'private-multi-teacher-v1');
    // No runtime toggle: real admin mail is not promoted in this candidate.
    c.header('X-ClassTime-Admin-Auth', 'disabled');
  }
  if (c.req.path === health || c.req.path.startsWith('/v1/multi-teacher/')) return candidateCors(c, next);
  return accountCors(c, next);
};

// Imported by the disposable integration harness and by src/online-entry.ts
// (separate wrangler.online-candidate.jsonc, deployment needs approval). The
// default entry point has no flag, header or binding that can select it.
export function createOnlineCandidate(deps: Partial<AppDeps>, challenge: Pick<ReviewRouteOptions, 'send' | 'secretHex'>) {
  if (!/^[a-f0-9]{64}$/.test(challenge.secretHex) || /^0+$/.test(challenge.secretHex) ||
      typeof challenge.send !== 'function') throw new Error('Invalid challenge adapter');
  const app = createApp(deps, createWorkspaceRoutes(true), {
    browserCors,
    admin: createAdminRoutes(true),
    announcement: createAnnouncementRoutes(true),
    enrollment: createEnrollmentRoutes(true),
    grading: createGradingRoutes(true),
    publication: createPublicationRoutes(true),
    storage: createStorageRoutes(true),
    submission: createSubmissionRoutes(true),
    resendWebhook: createResendWebhookRoutes(true),
  });
  app.route('/', createMultiTeacherReviewRoutes({ ...challenge, enabled: true }));
  return app;
}
