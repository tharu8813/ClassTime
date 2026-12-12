---
name: classtime-storage
description: ClassTime 파일 저장소 작업 안내. 현재 구현된 로컬 저장(원자적 쓰기, 자동·암호화·증분 백업, 복구 폴더, 워크스페이스 이력)과, Supabase에 구축만 된 객체 등록·용량 예약·의존성·보존 표(storage_objects 등)와 그 객체 키 규칙, 그리고 미구현인 Cloudflare R2 업로드(버킷 classtime-dev, 바인딩 CLASSTIME_STORAGE, 객체 0개)의 버전 관리·접근 권한·무결성·복구 규칙을 다룬다. 파일 저장, 백업, 복구, R2 업로드·다운로드, 객체 경로, 서명 URL 작업에 사용한다. Use for ClassTime R2 storage, object keys, versioning, backups, recovery, integrity.
metadata:
  owner: classtime
  surveyed: "2026-12-08"
  supabase-migration: "20261209140000"
  status: "local storage implemented; Phase 4D Worker + R2 classtime-dev + desktop storage client deployed; Phase 6 student_draft/submission/grading scopes deployed to dev and verified by remote E2E"
---

# ClassTime 저장소 (로컬과 R2)

- 관계 재작성 검토는 복구 UUID, 검증된 계정, 대상 객체를 연결하고 bigint 이동값을 문자열로 유지한다. 게시를 오프라인으로 두고 활성 수강은 검토 대기로 전환한다.
- 내부 백업 저장 검토는 기존 저장 레지스트리로 암호문 크기를 예약하고, R2 조건부 생성 후 작업 메타데이터·실제 바이트·복호화를 검증해 봉인한다. 미봉인 작업 키는 전용 보상 처리 전까지 일반 정리 대상에서 보류한다. 만료 작업은 전용 보상 처리에서 쓰기 토큰이 맞는 객체만 삭제하고, 외부 충돌 객체의 경우 자기 예약만 종료한다.
- 전체 아카이브 검토의 카탈로그 조회는 보존 기간 안의 `workspace_backups`와 같은 워크스페이스·결제 범위의 ready 객체를 확인한다. CTBK0001의 끝 32바이트를 제외한 내부 해시와 암호화 객체 전체 해시를 별도 기록한다. 격리 검증과 후속 작업은 [백업 인수인계](../../../docs/backend/BACKUP_ARCHIVE_REVIEW_HANDOFF.md)를 참조한다.

## 언제 사용하나

- 로컬 파일 쓰기·백업·복구 코드를 고칠 때
- R2에 수업·제출 파일을 저장하는 기능을 설계·구현할 때
- 객체 키, 버전, 접근 권한, 무결성 검사를 정할 때

## 현재 상태 (2026-12-08 조사)

상태 표기: **[구현]** 데스크톱에서 동작 · **[DB만]** Supabase에 구축됨, 프로그램 연동 없음 · **[미구현]**

- **설계 확정(STEP 10):** 용도 14종의 객체 키 규칙, Worker 경유 업로드 + R2 `sha256` 검증, 내부 매니페스트(사용자 파일 형식 아님), 정리 절차는 [docs/backend/STORAGE_ARCHITECTURE.md](../../../docs/backend/STORAGE_ARCHITECTURE.md)와 ADR-0006이 기준이다.
- **[구현] 로컬:**
  - 원자적 쓰기: `core/atomic-file.cjs` (`writeAtomic`, `writeIfUnchanged`), 새 파일 공개: `core/publish-new-file.cjs`
  - 워크스페이스 이력 80개(`revisions`), 자동 백업(`workspace-backups`, 최근 16 + 날짜별 14), 암호화 백업(`core/portable-workspace-backup.cjs`), 증분 백업 64KiB 블록(`core/incremental-workspace-backup.cjs`), 복구(`core/workspace-recovery.cjs`), 편집 잠금 `.ct-edit-lock`(`core/workspace-edit-lock.cjs`)
  - 학생 파일 복구 폴더(학생·수업별 5개), 본문 스냅샷 10개
  - 세부 규칙: `docs/FILE_FORMAT.md` "저장과 복구", "USB 및 외장 저장장치 백업"
