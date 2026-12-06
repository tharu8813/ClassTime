# System review phase 4: shared runtime and architecture

Scope: only section 12 phase 4 of [SYSTEM_REVIEW_2026-12-06.md](SYSTEM_REVIEW_2026-12-06.md). No file format, IPC permission, official evaluation policy, AI, or database changes.

## Changes and boundaries
- `core/runtime/grading-rules.cjs`: extracted output comparison and weighted scoring verbatim from Java. Java keeps compatibility exports; runtime and external IDE import the neutral module directly.
- `core/runtime/process-outcome.cjs`: shared optional process outcome flags. Build, Java, batch and external IDE test verdicts use a common success predicate. A timeout, output overflow, cancellation, CPU or memory limit cannot count as success even with exit code 0.
- `core/runtime/batch-adapter.cjs`: moved existing Python/C#/C/C++ batch implementation, test harness setup and temporary directory lifecycle out of dispatcher. Java adapter and Swing delegation keep existing routes. Do not duplicate role-specific authorization.
- Existing shared entry points: `problem-execution.cjs` for student/teacher/preview; `run-session.cjs` and `diagnostics.cjs` for interactive console and source diagnostics; `build-cache.cjs` for interactive build artifacts. External IDE has its own project lifecycle. Preserve each adapter's platform and isolation requirements.

## Contract and ownership
| Boundary | Existing fields / ownership |
| --- | --- |
| Compile | ok, output, diagnostics, infrastructure, toolchain, cached, launch/work (internal only) |
| Process | exitCode, stdout, stderr, error, timedOut, overflow, canceled, cpuLimited, memoryLimited (optional flags) |
| Test detail | id, stage, passed, process outcome; harness-specific details remain optional |
| Grade | passed, score, available, infrastructure, details, optional runtime |
| Diagnostic | file, line, column, severity, message |
| Interactive | runId, seq, type, data; build-start/build-output/diagnostics/started/stdout/stderr/exit |
| Cancel | AbortSignal for batch; runId-scoped stop and EOF/input for interactive sessions |

## Validation
- Added `tests/shared-runtime-contract.test.cjs` for compatibility exports, exact/trim/whitespace comparisons, scoring, unavailable tests, resource-limit flags and invalid dispatch.
- Run `node --test tests/shared-runtime-contract.test.cjs`, `npm test`, `npm run build:ui`. These are verification commands, not claimed results.
- Existing real runtime, external IDE and role regression tests should run in CI; Windows runtime availability and skipped tests need separate confirmation.

## Second increment: run and cache lifecycle
- Serialized start/restart and stopAll per run-session manager; a previous session must finish before another can own its work folder. Canceled builds that reject report stopped, not infrastructure error.
- Clear output batch and drain timers, detach data listeners before the terminal event, preserve decoder tail, and reject input/EOF after EOF or stop.
- Serialized prepare/remove/clear per cache instance; atomically invalidate successful metadata before destructive rebuild and never mark aborted compilation successful. Cache key now includes library IDs and names as well as hashes (version 4 invalidates old caches).
- Added `tests/runtime-lifecycle-contract.test.cjs`: concurrent restart, canceled build rejection, interrupted rebuild, and cache clear/prepare ordering using fake processes and compiler. Run `node --test tests/runtime-lifecycle-contract.test.cjs`.
- Scope limit: cache mutations are serialized within one instance, not across separate processes; callers must protect the lifetime of launched programs. Real Windows process-tree termination still requires validation.

