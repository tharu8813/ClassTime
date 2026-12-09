# Local rescue audit (2026-12-10 KST)

## Scope and evidence

- Original backup: `rescue/local-changes-20261210`, commit `bc99b3ea2991a55120f9e45075e65dcfbd3bd067`, 46 changed paths. Keep this branch unchanged.
- Audited main: `c3ce06742ba4ab916c414f901da2e0950f0b5866` (PR #161 merged).
- Compared Git blob SHA for each existing path (both refs), then inspected differing source and regression test paths, selected changed functions and API contracts. 16 identical, 29 different, 1 obsolete test path absent. These counts refer to the fixed audited commit, not this documentation PR.
- #161 restored Pages headers, static validation, dev Worker route and negative CORS coverage with current account policy. Its five CI workflows passed after retrying a Windows Java test; no deployment occurred.
- This audit is source review, not a fresh execution of desktop, Windows, real Supabase, Worker or Pages tests. No claim of full behavioral equivalence, exhaustive proof of all data round trips, or remote deployment identity. Local untracked/ignored files (including intentionally excluded `dasd`) and other local branches are outside the 46-path audit.

## 1. Exact blob matches (16)

| Path | Disposition |
| --- | --- |
| `.agents/skills/classtime-database/references/local-sqlite.md` | identical |
| `core/gradebook.cjs` | identical |
| `core/workspace-integrity.cjs` | identical |
| `core/workspace-store.cjs` | identical |
| `electron/cloud/api-client.cjs` | identical |
| `electron/cloud/auth.cjs` | identical |
| `electron/cloud/sync/cache.cjs` | identical |
| `electron/cloud/sync/conflict.cjs` | identical |
| `electron/cloud/sync/queue.cjs` | identical |
| `electron/cloud/sync/storage-client.cjs` | identical |
| `electron/workspace-ipc.cjs` | identical |
| `tests/cloud-storage-client.test.cjs` | identical |
| `tests/cloud-workspace-ipc.test.cjs` | identical |
| `tests/helpers/cloud-workspace-fake-server.cjs` | identical |
| `tests/workspace-store-v5.test.cjs` | identical |
| `tests/workspace-store.test.cjs` | identical |

No cherry-pick required for these paths.

## 2. Changed implementation and tests (8)

| Path | Source-level disposition |
| --- | --- |
| `electron/cloud/errors.cjs` | All nonempty original lines present; newer error mapping retained. |
| `electron/cloud/status.cjs` | Named queue providers and combined snapshots replace the single provider. |
| `electron/cloud/sync/engine.cjs` | Bounded parallel uploads, abort propagation, actual uploaded/deduplicated counts, version object ID and If-Match, managed workspaces and trash replace earlier implementations. |
| `electron/cloud/sync/ipc.cjs` | Expanded payloads, workspace IDs and conflict aliases; original upload/pull/export/resolve/delete/restore entry points retained. |
| `electron/cloud/sync/mapper.cjs` | Phase 4A flat and legacy nested draft reconstruction, projectSettings, problemType, quizPrompt, requiredGuiForm, private gradingSettings, blob-backed files/tests and library mappings supersede original fields; keep newer API-compatible representation. |
| `electron/cloud/sync/workspace-client.cjs` | Expanded list/create/patch/clone/trash; version creation accepts old manifestObjectId alias and maps to objectId/If-Match. |
| `electron/main.cjs` | Workspace events and shutdown preserved alongside additional learning/publish/grading services. |
| `tests/cloud-workspace-sync.test.cjs` | Original five scenario tests remain; four added tests cover bounded uploads, deduplication, cancellation and partial failure. |

No specific missing original runtime behavior identified by this source review. The larger new implementations are not declared equivalent merely because they are longer. Do not overwrite them with pre-integration code. Existing integration and Windows regression gates remain required before release.

## 3. Hosting recovery / replaced test (6)

| Path | Disposition |
| --- | --- |
| `web/account/README.md` | #161 updates hosting/security guidance to match API-capable account site. |
| `web/account/_headers` | #161 restored with current CSP and global no-store. |
| `web/account/scripts/check.mjs` | #161 restores header validation against preview and HTML policy. |
| `web/account/tests/static.test.mjs` | #161 restores parity and negative tests. |
| `workers/api/wrangler.jsonc` | #161 restores dev custom route and explicit workers_dev. |
| `workers/api/test/unit/cors.test.ts` | Old deny-all account-origin test deliberately not restored: current `workers/api/test/unit/account-cors.test.ts` permits the two exact account origins, rejects untrusted origins and preserves native requests. #161 adds negative preflight cases. |

## 4. Changed documents / Skills (16)

| Path | Disposition |
| --- | --- |
| `.agents/skills/classtime-architecture/assets/survey.json` | Retain newer SQLite/migration snapshot; do not rewrite historical survey as if a new remote survey occurred. |
| `.agents/skills/classtime-architecture/references/survey.md` | Historical survey; use runbook for later domains. |
| `.agents/skills/classtime-auth/SKILL.md` | Retain current private classroom policy; refer to current auth origin/hosting guidance rather than restoring old Supabase-only web policy. |
| `.agents/skills/classtime-backend/SKILL.md` | #161 covers current exact CORS and dev route. |
| `.agents/skills/classtime-backend/references/worker-state.md` | #161 labels older state historical and links current runbook. |
| `.agents/skills/classtime-database/SKILL.md` | Newer SQLite V5 and migration state retained. |
| `.agents/skills/classtime-deployment/SKILL.md` | #161 records route/headers and approval gates. |
| `.agents/skills/classtime-security/SKILL.md` | #161 records current CORS and header policy; retain private classroom boundaries. |
| `.agents/skills/classtime-storage/SKILL.md` | Keep later storage implementation; do not restore old no-code/empty-bucket claims. |
| `docs/CLASSTIME_SKILLS.md` | Domain and logging caveat cross-reference updated. |
| `docs/backend/API_CONTRACT.md` | #161 already records both hosts and current CORS. |
| `docs/backend/AUTH_ARCHITECTURE.md` | Restore updated origin/redirect/header guidance. |
| `docs/backend/BACKEND_ARCHITECTURE.md` | Mark dated survey and link current integration/private-classroom references. |
| `docs/backend/CLOUD_WORKSPACE_SYNC_IPC.md` | Newer event aliases and conflict strategies retained. |
| `docs/backend/REMOTE_DEPLOYMENT_PHASE_3_5.md` | Preserve dated backup observations separately from current deployment claims. |
| `docs/backend/openapi.yaml` | Restore actual dev server URLs without reverting newer API schema. |

## 5. Remaining gates

- Preserve the rescue branch; user may retain it indefinitely. Before any local reset/cleanup, verify working tree, all untracked and ignored files and any additional local branches/worktrees separately.
- Run CI on this documentation PR and review any failures. The audit itself does not rerun #161 or Windows regression tests.
- For deployment, follow [DEV_EXTERNAL_INTEGRATION_RUNBOOK.md](DEV_EXTERNAL_INTEGRATION_RUNBOOK.md) and [PRIVATE_CLASSROOM_POLICY.md](PRIVATE_CLASSROOM_POLICY.md): actual remote version, migration state, security headers, exact origins, signed webhook and desktop login checks remain separate. No external writes, secret changes, or student data access were performed.