- **[DB만] 객체 등록부(Supabase):** `public.storage_objects`(키·결제 계정·워크스페이스·용도 14종·상태 reserved→ready→delete_pending→deleted·예약 바이트·SHA-256), `public.storage_object_dependencies`(매니페스트→하위 객체 고정), 보존 표 `public.workspace_versions`·`public.student_code_versions`·`public.workspace_backups`·`public.workspace_trash`, 뷰 `public.storage_usage`·`public.storage_live_references`·`public.storage_cleanup_candidates`·`public.storage_retention_status`. 트리거가 용량 한도(요금제·추가 상품), 해시·크기·용도 일치, 보존 기한 전 삭제 금지를 강제한다.
- DB가 강제하는 학생 객체 키: 제출 `submissions/{workspace_id}/{enrollment_id}/{problem_id}/{submission_id}/…`, 초안·이력 `student-progress/{workspace_id}/{enrollment_id}/{problem_id}/…`. 나머지 용도의 키 규칙은 아직 문서화되지 않았다.
- **[구현·미배포] Worker 저장소 API(Phase 4A):** `workers/api/src/routes/storage.ts`, `db/storage.ts`, `storage/keys.ts`, `storage/opaque-id.ts` 및 마이그레이션 `20261208130000`(저장소 `pending_migrations`). R2 원격 버킷(`classtime-dev`) 쓰기 및 원격 배포는 Phase 4D 예정.
- **[구현, Mock API 검증] 데스크톱 저장소 클라이언트(Phase 4B):** `electron/cloud/sync/storage-client.cjs`(업로드 예약→PUT→SHA-256 검증, `alreadyStored` 중복 생략, 다운로드 SHA-256·ETag 무결성 검증, 취소·진행률·할당량 오류 처리)와 계정별 블롭 캐시(`electron/cloud/sync/cache.cjs`).
- **[구현·dev 배포] Phase 6 학생·채점 스코프 (Phase 6A~6D, 6E 통합 2026-12-09):** 학생 초안·버전·제출 객체는 `(enrollment_id, problem_id)` 스코프로 키가 나뉘고(`workers/api/src/storage/keys.ts`), SHA-256 중복 생략도 같은 스코프 안에서만 한다. 채점 비공개 객체는 `grading/{submissionId}/{gradingRunId}/private/{oid}`. 학생·제출·채점 객체 응답은 공유 캐시 금지. 마이그레이션 `20261209120000`. 제출 매니페스트가 가리키는 파일은 반드시 같은 수강·문제의 `student_draft` 객체여야 한다(`private.guard_manifest_scope`; 6E에서 `submission` 목적으로 올리던 버그를 고침).

## 관련 시스템

- 로컬: 위 모듈, `electron/workspace-ipc.cjs`(`workspace:backup*`, `workspace:recovery-*`), `core/temp-recovery.cjs`, `core/workspace-scratch.cjs`
- R2: Worker 바인딩 `env.CLASSTIME_STORAGE`(`classtime-backend`), 메타데이터는 Supabase(`classtime-database`)

## 작업 절차

### 로컬 저장을 고칠 때
1. `docs/FILE_FORMAT.md`의 해당 절을 읽는다.
2. 기존 파일 덮어쓰기·자동 삭제를 하지 않는 원칙을 유지한다.
3. `tests/atomic-file.test.cjs`, `tests/publish-new-file.test.cjs`, `tests/portable-workspace-backup.test.cjs`, `tests/incremental-workspace-backup.test.cjs`, `tests/workspace-recovery.test.cjs`, `tests/recovery-protection.test.cjs`로 검증한다.

### R2를 처음 쓸 때
1. Cloudflare MCP GET으로 버킷 설정(공개 접근, CORS, 수명 주기)을 확인한다. 바꾸지 않는다.
2. `classtime-database` 재검증으로 `public.storage_objects`의 용도 목록과 키 규칙 트리거가 그대로인지 확인한다. 나머지 용도의 객체 키 규칙을 문서로 정한다(`references/object-keys.md` 새로 작성). 원칙:
   - 키에 사람 이름·이메일·학생 이름을 넣지 않는다. 불투명 ID만.
   - 소유 범위 접두사로 시작(예: 기관 ID / 워크스페이스 ID / 배포 ID).
   - 같은 키를 덮어쓰지 않는 **불변 객체**로 버전을 관리한다(새 버전 = 새 키). 현재 버전 포인터는 DB에 둔다.
3. 업로드·다운로드는 Worker를 거친다. 흐름: `public.storage_objects`에 `reserved` 행(예약 만료·바이트) → R2 업로드 → 해시·크기 확인 후 `ready`(`verified_at`) → 참조 행 기록(트리거가 `ready`·해시 재확인). 직접 접근이 필요하면 만료가 짧은 서명 URL.
4. 무결성: 업로드 시 SHA-256을 계산해 DB 메타데이터와 R2 `customMetadata`에 기록, 다운로드 후 앱에서 재검증(로컬 `bodyHash`/`contentHash`와 같은 방식).
5. 공식 `wrangler`, `workers-best-practices`(R2 바인딩 사용), `cloudflare` 참고.

