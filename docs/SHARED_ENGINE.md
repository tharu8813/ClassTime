# Shared engine boundaries

ClassTime Student and ClassTime Editor share the existing `core/` domain/runtime modules, Electron infrastructure, and `src/shared/` renderer modules. Do not create parallel implementations just because a feature has two entry points.

- Built-in run/check dispatch, selected libraries, quiz grading and learning infrastructure-error normalization: `core/runtime/problem-execution.cjs`. Student, teacher authoring and student preview all call this module.
- Official attempt accounting and feedback policy: `core/learning.cjs`. The student IPC owns encrypted document persistence; preview keeps its own in-memory session; teacher authoring does not consume student attempts.
- External IDE grading: `core/external-ide/judge.cjs`; official regrading: `core/gradebook.cjs`.
- Atomic file writes: `core/atomic-file.cjs`; the Electron entry point only adapts legacy JSON serialization.
- Monaco language registration, worker and editor service initialization: `src/shared/editor-bootstrap.mjs`; role-specific screens remain in their entry points.

Keep authorization, teacher-only workspace publishing/reference answers/regrading and student-only authentication/progress/storage at their existing role boundaries. Sharing a pure function must not grant access to a privileged IPC channel or add teacher-only data to student distributions. Keep file formats and existing user-visible behavior compatible. Prefer regression tests for both callers when extracting shared logic.
