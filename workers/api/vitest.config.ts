import { fileURLToPath } from 'node:url';
import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

// `packages/api-contract` has no node_modules; resolve its `zod` import to this project's copy.
const alias = { zod: fileURLToPath(new URL('./node_modules/zod', import.meta.url).href) };

/** Test-only bindings. They replace the wrangler.jsonc values so no test can reach the real Supabase. */
const TEST_BINDINGS = {
  SUPABASE_URL: 'http://supabase.test',
  SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test_only',
  RESEND_API_KEY: 'test-resend-key-not-real',
  // Fake server key so grade S/R code paths run against the fake PostgREST (never a real key).
  SUPABASE_SECRET_KEY: 'test-server-key-not-real',
  BUILD_COMMIT: 'test',
  PRIVATE_CLASSROOM_OWNER_ID: '6f1c2d3e-4a5b-4c6d-8e7f-90a1b2c3d4e5',
};

export default defineConfig({
  resolve: { alias },
  test: {
    projects: [
      {
        resolve: { alias },
        plugins: [
          cloudflareTest({
            wrangler: { configPath: './wrangler.jsonc' },
            miniflare: {
              bindings: TEST_BINDINGS,
              // Local emulator only. Never add these buckets to deployment config.
              r2Buckets: {
                CLASSTIME_STORAGE: 'classtime-dev',
                BACKUP_REHEARSAL_SOURCE: 'classtime-backup-fixture-source',
                BACKUP_REHEARSAL_TARGET: 'classtime-backup-fixture-target',
              },
            },
          }),
        ],
        test: {
          name: 'workers',
          include: ['test/unit/**/*.test.ts'],
        },
      },
      {
        // Worker ↔ disposable local Supabase (CI only; skipped unless CLASSTIME_INTEGRATION=1).
        resolve: { alias },
        test: {
          name: 'integration',
          environment: 'node',
          include: ['test/integration/**/*.test.ts'],
          testTimeout: 30000,
        },
      },
      {
        resolve: { alias },
        test: {
          name: 'contract',
          environment: 'node',
          include: ['test/contract/**/*.test.ts'],
        },
      },
    ],
  },
});
