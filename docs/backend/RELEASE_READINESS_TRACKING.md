# ClassTime 2.0 출시 준비 추적 (기존 무료 공개 계획 보존)

> 2026-12-14: 비공개 dev 전환 완료, 최종 배포 보류. 현재 상태는 [비공개 배포 인수인계](../roadmaps/PRIVATE_RELEASE_HANDOFF.md)와 [UI/UX 전환 기록](../roadmaps/UI_UX_STABILIZATION_PLAN.md).

> 2026-12-10 정책 변경: [비공개 교육 운영 정책](PRIVATE_CLASSROOM_POLICY.md), #95 및 #140이 아래 과거 공개 출시 기준보다 우선한다. 공개 prod와 상용 출시, 자동 저장소 정리는 보류한다. 현재 필수 항목은 단일 승인 교사, 학생 참여 승인, 강의 게시·동기화, 개인정보·백업·GUI·설치본 및 승인된 dev 통합 검증이다. #155/#157 병합, #154/#156 통합 검증은 최신 PR 및 #95 참조. 외부 도메인/메일 설정 및 Worker 구버전 근거는 #118과 [DEV_EXTERNAL_INTEGRATION_RUNBOOK.md](DEV_EXTERNAL_INTEGRATION_RUNBOOK.md) 참조. 아래 표는 당시 설계와 추적 ID 보존용이며 현재 실행 지시가 아니다.

> 기준일: 2026-12-09 · 대상: 무료 온라인 서비스 운영(`prod`) 전환 및 출시 전 해결 필요 항목  
> 원칙: 운영 도메인은 임의로 구매·확정하지 않으며, 사용자 결정·외부 서비스 설정·법률 문서가 필요한 항목은 절차만 안내한다.  
> 관련 문서: [FREE_LAUNCH_POLICY.md](FREE_LAUNCH_POLICY.md) · [BILLING_DEFERMENT.md](BILLING_DEFERMENT.md) · [CLASSTIME_2_DEVELOPMENT.md](../roadmaps/CLASSTIME_2_DEVELOPMENT.md) · [CURRENT_DEVELOPMENT_STATUS.md](../roadmaps/CURRENT_DEVELOPMENT_STATUS.md) · [DEVELOPMENT_HANDOFF.md](../roadmaps/DEVELOPMENT_HANDOFF.md) · [LOCAL_WORK_RECOVERY_2026-12-09.md](../roadmaps/LOCAL_WORK_RECOVERY_2026-12-09.md)

---

## 1. 추적 항목 요약: 출시 차단(Blocker) vs 출시 후 개선(Post-Launch)

### 1.1 출시 차단 항목 (Release Blockers — 출시 전 반드시 완료)