## 개발 규칙

- 업로드 대상은 배포 파일과 제출 파일 같은 **완성된 산출물**이다. 교사 원본 DB 전체, 앱 데이터의 로그인 키·복구 키는 올리지 않는다.
- 학생 제출·개인정보가 들어간 객체는 비공개 버킷에서만. 공개 `r2.dev` 주소를 쓰지 않는다.
- 삭제는 DB 상태(`delete_pending`) 후 보존 기간·참조(`public.storage_live_references`)를 확인하고 정리한다. 의존성이 남은 객체는 지우지 않는다.
- 크기 상한을 둔다(`core/classtime-file.cjs` `MAX_FILE_SIZE`, `core/package-engine.cjs` `LIMITS`와 맞춘다).
- 로컬 파일이 원본이고 R2는 사본·배포 채널이다(오프라인 우선).

## 금지 사항

- 사용자 요청 없이 R2 객체 쓰기·삭제, 버킷 생성·설정 변경(AGENTS.md)
- 버킷 공개 접근 켜기, 와일드카드 CORS
- 객체 키·메타데이터에 개인정보, 토큰
- 기존 객체 덮어쓰기로 버전 관리
- 백업·복구 파일 자동 삭제(로컬 정책과 동일)

## 검증 절차

- 로컬: 위 테스트 목록, `node --test tests/workspace-store.test.cjs`
- R2(구현 후): `npx.cmd wrangler dev`의 로컬 R2로 업로드→다운로드→해시 일치(원격 대상 `--remote` R2 명령·`wrangler r2 object put/delete` 금지), 권한 없는 사용자 403, 존재하지 않는 키 404, 크기 초과 413. 원격 버킷으로 테스트하지 않는다.

## 관련 Skills와 문서

- 공식: `wrangler`, `workers-best-practices`, `workers-development`, `cloudflare`
- ClassTime: `classtime-backend`, `classtime-database`, `classtime-workspace`, `classtime-security`
- 문서: `docs/FILE_FORMAT.md`

## 참조 파일

- `core/atomic-file.cjs`, `core/publish-new-file.cjs`, `core/portable-workspace-backup.cjs`, `core/incremental-workspace-backup.cjs`, `core/workspace-recovery.cjs`, `core/workspace-edit-lock.cjs`
- `../classtime-backend/references/worker-state.md`
- `docs/backend/DATABASE_SCHEMA.md` (3.8), `docs/backend/DATABASE_FUNCTIONS.md` (저장소)
- `../classtime-architecture/assets/survey.json`

- F3f-2a-1 review-only backup catalog: list existing metadata for the current owner of an active course after live-session validation; no object keys/handles. Every legacy row is unverified and cannot be restored. Block new metadata-stub backup creation in Editor and API until a complete archive/provenance contract exists. Do not alter deployed routes, archived migrations or offline backup formats. DEVFLOW_STOP.

- F3f-2a-2a: internal review draft capture checks owner/edit/live session and captures draft and direct file inventory in one stable DB snapshot. Validate exact canonical keys and actual streamed size/SHA-256 before treating source as valid. Bounded limits fail closed. No persistent copy, archive registration, HTTP creation, publication/student/grade/history capture or restore is implemented by this stage. DEVFLOW_STOP.

- F3f-2a-2b-1: capture explicitly allowlisted publication/learning/grade/history relations together with the draft source in one stable snapshot. Keep historical states distinct from authorization; exclude account/session/join secrets and request receipts. Preserve bigint IDs as strings. Bounded internal source is not a complete backup; historical object dependency closure, deleted draft data and restore remapping remain open. DEVFLOW_STOP.

- F3f-2a-2b-2: transitive backup dependency closure (`review_capture_backup_closure_source` + `verifyReviewBackupClosureSource`) collects publication, student progress/version, submission, grading, and workspace version roots, traverses `storage_object_dependencies` with cycle and cross-workspace guards, and validates R2 stream size/SHA-256 sequentially. Deleted draft entities, restore ID remapping, durable archive creation, and restore remain open. DEVFLOW_STOP.

- Closure handoff: traverse unique vertices with a 20,000-edge budget and bounded topological cycle/depth check; verify billing scope, historical key identities and student manifest edge policy. Registry closure does not prove manifest contents are complete; reconcile actual manifests, support explicit formats and design bounded multi-request copy before activation. DEVFLOW_STOP.

- Student manifest review: preserve exact registry edges; derive draft/submission roots from learning records, verify classtime.manifest v1 against scope, opaque IDs, hashes, sizes and direct dependency set using verified bytes. Publication/version/grading formats and restore mapping are not validated by this helper. DEVFLOW_STOP.

