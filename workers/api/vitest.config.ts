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
  BUILD_COMMIT: 'test',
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
            miniflare: { bindings: TEST_BINDINGS },
          }),
        ],
        test: {
          name: 'workers',
          include: ['test/unit/**/*.test.ts'],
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
