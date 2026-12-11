# Multi-teacher promotion gates (F1 review)

This branch adds a main-process session binding for the unmounted collaboration IPC candidate.
It captures an existing unexpired access token and login generation. Rotation, a login attempt,
logout, or expiry invalidates the capability. It never refreshes a rejected token or retries
a network failure. The local-only port checks both API and Auth origins and discards stale
responses. This is not a rollback of an already dispatched server write.

Remaining blocking work before actual multi-teacher activation:
- Mount candidate routes only with the reviewed database permission cutover, independent
  authorization of the legacy owner, complete operational migration/rollback and mail budget.
- Align legacy owner approval status DTO, approved teacher discovery, outgoing invitations,
  roster and bounded pagination.
- Connect the account and operator browser pages to actual reviewed Auth and Worker
  endpoints, including additional proof on all privileged operations. Remove manual tokens
  only after the replacement is tested.
- Connect Electron main/preload and UI through the reviewed session port; verify cache
  isolation, role revocation, offline edits and conflicts. A shared course cache is not
  evidence of current permission.
- Verify real browser/Worker/database contracts, account-switch races and existing student
  workflows. Rehearse rollback without touching real users, data or provider sends.
- Obtain separate user approval for migration, provider use, deployment and merge.

DEVFLOW_STOP remains in effect. No real credentials, remote DB mutation, email, merge or
deployment is part of this change. Passing CI for this candidate does not indicate production
readiness.
