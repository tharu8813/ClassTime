# ClassTime 2.0 GitHub 기반 개발 인수인계 가이드

> 기준일: 2026-12-09 · 기준 저장소: `https://github.com/tharu8813/ClassTime` (`PUBLIC`, 기본 브랜치 `main`)  
> 이 문서는 Claude, ChatGPT, Codex 등 어떤 AI 개발 세션에서도 **로컬 대화 기록 없이** GitHub 저장소만 보고 작업을 이어갈 수 있도록 작성된 단일 인수인계 기준입니다.

---

## 1. 핵심 기준 요약

- **최신 `main` 커밋**: `015471e` (`Merge pull request #147 from tharu8813/fix/java-home-javapath-shim`, 2026-12-09 병합)
- **현재 구현 완료 범위**: Phase 1~6E 전체(온라인 계정·워크스페이스 동기화·수업 게시·학생 입장·학습·제출·교사 공식 재채점·성적표). 원격 `dev` API E2E 18/18 통과.
- **출시 전략**: 로그인 기반 **무료 온라인 버전 우선 출시**([FREE_LAUNCH_POLICY.md](../backend/FREE_LAUNCH_POLICY.md)). 구독·결제(`#106`) 및 기관 UI(`#101`)는 출시 이후로 보류하되 기존 DB 스키마·코드는 유지([BILLING_DEFERMENT.md](../backend/BILLING_DEFERMENT.md)).
- **상세 현황 문서**: [CURRENT_DEVELOPMENT_STATUS.md](CURRENT_DEVELOPMENT_STATUS.md) · [LOCAL_WORK_RECOVERY_2026-12-09.md](LOCAL_WORK_RECOVERY_2026-12-09.md) · [RELEASE_READINESS_TRACKING.md](../backend/RELEASE_READINESS_TRACKING.md)

---

## 2. 열린 PR 및 브랜치·백업 현황

### 2.1 열린 PR

