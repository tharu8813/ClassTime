# ClassTime 2.0 실제 개발 로드맵

> **2026-12-14 현재 기준:** 비공개 dev 전환 후 UI/UX 개선·최종 안정화 단계다. 순서는 [UI_UX_STABILIZATION_PLAN.md](UI_UX_STABILIZATION_PLAN.md)를 따른다. 개발 방식은 [AGENTS.md 8장](../../AGENTS.md#8-git과-pr)의 로컬 main 순차 개발 / 원격 PR 분리를 적용한다. 아래 순차 안정화 표는 2026-12-10 기록이며 과거 Phase별 브랜치·worktree·PR 강제 규칙을 일반 로컬 작업에 적용하지 않는다.

> **2026-12-10 기준:** [단일 교사·비공개 교육 운영 정책](../backend/PRIVATE_CLASSROOM_POLICY.md) 및 [#95](https://github.com/tharu8813/ClassTime/issues/95)가 아래 과거 공개 출시 계획보다 우선한다. 기존 Phase/파일 소유권/프롬프트는 역사적 기록으로 보존하며 대기 표시나 병렬 작업 지시를 현재 상태로 사용하지 않는다. 최신 실제 상태는 [CURRENT_DEVELOPMENT_STATUS.md](CURRENT_DEVELOPMENT_STATUS.md) 참조.

## 현재 순차 안정화 계획

| 순서 | 범위 | 추적 |
|---|---|---|
| 1 | 기존 PR 통합과 문서 정리 | #155, #154, #156, #95 |
| 2 | 단일 교사 및 학생 승인, 기존 강의 구조 재사용 검토/최소 구현 | #140, #142 |
| 3 | 인증·이메일 및 dev 배포 검증(별도 승인) | #105, #118 |
| 4 | Windows GUI, 동기화·보안·백업·오프라인 회귀 | #143 |
| 5 | 홈페이지/사용자 안내, 개인정보 정책, 설치본 | #144, #145 |
| 6 | 승인된 비공개 사용 및 유지보수 | #107 |

장기 보류: #101, #106, #108. 아래 원래 로드맵은 현재 실행 지시가 아니다.

## 과거 Phase 계획 (2026-12-09 기록)

> 최초 작성 2026-12-08 · **2026-12-09 전략 개편**: 구독제·결제(기존 Phase 8)를 추후 버전으로 보류하고, **로그인 기반 무료 온라인 서비스 우선 출시** 기준으로 Phase 7~10을 재구성했다.  
> 기준 문서: [BACKEND_ARCHITECTURE.md](../backend/BACKEND_ARCHITECTURE.md) · [FREE_LAUNCH_POLICY.md](../backend/FREE_LAUNCH_POLICY.md) · [BILLING_DEFERMENT.md](../backend/BILLING_DEFERMENT.md) · [API_CONTRACT.md](../backend/API_CONTRACT.md)  
> 현황 및 인수인계: [CURRENT_DEVELOPMENT_STATUS.md](CURRENT_DEVELOPMENT_STATUS.md) · [DEVELOPMENT_HANDOFF.md](DEVELOPMENT_HANDOFF.md) · [LOCAL_WORK_RECOVERY_2026-12-09.md](LOCAL_WORK_RECOVERY_2026-12-09.md)  
> 각 Phase의 에이전트 전달 프롬프트: [prompts/](prompts/README.md). 상태가 바뀌면 이 표를 같은 PR에서 고친다.

---

## 1. 한눈에 보기

| Phase | 이름 | 선행 | 병렬 가능 | 상태 |
|---|---|---|---|---|
| 1 | Worker 기반·인증 계약 | Auth 설정 확인 | 2A·2B와 병렬 | 완료 (Phase 3.5 원격 배포) |
| 2A | 데스크톱 클라우드 기반(로그인·세션·IPC) | 계약 고정 | 1·2B와 병렬 | 완료 (Phase 3.5 E2E 검증) |
| 2B | 웹 계정 페이지(메일 링크·재설정) | 웹 도메인 결정 | 1·2A와 병렬 | 완료 (dev Pages 배포) |
| 3 | DB 접근 계층·계정/권한 API | 1, secret 키 | – | 완료 (Phase 3.5 원격 배포) |
| 4A | 저장소(R2 업로드·다운로드) 및 워크스페이스 API | 3 | 4B·4C와 병렬 | 완료 (Phase 4D 원격 배포) |
| 4B | 교육기관·구성원·초대 (및 동기화 엔진) | 3 | 4A·4C와 병렬 | 동기화 엔진 완료(4D) · **기관 UI 출시 이후 보류** (`#101`) |
| 4C | 클라우드 워크스페이스 초안 동기화·교사 UI | 3, 2A, 4A 계약 | 4A·4B와 병렬 | 완료 (Phase 4D 원격 E2E 검증) |
| 5 | 온라인 게시·입장 코드·수강 (5A·5B·5C·5D) | 4A, 4C | 5A~5C 병렬 | 완료 ([Phase 5D 기록](../backend/REMOTE_DEPLOYMENT_PHASE_5D.md)) |
| 6 | 온라인 학습·제출·교사 재채점 (6A·6B·6C·6D·6E) | 5 | 6A~6D 병렬 | 완료 ([Phase 6E 기록](../backend/REMOTE_DEPLOYMENT_PHASE_6E.md), dev E2E 18/18) |
| **7A** | **필수 이메일 발송(outbox·Cron·웹훅, 구독 메일 제외)** | 3, 6E | **7B·8A·8B·8C·9B와 병렬** | **대기** (출시 필수) |
| **7B** | **계정 관리·개인정보·회원 탈퇴 요청** | 2B, 3 | **7A·8A·8B·8C·9B와 병렬** | **대기** (출시 필수) |
| **8A** | **무료 공개 정책·사용량 제한·구독 UI 비활성화** | 6E, 정책 수치 결정 | **7A·7B·8B·8C·9B와 병렬** | **대기** (출시 필수) |
| **8B** | **Phase 6 후속 개선·충돌 해결·공지 UI·안정화** | 6E (`java-shim` 분리) | **7A·7B·8A·8C·9B와 병렬** | **대기** (출시 필수) |
| **8C** | **최소 관리자·운영 모니터링·고객 문의** | 3, 6E | **7A·7B·8A·8B·9B와 병렬** | **대기** (출시 필수) |
| **9A** | **Windows GUI E2E·오프라인 회귀·네트워크 안정성** | 8A, 8B | **9B와 병렬** | **대기** (출시 필수) |
| **9B** | **홈페이지 개선·사용자 가이드·FAQ·법률 문서** | 정책·법률 문구 결정 | **7~9A와 병렬** | **대기** (출시 필수) |
| **9C** | **Windows 설치본·기본 엔드포인트·업데이트 준비** | 8A, 8B | 9A·9B 직후 | **대기** (출시 필수) |
| **10** | **운영 환경 구축 및 무료 온라인 실제 배포** | 7~9C, 외부 서비스 설정 | – | **결정·설정 대기** (출시 필수) |
| **추후** | **구독제 및 결제 시스템 (기존 Phase 8)** | 출시 후 피드백, PG 결정 | – | **보류 (`#106`)** |

```
[Phase 1~6E 완료]
       │
       ├──▶ 7A (필수 이메일) ──────────────────────┐
       ├──▶ 7B (계정·탈퇴·개인정보) ───────────────┤
       ├──▶ 8A (무료 공개 정책·구독 UI 숨김) ───────┼──▶ 9A (GUI E2E·회귀) ──┐
       ├──▶ 8B (Phase 6 후속·충돌·공지 UI) ────────┤                         ├──▶ 9C (설치본·엔드포인트) ──▶ 10 (prod 배포)
       ├──▶ 8C (최소 관리자·모니터링·문의) ─────────┤                         │
       └──▶ 9B (홈페이지·가이드·FAQ·법률) ─────────┴─────────────────────────┘

[완료] fix/java-home-javapath-shim (Oracle javapath JDK 탐색 오류, PR #147 병합 완료)
[출시 이후 보류] Phase 4B 기관 관리 UI (#101) · 기존 Phase 8 구독/결제 (#106)
```

---

## 2. 과거 병렬 Phase 공통 규칙·파일 소유권·PR 병합 순서 (역사적 기록)

이 절의 별도 브랜치·worktree 지침은 이전 병렬 Phase 계획을 설명하는 기록이다. 현재 로컬 개발에는 적용하지 않으며 현재 규칙은 [AGENTS.md](../../AGENTS.md) 8장을 따른다.

- 브랜치·worktree 하나 = 하위 Phase 하나. 이름 `feat/<phase>-<주제>` 또는 `docs/<주제>`. `main` 직접 커밋 금지.
- **담당 디렉터리 밖을 고치지 않는다.** 특히 별도 세션에서 진행 중인 `fix/java-home-javapath-shim`(`core/java-engine.cjs`, `core/runtime/java-home.cjs`, `core/grading-environment.cjs`, `core/runtime/adapters/java.cjs`, `core/external-ide/adapters/eclipse.cjs`)은 절대 건드리지 않는다.
- API 구현 시 `openapi.yaml`의 해당 경로 `x-status: implemented`, `API_CONTRACT.md` 갱신, 계약 테스트 통과.
- 원격 변경(마이그레이션 적용, secret 등록, 배포, R2 쓰기, 메일 발송, DNS)은 하지 않는다. 필요하면 멈추고 사용자에게 요청한다.
- 완료 보고는 `AGENTS.md` 10장 형식.

### 2.1 Phase 7~9 공유 파일 및 소유권 매트릭스

| 파일 / 디렉터리 | 소유 Phase | 다른 Phase가 할 수 있는 일 |
|---|---|---|
| `workers/api/src/email/**`, `workers/api/src/jobs/**`, `routes/webhooks-resend.ts` | **7A** | 다른 Phase는 `jobs` 레지스트리에 정리/집계 작업 등록 요청만 |
| `workers/api/src/routes/me.ts` (탈퇴·개인정보), `web/account/privacy/**` | **7B** | 다른 Phase 변경 금지 |
| `workers/api/src/services/entitlements.ts`, `routes/billing-trial.ts`, `src/shared/cloud-account.mjs`(구독 UI 숨김) | **8A** | 다른 Phase 변경 금지 |
| `src/shared/cloud-learning-sync.mjs` / 충돌 다이얼로그, `src/shared/cloud-grading-ui.mjs`(공지 작성) | **8B** | 다른 Phase 변경 금지 (`core/java-engine.cjs` 등 Java 엔진 접촉 금지) |
| `workers/api/src/routes/service-status.ts`, `routes/support.ts`, `routes/admin.ts`, `web/admin/**` | **8C** | 다른 Phase 변경 금지 |
| `tests/e2e/**` (GUI E2E), `tests/offline-workflow.test.cjs` | **9A** | 다른 Phase는 단위 테스트만 자기 영역에 추가 |
| `site/**`, `docs/user-guide/**`, `web/account/legal/**` | **9B** | 다른 Phase 변경 금지 |
| `electron/cloud/config.cjs`, `scripts/package-windows.cjs`, `config/electron-builder.cjs` | **9C** | Phase 10은 운영 값 적용만 |
| `docs/backend/openapi.yaml`, `packages/api-contract/src/errors.ts`, `workers/api/src/index.ts`, `workers/api/src/db/errors.ts` | 각 Phase 추가만 | 자기 경로·오류 코드·라우트 한 줄 추가만(기존 구조 변경 금지) |
| `supabase/migrations/` | 각 Phase | 새 타임스탬프 파일만 추가(기존 파일 수정 금지) |

### 2.2 권장 PR 병합 순서

1. **Wave 1 (최대 6개 세션 완전 병렬)**: `7A`, `7B`, `8A`, `8B`, `8C`, `9B` (파일 소유권이 겹치지 않음; `openapi.yaml`/`index.ts` 충돌 시 후순위 PR이 rebase)
   - 권장 병합 순서: `8A` → `7A` → `7B` → `8B` → `8C` → `9B`
2. **Wave 2 (Wave 1 통합 후)**: `9A` (GUI E2E·전체 회귀)
3. **Wave 3 (9A 통과 후)**: `9C` (Windows 설치본·엔드포인트 주입 준비)
4. **Wave 4 (사용자 외부 설정 완료 후)**: `10` (prod 환경 구축·마이그레이션·배포·릴리스)

---

## 3. Phase 7~10 상세 (무료 온라인 출시 기준)

### Phase 7A — 필수 이메일 발송 (`email_deliveries` outbox·Cron·Resend 웹훅)
- **목표**: 무료 온라인 운영에 필요한 필수 이메일(가입 인증·재설정 연계, 계정 보안 알림, 서비스 공지, 수업 핵심 알림) outbox 처리 및 재시도·웹훅 구현. 구독/결제 메일은 제외.
- **담당**: `workers/api/src/email/**`, `workers/api/src/jobs/**`, `workers/api/src/routes/webhooks-resend.ts`, 마이그레이션 M-10, `wrangler.jsonc` `triggers.crons`, [프롬프트](prompts/PHASE_7A_ESSENTIAL_EMAIL.md).

### Phase 7B — 계정 관리·개인정보·회원 탈퇴 요청
- **목표**: `POST /v1/me/deletion-request`, `GET /v1/me/privacy-requests`, 웹 계정 페이지 탈퇴/개인정보 관리 화면 및 안내 구현.
- **담당**: `workers/api/src/routes/privacy.ts` (또는 `me.ts` 확장), `workers/api/src/db/privacy.ts`, `web/account/privacy/**`, `web/account/profile/**`, [프롬프트](prompts/PHASE_7B_ACCOUNT_PRIVACY.md).

### Phase 8A — 무료 공개 정책·사용량 제한·구독 UI 비활성화
- **목표**: `free_launch_mode` 서버 정책 오버라이드, 무료 공개 사용량 한도(사용자·워크스페이스·게시·학생·파일 크기) 강제, `trial:claim` 비활성화, 데스크톱·웹 구독/결제/업그레이드 UI 숨김 및 무료 공개 배너 표시.
- **담당**: `supabase/migrations/`(무료 공개 정책), `workers/api/src/services/entitlements.ts`, `routes/billing-trial.ts`, `src/shared/cloud-account.mjs`, `src/shared/cloud-workspace-ui.mjs`, `web/account/**`, [프롬프트](prompts/PHASE_8A_FREE_LAUNCH_POLICY.md).

### Phase 8B — Phase 6 후속 개선·충돌 해결·공지 UI·안정화
- **목표**: Student 다중 문제 충돌 해결 UI 개선, Editor 수업 공지 작성·관리 UI, 마감 변경 지각 판정 정책 반영, 네트워크 단절·재연결 안정화. (**주의**: `fix/java-home-javapath-shim` 작업 파일 접촉 금지)
- **담당**: `src/shared/cloud-learning-*`, `src/shared/cloud-grading-*`, `electron/cloud/learning/*`, `electron/cloud/grading/*`, [프롬프트](prompts/PHASE_8B_PHASE6_FOLLOWUP_STABILIZATION.md).

### Phase 8C — 최소 관리자·운영 모니터링·고객 문의
- **목표**: 1인 개발자 운영에 필수적인 서비스 상태(`GET /v1/service-status`), 사용량 집계(`service_usage_samples`), 지원 티켓/고객 문의(`POST /v1/support/tickets`), 최소 운영 API(`admin/incidents`, `admin/flags`, `admin/privacy-requests`) 구현.
- **담당**: `workers/api/src/routes/{service-status,support,admin}.ts`, `workers/api/src/services/{usage,support,admin}.ts`, `web/account/support/**`, `web/admin/**`(최소 운영 화면), [프롬프트](prompts/PHASE_8C_ADMIN_OPERATIONS_MINIMAL.md).

### Phase 9A — Windows GUI E2E·오프라인 회귀·네트워크 안정성 검증
- **목표**: 실제 Electron 교사/학생 앱 GUI E2E 검증, 오프라인 모드 전체 회귀 검증(비로그인 포함), 네트워크 단절·재연결 복구 검증.
- **담당**: `tests/e2e/**`, `tests/offline-workflow.test.cjs`, `scripts/` E2E 러너, [프롬프트](prompts/PHASE_9A_QA_GUI_E2E_REGRESSION.md).

### Phase 9B — 홈페이지 개선·사용자 가이드·FAQ·법률 문서
- **목표**: ClassTime 2.0 온라인 기능 반영 홈페이지(`site/`) 개편, 교사/학생 가이드 및 FAQ, 개인정보 처리방침·이용약관·미성년자 보호 안내 페이지 작성.
- **담당**: `site/**`, `docs/user-guide/**`, `web/account/legal/**`, [프롬프트](prompts/PHASE_9B_SITE_DOCS_LEGAL_SUPPORT.md).

### Phase 9C — Windows 설치본·기본 엔드포인트·업데이트 준비
- **목표**: `electron/cloud/config.cjs` `DEFAULT_ENDPOINTS` 빌드 주입/검증, Windows 설치 프로그램 패키징 검증(`scripts/package-windows.cjs`), 자동 업데이트 채널 점검.
- **담당**: `electron/cloud/config.cjs`, `scripts/package-windows.cjs`, `scripts/verify-package-security.cjs`, `config/electron-builder.cjs`, [프롬프트](prompts/PHASE_9C_RELEASE_PACKAGING_ENDPOINTS.md).

### Phase 10 — 운영 환경 구축 및 무료 온라인 실제 배포
- **목표**: prod Supabase/Worker/R2/Pages 환경 분리 구축, prod 마이그레이션 적용, Resend/Custom SMTP 및 도메인 연결 확인, 백업·복구 훈련, `DEFAULT_ENDPOINTS` 활성화 및 Windows 설치본 릴리스. [프롬프트](prompts/PHASE_10_PRODUCTION_RELEASE.md).

---

## 4. 사용자 결정 사항

### 4.1 무료 온라인 출시 전 필수 결정

| 결정 | 막는 Phase | 비고 |
|---|---|---|
| 무료 공개 사용량 제한 최종 수치 (용량·게시 수·학생 수·보존 기간) | **8A** | [FREE_LAUNCH_POLICY.md](../backend/FREE_LAUNCH_POLICY.md) 5.1 권장안/대안 참고 |
| 마감 변경 시 지각 판정 정책 (제출 시점 스냅샷 vs 현재 마감 기준) | **8B** | 현재는 현재 마감 기준 |
| 개인정보 처리방침·이용약관·만 14세 미만 보호·데이터 보존 기간 문구 | **7B, 9B** | 학생 온라인 가입 공개 필수 |
| 서비스 도메인 확보·DNS 설정·Resend 도메인 검증·Custom SMTP | **7A(실발송), 10** | [RELEASE_READINESS_TRACKING.md](../backend/RELEASE_READINESS_TRACKING.md) 2장 |
| 운영 Supabase 요금제(Free vs Pro) 및 백업 방식 | **10** | 실운영 시 Pro($25/월) 권장 |

### 4.2 추후 구독제 도입 시 결정 (현재 보류)

| 결정 | 막는 Phase |
|---|---|
| 결제 대행사(PG) 선정 및 사업자 계약 | 추후 Phase 8 (`#106`) |
| 유료 전환 유예 기간, 환불 정책, 기간 중 추가 상품 변경 정책 | 추후 Phase 8 (`#106`) |
| 교육기관(학교/학원) 관리 UI 및 좌석 승인 정책 | 출시 이후 Phase 4B (`#101`) |
