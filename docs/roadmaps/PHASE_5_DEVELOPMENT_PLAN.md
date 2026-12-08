# ClassTime 2.0 Phase 5 상세 개발 계획 및 병렬 개발 가이드

> 작성일: 2026-12-09 · 기준 브랜치: `main` (PR #114~#117, #119 반영 완료)
> 관련 계약: [PUBLICATION_ENROLLMENT_API_CONTRACT.md](../backend/PUBLICATION_ENROLLMENT_API_CONTRACT.md) · [CLOUD_PUBLICATION_ENROLLMENT_IPC.md](../backend/CLOUD_PUBLICATION_ENROLLMENT_IPC.md)
> 보류 사항 추적: [RELEASE_READINESS_TRACKING.md](../backend/RELEASE_READINESS_TRACKING.md) · GitHub Issue #118

---

## 1. Phase 5 목표 및 단계 구성

Phase 5는 교사가 클라우드 워크스페이스 초안을 불변 스냅샷으로 **온라인 게시**하고 6자리 **입장 코드**를 발급하며, 학생이 별도의 `.classtime` 파일 전달 없이 입장 코드로 수업에 참여·다운로드·자동 동기화할 수 있게 하는 단계다.

```
Phase 4A/4B/4C/4D (완료)
       │
       ├──▶ Phase 5A (백엔드: Supabase M-04/M-05 · Worker API · R2 권한)
       ├──▶ Phase 5B (Editor: 게시/입장 코드/수강생 관리 UI & IPC)   ──▶ Phase 5D (통합·dev 배포·E2E)
       ├──▶ Phase 5C (Student: 입장 코드/참여 목록/수업 동기화 UI & IPC) ┘
       │
       └──▶ [별도 트랙] Perf: 블롭 2~3병렬 업로드 최적화 (`perf/cloud-blob-parallel-upload`)
```

- **Phase 5A, 5B, 5C는 고정된 API·IPC 계약을 기준으로 병렬 개발**한다.
- **기존 오프라인 호환성**: 기존 `workspace:publish`(.classtime 파일 내보내기)와 학생 오프라인 `.classtime` 열기는 제거하지 않고 그대로 유지한다.

---

## 2. 병렬 개발 충돌 방지 (파일 소유권 및 Worktree 규칙)

각 작업은 반드시 `origin/main` 기반의 독립 worktree/브랜치에서 진행한다.

| 트랙 | 브랜치명 권장 | 전담 파일/디렉터리 (수정 가능) | 공유 파일 규칙 (항목 추가만) |
|---|---|---|---|
| **Phase 5A** | `feat/phase-5a-publication-backend` | `workers/api/src/{routes,services,db}/{publications,enrollments}*.ts`, `workers/api/src/routes/storage.ts`, `workers/api/src/storage/keys.ts`, `workers/api/src/db/errors.ts`, `workers/api/src/deps.ts`, `workers/api/src/middleware/rate-limit.ts`(`RATE_LIMIT_JOIN`), `workers/api/src/env.d.ts`(`JOIN_CODE_HMAC_SECRET`), `workers/api/test/**`, `packages/api-contract/**`, `supabase/migrations/*`, `supabase/tests/*`, `docs/backend/openapi.yaml`, `docs/backend/STORAGE_ARCHITECTURE.md`(`publications/`→`published/` 정렬) | `workers/api/src/app.ts`(라우트 2줄 등록), `workers/api/wrangler.jsonc`(`RATE_LIMIT_JOIN` 바인딩 추가) |
| **Phase 5B** | `feat/phase-5b-editor-publish-ui` | `electron/cloud/publish/**`, `src/shared/cloud-publish-*.mjs`, `src/teacher-workspace.mjs`, `src/teacher.html`, `tests/cloud-publish-*.test.cjs`, `tests/helpers/cloud-publish-fake-server.cjs` | `electron/main.cjs`(핸들러 등록 1줄), `electron/preload.cjs`(`allow` Set에 채널 추가 및 이벤트 노출), `electron/ipc-security.cjs`(변경 불필요) |
| **Phase 5C** | `feat/phase-5c-student-enrollment-ui` | `electron/cloud/enrollment/**`, `src/shared/cloud-enrollment-*.mjs`, `src/student-workspace.mjs`, `src/student.html`, `tests/cloud-enrollment-*.test.cjs`, `tests/helpers/cloud-enrollment-fake-server.cjs` | `electron/main.cjs`(핸들러 등록 1줄), `electron/preload.cjs`(`allow` Set에 채널 추가 및 이벤트 노출), `electron/ipc-security.cjs`(`cloud:enrollment-*` 학생 전용 규칙 추가) |
| **Perf** | `perf/cloud-blob-parallel-upload` | `electron/cloud/sync/engine.cjs`(`uploadRequiredBlobs`만), `tests/cloud-workspace-sync.test.cjs` | Phase 5A~5C와 수정 파일 비중복 |

> **공유 파일 병합 원칙**: `electron/main.cjs`와 `electron/preload.cjs`는 Phase 5B와 5C가 각자 필요한 등록 1줄·채널 항목만 추가하는 append-only 방식으로 수정하며, 최종 병합 충돌은 Phase 5D에서 정리한다.

**금지**:
- Phase 5B/5C에서 `electron/cloud/sync/**` 또는 `core/workspace-store.cjs` 수정 금지(읽기/호출만 허용).
- Phase 5A~5C에서 `core/classtime-file.cjs`, `core/assessment-policy.cjs`, `core/gradebook.cjs` 파일 형식·동작 변경 금지.

---

## 3. 단계별 세부 과제 및 완료 조건

### 3.1 Phase 5A — 온라인 게시·입장 코드·수강 백엔드
- **R2 키 정렬**: `workers/api/src/storage/keys.ts`의 `publication_student`·`publication_private` 접두사를 `publications/` → `published/`로 수정해 DB `publication_snapshots` CHECK 제약과 일치시킴.
- **DB 마이그레이션 (M-04, M-05)**:
  - `public.join_code_attempt_guards` 표(사용자별 실패 횟수/1시간 잠금) + `api.join_publication`
  - 스냅샷 생성/봉인, 게시/종료/예약, 입장 코드 발급/폐기, 수강 목록/승인/거절/차단, 문제 공개/마감, 학생 수강 목록/탈퇴/수업 조회 RPC
  - `workers/api/src/db/errors.ts` 가드 오류 매핑 추가
- **Worker API 16개 경로**: `openapi.yaml` `x-status: implemented`, `RATE_LIMIT_JOIN` (10 req/60s), `JOIN_CODE_HMAC_SECRET` 기반 HMAC-SHA256, 학생 매니페스트 비공개 자료 제외 검증, `GET /v1/storage/objects/{objectId}` 활성 수강생 권한 확장.
- **완료 조건**: `npm test --prefix workers/api` 전체 통과, OpenAPI 계약 테스트 통과, 비공개 자료 유출·코드 대입 제한·정원 초과 422·타 학생 접근 거부 단위/통합 테스트 통과.

### 3.2 Phase 5B — ClassTime Editor 온라인 게시 UI/UX
- **Main (`electron/cloud/publish/*`)**: 게시 상태/미게시 변경 비교(`currentDraftRevision` vs `publishedDraftRevision`), 게시 전 유효성 검사(`assertPublicProblem` 호환 및 빈 문제 검사), 스냅샷/게시/종료, 입장 코드 발급·복사·재발급·폐기, 수강생 승인/거절/차단, 문제별 공개·마감 IPC 구현.
- **Renderer (`src/shared/cloud-publish-*`, `src/teacher-workspace.mjs`)**:
  - 워크스페이스 편집 화면에 온라인 게시 버튼·상태 배지(미게시 변경 있음/최신 게시됨/게시 중지) 추가
  - 게시 관리 패널/모달: 6자리 입장 코드 확인(발급 직후 1회 표시)·복사·재발급, 참여 학생 목록/승인 대기 배지, 게시 종료/재개, 무료/유료 플랜 제한 안내(`published_workspace_limit`, `student_limit`, `plan_required`)
- **완료 조건**: 가짜 서버(Mock API) 기반 `cloud-publish-*.test.cjs` 통과, `npm test`, `npm run build:ui`, 디자인 시스템 GUI 검증 통과.

### 3.3 Phase 5C — ClassTime Student 온라인 수강 UI/UX
- **Main (`electron/cloud/enrollment/*`)**:
  - `cloud:enrollment-*` IPC(학생 역할 전용 경계 강제)
  - 입장 코드 참여, 내 참여 수업 목록(오프라인 캐시 fallback), 수업 다운로드(매니페스트 + 공개 파일 SHA-256 검증) → `core/classtime-file.cjs`로 표준 `.classtime` 생성
  - 게시 버전 업데이트 시 기존 `updateLesson` 병합 규칙으로 학생 풀이 코드·진도·확인 횟수 보존 및 작업 기록 보관
- **Renderer (`src/shared/cloud-enrollment-*`, `src/student-workspace.mjs`)**:
  - 시작 화면에 6자리 입장 코드 입력 카드 및 참여 중인 온라인 수업 목록·최근 수업 다시 열기 추가
  - 승인 대기(`pending`), 거절(`rejected`), 차단(`blocked`), 오프라인 캐시, 업데이트 배지 표시
  - 기존 IDE, 실행, 정답 확인, 클리오 AI와 자연스럽게 연동(기존 오프라인 `.classtime` 열기 유지)
- **완료 조건**: 가짜 서버 기반 `cloud-enrollment-*.test.cjs` 통과, 학생 코드/진도 보존 회귀 테스트 통과, 교사 비공개 자료 미포함 검증, `npm test`, `npm run build:ui` 통과.

### 3.4 Phase 5D — 최종 통합, 원격 dev 배포 및 E2E 품질 검증
- Phase 5A~5C PR 순차 병합 및 API/IPC/UI 계약 일치 확인
- 원격 dev 적용: Supabase 마이그레이션 적용 + Worker `classtime-api-dev` 배포 (`JOIN_CODE_HMAC_SECRET` 기등록)
- **실제 원격 E2E 검증 (최소 12개 시나리오)**:
  1. 교사 워크스페이스 동기화 → 게시 전 유효성 검사 → 스냅샷 생성·게시
  2. 6자리 입장 코드 발급 → 학생 입장 코드 참여 → 승인 대기(`pending`) → 교사 승인(`active`)
  3. 학생 수업 다운로드 → 표준 `.classtime` 열기·코드 작성·실행·정답 확인
  4. 교사 비공개 데이터(`teacherNotes`, `referenceCode`, `officialOnly` 테스트) 학생 미노출 검증
  5. 교사 초안 수정 후 재게시 → 학생 자동 동기화 시 기존 풀이 코드·확인 횟수 보존 검증
  6. 입장 코드 재발급(구 코드 404)·폐기·무차별 대입 제한(429) 검증
  7. 중복 참여 멱등성·차단(`blocked`) 403·수강 취소(`withdrawn`) 검증
  8. 게시 종료(`offline`) 및 재게시 검증
  9. 무료 플랜 제한(`max_published_workspaces`, `max_students_per_workspace`, 예약 게시 403) 검증
  10. 계정 간 격리(타 교사/타 학생 접근 차단)
  11. 네트워크 단절 시 학생 로컬 캐시 열기 및 재연결 동기화
  12. 기존 Phase 1~4 및 오프라인 `.classtime`/`.classresult` 회귀 테스트

---

## 4. 별도 성능 개선 트랙 (Phase 4D 21.9초 병목 해소)

- **원인**: `electron/cloud/sync/engine.cjs`의 `uploadRequiredBlobs`가 `for (const blob of requiredBlobs)` 순차 루프로 실행되어, 파일 10개 업로드 시 `20회 HTTP RTT × ~800ms ≈ 16~22초`가 직렬 누적된다.
- **개선 설계 (`perf/cloud-blob-parallel-upload`)**:
  - 동시성 상한 `MAX_CONCURRENT_BLOB_UPLOADS = 3` (2~3개 제한 워커 풀)으로 병렬 업로드
  - `POST /v1/storage/uploads`의 동일 해시 중복 생략(`alreadyStored: true`) 유지
  - `AbortSignal` 취소 전파, 개별 블롭 실패 시 일관된 오류/대기열 처리 유지
  - Worker `RATE_LIMIT_USER`(120 req/60s, 현재 `wrangler.jsonc` 바인딩) 한도 준수 검증 및 향후 업로드 전용 제한에 걸릴 과도한 버스트 방지
- **검증**: Mock 단위 테스트(동시성 상한·취소·부분 실패) + 원격 `classtime-api-dev` 1.2MB(10개 파일) 전후 지연 시간 비교 측정.

---

## 5. 이번 단계 보류 사항 (Issue #118 연동)

다음 항목은 Phase 5 완료 조건에서 제외하며, 기존 [RELEASE_READINESS_TRACKING.md](../backend/RELEASE_READINESS_TRACKING.md) 및 GitHub Issue #118에서 계속 추적한다:
- Resend 발송 도메인 등록 (REL-02)
- 실제 외부 이메일 수신 검증 (REL-01)
- 운영(prod) 환경 배포 (Phase 10)
- 설치본 `electron/cloud/config.cjs` `DEFAULT_ENDPOINTS` 설정 (REL-03)
- 실제 결제 대행사 연동 및 사업자 등록 (Phase 8)
