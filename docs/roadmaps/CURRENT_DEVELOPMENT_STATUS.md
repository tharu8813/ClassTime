# ClassTime 2.0 현재 개발 현황 (GitHub 기준)

> 기준일: 2026-12-09 · 기준 브랜치: `origin/main` (`015471e`, PR #147)  
> 관련 문서: [DEVELOPMENT_HANDOFF.md](DEVELOPMENT_HANDOFF.md) · [LOCAL_WORK_RECOVERY_2026-12-09.md](LOCAL_WORK_RECOVERY_2026-12-09.md) · [CLASSTIME_2_DEVELOPMENT.md](CLASSTIME_2_DEVELOPMENT.md) · [RELEASE_READINESS_TRACKING.md](../backend/RELEASE_READINESS_TRACKING.md)

---

## 1. 현재 프로젝트 목표 및 출시 전략

- **출시 전략**: ClassTime 2.0은 **로그인 기반 무료 온라인 서비스**를 먼저 출시한다([FREE_LAUNCH_POLICY.md](../backend/FREE_LAUNCH_POLICY.md)).
- **보류 정책**: 구독제, 정기 결제, 유료 상품 구매 기능(기존 Phase 8, `#106`)과 교육기관 관리 UI(Phase 4B UI, `#101`)는 출시 이후 버전으로 보류한다. 이미 구축된 Supabase 요금제·구독·결제 테이블 및 `billing_entitlements` 뷰는 삭제·훼손하지 않고 유지한다([BILLING_DEFERMENT.md](../backend/BILLING_DEFERMENT.md)).
- **최신 `main` 커밋**: `015471e` (`Merge pull request #147 from tharu8813/fix/java-home-javapath-shim`, 2026-12-09 병합)
  - Phase 6E 통합·원격 E2E 검증 완료(`5f9b06d`, PR #137), 무료 온라인 출시 전략 문서(`2d3286a`, PR #146), 인수인계 문서(`e3a56ca`, PR #148), Oracle `javapath` shim JDK 탐색 수정(`015471e`, PR #147)이 `main`에 반영되었다.

---

## 2. 영역별 전체 개발 현황

상태 구분 기준:
`완료 및 원격 검증 완료` · `구현 완료 및 main 병합` · `구현 완료 및 PR 검증 대기` · `개발 중` · `개발 준비 완료` · `미착수` · `출시 이후 보류` · `확인 필요`

| 영역 | 현재 상태 | 근거 및 세부 내용 |
|---|---|---|
| **Phase 1~6 완료 상태** | **완료 및 원격 검증 완료** | Phase 1~3.5(PR #109~#113), Phase 4A~4D(PR #114~#117, #119), Phase 5A~5D(PR #125~#130), Phase 6A~6E(PR #136, #137) 모두 `main` 병합 및 원격 `dev` 검증 완료(Phase 6E 원격 API E2E 18/18 통과). 단, Phase 4B의 교육기관 UI(`#101`)는 출시 이후 보류. |
| **Phase 7 이후 개발 계획** | **개발 준비 완료** | PR #146으로 Phase 7A·7B·8A·8B·8C·9A·9B·9C·10 로드맵, 파일 소유권 매트릭스, 단계별 에이전트 프롬프트(`docs/roadmaps/prompts/PHASE_7A_*.md` ~ `PHASE_10_*.md`) 및 GitHub 이슈(`#138`~`#145`) 재구성 완료. |
| **로그인 및 회원가입** | **완료 및 원격 검증 완료** | Phase 1·2A·2B·3·3.5에서 Worker Auth API, 데스크톱 `electron/cloud/` 세션·`safeStorage`·IPC, 웹 계정 페이지(`classtime-account-dev.pages.dev`) 구현·배포·검증 완료. 단, 외부 실제 메일함 수신(Resend 도메인/Custom SMTP)은 미검증(`REL-01`, `REL-02`). |
| **클라우드 워크스페이스** | **완료 및 원격 검증 완료** | Phase 4A~4D에서 R2 저장소, DB 초안 동기화, 로컬 SQLite v5, 교사 Editor 온라인 워크스페이스 UI 구현 및 원격 `dev` E2E 검증 완료. |
| **온라인 수업 게시** | **완료 및 원격 검증 완료** | Phase 5A·5B·5D에서 불변 게시 스냅샷, 6자리 입장 코드 발급·재발급, 예약 게시·게시 해제, 교사 UI 구현 및 원격 `dev` E2E 검증 완료. |
| **학생 입장** | **완료 및 원격 검증 완료** | Phase 5C·5D에서 입장 코드 검증, 수강 신청·승인·차단, 학생 온라인 수업 열기·동기화 구현 및 원격 `dev` E2E 검증 완료. |
| **학생 학습 및 온라인 제출** | **완료 및 원격 검증 완료** | Phase 6B·6E에서 디바운스 자동 저장(변경 파일 R2 업로드), 다중 PC 이어가기, 오프라인 큐·재연결 재전송, 문제별/일괄 제출(`.classresult` 동시 생성) 구현 및 원격 E2E 통과. |
| **교사 채점 및 재채점** | **완료 및 원격 검증 완료** | Phase 6C·6E에서 교사 제출 목록·상세 열람, AppContainer 샌드박스 기반 개별/일괄 공식 재채점(`core/gradebook.cjs`), 수동 성적, 줄 단위 피드백, 재제출 요청 구현 및 원격 E2E 통과. |
| **성적 관리** | **완료 및 원격 검증 완료** | Phase 6A·6C·6E에서 서버 집계 성적표(`api.get_workspace_gradebook`), 문제별·학생별 통계, CSV 내보내기 구현 및 원격 E2E 통과. |
| **클리오 AI (Clio AI)** | **구현 완료 및 main 병합** | 데스크톱 내 사용자 개인 API / Cloudflare Workers AI 연동 구조(`core/ai/`) 유지·동작. (무료 공개 정책 기준 기존 구조 유지) |
| **필수 이메일 기능** | **개발 준비 완료** | Supabase `email_deliveries` 표와 `email_dispatch` 플래그만 존재(비활성). Worker outbox·Cron·Resend 웹훅·이메일 템플릿 구현은 Phase 7A(`#138`), Resend 도메인·Custom SMTP 연결은 사용자 설정 대기(`REL-01`, `REL-02`). |
| **무료 온라인 공개 정책** | **개발 준비 완료** | 정책 문서([FREE_LAUNCH_POLICY.md](../backend/FREE_LAUNCH_POLICY.md)) 및 프롬프트(`PHASE_8A_FREE_LAUNCH_POLICY.md`) 작성 완료, 이슈 `#140` 등록. `free_launch_mode` 서버 오버라이드, 무료 한도 수치 확정 및 구독 UI 숨김 구현은 Phase 8A 대기. |
| **구독제 및 결제 보류 상태** | **출시 이후 보류** | Supabase 카탈로그·구독·결제 테이블 및 `billing_entitlements` 뷰는 보존 중. `payment_checkout` 플래그 `false` 유지, PG 연동·구독 UI는 `#106`으로 출시 이후 보류([BILLING_DEFERMENT.md](../backend/BILLING_DEFERMENT.md)). |
| **JDK 경로 탐색 오류** | **구현 완료 및 main 병합** | `fix/java-home-javapath-shim`([PR #147](https://github.com/tharu8813/ClassTime/pull/147), `015471e`)에서 `core/runtime/java-home.cjs` 구현·`main` 병합 및 GitHub Actions CI 전체 통과(`REL-09` 해결). 이전 로컬 재검증의 `tests/offline-workflow.test.cjs:58` 실패는 로컬 에이전트 셸의 격리 데스크톱(`WinSta0\exebox-*`) DACL로 인한 `0xC0000142`로 규명되어 `.agents/skills/classtime-testing/SKILL.md`에 문서화했다. |
| **학생 동기화 충돌 처리** | **미착수** | 현재 Student 충돌 대화 상자가 첫 번째 충돌 문제만 처리하는 한계 존재([REMOTE_DEPLOYMENT_PHASE_6E.md](../backend/REMOTE_DEPLOYMENT_PHASE_6E.md) 5장). 다중 문제 일괄/순차 충돌 해결 UI는 Phase 8B(`#141`, `REL-10`) 예정. |
| **교사 공지 작성 UI** | **미착수** | Worker API·DB·학생 공지 표시만 존재하며 Editor 내 공지 작성·관리 UI는 없음. Phase 8B(`#141`, `REL-11`) 예정. |
| **실제 데스크톱 GUI 테스트** | **미착수** | 현재까지 Main 서비스 + 렌더러 단위 테스트 및 원격 API E2E만 수행. 실제 Electron 교사/학생 앱 GUI E2E, 비로그인 오프라인 회귀, 네트워크 단절/재연결 검증은 Phase 9A(`#143`, `REL-13`) 예정. |
| **운영 환경 구축** | **미착수** | 현재 `dev` 환경만 구축·배포됨(`prod` Supabase·Worker·R2·Pages·도메인·Secrets 미생성). Phase 10(`#108`, `REL-05`, `REL-06`)에서 사용자 결정·설정과 함께 구축 예정. |
| **설치 프로그램 및 배포 준비** | **미착수** | `electron/cloud/config.cjs`의 `DEFAULT_ENDPOINTS`가 의도적으로 빈 값(`''`)으로 비워져 있음. Phase 9C(`#145`, `REL-03`)에서 패키징·주입 체계 준비 후 Phase 10에서 운영 URL 활성화 및 릴리스 예정. |

---

## 3. 문서와 실제 코드/이슈 간 불일치 사항

1. **완료된 Phase의 GitHub 이슈 정리 완료**: Phase 4A(`#100`), Phase 4C(`#102`), Phase 5(`#103`) 이슈는 완료 내역을 남기고 종료 처리했다.
2. **`fix/java-home-javapath-shim` 테스트 원인 규명 및 병합 완료**: 이전 로컬 재검증에서 실패한 `tests/offline-workflow.test.cjs:58`(`run:diagnose`)은 `WinSta0\exebox-*` 격리 데스크톱 DACL 제약(`0xC0000142`)으로 확인되어 `.agents/skills/classtime-testing/SKILL.md`에 문서화했고, PR [#147](https://github.com/tharu8813/ClassTime/pull/147)은 최신 CI 전체 통과 후 `main`에 병합되었다.
3. **설치본 기본 엔드포인트**: 온라인 기능 코드(Phase 1~6E)는 모두 `main`에 병합되어 있으나, `electron/cloud/config.cjs`의 `DEFAULT_ENDPOINTS`가 빈 문자열이므로 환경 변수 주입 없이는 설치본에서 클라우드 로그인이 비활성 상태로 동작한다(의도된 보류 상태, `REL-03`).

---

## 4. 실제 클라우드 개발 환경(`dev`) 배포 상태 (2026-12-09 읽기 전용 확인)

| 구성 요소 | 대상 | 확인 상태 | 비고 |
|---|---|---|---|
| **Supabase (`dev`)** | `ubwtikzzocuusknonxwp` | **일치 / 정상** | 마이그레이션 **50개** 적용 완료(마지막 `20261209140000`). `supabase/migration-manifest.json` 50개 원본과 바이트·MD5 일치, `pending_migrations` 없음. |
| **Cloudflare Worker (`dev`)** | `classtime-api-dev.classtime.workers.dev` | **일치 / 정상** | 라이브 배포 버전 `3f51540b-bfe8-48c8-8127-2a85d5cb426d` (2026-12-09T04:32:10Z, Phase 6E 기준). 이후 `main`에는 문서 변경(PR #146)만 있어 최신 코드와 일치. |
| **Worker Health** | `GET /v1/health` | **200 OK** | `status: "ok"`, 바인딩 7개(`CLASSTIME_STORAGE`, `RESEND_API_KEY`, `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`, `RATE_LIMIT_PUBLIC`, `RATE_LIMIT_USER`) 모두 `true`. |
| **Cloudflare R2 (`dev`)** | `classtime-dev` (`CLASSTIME_STORAGE`) | **연결 정상** | Worker health에서 바인딩 `true` 확인 및 Phase 6E 원격 E2E 18/18에서 업로드·열람·격리 검증 완료. |
| **Cloudflare Pages (`dev`)** | `classtime-account-dev.pages.dev` | **200 OK** | 정적 웹 계정 페이지 정상 응답. |
| **Resend** | – | **보류** | Worker에 `RESEND_API_KEY` 바인딩만 존재. 발송 도메인 0개, Custom SMTP 미연결(`REL-01`, `REL-02`). |
| **운영 환경 (`prod`)** | – | **미구축** | `prod` Supabase·Worker·R2·Pages·도메인 모두 미생성(Phase 10 대상). |