- Publication v1 review checks exact public/private manifest edges against sealed records. Current producer only pins student dependencies; missing private pins fail closed even if bytes exist in another root. Do not mutate sealed historical manifests. Producer fix, historical treatment and positive DB roundtrip remain gates. DEVFLOW_STOP.

- Private pin review: derive selected private answer/test pins independently under draft/billing locks, match producer IDs, check ready same-scope leaf objects, insert before sealing in the same transaction. Historical sealed objects remain immutable. CI pending; legacy route unchanged. DEVFLOW_STOP.

- Retained student history uses the existing student_draft root under the retention trigger, not a student_version object. Reconcile each history record, allow consistent shared immutable roots, reject conflicting scope/snapshot and unsupported purposes. Do not infer restorability of workspace-version stubs or grading detail formats. DEVFLOW_STOP.

- Review workspace version root contains server-captured exact JSON and leaf inventory, not a local stub. Validate bytes/refs before seal; recheck digest and pin under DB locks, cap single-request creation at 30 leaves, leave unreferenced failed uploads to normal cleanup. Legacy roots fail closed, restore disabled. DEVFLOW_STOP.

- Grading detail review: allow legitimate DB-only runs; optional private detail v1 must match submission/run identity, canonical leaf key, registry hash, bytes and captured test results. Unknown historical payloads fail closed. No new producer, HTTP exposure or restore. DEVFLOW_STOP.

- Backup learning capture preserves all draft lesson/problem rows and deletion markers separately from the ordinary draft DTO. Validate historical parent identities and retain child object refs; do not revive deleted ancestors or infer restore readiness. Existing capture budgets apply. DEVFLOW_STOP.

- Learning relation preflight checks captured parent and composite identities, historical snapshot scores, grading/feedback/resubmission references and exact decimal order. External account IDs are evidence only. No target IDs or archive/restore writes yet. DEVFLOW_STOP.

- Review restore ID plan allocates typed fresh UUIDs, canonical target keys and opaque IDs for captured registry objects; rekeys dependency edges without copying bytes. Source hash/size are evidence only; manifests need rewriting and rehashing. Historical embedded IDs, target uniqueness and durable plan persistence remain open. DEVFLOW_STOP.

- Bounded student rewrite candidate uses verified historical public starter IDs/paths, preserves legacy IDs and raw student file hashes, rehashes rewritten manifest bytes. Reject unsupported edits/quiz/external/student-created files or missing historical mappings. 20 objects/25 MB source, 10 MB output, no writes. DEVFLOW_STOP.

- Student structure rewrite: validate edits and normalized additions against immutable publication permissions, path/parent collisions, limits and exact manifest file set; remap starter edit keys and retain student-local IDs/raw hashes. Quiz and external IDE remain gated. No writes. DEVFLOW_STOP.

- Sealed quiz rewrite validates historical quiz mode, preserved legacy salt identity and exact pinned answer.json values; never derive keys from student answers. Unsafe plaintext prompts fail closed; current producer requires separate security review. No writes. DEVFLOW_STOP.

- New quiz publication builder seals learning prompts before R2 and withholds assessment keys/answers; originals remain inline in private quizMaterials. Review verifier rejects plaintext public roots and reconciles private projection when present. Historical objects are not revoked or rewritten; historical grading remains gated. DEVFLOW_STOP.

- Review public publication read gate verifies canonical authorized registry scope, bounded bytes and SHA-256 before full or conditional public download. Reject unsafe quiz shapes/private fields with generic 404. No historical object mutation, cache purge or production scan. DEVFLOW_STOP.

- External IDE student rewrite reconciles normalized text snapshots with immutable historical IDE settings and verified pinned extra-file hashes. Preserve project: path IDs, missing editable starters and safe diagnostics; reject collisions and unsafe or unsupported metadata. No disk writes or execution. DEVFLOW_STOP.

- Paired publication rewrite candidate shares the student allocation plan; rewrite explicit public/private entity and object refs, preserve quiz local salt and private originals, rehash roots. Unknown attachment/nested references and missing historical IDs fail closed; raw leaf formats and actual restore remain gated. DEVFLOW_STOP.

- F3f-2a-2b-3g-6: verified private workspace-version v1 roots use the shared restore plan, preserve exact revision strings/legacy IDs/leaf bytes and rehash rewritten JSON. Bound three inventory passes (12 objects/16MB) and combined rewritten bytes (10MB). Unsupported nested IDs/quiz shapes and organization references fail closed; no durable copy or restore. CI pending; DEVFLOW_STOP.

