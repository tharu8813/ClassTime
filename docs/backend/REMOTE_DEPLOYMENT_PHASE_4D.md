# Phase 4D 온라인 워크스페이스 통합·원격 배포 및 검증 기록

> 기준일: 2026-12-08 · 브랜치 `feat/phase-4d-online-workspace-integration`  
> 통합 PR: #114(계약), #116(Phase 4A), #117(Phase 4B), #115(Phase 4C) → `main` 병합 후 Phase 4D 계약 정렬 및 원격 dev 검증

---

## 1. 원격 개발 환경(`dev`) 적용 결과

| 대상 | 식별자 / URL | 상태 | 비고 |
|---|---|---|---|
| Supabase 프로젝트 | `ubwtikzzocuusknonxwp` (`classtime-dev`) | 적용 완료 | 마이그레이션 **41개**(마지막 `20261208130200`), Security/Performance Advisor **0건** |
| Cloudflare Worker | `https://classtime-api-dev.classtime.workers.dev` | 배포 완료 | Version `7f9e0cd5-22c7-475e-9bca-e37ad4df565d`, 번들 `674.32 KiB`(gzip `141.59 KiB`), `/v1/health` 200 (바인딩 7개 모두 `true`) |
| Cloudflare R2 | `classtime-dev` (`CLASSTIME_STORAGE`) | 검증 완료 | 업로드 예약→PUT→SHA-256 검증→다운로드→무결성 확인, 테스트 후 객체 정리 완료 |
| Cloudflare Pages | `https://classtime-account-dev.pages.dev` | 유지 | Phase 3.5 배포 상태 유지 |
| Resend | – | 미설정(0개) | 도메인 미등록 상태 유지 ([RELEASE_READINESS_TRACKING.md](RELEASE_READINESS_TRACKING.md)) |

### 적용된 Supabase 마이그레이션 (Phase 4A + 4D)
1. `20261208130000_classtime_storage_api_rpcs.sql` (M-08: `api.reserve_storage_object`, `complete_storage_object`, `get_storage_object_for_actor`, `request_delete_storage_object`, `get_storage_usage`)
2. `20261208130100_classtime_workspace_api_rpcs.sql` (Phase 4A: `api.create_workspace`, `list_workspaces`, `get_workspace`, `update_workspace`, `clone_workspace`, `trash_workspace`, `list_workspace_trash`, `restore_workspace`, `get_workspace_draft`, `apply_draft_changes`, `list_workspace_versions`, `create_workspace_version`)
3. `20261208130200_classtime_workspace_draft_rpc_fixes.sql` (Phase 4D: `api.apply_draft_changes`의 `problem_library` `problemLegacyId`/`libraryLegacyId` 해석 및 `project_node` 기본 `nodeType='file'` 보완)

---

## 2. Phase 4A ↔ 4B ↔ 4C 계약 정렬 수정 사항

1. **Worker API ↔ 4B 클라이언트 (`electron/cloud/sync/workspace-client.cjs`)**:
   - 누락된 `listTrash` (`GET /v1/workspaces/trash`), `patchWorkspace` (`PATCH /v1/workspaces/:wsId`), `cloneWorkspace` (`POST /v1/workspaces/:wsId:clone`), `listWorkspaces`의 `q`·`organizationId` 쿼리 추가
   - `createVersion`이 `WorkspaceVersionCreate` 스키마(`{ objectId, label }` + `If-Match`)를 따르도록 정렬
2. **4A 평면 `WorkspaceDraft` / SQL RPC ↔ 4B 매퍼 (`electron/cloud/sync/mapper.cjs`)**:
   - `problemType`, `language`, `difficulty` (`''` 대신 `null`), `quizPrompt`, `projectSettings`, `nodeType: 'file'`, `requiredGuiForm`, `gradingSettings.referenceCode`로 필드 정렬
   - `public.problem_project_nodes`·`public.problem_tests` 스키마에 맞춰 파일·테스트 본문을 R2(`workspace_file`, `test`)로 업로드하고 `objectId` 연결
   - `reconstructWorkspaceFromDraft`가 4A의 평면 배열(`lessons`, `problems`, `projectNodes`, `tests`, `libraries`, `problemLibraries`, `privateMaterials`)과 기존 중첩 테스트 픽스처를 모두 복원하도록 개선
3. **4B 동기화 엔진 ↔ 4C 교사 UI IPC (`electron/cloud/sync/{engine,ipc}.cjs`, `electron/main.cjs`)**:
   - 4C UI가 호출하는 15개 채널(`cloud:workspace-create`, `open`, `rename`, `duplicate`, `trash`, `import-local`, `export-local`, `sync-status`, `conflict-detail`, `quota` 등)과 기존 4B 채널을 모두 통합해 총 31개 교사 전용 IPC 등록
   - `cloud:workspace-event`와 `cloud:workspace-changed`를 함께 송신하고, 충돌 전략 별칭(`keep_local`, `use_cloud`, `save_copy`) 지원
   - **실제 E2E 중 발견·수정한 버그**: `engine.cjs`의 `uploadRequiredBlobs`가 `alreadyStored: true`(중복 생략) 블롭도 `blobsUploaded`에 합산하던 문제와 `syncWorkspace` 통계 반환 오류를 수정하여 중복 블롭은 `blobsSkipped`에만 집계되도록 교정

---

## 3. 검증 구분표 (실제 GUI / 실제 원격 API / Mock)

