# ClassTime 2.0 Phase 6 상세 개발 계획 및 병렬 개발 가이드

> 작성일: 2026-12-09 · 기준 브랜치: `main` (`a97ce72a`, PR #126~#130 병합 완료)
> 관련 계약: [ONLINE_GRADING_ARCHITECTURE.md](../backend/ONLINE_GRADING_ARCHITECTURE.md) · [PHASE_6_DATABASE_STORAGE_PLAN.md](../backend/PHASE_6_DATABASE_STORAGE_PLAN.md) · [LEARNING_SUBMISSION_API_CONTRACT.md](../backend/LEARNING_SUBMISSION_API_CONTRACT.md) · [CLOUD_LEARNING_GRADING_IPC.md](../backend/CLOUD_LEARNING_GRADING_IPC.md)
> 보류 사항 추적: [RELEASE_READINESS_TRACKING.md](../backend/RELEASE_READINESS_TRACKING.md) · GitHub Issue #118

---

## 1. Phase 6 목표 및 단계 구성 (6A~6E)

Phase 6은 온라인 수강 학생이 다중 PC·오프라인 환경에서 문제를 풀고 자동 저장·제출하며, 교사가 제출 목록·코드를 열람하고 기존 공통 엔진(`core/gradebook.cjs` + `ClassTimeSandbox.exe`)으로 공식 재채점·성적 수정·피드백·재제출 요청을 수행할 수 있게 하는 단계다.

```
Phase 5 (완료: 5A~5D, PR #126~#130)
       │
       ├──▶ Phase 6A (백엔드: Supabase M-06A/B/C · Worker API · R2 스코프) ──┐
       ├──▶ Phase 6B (Student: 자동 저장 · 다중 PC 동기화 · 제출 UI/IPC)    ──┼──▶ Phase 6D (무결성 · 채점 신뢰성 · 보안 검증) ──▶ Phase 6E (통합 · dev 배포 · E2E)
       ├──▶ Phase 6C (Editor: 제출 관리 · 로컬 공식 재채점 · 성적표 UI/IPC)   ──┘
       │
       └─ (계약 기반 테스트 하네스는 6D가 6A~6C와 부분 병렬 착수 가능, 최종 검증은 6A~6C 병합 후 수행)
```

- **병렬 개발 가능 세션 수**:
  - **완전 병렬 3개 세션 (`6A`, `6B`, `6C`)**: 고정된 API·IPC 계약과 트랙별 Mock 서버를 기준으로 동시 착수.
  - **부분 병렬 1개 세션 (`6D`)**: 무결성·보안 테스트 스캐폴딩은 동시 착수 가능하나, 최종 교차 검증은 `6A~6C` 병합 직후 완료(**최대 4개 세션 동시, 실무 권장 3개 병렬 → 6D → 6E**).
- **기존 오프라인 호환성**: 오프라인 `.classtime` 열기, 정답 확인, `.classresult` 내보내기/가져오기, 로컬 `Gradebook`은 제거하거나 동작을 바꾸지 않고 유지한다.
- **Phase 5 미검증 항목 점검**: `REMOTE_DEPLOYMENT_PHASE_5D.md` 및 `RELEASE_READINESS_TRACKING.md` (REL-01~04) 점검 결과 **Phase 6 착수를 막는 차단 요소는 없다.** Phase 5에서 이관된 수업 공지(`classroom_announcements`) API는 Phase 6A에 포함한다.

---

## 2. 병렬 개발 파일 소유권 및 충돌 방지 규칙

Phase 5에서 발생한 `electron/main.cjs`, `electron/preload.cjs` 공유 파일 병합 충돌을 최소화하기 위해 모든 작업은 `origin/main` 기반 독립 worktree에서 수행하고 아래 파일 소유권을 엄격히 지킨다.

| 단계 | 권장 브랜치 (`feat/...`) | 목표 | 전담 파일/디렉터리 (수정 가능) | 공유 파일 규칙 (항목 추가만) | DB 변경 | 선행·의존 | PR 병합 순서 |
|---|---|---|---|---|---|---|---|
| **6A** | `feat/phase-6a-learning-backend` | M-06A/B/C RPC, Worker API 20개, R2 학생/채점자 스코프 | `workers/api/src/{routes,services,db}/{progress,submissions,grading,announcements}*.ts`, `workers/api/src/routes/storage.ts`, `workers/api/src/storage/keys.ts`, `workers/api/src/db/errors.ts`, `workers/api/src/db/storage.ts`, `workers/api/test/**`, `packages/api-contract/**`, `supabase/migrations/*`, `supabase/tests/*`, `docs/backend/openapi.yaml`, `docs/backend/STORAGE_ARCHITECTURE.md` | `workers/api/src/app.ts` (라우트 등록 줄만 추가) | **단독 담당** (M-06A/B/C) | Phase 5 완료 | **1순위** |
| **6B** | `feat/phase-6b-student-learning-ui` | Student 자동 저장, 다중 PC 동기화, 오프라인 큐, 제출 UI/IPC | `electron/cloud/learning/**`, `src/shared/cloud-learning-*.mjs`, `src/student-workspace.mjs`, `src/student.html`, `tests/cloud-learning-*.test.cjs`, `tests/helpers/cloud-learning-fake-server.cjs` | `electron/main.cjs`(6B 전용 줄), `electron/preload.cjs`(6B 전용 블록), `electron/ipc-security.cjs`(`cloud:learning-` 학생 규칙), `electron/cloud/status.cjs`(`addQueueProvider` 확장 시) | 없음 | Phase 5 완료, 6A와 병렬(Mock) | **2순위** |
| **6C** | `feat/phase-6c-editor-grading-ui` | Editor 제출 목록/열람, 일괄 공식 재채점, 성적 수정, 피드백, 성적표 통합 | `electron/cloud/grading/**`, `src/shared/cloud-grading-*.mjs`, `src/teacher-workspace.mjs`, `src/teacher.html`, `tests/cloud-grading-*.test.cjs`, `tests/helpers/cloud-grading-fake-server.cjs` | `electron/main.cjs`(6C 전용 줄, `gradebookApi`/`getToolchains`/`dbService` 전달), `electron/preload.cjs`(6C 전용 블록), `electron/ipc-security.cjs`(`cloud:grading-` 교사 규칙) | 없음 | Phase 5 완료, 6A·6B와 병렬(Mock) | **3순위** |
| **6D** | `feat/phase-6d-integrity-security` | 변조 방지, hidden 테스트 격리, AppContainer/권한 경계, 공통 엔진 회귀 검증 | `tests/phase6-*.test.cjs`, `workers/api/test/security-*.test.ts`, `supabase/tests/*_phase6_security*.sql` | 발견된 취약점 수정 시 해당 소유 트랙과 합의 후 최소 패치 | 검증 SQL만 | 스캐폴딩 병렬, 최종은 6A~6C 병합 후 | **4순위** |
| **6E** | `feat/phase-6e-integration-e2e` | 순차 통합 충돌 정리, dev 마이그레이션·Worker 배포, 실환경 E2E, 문서·Skills 동기화 | `docs/backend/REMOTE_DEPLOYMENT_PHASE_6E.md`, `.agents/skills/**`, `docs/backend/DATABASE_*.md`, `supabase/migration-manifest.json`, 통합 hotfix | 전체 통합 조정 | dev 원격 적용 | 6A~6D 완료 | **5순위(최종)** |

### 2.1 `core/` 및 Phase 4/5 모듈 보호 규칙
- **금지**: `6A~6C`에서 `core/learning.cjs`, `core/gradebook.cjs`, `core/classtime-file.cjs`, `core/official-security.cjs`, `core/runtime/**`, `electron/cloud/sync/**`, `electron/cloud/publish/**`, `electron/cloud/enrollment/**`를 수정하지 않는다(읽기·호출만 허용).
- 공통 엔진 수정이 불가피하면 별도 PR로 분리하고 Student·Editor 두 경로 회귀 테스트를 모두 통과해야 한다.

---

## 3. 단계별 세부 과제 및 완료 조건

### 3.1 Phase 6A — 온라인 학습·제출·채점 백엔드
- **DB (M-06A/B/C)**: `student_draft`/`student_version`/`submission`/`grading` R2 스코프 및 SHA-256 중복 생략 `(enrollment_id, problem_id)` 격리, 17+ `api.*` RPC 구현.
- **Worker API**: 20개 엔드포인트 구현, `grading/{submissionId}/{gradingRunId}/private/{oid}` 키 정렬, `RATE_LIMIT_USER` 준수, `openapi.yaml` `x-status: implemented`.
- **완료 조건**: `npm test --prefix workers/api` 전체 통과, OpenAPI 계약 테스트 통과, 마감·횟수·충돌·타 학생 접근·hidden 테스트 필터링 테스트 통과.

### 3.2 Phase 6B — ClassTime Student 온라인 학습·제출 UI/UX
- **Main (`electron/cloud/learning/*`)**: 디바운스 자동 저장(유휴 15~30초, 문제당 60초 간격, SHA-256 비교, 변경 파일만 업로드), 다중 PC 충돌 감지·해결(스냅샷 백업), 오프라인 큐(`queue.json`, `Idempotency-Key` 보존), 문제별/수업 전체 제출 + `.classresult` 동시 백업 생성.
- **Renderer (`src/shared/cloud-learning-*`, `src/student-workspace.mjs`)**: 자동 저장/오프라인 큐 배지, 충돌 해결 모달, 제출 전 검토 모달, 제출 진행률·이력·피드백·재제출 요청·공지 화면.
- **완료 조건**: Mock 서버 기반 `cloud-learning-*.test.cjs` 통과, `npm test`, `npm run build:ui`, 디자인 시스템 GUI 검증 통과.

### 3.3 Phase 6C — ClassTime Editor 제출 관리·재채점 UI/UX
- **Main (`electron/cloud/grading/*`)**: 제출 목록/필터/검색/정렬, 제출 매니페스트·소스 다운로드(SHA-256 검증), `withOfficialGrading` + `core/gradebook.cjs` `verifySubmission` 로컬 공식 채점 및 일괄 재채점(`:batch`, `AbortSignal` 취소, `limited` 외부 채점 교사 승인 흐름), 수동 성적·피드백·재제출 요청·성적표 통합.
- **Renderer (`src/shared/cloud-grading-*`, `src/teacher-workspace.mjs`)**: 수업별 제출 관리 패널, 학생 코드 열람 뷰어(읽기 전용), 일괄 채점 진행률 모달, 성적 수정·피드백·재제출 요청 UI, 기존 로컬 성적표와의 통합 보기/CSV 내보내기.
- **완료 조건**: Mock 서버 기반 `cloud-grading-*.test.cjs` 통과, `withOfficialGrading` 경계 및 `limited` 승인 테스트 통과, `npm test`, `npm run build:ui` 통과.

### 3.4 Phase 6D — 무결성·채점 신뢰성·보안 검증
- 학생 `reported_score`·클라이언트 시계 조작 시 공식 성적 미반영 및 서버 마감 판정 검증.
- 비공개 테스트(`visibility='hidden'`)·비공개 자료(`private_material`/`test`/`publication_private`) 학생 응답·R2 다운로드 완전 차단 검증.
- 다중 파일·제출 후 수정 분리·SHA-256 중복 생략 교차 학생 격리 검증.
- 교사 PC `ClassTimeSandbox.exe` AppContainer / `withExternalGrading` 제한 격리 승인 검증 및 `core/learning.cjs`·`core/gradebook.cjs` Student/Editor 양방향 회귀 테스트.

### 3.5 Phase 6E — 최종 통합, 원격 dev 배포 및 E2E 품질 검증
- `6A → 6B → 6C → 6D` 순차 병합 및 공유 파일 충돌 해결, 원격 dev Supabase 마이그레이션 적용 및 `classtime-api-dev` 배포.
- **실제 원격 E2E 검증 (최소 18개 시나리오)**:
  1. 학생 코드 작성 → 디바운스 자동 저장(변경 파일만 R2 업로드)
  2. 동일 계정 2번째 PC에서 수업 열기 → 진도·코드 이어가기
  3. 두 PC 동시 수정 충돌(`409`) → 로컬 유지 / 클라우드 적용(스냅샷 백업) 검증
  4. 오프라인 상태 풀이·정답 확인·제출 → 큐 적재 → 온라인 재연결 자동 재전송(멱등키 중복 방지)
  5. 교사 수업 재게시(업데이트) 후 학생 동기화 시 기존 풀이 코드·진도 보존
  6. 다중 파일 프로젝트(학생 추가 파일/폴더 포함) 제출 및 교사 측 동일 구조 복원·열람
  7. 문제별 제출 및 수업 전체 일괄 제출 + `.classresult` 로컬 백업 생성
  8. 제출 후 학생 코드 추가 수정 시 이미 제출된 공식 제출본 불변 유지
  9. 동일 `Idempotency-Key` 중복 제출 멱등 응답(`200`) 검증
  10. 마감 경과 후 제출 차단(`403`) → 교사 재제출 요청 생성 → 학생 재제출 성공 및 요청 자동 종료
  11. 정답 확인 횟수 소진(`422`) 및 `exhaustion_action='practice'` 연습 모드 전환
  12. 교사 제출 목록 검색·필터(미제출/제출완료/채점대기/채점완료)·정렬
  13. 교사 PC 로컬 공식 채점(`withOfficialGrading` + `verifySubmission`) → `grading_runs`·`grades` 기록
  14. 교사 일괄 재채점(`:batch`) + 진행률 + `limited` 외부 채점 확인 흐름
  15. 교사 수동 성적 수정(사유+감사로그), 줄 단위 피드백, 공지사항 작성·철회·학생 조회
  16. 학생 제출 상세 조회 시 `hidden` 테스트 결과 완전 제외 및 타 학생/타 교사 교차 접근 차단(`403`/`404`)
  17. 무료 플랜 제한(`student_history_days=0`, 3GB 저장 용량 초과) vs Pro/Edu 코드 이력 검증
  18. 기존 오프라인 `.classtime`/`.classresult` 및 Phase 1~5 전체 회귀 통과
- 완료 후 `docs/backend/REMOTE_DEPLOYMENT_PHASE_6E.md` 작성, Skills·DB 문서 동기화, `npm.cmd run agent:check` 통과.

---

## 4. 보류 사항 및 사용자 확인 필요 항목

- **기존 보류 유지 (Issue #118)**: Resend 도메인(REL-02), 외부 메일 수신(REL-01), 설치본 `DEFAULT_ENDPOINTS`(REL-03), R2 정리·prod SMTP(REL-04), 결제(Phase 8), 운영 배포(Phase 10).
- **신규 Secret / 유료 리소스 불필요**: Phase 6은 기존 `SUPABASE_SECRET_KEY`, `CLASSTIME_STORAGE`, `JOIN_CODE_HMAC_SECRET`만 사용하며 서버 실행용 유료 컨테이너를 도입하지 않는다.
- **사용자 결정 권장 사항**: (1) 제출 취소 대신 불변 재제출 덮어쓰기 모델 채택 여부, (2) 수업 단위 제출을 클라이언트 일괄 오케스트레이션으로 처리할지 여부, (3) `grading_runs.details_object_key`를 DB CHECK 기준(`grading/{submissionId}/{gradingRunId}/private/{oid}`)으로 정렬할지 여부.