- F3f-2a-2b-3g-7: rehash verified private grading detail roots after mapping workspace/submission/run IDs; preserve exact historical test labels and results, no synthetic detail for DB-only runs. Combined review limits 10 objects/12MB source and 10MB output. No R2 writes, archive or restore; CI pending. DEVFLOW_STOP.

- F3f-2a-2b-3h-1: target preflight binds registry-key availability evidence to the existing rewrite plan. No actual bucket collision check or reservation yet; final restore needs independent R2 existence checks and transactional DB revalidation. No writes; canRestore=false. CI pending; DEVFLOW_STOP.

- F3f-2a-2b-3h-2: read-only target DB evidence checks UUID collisions across allocated entity namespaces and existing registry object keys, not physical bucket availability. Never interpret snapshot evidence as reservation; actual R2 collision/quota checks and transaction recheck remain required. CI pending; DEVFLOW_STOP.

- F3f-2a-2b-3h-3: `prepareReviewRestoreStoragePreflight` counts actual rewritten bytes and verified raw leaves once per target, then HEADs every target key (at most ten). Only null is absence; errors and existing unregistered R2 objects fail closed. No writes or capacity reservation. Actual conditional creation, global budget and transactional recheck remain gated. CI pending; canRestore=false. DEVFLOW_STOP.

- F3f-2a-2b-3i-1: bounded source integrity bundle reads each physical key once, verifies hash/size, replays independent streams of verified bytes for semantic checks. Require root/leaf coverage, reject unclaimed objects and invalid graph edges. 10 objects/12MB source plus 12MB metadata; no durable writes or reservation. CI pending; canRestore=false. DEVFLOW_STOP.

- F3f-2a-2b-3i-2: the server-only `CTBK0001` archive stores exact metadata and canonical-key-ordered
  raw objects in an uncompressed container. Inspect in memory, recheck every digest and
  graph edge, and apply the existing 10-object/12MB payload and 12MB metadata bounds.
  Durable storage, authenticated provenance and conditional writes remain separate gates.
  `canRestore=false`. DEVFLOW_STOP.

- F3f-2a-2b-3i-3: read archive bytes only after checking sealed catalog evidence.
  The internal byte reader must cap the read at the sealed length and use the
  immutable storage locator. Source inspection and target HEAD are separate;
  transactional reservation and conditional creation remain future gates.

- 복구 예약 재생 검토: 신규 ID 순서와 원본 아카이브/관계/대상 객체 증적을 고정해 동일 작업에서 재생한다. 대상 바이트 크기/해시 검증 및 현재 권한·키 부재·예약 재확인은 쓰기 허가가 아니다. 쓰기 상태/토큰, 조건부 PUT 및 보상은 별도 게이트. DEVFLOW_STOP.

- 복구 쓰기 의도는 DB 발급 작업 소유권 토큰을 예약에 고정한다. 미청구 만료 예약만 일반 해제하며 청구된 만료 작업은 전용 보상 전까지 용량을 유지한다. 토큰은 아직 실제 PUT 권한이 아니다. CI 대기, DEVFLOW_STOP.

- 복구 스테이징 검토는 대상 객체에 조건부 생성과 SHA-256을 적용하고 내부 작업 ID·DB 토큰을 실제 GET 바이트와 함께 검증한다. 일반 사전 검증은 부재만 허용한다. 실패 시 예약·객체 보존, 지연 쓰기 종료 및 전용 보상은 별도 게이트. CI 대기, DEVFLOW_STOP.

- 복구 PUT은 실행 전에 단회 시도 기록을 남기고 해당 호출의 확정 반환만 종료 처리한다. 응답 유실은 이후 객체 확인으로 종료하지 않는다. 만료 작업 동결 후 미확정 시도가 있으면 격리·용량 유지, drained도 현재 단계에서 삭제/해제 권한 아님. DEVFLOW_STOP.

- 복구 보상은 동결 및 PUT 종료 확인 뒤 단회 정리 토큰으로 실행한다. 모든 키의 소유권/바이트 확인, 확정 DELETE 반환, 전체 부재 및 DB 재검증 이후에만 예약 해제. 외부/손상 객체 및 미확정 실행은 격리. R2 DELETE는 무조건 삭제이므로 격리 전용이며 호스팅 금지. DEVFLOW_STOP.

- 복구 레지스트리 전환은 전체 바이트/소유권 검증 및 PUT 종료·생성 기록 이후 동결된 예약에서만 준비한다. 비공개 트랜잭션 빌딩 블록은 결제 잠금 아래 예약과 기존 reserved→ready 레지스트리를 교환한다. 단독 커밋 금지, 전체 관계 행 및 최종 권한 검증과 함께 수행해야 한다. CI 대기, DEVFLOW_STOP.