| 검증 구분 | 대상 및 방법 | 결과 |
|---|---|---|
| **실제 GUI** | `npx electron scripts/check-design-system-gui.cjs` (실제 Electron 창 216개 뷰포트·테마·글자 크기·강조색 조합, 컨텍스트 메뉴·팔레트·툴팁 키보드) | **PASS** (216/216) |
| **실제 원격 API** | `classtime-api-dev` + `classtime-dev` Supabase + `classtime-dev` R2 대상 임시 계정(교사 A, 교사 B, 학생 C) 17개 시나리오 E2E 실행 | **17/17 PASS** |
| **Mock / 단위·계약** | `workers/api` (`vitest` + Redocly OpenAPI lint), `cloud-workspace-integration.test.cjs`, `cloud-workspace-{ipc,sync,ui}.test.cjs`, `cloud-storage-client.test.cjs`, `cloud-ipc.test.cjs`, `workspace-store-v5.test.cjs`, `classtime-skills.test.cjs` | **Worker 181 PASS (8 skipped), Desktop 44/44 PASS** |
| **기존 오프라인 회귀** | `workspace.test.cjs`, `workspace-store.test.cjs`, `classtime-file.test.cjs`, `package-engine.test.cjs`, `publish-new-file.test.cjs`, `teacher-workspace.test.cjs`, `offline-workflow.test.cjs` | **43/44 PASS** (`offline-workflow.test.cjs:56`은 로컬 JDK 진단 환경 의존; CI Windows 샤드에서 전체 검증) |

### 실제 원격 API E2E 17개 시나리오 결과
1. 교사 로그인 및 역할 확인 (`GET /v1/me` → `student,teacher`) — **PASS**
2. 클라우드 워크스페이스 생성 (`POST /v1/workspaces`) — **PASS**
3. 수업·문제·소스 파일 작성 — **PASS**
4. 인라인 PNG 이미지·테스트·비공개 메모/답안(`referenceCode`) R2 업로드 및 동기화 (`draftRevision=7`, `blobsUploaded=3`) — **PASS**
5. 자동 저장 Debounce·병합 및 자동 동기화 (`draftRevision=8`) — **PASS**
6. 프로그램 종료·재시작 후 세션(`session-store`) 및 워크스페이스 복원 — **PASS**
7. 다른 PC 환경(빈 캐시)에서 워크스페이스 다운로드 및 전체 무결성 복원 — **PASS**
8. 증분 수정 동기화 및 중복 블롭 업로드 생략 (`blobsUploaded=0, blobsSkipped=3`) — **PASS**
9. 두 클라이언트 동시 수정 충돌(`409 revision_conflict`) 감지 및 해결(`resolvedRev=10`) — **PASS**
10. 네트워크 장애(오프라인 큐 `cloud-queue.sqlite`) 및 복구 후 자동 동기화 — **PASS**
11. 로그인 만료(`sessions:revoke-all` → `session_revoked`) 보호 및 재인증 후 동기화 — **PASS**
12. 저장 용량 및 무료 요금제 할당량 조회 (`GET /v1/storage/usage`, `free` 3GB 한도) — **PASS**
13. 클라우드 워크스페이스 복제 (`POST /v1/workspaces/:wsId:clone`) — **PASS**
14. 휴지통 이동·조회·복구 (`DELETE`, `GET /trash`, `POST :restore`) — **PASS**
15. 로컬 `.classworkspace` 내보내기 및 가져오기 (원본 파일 바이트 불변) — **PASS**
16. 교차 계정 격리(타 교사 `404 not_found`) 및 학생 차단(`403 role_required`) — **PASS**
17. 대용량(1.2 MB, 12만 자 × 10개 파일) 워크스페이스 전송 — **PASS** (`21,892 ms`, `blobsUploaded=10`)

---

## 4. STEP 5 성능·안정성 측정 및 무료 플랜 최적화

| 항목 | 측정값 / 동작 | 비고 |
|---|---|---|
| 총 HTTP 요청 수 (17개 시나리오 전체) | **69회** (`avgLatencyMs = 804 ms`) | 인증 6, 초안 PATCH 10, 업로드 예약 18, R2 PUT 16, 다운로드 3 등 |
| R2 전송량 | 업로드 **1,203,356 B** | 동일 SHA-256 블롭은 `PUT` 생략 (`18` 예약 중 `16`회만 PUT) |
| 대용량(1.2 MB, 파일 10개) 전송 | **21,892 ms** | 현재 순차 업로드로 안전하게 동작(`RATE_LIMIT_USER` 120 req/60s 내); Phase 5+에서 소형 블롭 제한 동시성(예: 2~3병렬) 최적화 여지 있음 |
| 메모리·CPU 변화량 | `rssDelta = +28.29 MB`, `cpuUser = 375 ms`, `cpuSystem = 203 ms` | – |
| 자동 저장 빈도 | Debounce `2000 ms` 기본값, 연속 저장 병합 | 무료 플랜 Worker/Supabase 요청 절감 |

---

## 5. 장애 복구 및 저장·동기화 정책 요약

- **로컬 원본 우선**: 모든 편집은 로컬 `.classworkspace` (SQLite `user_version 5`)에 먼저 원자적으로 저장되며, 클라우드 장애·세션 만료·충돌 시 로컬 파일은 절대 자동 덮어쓰기되지 않는다.
- **충돌 복구**: `If-Match` 불일치(`409 revision_conflict`) 발생 시 로컬 작업본·원격 작업본을 비교해 사용자가 `keep_local`(강제 푸시), `use_cloud`(원격 적용 전 자동 로컬 백업 생성), `save_copy`(로컬 사본 별도 저장 후 원격 적용) 중 선택한다.
- **테스트 데이터 정리 결과**: E2E에서 생성한 R2 객체와 테스트 워크스페이스는 정리 완료. `storage_objects` 보존 FK로 인해 하드 삭제가 차단된 테스트 계정 6개는 `ban_duration: 876000h`로 비활성화하고, FK가 없는 테스트 계정 2개는 삭제했다.
