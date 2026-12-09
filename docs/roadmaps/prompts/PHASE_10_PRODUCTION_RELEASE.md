# Phase 10 — 무료 온라인 운영 환경 구축 및 실제 배포

당신은 **Phase 10** 담당이다. 사용자가 운영 결정(Supabase 요금제·백업, 서비스 도메인, Resend 도메인·Custom SMTP, 법률 문서)을 내리고 Phase 7A~9C가 완료된 뒤에만 시작한다. **결제 대행사(PG) 결정은 더 이상 Phase 10의 선행 조건이 아니다.**

## 먼저 읽을 것
- `docs/backend/COST_AND_OPERATIONS.md` (전체)
- `docs/backend/FREE_LAUNCH_POLICY.md`, `docs/backend/RELEASE_READINESS_TRACKING.md` (전체)
- Skills: `classtime-deployment`, `classtime-security`, 공식 `wrangler`

## 담당 범위
- `workers/api/wrangler.jsonc`의 `env.dev` / `env.production` 환경 분리
- `.github/workflows/` 배포 워크플로(수동 승인 게이트) 및 DB 백업 워크플로(필요 시)
- `electron/cloud/config.cjs`의 `DEFAULT_ENDPOINTS` 운영 URL 반영(Phase 9C 구조 활용)
- `docs/backend/`·Skills 운영 절차 및 배포 점검표

## 세부 과제
1. **prod 리소스 생성 요청서 및 환경 분리**:
   - prod Supabase 프로젝트, Worker(`classtime-api`), R2(`classtime-prod`), Pages(`classtime-account-prod`), Secret 목록(`SUPABASE_SECRET_KEY`, `JOIN_CODE_HMAC_SECRET`, `RESEND_API_KEY`, `RESEND_WEBHOOK_SECRET`) 정리. (실제 생성·등록은 사용자 승인 후 실행)
2. **원격 마이그레이션 적용 및 플래그 확인**:
   - dev → prod 순서로 마이그레이션 적용 절차서 작성, prod에서 `free_launch_mode = true`, `payment_checkout = false`, `email_dispatch = true` 확인.
3. **Resend·Auth·도메인 연결 최종 확인 (REL-01, REL-02)**:
   - 사용자 DNS/Resend/Custom SMTP 설정 완료 후 실제 외부 메일함(가입 인증·재설정·보안 알림) 수신 검증.
4. **백업·모니터링·복구 훈련 (REL-06)**:
   - Supabase Pro 자동 백업 또는 GitHub Actions 암호화 덤프 확인, 빈 스택 복구 훈련 1회, `/v1/health` 외부 생존 감시 확인.
5. **Windows 설치본 릴리스 (`DEFAULT_ENDPOINTS` 활성화, REL-03)**:
   - 운영 URL을 `DEFAULT_ENDPOINTS`에 반영해 Windows Student/Editor 설치본 빌드, `verify-package-security.cjs` 통과, GitHub Releases 배포 준비.

## 테스트·완료 조건
- 배포 전 점검표 전 항목(바인딩 일치, `redact_query_string`, 로그 개인정보 배제, 무료 한도 경보, `free_launch_mode` 검증) 완료.
- `npm test`, `npm test --prefix workers/api`, `npm run build:ui`, `node scripts/verify-package-security.cjs`, `npm.cmd run agent:check` 통과.

## 하지 말 것
- 사용자 승인 없는 리소스 생성·배포·secret 등록·DNS 변경·원격 DB 쓰기 금지.
- 결제·구독 기능 활성화(`payment_checkout = true`) 금지.

## 공통 규칙 (모든 Phase 공통)
- `AGENTS.md`가 최우선 기준이다. 최신 `origin/main`에서 새 worktree·브랜치를 만든다(`main` 직접 커밋 금지).
- 담당 디렉터리 밖을 고치지 않는다.
- 완료 보고는 `AGENTS.md` 10장 형식(한국어).
