// Node resolve hook for scripts that import `packages/api-contract` directly (it has no node_modules):
// bare `zod` resolves from workers/api, the same as the `alias` in wrangler.jsonc and vitest.config.ts.
//   node --import ./scripts/resolve-contract-deps.mjs <script>
import { registerHooks } from 'node:module';

const parentURL = new URL('../package.json', import.meta.url).href;
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'zod' || specifier.startsWith('zod/')) return nextResolve(specifier, { ...context, parentURL });
    return nextResolve(specifier, context);
  },
});