- 복구 초안 삽입은 고정된 관계 계획의 원본 UTF-8 해시를 검증하고 비공개 함수에서 기존 레지스트리 전환과 연결한다. 역사적 의존성/게시/학습 기록 및 최종 권한 검증 전 독립 커밋 금지. DEVFLOW_STOP.

- 복구 매니페스트 의존 관계는 예약된 대상 키만 허용하고 봉인 참조 이전에 삽입한다. 기존 의존성 가드를 유지하며 격리 롤백 검증만 제공한다. 역사적 게시/수강/학습 관계 및 최종 커밋 미완료, DEVFLOW_STOP.

- 역사적 게시본 복원에서도 일반 저장 객체 의존성/참조 가드를 유지한다. 관계 계획 해시 및 레지스트리 전환 이후의 비공개 트랜잭션 정확 행 증적만 사용한다. 역사적 함수 단독 커밋 및 운영 승격 금지. DEVFLOW_STOP.

- 과거 학생 코드 버전은 예약된 동일 학생/문제 범위의 ready student_draft 객체만 참조하고 기존 보존 시각을 연장하지 않는다. 현재 entitlement 기간을 초과하는 경우 실패. 일반 보존/스토리지 가드 유지, 격리 복구 전용, DEVFLOW_STOP.

- 복구 제출 및 채점 상세는 예약된 대상 키와 기존 저장 참조 가드를 유지한다. 숨은 테스트 결과 및 상세 객체를 학생에게 공개하지 않으며 새 공식 성적/채점 영수증을 생성하지 않는다. 격리 롤백 전용, DEVFLOW_STOP.

- 성적·피드백·재제출 역사 행은 이미 검증한 복구 제출 및 채점 실행만 참조한다. 기존 private 상세 파일과 hidden 테스트 접근 제한 유지, 새 검증 영수증 및 운영 승격 금지. DEVFLOW_STOP.

- 과거 워크스페이스 버전은 예약된 ready workspace_version 객체, 현재 보존 정책과 과거 리비전 상한에 한해 원래 생성/만료 시각을 복원한다. 보존 연장 및 일반 현재 리비전 가드 우회 금지. 전체 관계 삽입 건수 검증은 격리 롤백용이며 최종 커밋 미완료. DEVFLOW_STOP.

- Review-only final restore authority helper checks frozen holds, settled PUT records, exact object/plan evidence, source catalog and fresh target quota without releasing capacity. DB evidence is not a fresh R2 byte read. Future finalizer must run the helper and all relation writes/receipt in one transaction; race tests and promotion remain gated. CI pending. DEVFLOW_STOP, canRestore=false.

- Private historical restore receipt is atomic with registry and all relation inserts; completed hold is not cleanup-eligible. Exact replay does not repeat physical writes. Disposable real commit/rollback tests pending CI. Fresh R2 verification, concurrent commit/cleanup, receipt-only recovery and policy races remain gates. No hosted changes. DEVFLOW_STOP, canRestore=false.

- Historical restore receipt lookup does not read or rewrite R2, require a keyring, or issue a write permit. Scope and current authorization are rechecked; counts describe the original commit. Execution RPC and fresh object verification remain gated. CI pending, no hosted changes. DEVFLOW_STOP, canRestore=false.

- Historical execution RPC accepts only the exact frozen plan and held object evidence; this is not physical R2 byte verification. Worker must freshly verify bytes and JWT before execution. No automatic retry after ambiguous commit; receipt lookup first, missing is not permission. No production changes; CI pending. DEVFLOW_STOP, canRestore=false.

- Immediately before review-only final commit, re-read every frozen staged object's GET body and validate length, SHA-256, and job/write-token metadata, then reverify signed identity and live session. Completed receipt bypasses storage. This is point-in-time verification, not an R2/DB distributed transaction. No PUT, compensation or automatic retry from the finalizer. CI pending; DEVFLOW_STOP, canRestore=false.

- Historical restore orchestration preserves the exact reservation target through staging/preparation/finalization. Completed replay skips R2; unclaimed holds may resume, but claimed/frozen jobs are not restaged by this entry. No automatic cleanup or release on failure, and no replacement job. Prepared restart recovery and actual races remain gated. CI pending; DEVFLOW_STOP, canRestore=false.

- Prepared historical restart is explicit and only for unexpired frozen prepared holds with every PUT settled and definitive created evidence for each key. Rebuild the exact plan from the retained sealed archive and deterministic held IDs, compare snapshots and re-read physical bytes before final commit. No R2 PUT capability needed, no new claim/prepare/cleanup or expiry extension. No uncertain staging restart. CI pending; DEVFLOW_STOP, canRestore=false.