## Third increment: typed neutral contracts
- `language-contract.cjs` is the shared supported-language and batch-test matrix for dispatcher and build cache. Swing's GUI routing remains separate. Prototype properties are not recognized as languages.
- Legacy Java, multi-runner and sandboxed-runner now use the neutral output comparison and process success predicate rather than importing file-format code for comparison. The original file-format exports remain unchanged for phase 3 compatibility.
- Strict JSDoc contracts cover language/test capabilities, scoring inputs and generic test detail shape, process outcomes and interactive exit reasons. The interactive runner reports wall-clock timeout as an error with an explicit message and overflow as output-limit; ordinary nonzero student exit remains normal with its exit code.
- `tsconfig.runtime.json` and independent `Runtime contracts` workflow run TypeScript 5.8.3 with strict/checkJs/noEmit for the three dependency-free runtime modules. No application dependencies or package lock changes.
- Local TypeScript 5.8.3 check and focused Node 22.16.0 assertions passed on copies of the three pure modules; Git blob hashes matched the branch. This is not a full repository test.
- Earlier ClassTime CI run [47580032836](https://github.com/tharu8813/ClassTime/actions/runs/47580032836) passed at commit `779afe3`. New head requires its own CI result. Added legacy comparison equivalence, full language capability matrix and exit reason tests.
- Existing role execution boundary remains `problem-execution.cjs`: workspace authoring uses executeProblem; student and preview use executeLearningProblem. Existing role policies and attempt accounting remain in their callers.

## Fourth increment: IPC and renderer event boundary
- Shared `run-event-contract.mjs` validates event envelopes and required payload fields, assigns strictly increasing per-run sequence numbers and emits at most one exit. Renderer cursor rejects events for another run, duplicates, older sequence numbers and events after exit; the existing early-event buffer is retained.
- Shared `source-location.mjs` resolves runtime diagnostic locations and console source links from the problem's file list, preserving Windows path handling, longest suffix matching and Java package disambiguation. No host filesystem lookup. Compiler diagnostic parsers are unchanged.
- IPC interactive language validation now uses the shared language capability module. No role or channel permission changes.
- Added `tests/run-event-contract.test.cjs`. Strict type check now covers five neutral modules. Local Node 22.16.0 focused assertions and TypeScript 5.8.3 check passed, with all five module blobs and config hashes matched to the branch. Full repository tests, renderer integration and packaged Electron require CI/Windows confirmation.
- Previous Runtime contracts CI [47581255100](https://github.com/tharu8813/ClassTime/actions/runs/47581255100) passed. New head requires separate verification.
- CommonJS main process uses Node 22's synchronous require of the two pure ESM modules; Vite imports those modules directly. Both are located under packaged `core/`. Actual installed Electron execution remains unverified.

## Fifth increment: language compiler adapters
- Prior full CI [47581617034](https://github.com/tharu8813/ClassTime/actions/runs/47581617034) failed three console tests on both OSes (Ubuntu 573 pass, 49 skipped; Windows 613 pass, 9 skipped). Each failing mocked event lacked the required seq field. Updated all ten fixtures without relaxing production event validation. Prior strict type CI [47581616980](https://github.com/tharu8813/ClassTime/actions/runs/47581616980) passed.
- Extracted `adapters/java.cjs`, `adapters/python.cjs`, `adapters/csharp.cjs`, and `adapters/native.cjs` (C/C++) from build-cache. Each adapter owns resolve, compile, launch; the shared cache owns source and library staging, cache keys, atomic metadata, batch policy, failure normalization, diagnostics and cleanup. Existing public exports and cache version remain unchanged.
- Preserved Java launcher and release flags, Python syntax check and buffering, C# response file/runtimeconfig/library copying and method-only fallback, GCC standards/console shim/diagnosis-only mode. This extraction does not change grading or external IDE policies.
- Added `tests/compiler-adapters.test.cjs` for fake compiler command contracts and compatibility exports. New CI results pending; real compiler and packaged app regression still required.

## Sixth increment: external project build adapters
- Prior head `a3a6105` passed both [ClassTime CI](https://github.com/tharu8813/ClassTime/actions/runs/47618206680) and [Runtime contracts](https://github.com/tharu8813/ClassTime/actions/runs/47618206590); the console fixture repair and internal compiler extraction are verified at that head.
- Extracted Eclipse and Visual Studio build pipelines into `core/external-ide/adapters/eclipse.cjs` and `visualstudio.cjs`. Both return compilation, launch and guiError, retaining existing tool detection, JAR validation, sanitized MSBuild project, package lookup, GUI harness build and launch arguments.
- External judge retains project staging, temp folder lifetime, interactive launch, DB resets/checks, required-form preflight, scenario evaluation, cancellation and scoring. No changes to permission, attempt or DB policy.
- Eclipse source roots remain project-specific while Java main discovery reuses the built-in adapter; compatibility exports and IDE-specific main-selection error messages remain unchanged.
- Added `tests/external-compiler-adapters.test.cjs` for compatibility exports, source-root filtering and early compilation failures without real tools. New head CI and actual IDE installation validation remain pending.

## Seventh increment: test harness and shared verdict contracts
- Previous head `0e1bcb8` passed both [ClassTime CI](https://github.com/tharu8813/ClassTime/actions/runs/47619675498) and [Runtime contracts](https://github.com/tharu8813/ClassTime/actions/runs/47619675506); external build adapter extraction is verified at that head.
- Extracted Python/C# method and unittest harness setup, launch argument generation and report interpretation into `core/runtime/batch-test-harness.cjs`. Batch adapter still owns isolated work copies, sandbox calls, compilation failure propagation and scoring orchestration.
- Shared typed console verdict checks process success before comparing output, with comparison bypass only where the original adapter allowed it. Java, batch and external IDE use this function. Shared canceled detail and suffix completion preserve test order, existing results, and score semantics; each adapter retains its original cancellation timing.
- Audited role entry points on this branch: workspace uses executeProblem; learning and preview use executeLearningProblem; workspace and learning share registerRunHandlers; all three call judgeExternal for external projects. Teacher authoring errors, student attempt handling, preview state and external database lifecycles remain role-specific by design. This is a targeted execution-path audit, not an exhaustive whole-repository duplicate audit.
- Added `tests/judge-adapter-contract.test.cjs` with four focused cases (comparison/limits, cancellation order and score, Python marker/report handling, C# harness arguments and limits). Latest CI not yet verified. Java method/JUnit implementation remains separate because its reflection and classpath semantics differ.

## Eighth increment: Java test adapter and low-level dependencies
- Previous head `e0bc327` passed [ClassTime CI](https://github.com/tharu8813/ClassTime/actions/runs/47620712921) and [Runtime contracts](https://github.com/tharu8813/ClassTime/actions/runs/47620712815); the shared verdict and batch harness extraction are verified at that head.
- Moved Java reflection-source generation and method/JUnit compilation/launch into `core/runtime/java-test-harness.cjs`. The original `methodHarness` export is retained. Source validation, isolation policy, compilation settings, scoring, cancellation timing and Java test semantics remain in their existing paths.
- Moved the existing binary runner and process-tree termination into `core/runtime/process-runner.cjs`; moved tool lookup into `core/runtime/tool-resolver.cjs`. Both depend only on Node built-ins. Legacy `multi-runner.cjs` reexports the original functions for compatibility. Java engine, Java build adapter, external IDE adapters/judge and Windows sandbox helper no longer require the legacy grading facade for these primitives.
- Targeted dependency audit: previously the legacy facade dynamically called Java/judge while they imported its process/tool helpers. The direct reverse dependencies are removed. C# build adapter still uses the existing sandboxed-runner C# helper exports; no claim of whole-repository cycle freedom.
- Resource lifecycle audit: low-level runner retains output cap, wall timeout, abort listener removal and process termination behavior; Java, batch and external judges retain temporary directory cleanup; C# compiler retains response-file cleanup. Different isolation and cleanup failure policies were not silently homogenized. Cross-process cache locks, actual Windows process-tree termination, and full lifecycle failure injection remain unverified.
- Added `tests/low-level-runtime-contract.test.cjs`: compatibility exports/tool resolution and UTF-8 subprocess output, Java reflection test compile/launch, JUnit dependency and launch arguments. Latest head CI and installed Windows app remain unverified.

## Ninth increment: C# shared support, diagnostic types, architecture regression
- Previous head `60e2da4` passed both [ClassTime CI](https://github.com/tharu8813/ClassTime/actions/runs/47622520025) and [Runtime contracts](https://github.com/tharu8813/ClassTime/actions/runs/47622520004). Java harness and low-level runner extraction are verified at that head.
- Extracted C# SDK discovery, implicit usings, console bootstrap and existing path cleanup into `runtime/csharp-support.cjs`. The sandboxed legacy runner reexports the same helpers; the modern C# adapter and legacy facade now consume the neutral support module. No change to tool detection, sandboxing or compilation options.
- Added strict JSDoc to compiler diagnostics (six neutral modules in tsconfig.runtime.json). Explicit language dispatch rejects inherited/unknown keys, while supported diagnostic formats, cap, matching and severity semantics remain unchanged.
- Added `tests/runtime-architecture.test.cjs`: checks the selected 27-module literal relative-import graph for cycles, prohibits legacy runner reverse dependencies and verifies shared C# helper identity. This is a targeted source-level regression check; indirect paths through modules outside the list, computed imports and the entire renderer graph are not analyzed.
- Added `tests/runtime-diagnostics-resource.test.cjs`: unknown-language dispatch, diagnostic shapes and cap, real Node subprocess output cap and timeout. The subprocess tests are not a full Windows sandbox/process-tree integration test.
- New head CI and actual installed Electron verification are pending.

## Tenth increment: cross-process cache ownership
- Previous head `9dba2bc8` passed [ClassTime CI](https://github.com/tharu8813/ClassTime/actions/runs/47623564300) and [Runtime contracts](https://github.com/tharu8813/ClassTime/actions/runs/47623564375); the C# support and diagnostic/architecture regressions are verified at that head.
- Added `runtime/cache-lock.cjs`, an exclusive filesystem lease using atomic open with wx on the sibling <cache-root>.lock. Cooperating cache managers/processes serialize prepare, remove and clear even when they refer to the same root. The lock survives cache deletion while held and includes owner PID and creation time. Contended acquisition has a 10-second bounded wait and supports cancellation. Read-only size remains approximate during concurrent mutations.
- Added `cache.withPrepared(options, use)` to keep compiled artifacts and source files alive until the consumer completes. Interactive sessions hold this lease from preparation through process completion and output cleanup. Existing prepare callers remain compatible; the batch adapter uses a fresh temporary root per job. External IDE uses its own temporary directory and does not acquire this cache lease.
- Fail-closed recovery tradeoff: a hard process crash may leave the sibling lock. Never steal it based only on age or a PID (PID reuse and long interactive sessions are possible). If a lock is stranded, close all ClassTime instances and verify their execution/helper processes have exited, then manually delete only the sibling lock file (normally userData/builds.lock). Do not delete a live lock. Automatic crash recovery is not implemented; unrelated direct filesystem deletion, aliases resolving through different symlinks, and noncooperating older versions are outside this lease contract.
- Added `tests/cache-lease-contract.test.cjs`: a real second Node process, aborted waiter and exception cleanup, two cache managers with competing clear, interactive lease lifetime. Expanded architecture regression to 28 selected modules. New head CI and installed Windows app validation pending.

## Eleventh increment: safe recovery from an unavailable persistent cache
- Previous head `5291a94` passed [ClassTime CI](https://github.com/tharu8813/ClassTime/actions/runs/47624543542) and [Runtime contracts](https://github.com/tharu8813/ClassTime/actions/runs/47624543543). Cross-process lease tests are verified at that head.
- Added opt-in fallbackOnBusy to the consumer-scoped withPrepared API. Interactive execution and live diagnostics wait up to one second for the persistent lease, then build in a unique disposable temporary directory if acquisition alone fails with CACHE_BUSY. This works for active or stranded locks, including incomplete lock metadata, without guessing process identity or deleting the original lock/artifacts. The temporary lease remains held for the consumer lifetime and cleanup is attempted in finally.
- Interactive build output explains the temporary-cache fallback; live diagnostics return their normal diagnostic shape and normalize cancellation to busy. No permission, isolation, runtime limits or scoring policy changed. Generic prepare and destructive remove/clear remain strict; a consumer error must never cause re-execution. The default lock wait remains 10 seconds for other callers.
- This is availability recovery, not automatic stale-lock removal. Persistent caching and clear remain unavailable until the original lease is released or a stranded lock is manually removed after verifying all app and helper processes are stopped. A crash during temporary fallback can leave a temporary directory; no automated orphan cleanup is claimed.
- Added three regressions in cache-lease-contract.test.cjs for incomplete lock preservation, successful temporary cleanup, cancellation/no rerun, and cleanup on consumer failure. New head CI and actual installed Windows verification remain pending.

## Twelfth increment: runtime IPC contracts and phase acceptance review
- Previous head `a5bcc81` passed [ClassTime CI](https://github.com/tharu8813/ClassTime/actions/runs/47625503043) and [Runtime contracts](https://github.com/tharu8813/ClassTime/actions/runs/47625503056). The disposable cache fallback is verified at that head.
- Added typed `runtime/run-request-contract.cjs` for run selectors, configuration, stdin, EOF/stop IDs, diagnostic and cache replies; retained the existing configuration bounds/coercion and stop-current behavior. Only string problemId, lessonId, source selectors and sanitized config are forwarded to the role resolver. Language, source files, owner, settings, libraries and toolchains continue to come from trusted role resolution, not the renderer.
- Shared renderer now checks the run-start response before creating an event cursor. No event reason, grading, authorization or attempt policy changed. Strict type-check includes seven modules, architecture regression includes 29 selected modules; four new request/response tests cover normalization and compatibility. Latest CI is not verified.
- Reviewed original phase-4 acceptance criteria against this branch: (1) role execution boundaries mapped, with teacher/student/preview using shared problem execution and external judge; role-specific authorization and persistence remain separate. (2) common comparison/scoring, process outcome, diagnostics, event sequencing, source location and IPC normalization implemented; full end-to-end static typing is not implemented. (3) built-in language/compiler and external IDE build adapters extracted, with language-specific test harnesses. (4) shared process runner, lifecycle, cache leases, temporary fallback and resource tests implemented; real Windows process-tree termination, crash/orphan cleanup and noncooperating deletion remain unverified. (5) targeted dependency regression and strict contracts introduced; existing problem-execution tests cover common library/test forwarding, role error policy and quizzes. Whole-repository duplicate/dependency audit, merge integration and installed-app teacher/student/preview regression remain open.
- Checked current main's run IPC and the branch role resolvers before changing the request interface. Other phases may still modify those paths; merge conflicts must be reconciled before acceptance. Phase 4 is not marked fully complete.

## Remaining
- Broader role duplicate audit outside the checked entry points, further external-IDE execution/test adapter boundaries, typed contracts beyond the seven neutral modules (full renderer/build/IPC lifecycle shapes), persistent stale-lock cleanup UX and noncooperating cache deletion audit, broader cancellation/IPC lifecycle review and Windows process-tree cleanup.
- Full teacher/student/preview regression and real toolchain tests; do not mark phase 4 fully complete before verification.
- Concurrent phase 1/2/5 changes can affect Java, external IDE or scoring modules. Review and reconcile on merge; do not overwrite their policies.
