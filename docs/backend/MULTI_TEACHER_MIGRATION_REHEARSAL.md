# Multi-teacher migration rehearsal gate

Review only. DEVFLOW_STOP. Do not execute against the linked Supabase project.
The existing 55 archived migrations remain unchanged. This is not a migration
file or permission to activate the new Worker routes.

## Preflight
- Inventory legacy teacher roles, administrator/teacher overlap, unconfirmed or
  unavailable accounts, course ownership discrepancies, organizations, legacy
  shares and unresolved email sends using the read-only aggregate SQL.
- Do not publish account identities, email addresses, password hashes or
  student records. Inventory output is counts only.
- Restore an authorized synthetic snapshot and compare every pre-existing
  application table and Auth identity fingerprint before/after candidate DDL.
- Preserve legacy roles, workspace IDs, ownership, enrollments, submissions,
  grades and storage references. Never convert existing shares to accepted
  invitations or infer approval from teacher role alone.

## Activation blockers
The current configured singleton administrator cannot approve their own
teacher application. If they own existing workspaces, the new staff predicate
will deny them until a separately approved, audited bootstrap procedure exists.
Do not bypass that rule, silently transfer ownership or activate the candidate
guards. An explicit decision is required about which existing accounts should
be approved and how independent authorization for the initial administrator
teacher is established. Existing legacy teachers without approved ledger
entries remain unapproved. Organization workspaces and inconsistent personal
billing ownership require separate decisions; do not rewrite them.

The rehearsal intentionally proves fail-closed behavior on populated data,
then rolls back and verifies original data and access. The snapshot has a
published course, blocked enrollment and storage metadata; it does not prove
preservation of nonempty submission/grade histories or real R2 objects.
Additional populated fixtures, retention/deletion FK policy, provider
reconciliation, exclusive legacy/review dispatch transition, Auth SMTP
accounting, full migration generation and actual Auth/Worker cutover remain
gates. No remote SQL, live mail, PR merge or deployment is authorized.

## Eventual cutover (not performed)
1. Obtain separately approved account mapping and operational freeze/backup.
2. Rehearse audited approval bootstrap and rollback on isolated snapshots.
3. Generate a new migration using the pinned CLI on a disposable database;
   verify historical bytes, schema, ACL, data invariants and restore.
4. Validate matching Worker version and disabled dispatch, resolve ambiguous
   sends and validate Auth/SMTP budget; never mix old and new send paths.
5. Activate only after explicit approval and agreed rollback/forward recovery.
   Do not roll back database data destructively after new user writes.

## Proposed one-time legacy owner bootstrap (C3d-4b-1)

Review candidate only: separate provenance ledger, one historical approval
record, existing configured admin + legacy teacher + confirmed current
identity + live session + additional proof + existing personal workspace.
The DB owner must separately validate an authorized external change record
and supply its UUID. A UUID by itself does not authenticate an independent
approver. No API, service-role execution, automatic bootstrap, self-approved
application, or invented approver profile. Ordinary teacher applications
remain unchanged. Retirement on owner assignment removal/replacement or
admin/teacher role deletion prevents automatic restoration. The candidate
does not choose an actual approver or approve any actual account; policy
acceptance and independent operator authorization are still required before
promotion. Test uses only a restored synthetic database and rolls back.
Nonempty grade/submission preservation, account deletion/retention, and
deployment/dispatch cutover remain follow-up gates.

## C3d-4b-2 populated learning rehearsal: existing RPC defect

PR #232 Cloud database replay 48672327064, job 149601339843, reached the
restored populated-course fixture after all earlier review checks passed.
The legacy api.upsert_student_progress record-version branch failed with
ambiguous enrollment_id (OUT parameter versus ON CONFLICT inference
column). The review-only repair resolves the exact existing unique
constraint by its ordered columns and replaces only the conflict target
with ON CONFLICT ON CONSTRAINT. It checks the original function owner,
ACL, security mode and configuration remain unchanged and refuses an
unexpected body/constraint. No historical migration bytes were changed.
The disposable rollback rehearsal applies the repair before creating
the legacy history fixture, keeps the real history creation assertion
and also checks a stale revision retry does not create a second history
row. New CI required; later grading and migration assertions have not
yet executed. Promote a separately reviewed forward migration before
any live repair. DEVFLOW_STOP.

### C3d-4b-2 grading fixture numeric comparison

Cloud replay 48673937499 job 149606909740 reached the grading result
assertion after successful progress version creation, stale-revision
check, attempt and submission. The previous SQL conflict-target failure
did not recur. The fixture compared the JSON text score with '10',
whereas public.grades.score is numeric(12,4); scale-preserving JSON
serialization can produce '10.0000'. Compare the numeric value, require
a JSON number, verified_run source, passed flag and persisted matching
grade. Split subsequent fixture checks into specific failures with
null-safe counts and explicit feedback/closed-resubmission checks.
No scoring logic, authorization, archived migration or acceptance
threshold changed. CI must confirm the diagnosis and remaining rehearsal.
DEVFLOW_STOP.