- Concurrent restore test candidate checks that distinct reservations for the same job cannot allocate two namespaces and two prepared commits cannot charge or register objects twice. Exact ready object count, used-byte delta, one released hold/receipt and whole bucket inventory remain strict. Transport rendezvous is test-only, not a production lock. CI pending; cleanup races remain. DEVFLOW_STOP, canRestore=false.

- Review-only cleanup race candidate verifies no GET/HEAD/DELETE for live or committed restore holds, exact owned-key deletion for expired prepared holds, no restore commit during cleanup ownership, no used-byte increase for failed restore and release only after definitive deletion. Completed cleanup replay must not touch R2. No hosted storage changes or external-writer guarantees. CI pending; DEVFLOW_STOP, canRestore=false.

- Ordinary-start and expiry tests preserve exact bucket inventory and single capacity charge. A hold expired after all final R2 reads remains charged and its objects intact until explicit cleanup; no successful commit or automatic deletion/release. Test-only expiry injection at real execution RPC, not actual DB lock-wait expiry. CI pending; DEVFLOW_STOP, canRestore=false.

- Shared-hold concurrent starts must create each exact R2 key once despite conditional PUT collision; all permits must settle and one charge/receipt survive. Actual advisory-lock wait across expiry must not commit or delete/release automatically; explicit cleanup only. Exact inventory preserved. No production implementation changes. CI pending; DEVFLOW_STOP, canRestore=false.

- Final authority boundary candidate must retain exact physical R2 objects and unreleased frozen hold after current permission/quota/retention denial; used bytes must not increase. Fixture-only policy mutation and restoration, no production changes. CI pending; DEVFLOW_STOP, canRestore=false.

- Review-only final restore quota fence candidate locks the two seeded free-launch configuration rows until transaction end. Writer-first quota reduction must produce quota_exceeded without registry/receipt writes or release/deletion, with exact used bytes unchanged. This does not certify paid-plan policy races or external R2 writers. CI pending; DEVFLOW_STOP, canRestore=false.

- STEP 16-7 persisted round-trip candidate compares independently recaptured R2 objects with pre-staging verified target bytes/hash/size/keys/new IDs; raw leaves must equal original bytes, original objects remain unchanged, integrity/dependency validators and exact whole-bucket inventory remain enabled. CI pending; no hosted storage changes; canRestore=false.

- Second-generation candidate independently reads, hashes, decrypts and verifies newly sealed rebackup, compares all archived payloads with first-generation bytes, then checks actual second-generation R2 bytes/IDs/keys and raw leaf equality. Preserve earlier generations and exact inventory; charge only new encrypted archive plus restore reserved bytes. CI pending; canRestore=false.

- Restored access candidate checks owner private answer/test/publication/grading bytes and no-store/ETag, denies uninvited teacher/student even conditional GET, and preserves exact capture/used bytes/inventory across both generations. CI pending; no hosted storage or public restore exposure; canRestore=false.

- Restored metadata/grade-write candidate recaptures and validates the edited second-generation closure while earlier generation captures, all three generations' exact bytes, storage usage and whole-bucket inventory remain unchanged. CI pending; no hosted storage/SQL changes; canRestore=false.

- Restored learning continuation candidate adds one real student submission manifest via upload routes, reuses scoped restored source bytes, checks exact usage and whole-bucket inventory. Validate eleven-object closure and bytes without widening the ten-object archive limit; >10-object rebackup is outside this candidate. CI pending; canRestore=false.

- STEP 16-8 source-fault candidate injects ten read-boundary ciphertext/size/stream/key faults without changing real R2 data; verify exact inventory, original hash, retained historical key after rotation and completed receipt replay without keys/storage. CI pending; ten-object cap unchanged; canRestore=false.

- Scope/catalog response fault candidate denies foreign scopes without storage, rejects malformed identity/path/provenance before GET and mismatched cryptographic/archive metadata after one source GET; exact bucket inventory and usage remain unchanged. CI pending; canRestore=false.

- Prepared tampering candidate verifies valid HEAD cannot substitute for GET bytes/ownership; missing/corrupt/size/stream/foreign metadata fail closed. Exact staged bytes/metadata/inventory and quota unchanged. External writer race after verification remains a promotion gate. CI pending; canRestore=false.

- DB transport candidate preserves frozen hold/attempts and exact staged bytes, ownership metadata, inventory and usage through failed execution transport and successful same-job restart; completed receipt retries never access storage. CI pending; canRestore=false.

