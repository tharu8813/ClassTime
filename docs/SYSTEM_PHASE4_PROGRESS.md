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

## Remaining
- Full audit of role duplicates and legacy multi-runner, per-language compilation adapters, uniform typed contracts across IPC/renderer, interactive cancellation/cache concurrency and Windows process-tree cleanup.
- Full teacher/student/preview regression and real toolchain tests; do not mark phase 4 fully complete before verification.
- Concurrent phase 1/2/5 changes can affect Java, external IDE or scoring modules. Review and reconcile on merge; do not overwrite their policies.
