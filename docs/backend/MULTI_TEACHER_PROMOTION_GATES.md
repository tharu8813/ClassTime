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


### Electron local registration candidate

The main/preload bootstrap now permits seven collaboration channels only when
`CLASSTIME_MULTI_TEACHER_REVIEW=1`, the process is an unpackaged teacher build,
and the configured Auth and API endpoints are root loopback origins (optional
account web origin must also be loopback). A new OS temporary userData profile
is allocated before services initialize, overriding any development data path
for this review run. It is not automatically deleted. No real account or
production-forwarding proxy may be used. The existing default and packaged
registration remain disabled. The teacher caller guard and preview denial
remain mandatory. Lease acquisition carries the expected non-secret login
generation. The capability is announced in app:info only when registration
succeeds.

This is not permission to mount a production route or deploy. The teacher
workspace manager still needs a lifecycle-bound lease adapter and dialog
registration, authoritative list DTO validation, active-editor invalidation
and local end-to-end testing with disposable Auth/Worker/database and fake email.
Backup/recovery/clone and in-flight IPC dialog boundaries remain review gates.


### Active Editor permission review

The disposable local teacher profile now requires an explicit edit permission
to open a managed/linked workspace. Active permission is rechecked every five
seconds, without concurrent checks of the same access, and expires twenty
seconds after the start of the last successful check (monotonic clock).
Account changes and offline notifications invalidate the current access
immediately. Failed verification invalidates it, releases the current edit
lock, requests cancellation of active local execution, and sends a non-secret
open-access identifier to the Editor. The renderer discards that session and
queued autosaves; saves carry the same open-access identifier and cannot
target a different open workspace. Previously saved files are retained.
Unsaved in-memory edits may be lost; no automatic export or unauthorized write
is attempted. This is bounded polling, not a push-based revocation guarantee.
Already dispatched writes and externally copied files cannot be undone.
Backup/recovery/clone, other async editor commands and secondary windows,
ordinary row IPC boundaries, full server revocation and E2E rehearsal remain
promotion gates.


### Portable file review

In the isolated local review profile, linked and managed files cannot use
local backup, clone, history restore, locked-file recovery or import as
standalone workspaces. Automatic backup creation is skipped by the workspace
save handler for linked files; prior files are retained. Local recovery lists
exclude linked entries. Unlink and conflict-copy strategies are disabled.
Cloud export and downloads outside the canonical managed destination require
fresh explicit owner/edit permission before reconstruction and before output;
cloud clone additionally requires clone permission. Cloud backup list/create
requires owner/edit. Portable cloud file dialogs capture login generation
before selecting a file and reject stale continuations.

Encrypted/incremental archive inspection and restoration and scratch browsing
are temporarily unavailable in the entire isolated review profile because the
source's cloud provenance cannot yet be safely established before disclosure
or output. Normal non-review behavior is unchanged. Standalone local file
backup and clone are still available in review. This is application-level
protection only: previously copied/exported files and OS-level access are not
retroactively controlled. Remaining work: provenance-aware opaque archive
restore, UI capability consistency, publication and other async IPC commands,
secondary windows, and actual local server end-to-end verification.


### Composed Worker lifecycle regression (F3c-1)

The test `workers/api/test/unit/multi-teacher-lifecycle-integration.test.ts`
composes the review routes with existing workspace, publication and grading
routers in one test app. It uses three distinct synthetic signed identities,
the real JWT verification/middleware, a stateful fake PostgREST boundary and
in-memory challenge delivery. It checks application, failed/successful admin
proof, approval, course creation, teacher search, invitation/acceptance,
owner-only roster, edit/idempotent replay, gradebook/snapshots, membership
revocation, denied replay, and session revocation. It does not implement
database policy in production or send any email.

Evidence remains layered: Worker composition tests exercise HTTP contracts;
existing disposable database replay tests exercise SQL grants, cutover and
legacy learning; desktop and web suites exercise their respective adapters.
These do not constitute a connected end-to-end rehearsal. Before promotion,
run actual disposable Auth + Worker + reviewed SQL + object storage and
synthetic delivery, then exercise both browser pages and Electron in that
environment, including student regression. No production credentials,
provider sends, linked database, or production proxy are permitted.


### Disposable Auth/PostgREST integration candidate (F3c-2a)

The existing Worker DB integration workflow runs historical account and
singleton classroom tests first. On the same isolated GitHub-hosted runner it
then resets the local stack (never a linked project), asserts an empty fixture,
applies the ordered review SQL in one transaction, reloads PostgREST, and runs
`workers/api/test/integration/multi-teacher.integration.test.ts`.
The workflow's existing always-run local-stack cleanup remains in place.

The new test requires an explicit integration flag, GitHub Actions, a loopback
Supabase origin, one local DB container and an empty reviewed fixture.
Four actual disposable Auth identities (admin, owner applicant, collaborator
applicant, student) use password login and real PostgREST RPCs. The email
challenge goes through real permit and provider-binding RPCs with synthetic
provider metadata, and the code stays in memory; there is no provider request.
The test verifies approval, invitation, editing, denied replay after
revocation, gradebook access, ownership continuity and session revocation.

This reuses the existing integration strategy of verifying the local Auth
token via the actual Auth user endpoint rather than requiring the pinned
CLI to issue production-compatible asymmetric JWTs. Production JWT policy
remains unchanged. Actual workerd/local R2, browser and Electron launches
and production-compatible JWKS integration are separate remaining gates.
The new CI result must be observed before claiming this connected test passed.


### Disposable R2 binding integration (F3c-2b, candidate)

PR #255's first connected run applied all review SQL but failed at the
first application request with PostgREST PGRST002 (503). A bounded
read-only probe of the reviewed staff-access RPC now gates the test after
the reset and schema reload. It verifies a nil identity returns false;
no write or application request is retried. Readiness is a hypothesis
until the rerun succeeds.

The first readiness rerun reached the draft replay: Node lacks
Workers Cache API, so the stale If-Match correctly returned 409 rather
than a cached 200. The integration test now requires revision_conflict
and verifies the revision is unchanged after replay. The existing workerd
composition test still checks cached 200 and denial after revocation.

The direct Miniflare v5 beta constructor was incompatible with the old
options and binding types. Use Wrangler's documented getPlatformProxy
with a dedicated test-only R2 config, remoteBindings:false, persist:false,
and a synthetic bucket name; no production Wrangler config is loaded.
The existing Wrangler dependency and lockfile are unchanged. Dispose the
proxy in finally. The revised CI has not yet passed.
The collaborator reserves and uploads private bytes, checks checksum,
conditional reads and student denial, then loses membership. Reads,
conditional GET, reservation replay, completed upload replay and a
previously reserved unfinished PUT must fail. The actual local bucket
must contain only the original object, which the owner can still read.
Object storage executes in the local emulator; the Worker application
router still executes in Node using the real disposable PostgREST and
local Auth verification override. This is not full workerd HTTP/JWKS
integration and does not exercise hosted R2. The existing workerd unit
suite remains complementary. Browser and Electron E2E remain gates.


### Workerd integration candidate (F3c-2c)

The corrected #255 run passed all four workflows; #256's connected Auth,
PostgREST and local R2 run passed. Its remaining type check rejected the
Worker URL type at Node fileURLToPath; the fix passes the URL string.

After the existing Node-driven lifecycle, a separate synthetic course
is exercised through Wrangler's createTestHarness with a dedicated
test-only Worker entrypoint/config and local R2 binding. A fresh ES256
keypair signs short-lived fixture JWTs whose subject and session IDs
refer to actual disposable Auth rows. Only the public JWK is passed
to the Worker. The production verifyWithKeySet signature/issuer/audience
checks and real live-session RPC are used; hosted JWKS retrieval is not
tested. The fixture rejects non-loopback upstreams and all email
challenge routes; no production configuration or provider credentials
are loaded. Real workerd cache replay, binary PUT/GET, conditional
read, membership revocation and session removal are asserted.
The harness closes in finally. This is not evidence of passing runtime
integration until the new CI succeeds; real browser and Electron
integration remains outstanding.


Runtime first-run evidence: #256 at 22103c6 passed all four workflows.
#257 at 23eed54 passed the three non-integration workflows, but the first
valid synthetic student request returned 503 instead of 403. The rejected
untrusted Auth token check preceding it completed. The log does not establish
whether the valid JWT, live-session RPC or upstream transport failed.
The runtime test now addresses the named Worker directly (no proxy routing
needed for this API-only fixture), uses explicit global fetch, and returns
only fixed diagnostic stage labels for JWT, live-session and upstream
transport to its test caller. Neither the production entrypoint nor
authorization policy changes. The expected student result remains 403
with verified JWT, live session and successful upstream response.
Do not mark the runtime gate passed until CI confirms it.


Runtime transport follow-up: #257 at 74ba5c5 again passed three workflows,
but the diagnostic response reported JWT=verified, Session=error,
Upstream=fetch-error. This isolates the blocker to outbound transport,
not JWT validation. The precise underlying transport exception remains
unconfirmed. The test now uses the reserved HTTPS issuer/origin
supabase-review.invalid and Wrangler's Node-side outbound fetch hook.
Only that synthetic origin and REST/RPC path shape are translated to the
already-validated disposable loopback Supabase origin. Native Node request
primitives and buffered body avoid cross-runtime Request/stream handling
differences. No upstream response is fabricated, and no external origin is
permitted by the hook. The original global fetch is restored in finally
after closing the harness. The test asserts actual forwarded live-session
requests occurred. Production issuer, JWT verifier, database clients and
authorization rules are untouched. CI must confirm the fix.


Runtime transport second follow-up: #257 at 093df60 again passed three
workflows but failed with verified JWT, session error and fetch-error.
The synthetic-origin global fetch relay did not resolve the problem.
Remove that interception entirely and run a standalone local Wrangler
HTTP development server using the pinned version's unstable_dev API.
This API is deprecated upstream, but is a deliberately scoped fallback
to the failing recommended test harness; it is not a product dependency
change or an instruction to migrate the deployed Worker. Set local and
forceLocal, disable persistence/dev registry and inspector, use a
loopback listener with an allocated port, and send native Node HTTP
requests directly to that listener. The reviewed Worker accepts only
IPv4 loopback Supabase REST/RPC destinations and refuses redirects.
Only disposable CI Auth/DB keys are passed; no hosted bindings or provider
credentials are used. Close the server in finally. Existing Node/DB/R2
regression and workerd JWT, cache replay, storage and access-denial
assertions are retained. Require verified JWT and successful actual
upstream response both before access denial and after session removal.
This alternative is still unverified until its CI succeeds; do not
claim that the exact low-level cause of the prior fetch-error is known.


Runtime build follow-up: #257 at 1a73cd1 passed Worker API and runtime
contracts, but the standalone dev server failed to bundle because Wrangler's
alias plugin could not resolve ../../node_modules/zod. The subsequent
HTTP timeout is a consequence of the missing bundle; the original
transport failure has not yet been retested. Move the review-only config
to workers/api beside wrangler.jsonc, use the existing proven
./node_modules/zod alias, and point main at test/integration/runtime-review-worker.ts.
The CI workflow explicitly bundles the review entrypoint with --dry-run
before the lifecycle; it does not upload or deploy. The server test then
requires the dedicated readiness marker after fixture guards before
authenticated requests. Only the bounded read-only readiness probe is
retried. Keep all prior access, storage and session assertions unchanged.
Do not claim runtime integration success until the new CI confirms it.


Runtime compatibility follow-up: fc523d6 passed the bundle preflight
and readiness marker but reproduced JWT=verified, Session=error,
Upstream=fetch-error. Cloudflare's November 28, 2026 changelog and
compatibility flags documentation establish that redirect:"error"
requires fetch_redirect_error before compatibility date 2026-12-22;
without it, fetch rejects before dispatch. The local review configuration
uses 2026-12-07 without that flag, making this a strong explanation for
the repeated failures across both harness and standalone server.
See https://developers.cloudflare.com/changelog/post/2026-11-28-fetch-redirect-error/
and https://developers.cloudflare.com/workers/configuration/compatibility-flags/.
Use redirect:"manual" plus explicit rejection of 301, 302, 303, 307,
308 in a test-only transport helper, never following an upstream redirect.
Worker unit coverage asserts single dispatch, body cancellation, and
preservation of non-redirect responses (including 304 and 503).
No runtime version upgrade, production configuration change, or weaker
authorization rule is introduced. Actual connected CI must confirm
whether this resolves the integration failure.