| ID | 영역 | 항목 | 현재 상태 | 담당 Phase / 주체 |
|---|---|---|---|---|
| **REL-01** | 이메일 | 실제 외부 이메일함(가입 인증·비밀번호 재설정·보안 알림) 수신 검증 | 사용자 보고: 가입·재설정·보안 알림 수신 확인; 이번 읽기 전용 점검에서는 재발송 미실행 | Phase 7A + 사용자 |
| **REL-02** | 이메일 | Resend 발송 도메인 등록·DNS(DKIM/SPF/DMARC) + Supabase Custom SMTP 연결 | Resend 두 도메인 verified 확인; SMTP 설정은 사용자 보고, 재검증 필요 | **사용자 직접 설정** |
| **REL-03** | 설치본 | `electron/cloud/config.cjs` `DEFAULT_ENDPOINTS`에 운영 URL 설정 | 빈 값 유지 | Phase 9C / Phase 10 |
| **REL-04** | 저장소·Auth | `automatic_storage_cleanup` 보존 정리 정책 활성화 + 운영 Auth 설정(Site URL/Redirect/Leaked Password Protection) | 플래그 꺼짐, Auth 보호 WARN 1건 | Phase 8A / Phase 10 |
| **REL-05** | 인프라 분리 | 운영(`prod`) Supabase·Cloudflare Worker(`classtime-api`)·R2(`classtime-prod`)·Pages·서비스 도메인·HTTPS·Secrets 구축 | dev만 존재, prod 미생성 | Phase 10 + **사용자** |
| **REL-06** | 백업·모니터링 | 운영 DB 백업(Supabase Pro 또는 주간 암호화 덤프)·복구 훈련·오류/사용량 모니터링(`service_usage_samples`) | 미구축 | Phase 8C / Phase 10 |
| **REL-07** | 무료 정책 | `free_launch_mode` 서버 정책, 무료 공개 한도 최종 수치 확정, 구독/결제 UI 비활성화 | 설계 완료, 구현 대기 | Phase 8A + **사용자 결정** |
| **REL-08** | 법률·계정 | 개인정보 처리방침, 서비스 이용약관, 만 14세 미만(학생) 개인정보 보호·보존 기간 확정 및 회원 탈퇴·삭제 요청 흐름 | 미확정 / 미구현 | Phase 7B / 9B + **사용자** |
| **REL-09** | Phase 6 후속 | Oracle `javapath` 환경 JDK 탐색 오류 수정 | **완료 (`main` 병합, [PR #147](https://github.com/tharu8813/ClassTime/pull/147), `015471e`)** — CI 전체 통과; 로컬 격리 데스크톱(`WinSta0\exebox-*`) 한계는 `classtime-testing` Skill에 문서화 | PR #147 완료 |
| **REL-10** | Phase 6 후속 | Student 다중 문제 충돌 해결 UI 개선(현재 첫 번째 충돌만 처리) | 미구현 | Phase 8B |
| **REL-11** | Phase 6 후속 | Editor 수업 공지 작성 및 관리 UI 추가(API·학생 표시만 존재) | 미구현 | Phase 8B |
| **REL-12** | Phase 6 후속 | 마감 시간 변경에 따른 지각 제출 판정 정책 정리(제출 시점 스냅샷 vs 현재 마감 기준) | 미정 | Phase 8B + 사용자 결정 |
| **REL-13** | 품질 검증 | 실제 Windows 데스크톱 교사·학생 GUI E2E 검증, 기존 오프라인 기능 전체 회귀, 네트워크 단절·재연결 안정성 | 이전 단위·원격 API E2E 및 #181까지 통합 CI; 실제 전체 GUI E2E 미실행. [Windows 검증 체크리스트](../roadmaps/PRIVATE_CLASSROOM_WINDOWS_QA.md) 참조 | Phase 9A |
| **REL-14** | 릴리스·지원 | 홈페이지(`site/`) 개편, 사용자 가이드·FAQ, 고객 문의/오류 제보 경로, Windows 설치 프로그램·자동 업데이트 확인 | 기존 v2.0.1 기준(온라인 안내 부재) | Phase 8C / 9B / 9C |

### 1.2 출시 후 개선 및 보류 항목 (Post-Launch / Deferred — 출시를 막지 않음)

| ID | 항목 | 분류 | 비고 |
|---|---|---|---|
| **POST-01** | 구독제·결제 시스템(가입·정기결제·환불·쿠폰·PG 연동) | 보류 (`#106`) | 추후 버전, [BILLING_DEFERMENT.md](BILLING_DEFERMENT.md) |
| **POST-02** | 교육기관 관리 UI·구성원·초대·좌석 관리 (Phase 4B UI) | 출시 이후 (`#101`) | 동기화 엔진만 4D 완료 |
| **POST-03** | 고급 학습 분석(약점 분석·성취도 시각화·AI 리포트) 및 기관 통합 통계 | 출시 이후 | 피드백 수렴 후 우선순위 결정 |
| **POST-04** | 전체 관리자 웹 대시보드 고도화 (Phase 9 풀 스펙) | 출시 이후 | 출시 전에는 8C 최소 운영 기능만 구현 |

---

## 2. 사용자가 직접 설정해야 하는 외부 서비스 절차

운영 전환 및 실제 메일/로그인 서비스 가동을 위해 아래 4가지는 사용자가 직접(또는 대시보드 로그인 후 승인하여) 설정해야 한다.

### 2.1 도메인 및 DNS 설정
1. 서비스용 루트 도메인 확보 (예: `classtime.kr` 또는 소유 도메인).
2. 서브도메인 역할 분리 권장:
   - API Worker: `api.<도메인>`
   - 웹 계정/법률/문의 페이지: `account.<도메인>` (Cloudflare Pages)
   - 인증 메일 발신: `mail.<도메인>` (Supabase Custom SMTP)
   - 서비스 알림 메일 발신: `notify.<도메인>` (Worker Outbox)

### 2.2 Resend 발송 도메인 및 Supabase Custom SMTP 연결 (REL-01, REL-02)
1. **도메인 등록 (Resend)**: [Resend Dashboard → Domains](https://resend.com/domains)에서 **Add Domain** → 발송 전용 서브도메인 입력(`mail.<도메인>`, `notify.<도메인>`), 리전(`ap-northeast-1` 권장) 선택.
2. **DNS 레코드 추가**: Resend가 발급한 DKIM(`TXT`), SPF(`TXT`/`MX`), DMARC(`TXT _dmarc.<도메인>`, 초기 `v=DMARC1; p=none;`) 등록 후 `Verified` 상태 확인.
3. **Resend 웹훅 등록**: `https://<API_도메인>/v1/webhooks/resend` 등록 후 Signing Secret을 Worker secret `RESEND_WEBHOOK_SECRET`으로 저장.
4. **Supabase Auth Custom SMTP 연결**:
   - Supabase Dashboard → **Authentication → SMTP Settings** → **Enable Custom SMTP**
   - Host: `smtp.resend.com`, Port: `465` (또는 `587`), Username: `resend`, Password: 인증 전용 Resend API Key
   - Sender email: `noreply@mail.<도메인>`, Sender name: `ClassTime`
   - **Authentication → Providers / Attack Protection**에서 Leaked Password Protection 활성화, Site URL 및 Redirect URLs(`https://account.<도메인>/auth/confirm*`) 등록.
5. **외부 수신함 검증**: Gmail/Naver 등 외부 메일함으로 가입·비밀번호 재설정 메일 수신 및 링크 동작 확인.

### 2.3 운영(`prod`) 환경 및 Secrets 구축 (REL-05, REL-06)
1. **운영 Supabase 프로젝트 생성** (무료 플랜의 1주 비활성 중지·백업 부재를 피하기 위해 실사용자 오픈 시 **Supabase Pro** 권장).
2. **Cloudflare 운영 리소스 생성**:
   - R2 버킷 `classtime-prod` 생성
   - Pages 프로젝트 `classtime-account-prod` 생성
   - Worker `classtime-api` 배포 및 `wrangler.jsonc` `env.production` Secret 등록:
     - `SUPABASE_SECRET_KEY` (prod 전용)
     - `JOIN_CODE_HMAC_SECRET` (prod 전용, 32바이트 이상 난수)
     - `RESEND_API_KEY` (Worker 발송 전용 키)
     - `RESEND_WEBHOOK_SECRET`
3. **GitHub Releases / 코드 서명**: Windows 설치본 빌드 및 자동 업데이트 피드 확인.

---

## 3. 설치본 기본 엔드포인트(`DEFAULT_ENDPOINTS`) 활성화 시점

- 현재 `electron/cloud/config.cjs`의 `DEFAULT_ENDPOINTS`는 운영 환경 확정(Phase 10) 전까지 의도적으로 비워 두었다.
- 개발·QA 검증 시에는 환경 변수로 dev 원격을 연결한다:
  - `CLASSTIME_SUPABASE_URL=https://ubwtikzzocuusknonxwp.supabase.co`
  - `CLASSTIME_SUPABASE_PUBLISHABLE_KEY=<dev publishable key>`
  - `CLASSTIME_CLOUD_API_URL=https://classtime-api-dev.classtime.workers.dev`
  - `CLASSTIME_CLOUD_WEB_URL=https://classtime-account-dev.pages.dev`
- Phase 9C에서 엔드포인트 주입/검증 체계를 준비하고, Phase 10에서 운영 URL이 확정되면 `DEFAULT_ENDPOINTS`를 채워 Windows 설치본을 릴리스한다.

## Dev external integration checkpoint (2026-12-10 KST)

User-reported custom domains, SMTP, eight Auth templates and Resend webhook configuration are recorded in [DEV_EXTERNAL_INTEGRATION_RUNBOOK.md](DEV_EXTERNAL_INTEGRATION_RUNBOOK.md). This checkpoint supersedes older domain-not-configured statements; deployment identity, remote DB migration status, signed webhook/outbox and desktop login E2E remain unverified. No remote deployment, mail dispatch or secret changes authorized by this checkpoint.

## 최신 dev 비공개 운영 차단 조건 (2026-12-10)

[PRIVATE_CLASSROOM_REMOTE_READINESS.md](PRIVATE_CLASSROOM_REMOTE_READINESS.md) 참조. 원격 이력 50/50 일치, pending 3개, 별도 승인 및 단일 운영자 정식 migration 필요. Worker owner binding 누락 및 DB approval 기본 false로 실제 학생 사용 불가. email_dispatch/automatic_storage_cleanup/payment_checkout 모두 false 유지. BUILD_COMMIT=dev라 최신 소스 SHA 증명 불가. #184 검증 절차 main 병합, #185 홈페이지 변경 별도 배포 승인 필요, #186 비공개 설치본 후보 재검증 중. 실제 설치 및 GUI·원격 검증은 미실행. 공개 prod 및 상용화 장기 보류.
