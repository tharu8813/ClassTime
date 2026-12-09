import { createApp } from './app.ts';
import { handleScheduled } from './jobs/scheduled.ts';

const app = createApp();

export default {
  fetch: app.fetch,
  scheduled: (controller, env, ctx) => {
    ctx.waitUntil(handleScheduled(controller, env, ctx));
  },
} satisfies ExportedHandler<Env>;