- 현재 열린 PR 없음 (Draft PR [#147](https://github.com/tharu8813/ClassTime/pull/147) `fix/java-home-javapath-shim`은 `WinSta0\exebox-*` 원인 문서화 및 CI 전체 통과 후 `015471e`로 `main` 병합 완료, `REL-09` 해결).

### 2.2 원격 브랜치 및 백업 브랜치 현황

- **원격 브랜치**: `origin/main`, `origin/fix/java-home-javapath-shim`
- **신규 `backup/*` 브랜치**: **0개** (생성 불필요)
  - 2026-12-09 전수 조사 결과, 로컬 루트 `main`과 `phase6a`~`phase6d` worktree에 남아 있던 모든 변경은 이미 `origin/main`에 동일하게 반영되었거나(Phase 4B PR #117 / Phase 6E PR #137), 상위 통합 PR(Phase 6E)에서 수정·대체된 과거 초안임을 파일 단위로 검증했다.
  - 유일한 미병합 유효 작업은 이미 원격에 푸시되어 있던 `fix/java-home-javapath-shim` (`133fce4`)이며, Draft PR #147로 연결했다. 상세 근거는 [LOCAL_WORK_RECOVERY_2026-12-09.md](LOCAL_WORK_RECOVERY_2026-12-09.md) 참조.

---

## 3. 열린 GitHub 이슈 현황 (18개)

### 3.1 무료 온라인 출시 필수 (`release-blocker`)

| 이슈 | Phase | 제목 | 비고 |
|---|---|---|---|
| `#105`, `#138`, `#139` | Phase 7 / 7A / 7B | 필수 이메일 발송·계정 관리·개인정보·회원 탈퇴 요청 | 7A는 `REL-01`/`REL-02`(Resend 도메인)와 연계 |
| `#140` | Phase 8A | 무료 공개 정책·사용량 제한·구독 UI 비활성화 | 한도 수치 사용자 결정 필요 |
| `#141` | Phase 8B | Phase 6 후속 개선·충돌 해결·공지 UI·안정화 | `REL-10`, `REL-11`, `REL-12` (`java-shim`은 PR #147 분리) |
| `#142` | Phase 8C | 최소 관리자·운영 모니터링·고객 문의 | `REL-06`, `REL-14` |
| `#107`, `#143`, `#144`, `#145` | Phase 9 / 9A / 9B / 9C | GUI E2E·오프라인 회귀, 홈페이지·가이드·법률, 설치본·기본 엔드포인트 | `REL-03`, `REL-08`, `REL-13`, `REL-14` |
| `#108` | Phase 10 | 무료 온라인 운영 환경 구축 및 실제 배포 | `REL-05`, `REL-06`, 사용자 결정·외부 설정 완료 후 진행 |
| `#118` | 추적 | 외부 메일 수신·Resend 도메인·설치본 기본 엔드포인트 추적 | – |
| `#95` | 전체 | 전체 개발 로드맵 및 Phase 진행 관리 | – |

### 3.2 출시 이후 보류 (`deferred` / `post-launch`)

- `#106`: 결제 어댑터·구독 시스템 (기존 Phase 8 보류)
- `#101`: 교육기관·구성원·초대 UI (Phase 4B 기관 UI 보류)

### 3.3 이미 완료되어 정리된 이슈

- `#100` (Phase 4A R2 저장소), `#102` (Phase 4C 워크스페이스 동기화), `#103` (Phase 5 온라인 게시·수강) — 각각 PR #119, #130으로 완료되었으며, 이슈 종료(`CLOSED`) 정리 완료. (`#141`은 `REL-09` 해결 코멘트 후 나머지 항목을 위해 `OPEN` 유지)

---

## 4. 개발 환경 설정 및 검증 명령

### 4.1 기본 요구 사항 및 로컬 검증

- **런타임**: Node.js 22+ (Windows 11 x64 기준; Electron 데스크톱 + Vite + `node:test` + `node:sqlite`)
- **주요 명령** (Windows PowerShell에서는 `npm.cmd` 사용 권장):
  - 전체 테스트: `npm.cmd test`
  - UI 빌드 검증: `npm.cmd run build:ui`
  - 에이전트/Skills/문서 링크 검사: `npm.cmd run agent:check`
  - 변경 파일 기준 Skills 동기화 확인: `node scripts/classtime-skills.cjs sync`
  - Worker 단위/계약 테스트: `npm.cmd test --prefix workers/api`
  - 클라우드 환경 점검(읽기 전용): `node scripts/backend-env.cjs --json`

### 4.2 로컬 환경 한계 및 주의사항

- **Docker / WSL2 미설치 환경**: 로컬 `supabase start` 및 `workers/api` 통합 테스트(`CLASSTIME_INTEGRATION=1`, 8개)는 Docker가 없으면 건너뛴다(CI `worker-db-integration.yml`에서 실행).
- **GCC/G++ 미설치 환경**: C/C++ 네이티브 런타임 테스트는 `CLASSTIME_TEST_GCC`가 없으면 건너뛴다.
- **Windows 격리 데스크톱(`WinSta0\exebox-*`) 환경**: 에이전트 셸이 `WinSta0\Default`가 아닌 격리 데스크톱에서 실행되면 `AppContainer`/`Low Integrity` 샌드박스 테스트(`tests/offline-workflow.test.cjs`, `tests/windows-sandbox.test.cjs`)가 데스크톱 DACL 차단(`0xC0000142` / `0x8007045A`)으로 실패할 수 있다. 샌드박스 보안을 약화하거나 테스트를 `skip`하지 말고 일반 Windows 데스크톱(`WinSta0\Default`) 또는 GitHub Actions `windows-latest` CI에서 검증한다(상세: `.agents/skills/classtime-testing/SKILL.md`).
- **원격 `dev` 연결용 환경 변수 이름** (실제 키/비밀값은 저장소 밖 로컬 환경에만 보관):
  - `CLASSTIME_SUPABASE_URL`
  - `CLASSTIME_SUPABASE_PUBLISHABLE_KEY`
  - `CLASSTIME_API_URL`
  - `CLASSTIME_ACCOUNT_WEB_URL`

---

## 5. 다음 작업 우선순위 및 병렬 개발 가이드

1. **병렬 개발 가능 Phase (Phase 6E 및 PR #147 이후 동시 진행 가능)**:
   - **Phase 7A** (`#138`): 필수 이메일 outbox·Cron·Resend 웹훅 (프롬프트: [PHASE_7A_ESSENTIAL_EMAIL.md](prompts/PHASE_7A_ESSENTIAL_EMAIL.md))
   - **Phase 7B** (`#139`): 계정 관리·개인정보·회원 탈퇴 요청 (프롬프트: [PHASE_7B_ACCOUNT_PRIVACY.md](prompts/PHASE_7B_ACCOUNT_PRIVACY.md))
   - **Phase 8A** (`#140`): 무료 공개 정책·사용량 제한·구독 UI 비활성화 (프롬프트: [PHASE_8A_FREE_LAUNCH_POLICY.md](prompts/PHASE_8A_FREE_LAUNCH_POLICY.md))
   - **Phase 8B** (`#141`): 다중 충돌 UI·공지 작성 UI·지각 판정·안정화 (프롬프트: [PHASE_8B_PHASE6_FOLLOWUP_STABILIZATION.md](prompts/PHASE_8B_PHASE6_FOLLOWUP_STABILIZATION.md))
   - **Phase 8C** (`#142`): 최소 관리자·운영 모니터링·고객 문의 (프롬프트: [PHASE_8C_ADMIN_OPERATIONS_MINIMAL.md](prompts/PHASE_8C_ADMIN_OPERATIONS_MINIMAL.md))
   - **Phase 9B** (`#144`): 홈페이지·사용자 가이드·FAQ·법률 문서 (프롬프트: [PHASE_9B_SITE_DOCS_LEGAL_SUPPORT.md](prompts/PHASE_9B_SITE_DOCS_LEGAL_SUPPORT.md))
   - 병렬 작업 시 반드시 [CLASSTIME_2_DEVELOPMENT.md](CLASSTIME_2_DEVELOPMENT.md) 2.1장의 **파일 소유권 매트릭스**를 준수해 충돌을 방지한다.
3. **후속 순차 단계**: Phase 8A·8B 완료 후 **Phase 9A**(`#143`, GUI E2E·회귀) → **Phase 9C**(`#145`, Windows 설치본·기본 엔드포인트) → **Phase 10**(`#108`, `prod` 인프라 구축·배포).

---

## 6. 주의해야 할 파일 및 시스템

- `electron/ipc-security.cjs` & `electron/preload.cjs`: 학생/교사 IPC 역할 경계. 교사 전용 데이터나 채널을 학생 렌더러에 노출하면 안 된다.
- `core/atomic-file.cjs`: 로컬 `.classtime`, `.classworkspace`, `.classresult` 저장은 반드시 원자적 쓰기를 사용한다.
- `electron/cloud/config.cjs`: `DEFAULT_ENDPOINTS`는 Phase 9C/10 전까지 빈 문자열을 유지한다. `sb_secret_` 키를 데스크톱 앱에 넣지 않는다.
- `supabase/migrations/`: 이미 적용된 50개 마이그레이션 파일은 절대 수정하지 않는다. 새 변경은 새 타임스탬프 마이그레이션으로만 추가하며, `supabase/migration-manifest.json`과 동기화한다.
- `plans`, `plan_features`, `billing_entitlements`: 무료 공개 정책을 위해 원본 카탈로그 시드나 결제 테이블을 수정·삭제하지 말고 `free_launch_mode` 오버라이드 계층으로 처리한다.
- **원격 변경 제한**: Supabase 원격 DDL/DML, Worker 배포, R2 삭제, Resend 발송, DNS/Secret 변경은 사용자 명시적 승인 없이 실행하지 않는다([AGENT_PERMISSIONS.md](../AGENT_PERMISSIONS.md)).

---

## 7. 다음 AI 개발 세션용 인수인계 프롬프트

아래 프롬프트를 새 세션(Claude, ChatGPT, Codex 등)에 그대로 전달하면 GitHub 기준으로 바로 작업을 이어갈 수 있다.

```text
ClassTime 2.0(https://github.com/tharu8813/ClassTime) 개발을 이어서 진행해줘.
먼저 저장소의 AGENTS.md, docs/roadmaps/CURRENT_DEVELOPMENT_STATUS.md, docs/roadmaps/DEVELOPMENT_HANDOFF.md, docs/roadmaps/CLASSTIME_2_DEVELOPMENT.md를 읽고 최신 main 기준으로 현재 상태를 파악해.

현재 기준:
- Phase 1~6E 구현 및 dev 원격 E2E 검증 완료, 무료 온라인 우선 출시 전략 확정(PR #146), Oracle `javapath` shim JDK 탐색 수정 병합 완료(PR #147).
- 구독·결제(#106) 및 기관 관리 UI(#101)는 출시 이후 보류(기존 DB 스키마·코드 삭제 금지).
- 이후 출시 필수 작업은 Phase 7A(#138), 7B(#139), 8A(#140), 8B(#141), 8C(#142), 9B(#144)이며 파일 소유권 매트릭스를 지키면 병렬 개발 가능.

[여기에 이번 세션에서 진행할 구체적 작업(예: Phase 7A 구현 등)을 입력]
작업 규칙: main 직접 커밋 금지, 별도 worktree/브랜치 사용, 원격 서비스 변경 전 사용자 승인 필수, 완료 후 npm.cmd run agent:check 및 관련 테스트 검증.
```