- R2 fault candidate covers first/middle pre-write failure, middle/last lost PUT reply, conditional absence and post-PUT GET outage; exact bytes/metadata/attempts/inventory and unchanged used bytes. Unsettled writes block cleanup; settled partial jobs delete exact owned keys. In-memory injection only; external writer fencing remains. CI pending; canRestore=false.

- Cleanup recovery candidate uses two real settled partial PUTs per job; uncertain cleanup claim retains bytes/hold, unsent finish retains hold despite absence, committed lost finish replays complete without storage. Exact owned-key deletion only; isolated uncertain fixture teardown is not product recovery. CI pending; canRestore=false.

- Resource boundary tests use actual synthetic bytes/hashes and exact GET counts, archive round trip at each accepted boundary, no GET on excess object/bytes/metadata. Not a production memory/CPU load guarantee; no increased limits. CI pending; canRestore=false.

- Final archive regression candidate repeats storage-free receipt replay through both internal paths after fault cases and verifies exact inventory, DB usage, source capture and ciphertext hash remain unchanged. CI pending; external writer fencing remains a separate promotion gate. DEVFLOW_STOP; canRestore=false.

- Staged restore HTTP boundary candidate denies ordinary and conditional reads and binary uploads by owner/teacher/student before registry transfer; assert physical version, bytes, ownership, hold, usage and inventory unchanged. Not an external writer fence; grading keys lack workspace prefix. CI pending; DEVFLOW_STOP; canRestore=false.

- Review registry insert guard candidate fences same-account unreleased restore target IDs/keys/workspace under the existing billing row lock, including expired claimed holds. Released hold transfer remains atomic. Cross-account and physical writer fencing remain open. CI pending; DEVFLOW_STOP; canRestore=false.

- #345 passed 5/5. Global registry INSERT identity fence candidate uses existing namespace lock with fail-fast contention; quota stays account-local. No external R2 fencing. CI pending; canRestore=false.

- Ordinary registry INSERT uses shared try namespace lock in #346 correction, allowing concurrent manifest reservations while excluding exclusive restore. First CI snapshot 409; corrected CI pending. Physical R2 fence still absent.

- Registry-first race candidate tests actual reservation transaction commit/rollback before competing restore allocation; no physical write, unchanged inventory. #346 corrected CI 5/5; new CI pending. DEVFLOW_STOP; canRestore=false.

- Held storage UUIDs are also protected against lesson/problem identity writes by the review draft fence candidate. Other entity writers and external R2 remain uncertified. CI pending; canRestore=false.

- Draft child guard candidate protects held storage UUIDs from node/test/library identity writes. SQL ready reference fixture does not certify physical bytes. External R2 fence remains open; CI pending; canRestore=false.

- Held restore UUIDs protected from publication/snapshot/enrollment identity writes by review candidate; R2 physical fencing remains open. CI pending; canRestore=false.

- Learning identity guard candidate protects held UUIDs from version/attempt/submission row ID writes, not physical R2 or request_id changes. CI pending; canRestore=false.

- Held UUID guard candidate covers grading runs, feedback and resubmission row IDs; request IDs and physical R2 fencing still open. CI pending; canRestore=false.

- Held UUID guard candidate includes workspace version and announcement IDs; tests preserve storage dependency history. Physical R2 fencing remains open; CI pending; canRestore=false.

- Workspace identity fence candidate preserves existing registry transfer order using private single-use exact-row permit. External R2 fencing and other identity writers remain open. CI pending; canRestore=false.


- #354 (65ad793) passed all five workflows. Application account identity candidate applies the existing review shared try UUID guard to profiles, billing_accounts and organizations INSERT and changed-ID UPDATE. Rollback fixture rejects held IDs and checks ordinary profile edits and unchanged account/hold/usage/inventory evidence. Profile creation is also invoked by Auth signup; contention can fail closed and requires lifecycle regression. Auth users/sessions themselves remain unfenced; provider compatibility, request IDs, higher isolation and physical R2 remain open. Local execution and skills sync not run; CI pending. DEVFLOW_STOP; canRestore=false.


- #357 corrected head 9a159d6 passed all four triggered workflows. Isolation fence candidate requires READ COMMITTED at the three shared namespace guard paths and nine exclusive restore namespace lock sites. Reject transaction-wide snapshots before lock acquisition; retain unchanged-ID update early return. Rollback tests exercise REPEATABLE READ and SERIALIZABLE rejection of independent registry/lesson/workspace creation and reservation/claim, preserving hold/usage/inventory. Existing READ COMMITTED lifecycle remains required. This is not a proof of every mutation path or provider session/R2 serialization; request IDs, higher-isolation availability impact, stale-snapshot interleaving and remaining promotion gates require separate review. Local execution and skills sync not run; CI pending. DEVFLOW_STOP; canRestore=false.