### Browser application candidate (F3c-2d-1)

#257 at 40dc0be passed all four workflows, including connected workerd,
local PostgREST, R2, cache replay and session-revocation checks. The manual
redirect transport fix resolved the observed repeated 503 failure.

The next candidate adds an extra disposable applicant to the existing
Node Auth/PostgREST lifecycle without replacing its API assertions.
The actual teacher account HTML, modules and SRI-pinned Supabase SDK
are served on an ephemeral loopback origin. A separate Chromium
BrowserWindow uses the already locked Electron package, an in-memory
partition and a disposable userData directory. No ClassTime main
process, preload or desktop IPC is launched. The child receives no DB
secret; external browser requests are canceled (the pinned SDK request
is redirected to locally verified bytes). The parent HTTP adapter only
serves account files and the fixed login/logout/user/application paths.
SDK preparation occurs before disposable keys are exported.

The browser drives real password login, request application, pending
status, then observes approval made by the existing real admin API
scenario and logs out. It checks preview controls are hidden, password
field is cleared, no persisted auth-token storage, and exactly one
application write reached the server. The extra applicant is separate
from the owner/collaborator/student fixtures. The browser phase is
explicitly enabled in disposable CI; no production endpoints or real
email sends. PR #258 passed all four workflows at 7657c6d. Admin browser proof and
approval controls, desktop Editor launch/IPC and connected GUI
collaboration remain separate gates; this is not a full browser-to-workerd
or Electron product end-to-end pass.

### Administrator browser candidate (F3c-2d-2)

PR #258 at `7657c6d` passed Runtime contracts, Worker API, Worker DB
integration and ClassTime CI. The browser approval check remains part of
the disposable integration job.

The same isolated Chromium harness serves the administrator review page
and its real modules on a separate loopback origin. A synthetic student
and an approved teacher sign in, but the server denies both access to an
administrator challenge. The designated administrator receives synthetic
codes through the test's in-memory mail adapter. The browser verifies
expired and incorrect code rejection, successful additional authentication,
listing, approval, rejection and logout. The approved applicant's open
teacher page refreshes and observes the change. The harness checks storage
and form cleanup and passes only the public key to the browser.

The integration additionally checks consumed-code replay, suspension and
revocation through the existing API, persisted rows, audit records,
expired proof and denied access after logout. The current local admin
page exposes pending applications and decisions. Teacher status management
is covered at the API/DB boundary pending a teacher roster and status UI.
Connected CI is required for this gate. DEVFLOW_STOP remains in effect.

### Desktop application candidate (F3c-2d-3)

The administrator browser and persisted approval checks passed in the
disposable Worker DB integration workflow for PR #259 at `c385992`.

This candidate builds the actual Editor and Student renderers and opens
them through ClassTime main, preload and guarded IPC. Two isolated Editor
profiles and a Student profile connect to the disposable Auth/Worker/DB
fixture through a bounded loopback relay. It exercises account switching,
invitation decline and acceptance, collaboration access, dual-editor
revision conflict, lost connection and recovery, and invalidation of an
open workspace when collaboration is revoked.

The test automation invokes the application's normal preload handlers
from the actual renderer. It checks that both role-specific pages render,
that Student cannot call teacher workspace IPC, and that a revoked Editor
cannot reopen the workspace, read its gradebook or autosave. Connected CI
must verify these assertions. Interactive GUI flows, a packaged Windows
installer run and full grading and backup/restore scenarios are separate
remaining checks. DEVFLOW_STOP remains in effect.

### F3d 전환 사전 점검

검증 기준은 [#260](https://github.com/tharu8813/ClassTime/pull/260)의
`f87b9d8`이다. [Worker DB integration](https://github.com/tharu8813/ClassTime/actions/runs/48812124244)이
일회용 스택에서 실제 Editor 두 개와 Student의 main·preload·renderer·IPC를
실행했다. 해당 회귀에서 학생·미승인 계정 차단, 두 교사 초대 거절·수락,
공동 파일 열기, 성적표 읽기, 복제 및 로컬 백업 거부, 연결 회복, 두 편집자의
revision 충돌, 권한 철회 후 활성 파일·저장·성적표 차단을 확인했다.

후속 Windows 후보 및 배포 보류 사유는 [F3d Windows 검증](../roadmaps/MULTI_TEACHER_F3D_WINDOWS_QA.md)에 기록한다. Windows 개발 앱, 합성 API 화면, 일회용 Auth·DB·Worker CI 및 설치 파일 검증의 결과를 구분한다. 실제 설치와 운영 전환은 열린 게이트다.

| 승격 조건 | 현재 근거와 남은 작업 |
|---|---|
| Git·CI | #202부터 이어진 Draft 스택. #255·#256의 같은 테스트 변경은 서로 다른 커밋에 들어갔고 로컬 병합 결과는 #256과 동일하다. 아래 단계 중 하나가 변경되면 후속 PR의 base 및 최신 HEAD CI를 다시 확인한다. |
| 계정·권한 | 계정 웹, 관리자 웹, 실제 앱 IPC 회귀가 연결됐다. 관리자용 교사 전체 목록과 정지·철회 화면, 두 교사의 GUI 클릭 흐름, 계정 전환 중 진행 중인 요청의 전체 화면 확인이 남아 있다. |
| 채점·복구 | 공동 교사의 성적표 읽기, 철회 후 접근 거부, 복제 및 연결 파일의 로컬 백업 거부를 확인했다. 실제 앱에서 채점 변경, 소유자 클라우드 백업·복구, 파일과 성적의 복구 후 권한 일치를 확인한다. |
| 클라이언트 | CI에서 Linux Electron으로 실제 Editor와 Student가 실행된다. Windows 설치본, 기존 Student 수업 파일 실사용, 화면 키보드 탐색과 오류 안내는 별도 실행한다. |
| DB·R2 | 역사적 마이그레이션과 합성 복원 근거가 있다. 검토 SQL을 신규 마이그레이션으로 승격하고, 운영 구조의 일회용 복사본에서 복구 후 권한을 비교하는 단계가 남아 있다. |
| 이메일 | 리뷰 코드의 Worker 시도 예산은 UTC 일 85건과 월 2,500건으로 제한하며 90%부터 비필수 알림을 보류한다. Supabase Auth의 별도 SMTP 발송량까지 합산하고, 한도 확인이 불가능하거나 전환을 중단하면 발송을 보류한다. |

#### 격리 환경 전환 순서

1. 실제 적용 순서는 승인 후 확정한다. 먼저 일회용 환경에서 기존 아카이브와
   마이그레이션 기록을 대조하고, 이전 단일 교사 상태에서 논리 DB 백업과 R2
   객체 목록·해시를 만든 뒤 각각 복구한다. 원본 DB의 이미 적용된 마이그레이션을
   수정하지 않는다.
2. 복구본의 기존 단일 교사 식별값과 DB 관리자 역할을 대조한다. 기존 교사,
   강의, 수업·문제, 학생 참여, 제출, 성적, 감사 기록과 R2 참조의 식별값을
   유지한다. 운영자 또는 역할 연결이 모호하면 수동 판단까지 전환을 보류한다.
   기존 공유나 일반 교사 역할을 새 승인 또는 공동 관리 권한으로 자동 승계하지 않는다.
3. 검토 SQL을 신규 마이그레이션으로 승격할 때 의존성, 함수 소유자, EXECUTE
   범위, RLS, 데이터 보존과 동시 쓰기를 리뷰한다. 일회용 복구본에서 새
   마이그레이션을 적용하고 단일 교사 기준과 전환 후 기준의 행 수·참조
   무결성·객체 해시 및 권한 결과를 비교한다. 공유할 결과는 집계로 제한한다.
4. 별도 승인과 복구 리허설 증거가 확보되면 Worker, 관리자 웹, 계정 웹,
   데스크톱 각 진입점의 전환 순서와 대상 버전을 고정한다. 합성 계정으로
   관리자 증명·승인 교사/공동 교사·학생 경계를 확인한 뒤 다음 작업을 결정한다.

#### 중단과 복구

- 권한 판정 불일치, 예상 밖 역할 증가, 학생·성적·객체 참조 불일치, 복구 시간
  초과, 메일 예산 불일치가 발견되면 다음 전환 단계를 중단하고 쓰기와 발송을
  보류한다. 실제 중단 조치도 대상 환경과 승인 범위를 따른다.
- 전환 이후 쓰기가 있으면 과거 스냅샷으로 바로 덮어쓰지 않는다. 승인된
  복구 지점과 그 이후의 강의·제출·성적 변경을 비교하고, 보존할 변경과
  복구 책임자를 먼저 정한다. 격리 환경에서 이전 Worker·DB 정책과 복구된
  DB·R2를 함께 검증한 뒤 복구 경로를 선택한다.
- 복구 확인 항목은 단일 교사와 기존 학생 접근, 세션 철회, RLS·RPC 허용 목록,
  강의·제출·성적 집계, 객체 해시다. 메일 재전송은 별도로 판단하며 대기열을
  자동 재개하지 않는다.

세부 자료는 [백업·복구](PRIVATE_CLASSROOM_BACKUP_RECOVERY.md),
[권한 전환 설계](MULTI_TEACHER_CLASSROOM_DESIGN.md),
[메일 운영](EMAIL_OPERATIONS_GUIDE.md)에 있다. 위 체크리스트는 열린 검증 항목을
포함한다. DEVFLOW_STOP 유지.


## F3e. 배포 승인 식별자 리허설

[승격 게이트 SQL 후보](../../supabase/review/promotion-candidates/20261212000000_classtime_multi_teacher_promotion_gate.sql)는
새 승인 기록과 서비스 역할용 조회 RPC를 추가한다. 일회용 복구 DB에서 검토 SQL 및 계정·강의
승계 검증 뒤 적용하고 롤백한다. 기본값에는 승인 행이 없다. 승인된 환경에서 승인 절차로
현재 서비스 관리자, 정확한 Worker 빌드 SHA, 해당 배포 승인 식별자를 기록하도록 설계했다.
클라이언트와 Worker DB 역할은 그 행을 쓸 수 없다.

후속 연결 시 Worker의 배포 설정과 DB 승인 식별자가 일치할 때만 전환 라우터를 선택해야 한다.
일반 플래그와 클라이언트 헤더는 승인 입력으로 사용하지 않는다. 개별 요청의 세션과 이메일
추가 인증 및 리소스 권한은 각 경계에서 검사한다. 복구본을 서비스할 때는 새 환경과 외부
배포 승인을 대조한다. 승인 불일치나 검사 실패 시 다중 교사 기능은 비활성 상태로 유지한다.
기존 단일 교사 라우트는 검증된 기존 DB 계약에서만 동작해야 한다.

계정·관리자 Pages와 패키징된 Editor는 승인된 HTTPS Auth/API 출처 및 버전 계약을 사용해야 한다.
Editor는 무결성을 확인한 ASAR 내 설정을 사용하고 역할·보조 창·세션·캐시를 격리한다.
이 SQL 후보의 운영 Worker 연결, 업무 RPC 마이그레이션 전체 승격, Pages와 Editor 운영 연결은
아직 완료되지 않았다.


### F3f-1a. Durable manual-grade replay candidate

The review-only grading route now bypasses the best-effort Worker Cache for
manual grade writes. The disposable SQL candidate
`supabase/review/multi_teacher_manual_grade_replay.sql` adds a private RLS-enabled
receipt keyed by actor/workspace/submission/request UUID. A transaction-scoped
lock serializes identical keys. The current session and scope are checked again
after waiting; the existing grade RPC performs the original validation and audit
write. Receipts store the request digest and grade ID, not a copy of the reason
or response. Identical requests return the original grade (200 after 201), a
changed body returns 409, and revoked access is denied before replay. The
existing non-review route and archived migrations remain unchanged. The
connected CI regression checks two concurrent requests, repeated requests,
changed payload, a single manual grade and audit entry, receipt ACLs and denied
replay after revocation. CI must confirm these results; separate keys and two
teachers still require an explicit grade revision contract and shared write
serialization with official grading runs. Receipt retention/deletion and
backup/restore policy must be reviewed during migration promotion. DEVFLOW_STOP.


### F3f-1b-1. Grade-cell revision DB candidate

The official grade view selects the latest graded submission by submission order,
then the latest grade on that submission. A submission-only revision would miss
writes to another submission of the same enrollment/problem. The disposable
manual-grade candidate therefore locks workspace/enrollment/problem before
allocating a grade ID and compares the maximum grade ID across that cell. Zero
means no grade; the read RPC returns a decimal string to avoid bigint precision
loss. Both RPCs are service-role only with a live session and current grade scope;
manual writes recheck authorization after waiting. The expected revision is part
of the durable receipt digest; a successful identical replay precedes stale
revision checking, but a changed revision on the same key conflicts. A stale
write creates neither grade nor receipt nor audit. The connected CI exercises
independent owner/collaborator requests with separate keys and the same revision,
a winner and a stale loser, replay, changed revision, read/write denial, ACLs and
counts. This is a DB-contract candidate, not yet a client feature: the existing
review HTTP caller omits the optional revision for compatibility. The next gate
must bind the revision to the displayed grade snapshot, require it on review
manual writes, handle the 409 in Editor, and serialize/check individual and batch
verified-run writers on the same cell before promotion. Other submissions,
recovery and restore epochs, and receipt lifecycle must also be rehearsed.
No production migration, external data or deployment. DEVFLOW_STOP. CI pending.


### F3f-1b-2. Reviewed manual grade revision transport

The review-only detail RPC returns the logical grade revision and the current
cell official score in the same stable snapshot as the selected submission's
history. The existing non-review detail and manual-grade contracts are unchanged.
The reviewed POST /grades requires expectedRevision, a canonical decimal string
in the nonnegative signed bigint range. The DB RPC also rejects a missing value.
The durable receipt is checked before stale revision rejection. HTTP maps stale
writes to 409 revision_conflict. Editor preserves the exact revision in the
allowlisted DTO, validates it across teacher IPC and forwards the displayed
revision without fetching a new one before saving. The official cell score is
shown separately when it belongs to another submission. On conflict the form is
invalidated and refreshed, without automatic resubmission. Old-server responses
without review fields retain the existing single-teacher behavior. The current
review route is not a production activation. Disposable CI must verify the HTTP
race, unchanged receipt replay, malformed and missing revisions, legacy client
compatibility and authorization. Actual Windows screen tests and verified-run
single/batch writes using the shared revision lock remain open. DEVFLOW_STOP.


### F3f-1b-3a. Verified grading DB candidate

The review-only verified-run RPC uses the same workspace/enrollment/problem
transaction lock as the strict manual writer. Before taking that lock it
serializes the globally unique grading request UUID. It rechecks live scope
after waiting. A private RLS-enabled receipt binds actor, workspace, submission,
full canonical request digest (including test results, details object, official
flag and expected revision) and run ID. No response or test payload is duplicated
in the receipt. Exact replay precedes stale checking; changed requests and
unowned or pre-receipt legacy keys conflict. A stale completed official write
creates no run, grade or receipt. Non-official or failed runs do not change the
official grade and can preserve evidence without requiring a current revision
(a valid revision field is still mandatory). Existing RPC validation and storage
scope remain in force. The disposable integration tests race a manual and a
verified write, verify the winning grade, stale rejection, exact replay, payload
and actor mismatch, non-official results, ACLs and revocation. CI pending. The
existing review HTTP verified-run single and batch routes are NOT yet wired to
this RPC; they remain a bypass until the next gate. Capture the displayed
revision before starting a single grade or batch item, never at upload; do not
automatically retry a stale official write. Legacy production routes and archived
migrations are unchanged. Restore epochs, receipt retention and actual Windows
UI remain open. DEVFLOW_STOP.


### F3f-1b-3b. Reviewed verified grading HTTP transport

The reviewed single grading-runs POST and every grading-runs:batch item now
require a canonical decimal expectedRevision in the nonnegative signed bigint
range. Both invoke review_record_grading_run with current actor/session, not
the legacy write RPC. A single stale official write returns HTTP 409
revision_conflict; batch returns HTTP 200 with a per-item revision_conflict
and continues independent items. Exact successful receipts replay before
revision comparison, with a 200 single response; changing the payload or actor
for the same run request UUID conflicts. The review batch envelope still
requires a valid Idempotency-Key, but durable identity is per item requestId;
there is deliberately no whole-batch cache replay or claim that the envelope
key binds the entire batch. Do not regenerate item IDs on a retry of the same
payload. Current authorization is evaluated again for each RPC. A non-official
run may preserve evidence without changing the grade. Legacy single-teacher
route schemas, caching and response shapes are unchanged.
Connected CI covers concurrent identical single requests, missing/malformed
revisions, changed request/actor, stale single and batch writes, partial batch
success, exact item replay, non-official evidence, counts and revoked access.
CI pending. Until F3f-1b-3c, the existing Electron verified-run caller does not
send the required revision and review-only official grading fails closed;
never relax the API to restore compatibility. Capture the revision before
execution, preserve it and the item ID through buffering, and handle conflicts
without automatic fresh-revision resubmission. Actual Windows UI and
cross-submission/restore validation remain open. DEVFLOW_STOP.


### F3f-1b-3c. Editor verified grading revision transport

The reviewed detail DTO's decimal gradeRevision is captured before each
submission's download and execution and retained through the grading run and
batch upload buffer. A single grading action from an open detail passes the
displayed revision through teacher-only IPC; if it no longer matches the fresh
detail, execution is rejected before grading. Limited-isolation confirmation
for the single action retains the same revision. Batch captures per-item
revisions at each item's start, not an atomic snapshot of all selected rows;
limited-isolation items explicitly confirmed in a later batch are new actions.
No revision is fetched at upload time and stale official results are never
automatically retried. Batch returns the full conflict ID list separately from
the capped generic error list; the UI reports execution versus saved counts,
warns on conflict, refreshes and selects matching visible conflicted rows.
Single conflict invalidates and refreshes the detail; the teacher must act
again. Reviewed single API returns the actual official grade attached to that
run rather than querying the newest grade afterward; legacy fallback only
matches the recorded run ID. Legacy server responses without revision retain
the old request shape. Existing role gates and local isolation remain intact.
Regression coverage includes IPC with a synthetic intervening grade during
execution, stale displayed single revision, explicit fresh retry, batch partial
conflict and exact HTTP official grade response. CI pending. Actual Windows GUI,
cross-submission and recovery/restore epochs, receipt retention and promotion
remain open. No hosted SQL or deployment. DEVFLOW_STOP.


### F3f-2a-1. Owner-only backup metadata catalog

The reviewed GET /v1/workspaces/:wsId/backups endpoint is now a read-only
catalog of existing workspace_backups records, not an archive or authorization
to restore. It checks current owner/session and active workspace in the DB;
collaborators, students, mismatched sessions and trashed courses are denied.
Pagination uses workspace-bound (created_at, id) with original microseconds,
bounded limit, and decimal-string draft revision. The DTO omits object keys,
object handles and creator identities. Every existing entry explicitly has
canRestore=false and archiveStatus=unverified; the registry row cannot prove
that complete, consistent recoverable content exists. POST is deliberately
blocked with state_conflict, and the review Editor blocks its incomplete
metadata-stub upload before any storage mutation. No legacy production route,
archived migration or local offline backup format is changed.
Disposable integration seeds legacy metadata via the real retention guard and
tests pagination, owner/session denial, cursor scope, no key disclosure, blocked
creation and trashed workspace denial. CI pending. Full archive creation,
consistent DB/object provenance, restore verification and encrypted/incremental
handling remain open. DEVFLOW_STOP.


### F3f-2a-2a. Internal draft backup source capture

A review-only, service-role RPC captures the current workspace draft DTO and its
four direct object reference classes (project files, private materials, tests,
libraries) in one stable MVCC snapshot after current owner/edit/live-session
checks. It strips the permission array and verifies scope, ready state, purpose,
reference hash/size and absence of nested manifest dependencies. The source is
internal, not an HTTP DTO. Limits are 500 objects, 10 MB per object, 50 MB total
and 5 MB draft JSON; exceeding them fails closed, rather than truncating.
The internal Worker verifier validates the entire inventory before bucket reads,
then verifies each canonical key, actual stream length and SHA-256 sequentially
with bounded per-object allocation. Missing, corrupt or wrong-scope data fails.
The result is aggregate evidence only, not a persistent archive or proof of
continued byte availability. No R2 writes, no creation endpoint activation.
Synthetic CI tests include a referenced real disposable R2 blob, owner/session
scope and trash denial plus malformed, missing and altered byte cases. CI pending.
Publication, enrollment, submission, grade, feedback, history and dependency
closure capture, consistent pin/copy lifecycle, durable archive provenance,
retention and restore remain open. No production migration. DEVFLOW_STOP.


### F3f-2a-2b-1. Internal learning records source

The review-only service-role RPC captures the draft source and 17 explicitly
allowlisted learning-data relations in a single stable MVCC snapshot. It
inherits the current owner/edit/live-session gate, and joins grading, feedback
and announcement rows through submissions/publications belonging to that
workspace. Bigint identities and revisions in learning rows are decimal strings;
the outer draftRevision string is authoritative for this candidate. Request IDs,
receipts, join-code digests, sessions, profiles, roles, invitations, billing,
and unrelated account records are not captured. Historical enrollment and
publication state is evidence, not restored authorization. A limit of 5000 rows
per relation, 10000 total and 5 MB learning JSON fails closed without truncation.
The source includes historical object references but does not yet collect or
verify their transitive dependency closure. Deleted draft entity content and
restore identity remapping, additional relation completeness review, actual
archive encoding/pinning, quota/retention, and authorization-safe restore are
open. No HTTP exposure or backup creation activation. Disposable integration
checks row counts, grade identity precision, scope, permission denial and
cross-workspace isolation. CI pending. DEVFLOW_STOP.


### F3f-2a-2b-2. Transitive backup dependency closure

The review-only service-role RPC `api.review_capture_backup_closure_source`
reuses `api.review_capture_backup_learning_source` in a single stable MVCC
snapshot, collects object roots across the draft, publication snapshots,
student progress, student code versions, submissions, grading runs, and
workspace versions, and recursively traverses `storage_object_dependencies`.
Every root and transitive child must belong to the target workspace, have
`ready` status, an allowlisted backup purpose, a 64-char SHA-256 hex digest,
and non-null byte size. Cycles and cross-workspace references fail closed as
`invalid_source`; depth >= 32, > 5000 objects, > 10 MB per object, or > 250 MB
total fail closed as `too_large` without truncation. The Worker verifier
validates the full inventory and canonical workspace-scoped keys before reading
R2, then streams and checks every object's size and SHA-256 sequentially.
Deleted draft entities, restore ID remapping, durable archive packaging, and
actual restore remain open. Backup POST stays blocked. DEVFLOW_STOP.

Review handoff hardening: retain Gemini's imported 11 files as exact Git blobs
before follow-up fixes. Capture traverses each distinct vertex once and bounds
edge expansion to 20,000 edges; topological peeling detects cycles and rejects
paths beyond the depth budget. Check workspace billing account, historical root
key identities, and the student-manifest edge purpose rule. Disposable tests
materialize all synthetic historical manifest bytes and cover shared descendants,
a rolled-back cyclic registry, missing and same-size corrupted R2 files. This
verifies registry-declared closure and captured bytes only: manifest-content
reference reconciliation, unsupported attachment/legacy formats, durable copies,
free-plan Worker subrequest limits (5000 objects is an inventory ceiling, not a
single-request execution budget), deleted draft content and restore mapping
remain promotion gates. Backup POST remains blocked. CI pending. DEVFLOW_STOP.

### F3f-2a-2b-3a student manifest reconciliation (review only)

Baseline #273 at a481460 passed all five CI workflows. The internal capture now
returns sorted registry edges, not just their count. Worker validates edge
count, uniqueness and endpoints before R2 reads. Student progress draft and
submission roots are identified by captured records, not by guessing from file
contents. For classtime.manifest v1, match scope, snapshot, kind, opaque file IDs,
SHA-256, sizes and the exact distinct direct dependency set. Allow deduplicated
file bytes, reject duplicate file IDs, non-leaf or foreign-scope source files,
malformed/unknown manifest versions and missing or extra edges. Read each object
once with the existing byte integrity helper. Unit fixtures and a disposable
submission with real synthetic manifest bytes and registered file dependency
exercise the contract. No HTTP exposure or archive creation. Publication,
workspace versions, student code versions, grading/legacy formats, path/restore
semantics and bounded multi-request archive copy remain separate promotion gates.
CI pending for this change. DEVFLOW_STOP.

### F3f-2a-2b-3b sealed publication reconciliation (review only)

Baseline #274 at 9a3b594 passed five workflows. Validate the current flat
publication v1 pair against sealed snapshot records and captured problem IDs /
grading revisions, workspace/snapshot/revision metadata, public lesson/file and
library relationships, public/hidden test visibility and exact registered direct
object edges. Private material UUID/hash and hidden test UUID/hash/size must
resolve to matching leaf registry objects. Reject unsupported legacy formats,
unsafe numeric revision, missing/extra edges and private keys in public data.
Existing producer buildSnapshotManifests/createPublicationSnapshot registers
student dependencies only. Private references lacking pins MUST fail even when
bytes are present elsewhere. A reviewed producer/transaction change and historical
repair or explicit non-restorable handling are still required; do not rewrite
sealed manifests or add live dependencies outside approved procedures. Unit
fixtures use actual builder output with synthetic complete pins; disposable DB
fixture exercises rejection of legacy/non-JSON publication bytes. Full positive
DB publication roundtrip, other manifest formats, restore ID mapping, semantic
payload/path validation and bounded copy remain gates. CI pending. DEVFLOW_STOP.

### F3f-2a-2b-3b-1 private publication pins (review only)

Baseline #275 at 7a8b66b passed all four triggered workflows. The builder
returns private material and hidden/official/assessment test dependency UUIDs
separately from public pins. The isolated review route calls a new service-role
RPC that rechecks live session and edit scope, locks the draft revision and
billing account, derives the exact private dependency set from selected live
problems, validates ready same-scope leaf objects, inserts private edges before
sealing, and delegates existing student pin and snapshot logic in the same
transaction. A failed seal rolls back pins. Legacy RPC arguments remain unchanged.
Disposable tests exercise actual review HTTP publication, R2/DB reference
reconciliation, missing pins, failed seal rollback and denied access; CI pending.
Already sealed historical publications are not rewritten. Missing historical
pins remain a blocking condition. Review route is not deployed; archive creation,
other formats, historical recovery policy and promotion remain gated. DEVFLOW_STOP.

### F3f-2a-2b-3c-1 retained student history reconciliation (review only)

Baseline #276 at 78e1ee7 passed all five triggered workflows. The actual
upsert_student_progress and guard_version_retention contract retains the
student_draft object (not a new student_version object). Correct closure root
purpose and exact key scope accordingly. Reconcile all retained history rows
against the v1 draft manifest and pinned children, including history-only roots.
Distinct history rows may share an immutable draft with current progress or each
other; verify bytes once, preserve every history record, reject duplicate record
IDs/revisions, conflicting snapshot claims and unsupported student_version
objects. Preserve decimal bigint revision strings. A historical snapshot mismatch
is a blocker, not permission to rewrite evidence. Unit tests cover shared/old
roots and invalid history, and disposable integration records two real history
rows via progress RPC against the same manifest. CI pending. Workspace version
producer currently writes a metadata-only local-ID/revision stub; grading detail
payload contract is not established by the existing desktop grading producer.
Neither is a proven restorable format; separate review required. No HTTP archive
creation or hosted changes. DEVFLOW_STOP.

### F3f-2a-2b-3c-2 server-authored workspace version (review only)

Baseline #277 at 53a5564 passed all five workflows. The owner-only review
producer captures a canonical server draft DTO and registry inventory as exact
SQL UTF-8 JSON text, preserves decimal revision strings, verifies leaf file
references and bytes, and reserves/uploads a version root. The seal RPC locks
workspace and billing scope, recomputes digest, checks exact root metadata,
and registers every validated file dependency before the retention insert in
one transaction. Review Editor sends a label and synced server revision, not
local metadata stubs; reject dirty local content, stale revisions, client object
IDs and nonowners. Review list/create report canRestore=false until restore
is implemented. Legacy production route and payload remain unchanged.
Historical v1 review roots must match the version row, registry/edges and
verified bytes; legacy stubs, dangling deleted-entity references and unsupported
formats fail closed. Single-request creation capped at 30 leaf reads; larger
versions need resumable processing. One version per revision under DB lock;
cache idempotency remains best-effort (no durable request receipt); failed seals
can leave unreferenced reserved/ready objects for normal retention cleanup.
No distributed DB/R2 transaction or permanent archive is claimed. Positive
synthetic HTTP/DB/R2 test, stale/denied/legacy cases, unit verification and
Editor mock regression added; CI pending. DEVFLOW_STOP.

### F3f-2a-2b-3c-3 grading detail reconciliation (review only)

Baseline #278 at 3421a25 passed all five triggered workflows. The existing
Editor records normalized grading run/test rows with detailsObjectId=null;
DB-only runs are legitimate and require no fabricated detail artifact. The
internal verifier checks submission/run/test identities, canonical private
object keys, registry hash, leaf-only scope and verified R2 bytes. Optional
classtime.review.grading-detail.v1 JSON is a new review contract, not a legacy
format: exact outcome, score, passed, engine version and test results (including
visibility and decimal-string duration) must match captured DB records.
Unknown payloads, unexpected fields, duplicate tests, unclaimed objects and
mismatched rows fail closed. No raw output, source, expected answers or local
paths in the new contract. A synthetic nonofficial run exercises existing
review grading RPC and disposable R2, corruption and student access denial.
The Editor producer remains unchanged; no detail upload feature or restoration
is claimed. Historical unknown files need explicit handling before promotion.
CI pending. Deleted draft entities, referential closure/ID remapping, unified
bounded validation, durable archive and restore remain gates. DEVFLOW_STOP.

### F3f-2a-2b-3d retained draft parent identities (review only)

Baseline #279 at d0f075d passed all four triggered workflows. Capture explicitly
allowlisted complete lesson/problem rows, including deleted_at and decimal-string
grading_version, as draft_lessons/draft_problems inside the existing stable
learning capture. The ordinary draft DTO is unchanged. Both new arrays count
toward existing per-relation, total row and byte budgets, so large active drafts
may reach the budget earlier. Internal identity verification checks matching
workspace/revision, unique IDs, active DTO membership, parent lessons, child
material/test/project/library references, snapshot membership and historical
problem references. Independently nondeleted problems under deleted lessons
retain their own state; do not silently cascade deletion or revive them. Unit
and disposable DB/R2 tests cover deleted published parents and retained bytes.
CI pending. This is not full relational validation or a restore ID mapping;
account/enrollment/grade relationships, typed remapping, archive creation and
restoration remain separate gates. DEVFLOW_STOP.

### F3f-2a-2b-3e learning relational preflight (review only)

Baseline #280 at a694c03 passed all five workflows. Extend the draft identity
preflight with all 19 captured relation names, exact total row count and unique
primary/composite identities, publication/enrollment/progress chains, historical
snapshot membership, submission order, grading run/test/grade relationships,
feedback, resubmission fulfillment, deadline, visibility, announcement and
workspace-version references. Compare points to the historical snapshot, not
the current publication, and preserve bigint decimal strings. External account
references are counted only: captured profile IDs confer no authority and do
not create target accounts. Unit corruption fixtures and disposable captured
DB evidence tests added. CI pending. This is relational preflight, not full
field/schema validation or restore mapping. Typed target ID allocation,
account resolution policy, remapping embedded manifest references and durable
ordered replay remain separate gates. No archive creation or HTTP exposure.
DEVFLOW_STOP.

### F3f-2a-2b-3f typed restore identity allocation candidate (review only)

Baseline #281 at 4fd5074 passed all four triggered workflows. Internal pure
planner validates captured closure metadata and learning relationships, then
allocates separate typed fresh UUIDs for captured workspace, draft entities,
publication/snapshot/enrollment/learning/grade-related entities and storage
objects. Reject source/account/target collisions within the captured inventory.
Rebuild canonical target keys and dependency edges, provide opaque object ID
mapping, preserve exact submission and grade insert order as decimal strings.
Student draft objects require later root/leaf classification; manifest rewrite
is not performed. No target hash or size is inferred from old manifest bytes.
Historical account references remain unresolved, never mapped into new users
or permissions. Source-only collisions are checked; target DB uniqueness,
organization/billing assignment, embedded historical entity IDs, authenticated
source binding, full payload validation, manifest rewriting, durable plan
persistence/replay and actual restore remain gates. The plan is not safe to
execute by itself and canRestore remains false. Unit and disposable capture
fixtures added; CI pending. No HTTP exposure, live writes or archive creation.
DEVFLOW_STOP.

### F3f-2a-2b-3g-1 bounded starter-only student manifest rewrite (review only)

Baseline #282 at bf911db passed all four triggered workflows. The internal
candidate generates a typed allocation plan and invokes existing verified
publication/student visitors with a pre-read cap of 20 objects and 25 MB.
The historical public snapshot supplies starter file identity (legacyId or
server project-node UUID) and exact path; all referenced historical nodes must
already have a mapped captured identity. Strict v1 student roots with only
unchanged starter structure and empty edits/student project, null external
project/quiz payload, and safe distinct paths can be rewritten in memory.
Rewrite workspace/enrollment/problem/snapshot UUIDs, starter UUID fallback
and opaque object refs, retain legacy IDs and original content hashes of raw
student files, compute new root SHA-256 and byte length (10 MB aggregate output
limit). Unclaimed student drafts, unknown fields, missing historical mappings,
unsafe paths and corrupted bytes fail closed. Two full verification passes are
bounded; no bytes are copied to R2. The existing allocation plan is not modified
into a durable executable plan; the separate rewrite results are candidates.
Actual publication rewrite must preserve the same legacy identity semantics.
Student-created/renamed/deleted files, sourceEdits, quiz and external projects,
historical-only node allocation, other manifests, DB references, account binding,
streaming archive and actual restore remain open. Unit fixture uses the real
publication builder; disposable integration rejects existing non-JSON publication
fixture. CI pending, no positive DB restore roundtrip or local run. canRestore=false.
DEVFLOW_STOP.

### F3f-2a-2b-3g-2 student project structure rewrite (review only)

Baseline #283 at 875cd1d passed all four triggered workflows. Extend bounded
student root rewriting to sourceEdits rename/delete and normalized studentProject
file/folder additions. Derive permissions from the immutable historical public
problem and starter nodes, not current draft or student metadata. Check code
problem type, same-parent rename, authorized deletion/creation, local ID and
case-insensitive path collisions, file/folder ancestry, limits and exact
manifest file identity/path/origin set. Map sourceEdits starter UUID keys,
preserve legacy and student-local IDs and unchanged raw code hashes. No inline
added-file content accepted. Tests exercise authorized structure and denial,
missing parents, inconsistent metadata and collisions with real builder output.
CI pending. Quiz and external project formats remain unsupported; quiz answer
keys are salted with the local problem ID, so changing a fallback problem UUID
requires explicit key semantics. Full workspace-wide local ID collision checks,
publication/DB rewrite, external account resolution and durable restore remain
gated. Existing source/output budgets and canRestore=false remain. DEVFLOW_STOP.

### F3f-2a-2b-3g-3 sealed quiz identity and answer rewrite (review only)

Baseline #284 at 6b408a3 passed all four triggered workflows. The historical
publication supplies quiz type, mode, local ID and sealed prompt. Accept strict
sealed learning choice/blank/short only with preserved legacy problem ID,
learning theory and withheld assessment choice/blank/short. Theory assessment
has conflicting core seal/assert semantics and is blocked. Never derive a
teacher answer key from a student's answer. Validate virtual answer file ID,
path, origin, exact JSON values and verified pinned bytes; preserve incorrect
and incomplete answers, retain raw hash, rewrite opaque ID and fallback virtual
ID only where no salted answer hash is bound to it. Reject unknown fields,
plaintext quiz answers and conflicting sealed/withheld shapes, missing local
salt, mismatched answer bytes and structural edits. Existing 20-object/25 MB
source and 10 MB output caps apply, with at most ten extra cached verified
answer reads and 1 MB per answer leaf. Unit fixtures use real publication builder.
CI pending. SECURITY GATE: current publication builder copies draft problems
including quizPrompt into the public root; desktop projection happens later.
Source inspection indicates potential plaintext answer exposure in published
quiz bytes, particularly assessment prompts. Not a claim of observed live
exposure. Review must block unsafe source, fix producer/private answer retention
and gradeability before enabling quiz publication/restore; do not rewrite sealed
historical production data or infer correct answers. Existing producer unchanged.
External IDE, target publication rewrite preserving legacy ID, full account/DB
binding, archive and restore remain blocked. canRestore=false. DEVFLOW_STOP.

### F3f-2a-2b-3g-3a quiz publication security prerequisite

Baseline #285 at 5922d5b passed all four triggered workflows. Fix the shared
new-snapshot builder (both route modes) to project normalized teacher quiz
prompts before either R2 upload. Learning choice/blank/short uses the existing
core quiz digest with local legacy ID or server UUID fallback; theory remains
learning-only. Assessment exposes withheld prompts with neither plaintext nor
verification keys and removes AI guidance. Teacher quiz originals are retained
inline as optional quizMaterials in the immutable private root; no extra R2
leaf, SQL change, or new HTTP DTO required. Invalid, incomplete, ambiguous or
pre-sealed teacher input fails closed before upload. Existing review publication
verifier checks public sealed shapes and, when quizMaterials exists, exact
problem/local ID correspondence and deterministic public projection. Historical
sealed snapshots without private originals remain distinguishable and do not
establish historical gradeability. Unsafe historical plaintext fails review
validation, but this does not revoke or rewrite deployed historical objects.
Current Editor official grading still uses current teacher criteria; private
quizMaterials is not yet consumed by a historical grading path. Learning-mode
hashes preserve existing offline behavior, not strong secrecy against answer
guessing. Add unit digest vectors, malformed/legacy cases and isolated actual
review HTTP/R2 publication test with private access denial. CI pending; no
local execution or live exposure inspection. Before promotion, audit old
snapshots, define incident remediation/access gate, verify enrolled-student
access and packaged Student/Editor and historical quiz grading. No hosted
changes or deployment. DEVFLOW_STOP.

### F3f-2a-2b-3g-3b historical public quiz read gate (review only)

Baseline #286 at 13ea89c passed all four triggered workflows. Review storage
and enrollment lesson routes now verify the authorized registry row, canonical
key, workspace/snapshot scope, bounded bytes and SHA-256 before sending public
publication bytes or lesson metadata, including conditional 304 responses.
A bounded structural classifier accepts supported flat v1 roots and known
problem types, rejects forbidden private fields and unsealed/incompatible
quiz prompts, and returns only a fixed category/reason, not answer content.
Learning fallback UUIDs are accepted for unchanged reads, not for restore
rekeying. Unsafe/unverified roots return generic 404; existing authorization
remains mandatory. Review metadata responses use private, no-store. No remote
scan, repair, mutation, quarantine flag or cached-client deletion is performed.
The gate checks quiz shapes and selected private fields, not arbitrary semantic
secrets in free text or other referenced artifacts. Repeated metadata/download
reads are bounded to 10 MB per root; runtime cost and large classes need review.
Unit and isolated HTTP/DB/R2 tests cover authorized safe student access,
correctly hashed historical plaintext, invalid legacy bytes, corruption,
conditional requests, and revocation. CI pending. Default deployed route is
not enabled by this review change. Existing local copies cannot be revoked;
production audit/remediation and packaged Student behavior remain blockers.
DEVFLOW_STOP.

### F3f-2a-2b-3g-4 external IDE student snapshot rewrite (review only)

Baseline #287 at 3a55371 passed all four triggered workflows. Extend the
bounded student rewrite to normalized text-only external project snapshots
produced by core/external-ide/project-sync.cjs and electron/cloud/learning/manifest.cjs.
Resolve the historical publication's IDE enablement, inherited language and
project name (including title fallback), reconcile Eclipse src/ and Visual
Studio project-relative starter paths, retain missing editable starter metadata
and safe skipped-file diagnostics. Missing starters still retain pinned source
references; read-only missing markers are rejected. Require exact path-derived
project: IDs, file origin, UTF-8 content size and SHA-256 of the duplicated
inline extra content against verified leaf references. Preserve raw file bytes,
local IDs and extra project paths; remap starter UUIDs and opaque object IDs
and rehash roots. Reject unsafe paths, case/ancestor collisions, mixed internal
structural edits, unsupported text formats, unknown metadata and incomplete
references. Scanner limits (300 files, 150000 chars/file, 4000000 total chars,
50 skipped records) plus existing closure/output budgets apply. Some valid
legacy scans with unsafe skipped names or non-normalized metadata are blocked.
Unit fixtures use the real publication builder and Java/C# shapes; CI pending.
No execution, interpretation of build configuration, IDE installation, disk
materialization, or actual restore. Build safety, historical publication and
DB reference rewrites, account binding, durable archive and restore remain
gated. canRestore=false. DEVFLOW_STOP.

### F3f-2a-2b-3g-5 paired publication manifest rewrite (review only)

Baseline #288 at 4216c1c passed all four triggered workflows. Share one typed
allocation plan between verified student roots and public/private publication
root visitors. Rewrite explicit workspace/snapshot/lesson/problem/project-node,
library/test and dependency object identities; preserve legacy IDs, revisions,
selection and ordering. Remap recognized private referenceCode keys and inline
public test IDs, preserve sealed learning quiz salt identity and private quiz
originals (require originals for quiz restore candidates), remap eligible
assessment fallback local ID. Enforce public read safety and cross-entity local
ID uniqueness per public snapshot. Unknown row fields, unmapped historical
entities, nested identity-bearing payloads and attachment references fail
closed; no arbitrary textual substitution. Raw leaf bytes remain untouched;
private test/material payload semantics, historical-only allocation and full
nested reference handling require additional review. Unit fixtures exercise
real builder, shared student IDs, paired roots, target publication closure
verification in memory and rejection cases. Existing 20-object/25 MB source
cap and combined 10 MB output cap apply. CI pending. Workspace-version and
grading-detail rewrites, full DB/account mapping, archive persistence and
actual restore remain gated. No disk/R2 writes, HTTP exposure or deployment.
canRestore=false. DEVFLOW_STOP.

- F3f-2a-2b-3g-6 review-only workspace-version rewrite: same student/publication allocation plan, strict historical draft reference mapping and target parser check; retain decimal revisions, original leaf hashes and legacy IDs. Unknown embedded IDs (including unsupported quiz payloads), organization authority and missing historical IDs block. Combined 12-object/16MB input and 10MB output budget. Synthetic tests only, CI pending; grading/account/target/archive/restore remain gated. DEVFLOW_STOP.

- F3f-2a-2b-3g-7: verified private grading detail v1 rewrite with the same allocation plan and canonical grading key. Preserve outcomes, scores, visibility, duration strings and exact historical test_ref labels (not test FKs, including UUID-shaped labels). DB-only grades require no invented files. 10 objects/12MB input and 10MB combined output. Synthetic target row reconciliation and rejection tests; CI pending. No historical regrading readiness, account/DB target restoration or durable archive. DEVFLOW_STOP.

- F3f-2a-2b-3h-1 review-only target evidence contract: personal same-account restoration only, exact account/target ID/registry key coverage, live session/current source owner+edit and personal target billing ownership/write flags, active roles and current teacher approval. Conservative denial of former teachers and missing accounts; offline publication/fresh enrollment review are future obligations, not applied grants. Synthetic injected reader only; real SQL reader, DB/R2 collision checks and transactional recheck remain gated. CI pending, canRestore=false. DEVFLOW_STOP.

- F3f-2a-2b-3h-2 review-only STABLE SQL target evidence and actor-bound internal repository: current source owner/edit/session, individual billing owner/write, Auth/profile roles/approval and allocated-table UUID/registry-key collision evidence. Service-role only, no HTTP route, no writes. Disposable Auth/PostgREST tests for missing/blocked accounts, teacher suspension, denied session/billing, collisions and ACL; CI pending. R2 existence, quotas, transactional recheck/reservations and full integrated restore preflight remain gated. DEVFLOW_STOP.

- F3f-2a-2b-3h-3: same-snapshot exact decimal account and workspace charged usage, entitlement and active free-launch file/workspace caps; reconcile rewritten actual sizes and verified raw leaves once per target. BigInt quota checks and bounded HEAD of all planned target keys, deny physical-only collisions and lookup failures. Disposable composition test plus boundary unit tests, CI pending. No global bucket budget proof, reservation, transactional recheck, conditional creation or actual restore. DEVFLOW_STOP.

- F3f-2a-2b-3i-1: bounded server-only integrity bundle binds captured metadata JSON bytes and SHA-256 to verified source object bytes. Reconcile direct draft refs/inventory and all supported manifest roots; read each physical key once and reuse immutable verified streams; reject unclaimed objects and unsupported graph edges. Synthetic and disposable integration coverage, CI pending. 10 objects/12MB source and 12MB metadata; no canonical signature, durable archive, full row semantics, source authentication or restoration authority. DEVFLOW_STOP.

- F3f-2a-2b-3i-2: review-only archive v1 encodes bounded verified source bytes and
  independently reapplies all supported manifest checks. The disposable integration
  feeds archive bytes into restore ID mapping, current DB evidence and target R2
  collision preflight. Keep archive persistence, authenticated provenance, atomic
  restoration and route activation gated. See [backup/recovery](PRIVATE_CLASSROOM_BACKUP_RECOVERY.md).
  `canRestore=false`. DEVFLOW_STOP.

- F3f-2a-2b-3i-3: the read-only archive restore preflight requires server-catalog
  provenance bound to the current owner/session and environment before reading the
  immutable bytes. Recheck current target scope and capacity after verification.
  Synthetic catalog only. Durable sealing, authorization at write time and restore
  execution remain gated. `canRestore=false`. DEVFLOW_STOP.

- STEP 16-6 held-plan replay: preserve allocation sequence and sealed archive/account/relation/object evidence, reject different plans for a job, rederive verified target payload bytes from sealed archive and rewritten roots, check current authorization and absence, reread hold. No write lease or actual object writes. CI pending, DEVFLOW_STOP.

- STEP 16-6 write-intent candidate: durable server-issued ownership token for the held plan; exact scope, archive/relation hash, current account evidence and aggregate held capacity rechecked under namespace/billing/hold locks. Expired claimed holds stay charged and are not auto-released. No PUT lease, actual target writes, compensator or final transaction. CI pending, DEVFLOW_STOP.

- STEP 16-6 isolated restore object staging: conditional create with exact held bytes and per-job ownership metadata, verify existing bytes only for the same claimed hold, recheck DB before each PUT and after full readback. Retain claimed reservation on failure; no cleanup, registry transition or final commit. Late PUT/drain and production execution bounds remain open. CI pending. DEVFLOW_STOP.

- STEP 16-6 restore write-drain review: per-PUT single-use attempt before dispatch, definitive return settlement only, expired claimed job freeze serialized with begin. Unknown attempts remain blocked indefinitely; no inference from elapsed time or object presence. Drained is only evidence for a later compensator, not delete/release authority. CI pending, no hosted execution guarantee. DEVFLOW_STOP.

- STEP 16-6 restore compensation review: single-use cleanup claim only after expiry, freeze and definitive PUT drain, all-key ownership/byte verification before deletion, exact absence receipt and DB collision recheck before releasing capacity. Never reissue uncertain cleanup; completed receipt does not delete. Unconditional R2 DELETE assumes exclusive isolated namespace; hosted writer/final transaction fencing and uncertain-operation recovery remain open. CI pending, DEVFLOW_STOP.

- STEP 16-6 registry transfer review: full actual-object readback + definitive creation records + no unsettled PUT, DB evidence match and write freeze. Private transaction-only registry transfer replaces held bytes with ordinary reserved→ready rows under billing lock; test rolls back the entire workspace/registry change. No standalone transfer API or final relation commit. Fresh final authorization, full relation insertion/receipt and atomic commit still gated. CI pending, DEVFLOW_STOP.

- STEP 16-6 draft insertion building block: verify exact held UTF-8 plan digest, explicit column allowlists and held workspace/IDs, insert workspace/registry/draft child rows with existing triggers. Rollback-only disposable test; no standalone commit. Historical dependencies/publication/learning rows, fresh final authority and completion receipt remain gated. CI pending, DEVFLOW_STOP.

- STEP 16-6 publication insert building block: preserve draft revision with existing increment triggers, insert exact held dependency edges before sealed manifest references, insert compatible snapshots and offline/join-disabled/approval-required publications under existing guards. Rollback-only. Historical snapshot drift, original seal/publication update timestamps, and offline pending enrollment replay remain explicit gates; no live guard bypass or independent commit. CI pending, DEVFLOW_STOP.

- STEP 16-6 historical publication/enrollment review: transaction-local private exact typed-row evidence after held plan verification and registry transfer; existing ordinary guard branches unchanged. Preserve historical snapshot revisions/learning settings/sealed time and inactive enrollment rows only, never grant active enrollment or issue join codes. Evidence removed before function returns; no client GUC or service-role write access. Rollback-only; publication updated_at, fresh final authority, learning/assessment rows and completion receipt still gated. CI pending, DEVFLOW_STOP.

- STEP 16-6 historical learning review: exact transaction-scoped row evidence for progress, student code versions and attempts; keep live ordinary branches, existing counted attempt and storage guards, inactive enrollment and sealed snapshot checks. Preserve timestamps/retention within current entitlement; assign remapped attempt UUID as new request ID. Ambiguous historical order may fail closed. Rollback-only; submissions/grading and final authorization/receipt remain gated. CI pending, DEVFLOW_STOP.

- STEP 16-6 historical assessment review: restore exact submission rows in held source order with new identity sequence values; new request IDs use remapped row IDs. Restore grading runs and hidden test results with exact private evidence, current teacher role, published max score and offline/inactive context; keep ordinary guards and storage constraints. No official grade or verified receipt creation. Rollback-only; CI pending, DEVFLOW_STOP.

- STEP 16-6 grade history review: restore ordered historical grades using fresh identity sequence IDs and exact private transaction evidence, preserve original timestamps and verified-run matching, restore line feedback and open/fulfilled resubmission rows under original FK/replacement guards. No new verification receipts or student activation. Rollback-only; CI pending, DEVFLOW_STOP.

- STEP 16-6 remaining classroom history review: restore deadline, per-enrollment problem visibility, announcement/withdrawal, older workspace version rows using exact transaction-local evidence, ordinary guards, current retention policy and ready object scope. Compare every planned relation count in both directions and require no leftover permits. Rollback-only; final authority, durable historical receipt, publication timestamp fidelity and atomic commit remain gated. CI pending, DEVFLOW_STOP.


### STEP 16-6 final authority candidate (not promoted)

The private `review_validate_restore_final_authority` helper rechecks a frozen prepared hold, current owner/edit/session/account evidence, sealed archive binding, exact relation text digest, settled PUT evidence, target namespace and current quota. It returns no reusable permit and mutates no restore data. The eventual finalizer must invoke it inside the same transaction as all inserts and the durable receipt, after fresh Worker JWT and R2 byte verification. Missing quota evidence fails closed. Concurrent role additions, entitlement/policy changes and lock ordering still require focused testing; no claim of complete concurrency isolation. Local execution not run; isolated CI pending. No hosted SQL, HTTP route, independent commit, or promotion. DEVFLOW_STOP; canRestore=false.

### STEP 16-6 private historical finalizer and receipt candidate

Stacked on #318 (5/5 CI). The private finalizer validates the frozen hold and composes all existing relation inserts with the durable, RLS-protected receipt in one database transaction. Exact replay returns the same receipt only after current source and target scope/session checks; it never recreates a course. Original publication updated_at and activation/enrollment metadata and numeric order mappings are retained as historical evidence, not live authority. The disposable integration candidate exercises real commit, replay, rollback and completed-job cleanup rejection. Local execution not run; CI pending. No service-role/public RPC, hosted SQL or Worker deployment. Fresh Worker JWT/R2 verification, concurrent commit/cleanup and policy races, receipt-only recovery, retention/privacy policy and end-to-end gates remain. DEVFLOW_STOP; canRestore=false.

### STEP 16-6 receipt-only lookup candidate

#319 (66179a9) passed 5/5. The service-role-only read RPC and strict internal repository read existing historical completion receipts without a plan, write token, keyring or R2. They require live source and target owner/edit scope, personal billing, session and exact job scope; no history, hashes or storage keys escape. Missing is not permission to retry a write. Counts are historical commit counts, not live integrity proof. Disposable CI pending; no local run, public HTTP, finalization RPC, hosted SQL or deployment. Worker finalization, JWT/R2 revalidation, orchestration and race/security gates remain. DEVFLOW_STOP; canRestore=false.

### STEP 16-6 execution RPC candidate

#320 (8ca7a0c) passed 5/5. The review-only service-role execution bridge binds the entire job scope, target, archive/relation digests, token, exact UTF-8 plan and verified object evidence before invoking the private atomic finalizer. Only known authority errors become sanitized statuses; the nested exception block rolls back writes, unexpected errors propagate. Worker repository disables write retries and checks the exact completion receipt. Disposable integration now commits through PostgREST, checks scope/tampering rejection and exact replay. Local execution not run; CI pending. This is a trusted transport, not proof of JWT signature or R2 bytes. No public route, hosted SQL, deployment or promotion. Fresh verification, orchestration, concurrent finalization/cleanup, policy/retention and round-trip/security gates remain. DEVFLOW_STOP; canRestore=false.

### STEP 16-6 final Worker verification candidate

#321 (c13fed9) passed 5/5. The internal prepared-to-commit service snapshots and hashes the exact prepared plan, re-verifies the access-token signature/actor/session/strict expiry and live session, and returns an existing receipt without R2 reads. Otherwise it reads every frozen object's actual bytes and validates length, digest and job/token ownership; it rechecks identity and liveness after those reads before calling the existing atomic execution RPC. No PUT, automatic write retry or cleanup. Point-in-time physical validation is not a distributed lock. Disposable integration covers real ES256 verification, invalid identity/token, corrupt/missing/wrong-owner bytes, revocation during reads, lost response after real commit and receipt replay. Local execution not run; CI pending. Full reservation-to-commit orchestration, lost preparation response/restart policy, actual races, security and retention gates remain. No public route, hosted SQL or deployment. DEVFLOW_STOP; canRestore=false.

### STEP 16-6 Worker orchestration candidate

#322 (99a5b20) passed all four triggered workflows; Cloud database replay is path-filtered for SQL/rehearsal changes. The internal historical restore service connects strict identity, receipt lookup, reservation, staging, frozen preparation and final verified commit. Completed replay needs no archive/object/plan. Only an unclaimed existing hold may resume via this entry; claimed/frozen/expired/released work fails closed. Missing receipt is not authority to repeat uncertain writes. No automatic retry, compensation or job replacement. The initial lookup is not a concurrency lock; database gates remain authoritative. Disposable tests cover fresh full execution, exact receipt/storage, no-R2 replay, wrong actor, existing unclaimed reservation, lost preparation response and explicit expired cleanup. Local execution not run; CI pending. Durable prepared-job recovery, concurrent commit/cleanup, policy races and round-trip/security gates remain. No public route, hosted SQL or deployment. DEVFLOW_STOP; canRestore=false.

### STEP 16-6 explicit prepared-job restart candidate

#323 (fc4abc8) passed all four triggered workflows; Cloud database replay was path-filtered. Service-role-only prepared evidence lookup requires current exact scope/session/owner-edit/billing, retained seal, live frozen prepared hold and definitive created records for all objects with no pending attempts, cleanup claim, release or receipt. It never mutates or extends the hold. Explicit Worker restart checks receipt first, reconstructs the original plan from the still-retained archive and deterministic allocation, checks two prepared snapshots and exact hashes, then uses existing final JWT/R2 checks and atomic commit. No reservation, claim, PUT, preparation, cleanup or automatic retry; ordinary start remains fail closed. Disposable tests exercise actual lost preparation response, scoped denial, expired/unprepared/pending/cleanup states, no PUT capability, exact target/receipt and storage-free completed replay. Local execution not run; CI pending. Read snapshots are not locks; actual concurrent commit/cleanup, policy races, retention and round-trip/security gates remain. No public route, hosted SQL or deployment. DEVFLOW_STOP; canRestore=false.

### STEP 16-6 concurrent restore request test candidate

#324 (db64e8c) passed Runtime contracts, Worker API, Cloud database replay and Worker DB integration; remaining ClassTime CI result must be checked separately. Disposable tests add two bounded rendezvous gates at real PostgREST mutation boundaries: distinct allocation candidates for one job (one hold wins, one conflict, no target/registry writes), and two independent prepared restarts with equal exact execution payloads (same receipt, one target, exact historical row counts and ready objects, one capacity charge and one released hold). Completed replay still performs no R2 IO. No production implementation changes, no simulated DB responses, no automatic write retry. Local run unavailable; new CI pending. This tests overlapping requests at transport entry, not proof of simultaneous lock acquisition. Full ordinary-start concurrency, commit/cleanup and policy races remain. DEVFLOW_STOP; canRestore=false.

### STEP 16-6 finalization versus cleanup race candidate

#325 (93afecb) passed all four triggered workflows; #324 (db64e8c) passed all five. Test-only candidate overlaps two live prepared restarts and a real cleanup claim at the transport boundary; cleanup must be ineligible without R2 IO, restores must share one receipt/target and exact charge. Expired prepared hold races an exact stale commit against real cleanup claim; re-enter finalizer while the cleanup token is durable and before first physical DELETE. Require commit conflict, no workspace/registry/receipt, exact deletion set, used bytes unchanged, release only after cleanup, completed cleanup replay without R2 and denial of any later commit. Completed restore remains immune to cleanup after former expiry. Bounded transport rendezvous does not prove a particular DB lock acquisition order. Local execution not run; new CI pending. Full ordinary-start concurrency, expiration-boundary/policy/permission races and round-trip/security gates remain. No hosted SQL, public HTTP or deployment. DEVFLOW_STOP; canRestore=false.

### STEP 16-6 ordinary-start and pre-execution expiry candidate

#326 (125cec1) passed all four triggered workflows after correcting intermediate arrivals at the three-party rendezvous. The fresh ordinary-start fixture now overlaps two full Worker orchestration calls at distinct allocation RPC payloads for the same job; require one complete receipt and one conflict, no losing target/registry, a single release and exact byte charge. A separate prepared fixture expires only after the final physical reads and immediately before forwarding the real execution RPC. Require conflict, no target/registry/receipt, retained files and unreleased hold until explicit compensation, restart denial and unchanged used bytes. No synthetic SQL reply or production code change. Local execution not run; CI pending. This is not yet a test of expiry while waiting for a database lock, nor of two ordinary starts sharing an existing unclaimed reservation. Those and authority/policy races, round-trip/security gates remain. DEVFLOW_STOP; canRestore=false.

### STEP 16-6 shared reservation and observed database lock-wait expiry candidate

#327 (655d066) passed all four triggered workflows. Two ordinary starts share an existing unclaimed hold and rendezvous before their first real conditional R2 PUT. Require a complete receipt (any other success must match; any rejection must be state_conflict), exact ten created keys, a condition_failed record, no unsettled attempts, one released hold/receipt/registry target and single byte charge. A separate psql transaction holds the real namespace advisory lock; pg_locks/pg_blocking_pids must show the actual execution RPC blocked while the hold is live and after it expires naturally. Release via rollback and require conflict, no partial rows/receipt or automatic cleanup. Reuse the earlier expiry fixture with a fresh test-only deadline; no production expiry extension. Explicit compensation preserves exact used bytes and bucket inventory. Disposable integration only, no implementation/SQL change. Local execution not run; CI pending. Authority/policy races and round-trip/security gates remain. DEVFLOW_STOP; canRestore=false.

### STEP 16-6 final authority and policy boundary candidate

#328 (fd64838) passed all four triggered workflows, including shared-hold ordinary starts and observed real PostgreSQL lock-wait expiry. New test-only candidate changes current disposable session expiry, teacher approval, account storage policy or backup retention after both Worker identity checks and exact final physical R2 verification but immediately before forwarding the real execution RPC. Require not_found or quota_exceeded as appropriate, exactly one execution request, no workspace/registry/receipt, frozen unreleased hold, retained objects and unchanged used bytes. Restore fixture policy in finally and retain the existing successful commit and storage-free receipt replay. Local execution not run; CI pending. This verifies pre-execution authority changes, not every possible concurrent policy mutation inside the final transaction. Review remaining policy locking/authority requirements before promotion; STEP 16-7 and 16-8 remain. DEVFLOW_STOP; canRestore=false.

### STEP 16-6 free-launch policy row fence candidate

#329 (d8f8c2d) passed all four triggered workflows and the eleven previously tracked restore gates. Static review identified that billing-account locks do not pin the effective free-launch policy rows. The review-only final authority helper now takes FOR SHARE on the seeded free_launch_mode and free_open_launch rows after existing namespace/account/hold locks, even when disabled, and fails closed if either is missing. Disposable tests use independent psql sessions: validator first (UPDATE-strength NOWAIT fails on both rows), then policy writer first (observe actual execution RPC blocking via pg_blocking_pids; commit the reduced quota and require quota_exceeded and zero partial writes). Preserve staged bytes/hold, exact used bytes, restore test policy and existing success/replay. Local execution not run; CI pending. Scope is current free-launch configuration, not all paid subscription/plan/add-on mutations, catalog insertion or administrator/external writer lock orders; promotion must address those explicitly. Do not infer hosted readiness from this candidate. DEVFLOW_STOP; canRestore=false.

### STEP 16-6 review closure / STEP 16-7 persisted round-trip candidate

#330 (df897c8) passed all five workflows, including both free-launch policy lock order tests. The twelve tracked STEP 16-6 review-only gates are complete. Paid entitlement inputs, administrator writer lock ordering and external storage writers are still explicit promotion gates. STEP 16-7 now compares a genuinely stored/sealed backup's pre-staging target byte and ID plan with independently recaptured committed workspace data. Re-run the real closure/integrity validators, compare exact target bytes/hash/size/keys/new IDs, raw leaf preservation, relationship and manifest summary; compare all scoped persisted table row multisets against typed transformed plan rows with EXCEPT ALL in both directions. Only publication updated_at is excluded as intentionally regenerated; receipt history covers it. Check original closure and bytes unchanged. Test-only candidate, local execution not run; CI pending. Second-generation rebackup/restore, access/use checks and STEP 16-8 remain. No hosted readiness claim. DEVFLOW_STOP; canRestore=false.

### STEP 16-7 second-generation backup/restore candidate

#331 (0c0f152) passed all four triggered workflows including exact persisted first-generation relation/byte comparison. New candidate uses the real backup writer on that committed workspace, verifies idempotent backup completion and independently reads/decrypts/verifies the newly sealed R2 archive against the first-generation capture and payloads. Restore a distinct second-generation job from this backup alone through the Worker orchestration and an existing unclaimed reservation; compare all 26 scoped typed relation tables, actual ten target objects, fresh IDs disjoint from both earlier generations, raw leaf bytes, closure/manifest counts, offline publications/non-active enrollments/no join codes, receipt replay, exact combined backup+restore usage, original and first-generation closure/bytes, exact whole-bucket inventory. Local execution not run; CI pending. Access/use, STEP 16-8 and promotion gates remain. DEVFLOW_STOP; canRestore=false.

### STEP 16-7 restored workspace HTTP read/access candidate

#332 (6b85e59) passed all four triggered workflows, including second-generation rebackup/restore. New test-only candidate exercises both restored generations via existing isolated review app routes and actual Auth accounts. Owner reads draft, mapped gradebook and historical submission detail including old snapshot max points, official manual grade, hidden run, feedback and resubmission request. Pending student can read own historical submissions without hidden test or grading details but not live lessons. Uninvited teacher and student cannot access staff routes; cross-generation submission IDs are denied; private answer/test/publication/grading objects are owner-readable with exact bytes and private no-store/ETag, denied to others even conditionally. Captures, used bytes and inventory unchanged. Local execution not run; CI pending. Actual editing/grading writes and explicit reactivation/learning continuation are later tests. STEP 16-8 and promotion gates remain. DEVFLOW_STOP; canRestore=false.

### STEP 16-7 restored workspace edit and grade-write candidate

#333 (a45d564) passed all four triggered workflows. New isolated HTTP candidate edits the existing second-generation lesson title with current draft revision and rejects stale edits, then appends a manual historical grade (7/10) via the actual grade revision. Deny uninvited teacher/student writes and cross-generation submission IDs; verify replay, changed-body conflict, stale grade revision, old grade rows intact, exactly one new grade/write receipt/audit event, student-visible new official grade without hidden details, and no live lesson access. Preserve historical snapshot policy and restore receipt/replay, recapture and revalidate edited closure, one additional captured record, prior generations unchanged and exact file bytes, inventory and usage unchanged. Test-only; local execution not run; CI pending. Explicit publication/reactivation and learning continuation remain, as do STEP 16-8 and promotion gates. DEVFLOW_STOP; canRestore=false.

### STEP 16-7 explicit restored learning continuation candidate

#334 (77c9159) passed all four triggered workflows, including actual second-generation draft edit and historical grade write. New test-only candidate explicitly republishes the existing restored snapshot (joining remains disabled), requires separate teacher enrollment approval and visibility/deadline changes, then continues actual student progress with optimistic revision and submits through actual storage reserve/PUT and submission POST. Deny uninvited/unauthorized actors, pending student and hidden problem writes; verify replay, new third submission/order, fulfilled resubmission request, preserved grade history and historical snapshot points, exact added storage charge and inventory, unchanged earlier generations, restore receipt replay. The resulting eleven-object closure is validated with the closure byte verifier; the ten-object archive limit remains intact. New snapshot creation and >10-object rebackup are not covered by this candidate. Local execution not run; CI pending. STEP 16-7 closure subject to CI; STEP 16-8 and promotion gates remain. DEVFLOW_STOP; canRestore=false.

### STEP 16-7 review closure / STEP 16-8 encrypted source fault candidate

#335 (7926fa7) passed all four triggered workflows. Ten tracked review-only round-trip gates complete, including explicit republish/approval/visibility and actual progress/submission continuation. Preserve ten-object archive cap; new snapshot creation and larger rebackup are not certified. STEP 16-8 starts with ten full-orchestration source archive fault injections on writer-sealed backup: missing, corrupt, foreign ciphertext, size mismatch, truncated/overlong body, GET/stream failure, missing historical key and wrong master key. Actual DB authorization/seal path, no physical source mutations, exactly one source GET and zero target HEAD/PUT/write reservation/finalization, unchanged DB counts/usage and bucket inventory. Verify rotated keyring retaining old key and completed receipt replay with empty keyring/no storage. Internal transport exceptions propagate; HTTP error mapping not certified. Local execution not run; CI pending. Further security/DB/R2/recovery/limits and promotion gates remain. DEVFLOW_STOP; canRestore=false.

### STEP 16-8 scope and catalog-response fault candidate

#336 (2d1a7ed) passed all four triggered workflows. Twelve fresh/completed scope denials (uninvited teacher, student, mismatched environment, backup, source and billing account) through both ordinary restore and prepared restart use genuine signed identities and actual DB checks. No storage access, no DB/usage/inventory delta. Twenty mutated actual seal responses cover strict outer schema, creator/path/request ID/encryption format/key version and provenance shape/format/identity/length, then ciphertext hash/billing identity/archive hash/metadata hash/revision/timestamp. Fourteen fail before source GET; six after exactly one source GET. No target HEAD/PUT/plan reservation/finalization, no receipt. Valid completed replay through both paths. Test-only response injection; not a guarantee against a fully compromised privileged database. Local execution not run; CI pending. Further tampering, DB/R2/recovery/limits and promotion gates remain. DEVFLOW_STOP; canRestore=false.

### STEP 16-8 prepared payload tampering candidate

#337 (dbb0cf0) passed all four triggered workflows. Test-only candidate uses the existing actual frozen hold after lost preparation response. Eight staged-object GET faults despite valid HEAD (missing, same-size corrupt bytes, declared size, truncated/overlong stream, foreign job/token, missing ownership metadata) must fail before execution. Twelve final execution-body mutations after real plan reconstruction and physical verification are forwarded to actual SQL: changed plan with/without recomputed digest, target/token/archive digest, object digest/size/key/billing, omitted/duplicate/reordered objects. Require actual conflict, one execution call, unchanged full hold/attempt evidence/counts/usage/inventory, no target registry/workspace/receipt and exact staged bytes/metadata. Existing successful concurrent prepared restart then verifies same hold can commit once. Local execution not run; CI pending. This does not establish a transactional R2 fence against external writers after verification. DB/R2 faults, recovery, limits and promotion gates remain. DEVFLOW_STOP; canRestore=false.

### STEP 16-8 DB transport failure candidate

#338 (2b10985) passed four triggered workflows. Nine transport faults on existing actual frozen hold: receipt/prepared/catalog/target evidence reads and execution network/timeout/503/statement-timeout response. Assert exact retry counts (read network/5xx twice, malformed JSON once, execution once), no execution forwarded, no new write/cleanup, unchanged full hold/attempts/DB/usage/inventory and missing receipt. Existing same-job concurrent restart verifies recovery. Strengthen genuine lost post-commit response test with independent SQL proof of committed workspace/registry/receipt; completed receipt lookup transient network/503 faults retry once and return same receipt without storage or additional restore RPC. Physical bytes/metadata unchanged. Transport injection only, not a live DB outage or real SQL statement timeout. Local execution not run; CI pending. Further R2/recovery/limits/final gates remain. DEVFLOW_STOP; canRestore=false.

### STEP 16-8 partial R2 write fault candidate

#339 (546c64a) passed all four triggered workflows. Six actual ordinary restore staging fault scenarios with new holds: first/middle PUT failure before creation, middle/last successful PUT with lost response, conditional failure without object, verification GET outage after definitive PUT. Check exact physical objects, bytes/metadata, created/condition_failed/pending attempt counts, stopped PUT sequence, no preparation/execution/workspace/registry/receipt, held capacity and unchanged used bytes. Ordinary and prepared retries denied; live cleanup ineligible. Expired unsettled writes block freeze/cleanup; definitively settled partial jobs use actual compensator and exact deletion/release/replay. Uncertain-job disposal is isolated test teardown only, not product recovery. Preserve baseline DB/inventory/source. Local execution not run; CI pending. In-memory R2 fault injection does not certify live R2 outage or external-writer fencing. Recovery/cleanup, limits, final regression and promotion gates remain. DEVFLOW_STOP; canRestore=false.

### STEP 16-8 recovery and cleanup transport candidate

#340 (a384ec9) passed all four triggered workflows. Test-only candidate proves real lost reservation response reuses exact unclaimed target without fresh allocation. Three partial jobs with two definitively settled PUTs exercise lost cleanup-claim response, finish not sent, and actual completed finish with lost reply. Require one claim/finish write attempt, no R2 inspection/delete on lost claim, exact owned-key deletion and absence evidence on finish paths, actual SQL rejection of missing/duplicate/foreign absence keys and wrong token/environment. Preserve unreleased uncertain cleanup holds; completed cleanup replay is storage-free. No restore receipt, no ordinary/prepared restart, no usage change. Isolated teardown only for uncertain fixtures; no production recovery authorization. Local execution not run; CI pending. External writer fencing, operational resolution of uncertain cleanup, resource limits and final regression remain gates. DEVFLOW_STOP; canRestore=false.

### STEP 16-8 resource limit boundary candidate

#341 (e749bf1) Worker API, Worker DB integration and runtime contracts passed; remaining ClassTime Windows shard pending when independent unit-test candidate prepared. No completion/promotion until predecessor CI fully passes. Exact 10 objects, 12,000,000 total payload bytes and 10,000,000-byte leaf through real integrity/encode/decode; one excess object/aggregate byte/leaf byte rejected before GET. Exact 12,000,000 UTF-8 metadata bytes and round trip, +1 rejected before GET; oversized encoder metadata and decoder total bytes rejected. Synthetic padding only. Complements existing quota and encryption envelope tests; not production memory/CPU/concurrency certification. Limits unchanged. Local execution not run; CI pending. DEVFLOW_STOP; canRestore=false.

### STEP 16-8 final cross-layer security regression candidate

#341 (e749bf1) passed all four workflows after retrying the cancelled ClassTime CI; #342 (82458ca) passed all four triggered workflows. Final test-only candidate checks existence and effective grants for every overload of 16 tracked archive RPC names, denies seven table privileges to anon/authenticated on four private archive tables, checks the owner catalog exact field projection and disabled restore flag, rejects public backup creation and candidate archive restore HTTP paths, then verifies storage-free receipt replay through both internal entrypoints and unchanged DB baseline, inventory, source capture and ciphertext digest. Local execution not run; CI pending. This is isolated review coverage, not exhaustive public-route discovery, live provider certification or promotion authorization. External R2 writer fencing and uncertain-operation resolution remain separate gates. DEVFLOW_STOP; canRestore=false.

### STEP 16-8 closure / external writer boundary review

#343 (194b749) passed all four triggered workflows. All ten tracked isolated security/fault gates complete. The next test-only candidate checks all staged objects before registry transfer via actual review HTTP GET, conditional GET and binary PUT for owner, teacher and student. Require 404, unchanged physical version/bytes/ownership, exact inventory, hold and used bytes. This verifies ordinary HTTP access boundaries, not exclusive R2 write ownership. Source inspection: ordinary upload route performs unconditional PUT after authorized registry lookup; restore staging and backup writer use conditional creation; both cleanup services use DELETE; finalization reads bytes before SQL commit; default scheduled registry currently mounts email dispatch only. Canonical key families include workspaces, published, student-progress, submissions and grading (the last is scoped by submission/run IDs, not workspace prefix). This is a partial writer inventory, not a complete audit of provider credentials, scripts, other deployments or lifecycle rules. Before hosted promotion, inventory all writers and enforce shared namespace authority across the entire verification-to-commit/delete interval; uncertain external operations remain quarantined. Local execution not run; CI pending. DEVFLOW_STOP; canRestore=false.

### Same-account held storage identity fence candidate

#344 (821adda) passed all four workflows. Extend the isolated review registry insert trigger under its existing billing row lock: reject a same-account unreleased hold's target request UUID, object key or target workspace ID. Expired claimed holds remain protected; atomic registry transfer releases its hold inside the same transaction before inserting. Real disposable SQL tests attempt ordinary reservations using all held object IDs in an existing workspace, require the exact idempotency conflict, verify an independent reservation succeeds inside rollback, and repeat denial for an expired claimed hold. Preserve usage, hold and bucket inventory. This is not a global cross-account identity fence, a guard on every entity writer, or a physical R2 lock; those remain promotion gates. Local execution not run; CI pending. No applied migration changes. DEVFLOW_STOP; canRestore=false.

### Global storage registry identity fence candidate

#345 (d223971) passed all five triggered workflows. The review-only registry INSERT guard now uses the existing restore namespace transaction advisory lock (260601) via pg_try_advisory_xact_lock, before its billing lock. Fail closed with existing idempotency conflict on contention instead of waiting while an upstream caller might already hold billing/entity locks. Reentrant for restore transfer. Reject collisions with any unreleased hold globally; capacity accounting stays per account. Disposable SQL tests create a second teacher's separate billing/workspace within rollback, reject every held object UUID, allow an unrelated reservation, and observe a separate session holding the namespace lock while an ordinary reservation with a preheld billing lock fails without waiting (500ms lock timeout). This is a coarse fail-fast fence, not a fairness or availability guarantee; ordinary unrelated uploads may receive conflict during contention. Other entity writers, physical R2 operations and higher isolation/concurrency certification remain open. Local execution not run; CI pending. DEVFLOW_STOP; canRestore=false.

#346 first run (621fc63): four workflows passed, Worker DB integration failed at snapshot POST (expected 201, received 409, line 853). The snapshot route reserves student/private manifests concurrently with Promise.all; the new exclusive try-lock can reject one ordinary reservation even without restore. Replace ordinary registry INSERT lock with shared try-lock on the same namespace; restore allocation/finalization retains exclusive lock. Ordinary reservations can coexist at namespace level, while billing locks still serialize account quota. New separate-session regression checks shared compatibility, exclusive exclusion and unchanged state; existing exclusive-busy test and snapshot expectation remain unchanged. This is a correction hypothesis until CI passes. No physical R2 fence or full lock-order certification. DEVFLOW_STOP; canRestore=false.

### Registry-first allocation race candidate

#346 corrected head 53bf280 passed all five workflows, including snapshot creation and shared/exclusive namespace tests. New test-only candidate holds an actual ordinary reservation transaction on a released synthetic restore plan's request ID, observes the real PostgREST restore allocation waiting for the exclusive namespace lock, and verifies both commit (conflict after recheck) and rollback (unclaimed hold succeeds) outcomes. Check no premature hold, exact registry winner, unchanged baseline after disposable teardown and unchanged bucket inventory. No physical R2 operation, higher-isolation certification or other entity writer fence. Local execution not run; CI pending. DEVFLOW_STOP; canRestore=false.

### Draft identity fence candidate

#347 (8589ac9) passed all four triggered workflows. Extend the review-only shared try namespace fence to lessons and problems INSERT and identity-changing UPDATE; reject any UUID held by an unreleased restore, including cross-entity conflicts with held storage request IDs. Ordinary nonidentity edits and no-op ID updates are not fenced. Restore inserts these two relations after its own hold is released inside the exclusive final transaction. Do not attach this guard to workspaces: the target workspace is inserted before registry transfer and needs a distinct trusted authorization design. Disposable rollback tests cover collision INSERT on both relations, problem ID UPDATE, independent insertion/edit and unchanged revision/hold/usage/inventory. Other entity writers, physical R2 fencing and higher-isolation certification remain open. Local execution not run; CI pending. DEVFLOW_STOP; canRestore=false.

#348 first run (d7505f9): 4/5 workflows passed; Worker DB integration failed applying review SQL, before lifecycle test. New draft trigger delimiter was corrupted by JavaScript replacement-string dollar expansion (`$$` became `$`). Correct to explicit tagged dollar quote using function replacement/slicing and confirm stored source has matching delimiters; nest OLD access under TG_OP=UPDATE. Collision checks unchanged. New CI required, no local execution. DEVFLOW_STOP; canRestore=false.

### Draft child identity fence candidate

#348 corrected head 6ff585c passed all five workflows after retrying the disposable Docker port-bind failure. Extend the existing review-only draft UUID guard to problem_project_nodes, problem_tests and workspace_libraries INSERT and changed-ID UPDATE. These relations are inserted after registry transfer releases the restore's own hold within the exclusive transaction. Rollback fixture covers cross-entity held UUID insertion/update denial, valid independent folder/test/library inserts and edits, unchanged workspace revision/hold/usage/inventory. Ready storage references are SQL-only fixtures, not physical byte certification. Workspace and other entity writers, external R2 and higher-isolation verification remain open. Local execution not run; CI pending. DEVFLOW_STOP; canRestore=false.

### Publication and enrollment identity fence candidate

#349 (1effc67) passed all five triggered workflows. Extend the existing review shared try UUID guard to publication_snapshots, publications and enrollments INSERT and changed-ID UPDATE. These restore relations follow registry transfer and own hold release within the exclusive transaction. Disposable rollback tests verify held UUID conflicts before existing immutable identity guards, independent offline publication creation/edit, unchanged snapshot/publication/enrollment/billing/hold/usage/inventory. Existing full lifecycle and restore regression remain required. Other identity writers and physical R2 fencing remain open. Local execution not run; CI pending. DEVFLOW_STOP; canRestore=false.

### Learning identity fence candidate

#350 (e5551af) passed all five workflows. Extend the review shared try UUID guard to student_code_versions, problem_attempts and submissions INSERT and changed-ID UPDATE. Restore inserts these after own hold release inside exclusive transaction. Disposable tests copy real fixture rows with held UUIDs and attempt ID updates, require exact conflict before existing integrity checks, and compare learning rows/progress/hold/usage/inventory after rollback. Existing positive learner RPC and restore lifecycle tests remain required. This does not fence request_id changes or external R2, other entity writers or higher isolation. Local execution not run; CI pending. DEVFLOW_STOP; canRestore=false.

### Grading and feedback identity fence candidate

#351 corrected head 0506f2d passed all five workflows. The preceding SDK network failures led to an exact-version npm fallback with unchanged SHA-384 SRI; the submission fixture now omits GENERATED ALWAYS submission_order. Fallback execution itself remains unverified. Extend the review shared try UUID guard to grading_runs, student_feedback and resubmission_requests INSERT and changed-ID UPDATE after own hold release in the exclusive restore transaction. Disposable rollback tests reject held UUIDs in all three relations and verify unchanged grading/feedback/request/official grade rows, hold, usage and bucket inventory. Existing positive grading and full restore lifecycle required. Other identity writers, request IDs, higher isolation and physical R2 protection remain open. Local execution not run; CI pending. DEVFLOW_STOP; canRestore=false.

### Classroom announcement and workspace version identity fence candidate

#352 (7d7dfcb) passed all five workflows. Extend the review shared try UUID guard to classroom_announcements and workspace_versions INSERT and changed-ID UPDATE after own hold release inside the exclusive restore transaction. Disposable rollback tests reject held UUIDs in both relations, permit independent notice insertion and compare existing announcements, versions, dependencies, hold, usage and inventory. Existing lifecycle and historical restore regression required. Workspace creation precedes hold release and requires separate trusted authorization; profiles/auth/billing/organizations, request IDs, higher isolation and physical R2 fencing remain open. Local execution not run; CI pending. DEVFLOW_STOP; canRestore=false.

### Workspace identity fence candidate

#353 (f828c17) passed all five workflows. Workspace creation precedes registry transfer; add a private transaction-scoped single-use exact-row INSERT permit issued only by the validated draft restore helper. The workspace trigger rejects all other held UUID writes, checks the prepared live hold and exact row, consumes the permit, and retains ordinary owner guards. Isolated registry-transfer rollback fixture tests absent/mismatched permit rejection, exact permit consumption and private privileges. Existing full restore regression required. Profiles/auth/billing/organizations, request IDs, higher isolation and external R2 protection remain open. Local execution not run; CI pending. DEVFLOW_STOP; canRestore=false.


- #354 (65ad793) passed all five workflows. Application account identity candidate applies the existing review shared try UUID guard to profiles, billing_accounts and organizations INSERT and changed-ID UPDATE. Rollback fixture rejects held IDs and checks ordinary profile edits and unchanged account/hold/usage/inventory evidence. Profile creation is also invoked by Auth signup; contention can fail closed and requires lifecycle regression. Auth users/sessions themselves remain unfenced; provider compatibility, request IDs, higher isolation and physical R2 remain open. Local execution and skills sync not run; CI pending. DEVFLOW_STOP; canRestore=false.


- #355 (c5a2f89) passed all five workflows. Auth boundary candidate tests real disposable Admin create-user under exclusive restore namespace contention (expected fail closed via profile trigger and no partial auth user), existing password login during contention, same-email account creation after release, profile/student role creation, password login, refresh and local logout. Do not modify provider-managed auth.users/auth.sessions in this patch. Session UUID exclusion remains uncertified: final evidence recheck alone cannot serialize an unfenced session writer. Hosted compatibility, supported mitigation or explicit risk/availability policy, public signup variants, higher isolation, request IDs and physical R2 remain gates. See https://supabase.com/docs/guides/auth/managing-user-data and https://supabase.com/kb/troubleshooting/database-error-saving-new-user-RU_EwB. Local execution and skills sync not run; CI pending. DEVFLOW_STOP; canRestore=false.


- #356 (19e4097) passed all four triggered workflows, including disposable Auth lifecycle during restore contention. Session collision evidence candidate checks an existing other-user session UUID, rejects the authorizing session UUID as invalid input, and observes a synthetic session insertion after an earlier available result in a rollback fixture. No provider-managed trigger or hosted Auth changes. Evidence detects already-visible collisions but does not serialize provider session allocation with final restore; this remains a promotion blocker until an approved supported mitigation or namespace policy is certified. Local execution and skills sync not run; CI pending. DEVFLOW_STOP; canRestore=false.


- #357 corrected head 9a159d6 passed all four triggered workflows. Isolation fence candidate requires READ COMMITTED at the three shared namespace guard paths and nine exclusive restore namespace lock sites. Reject transaction-wide snapshots before lock acquisition; retain unchanged-ID update early return. Rollback tests exercise REPEATABLE READ and SERIALIZABLE rejection of independent registry/lesson/workspace creation and reservation/claim, preserving hold/usage/inventory. Existing READ COMMITTED lifecycle remains required. This is not a proof of every mutation path or provider session/R2 serialization; request IDs, higher-isolation availability impact, stale-snapshot interleaving and remaining promotion gates require separate review. Local execution and skills sync not run; CI pending. DEVFLOW_STOP; canRestore=false.


- #358 (1ffe62f) passed all five workflows. Stale snapshot regression candidate establishes REPEATABLE READ and SERIALIZABLE snapshots before separate real PostgREST hold allocation commits; observes backend_xmin, verifies stale invisibility and available shared namespace lock, requires exact conflict on registry and lesson UUID writes, and verifies held state/usage/inventory after rollback and fixture teardown. No SQL changes. This does not certify every writer, provider-managed session allocation or physical R2 concurrency. Local execution and skills sync not run; CI pending. DEVFLOW_STOP; canRestore=false.
