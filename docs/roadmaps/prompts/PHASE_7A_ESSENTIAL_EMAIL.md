# Phase 7A — 필수 이메일 발송 (outbox·Cron·웹훅)

당신은 **Phase 7A** 담당이다. 목표: 무료 온라인 서비스 운영에 필요한 필수 이메일(`email_deliveries` outbox → Cron → Resend API, 웹훅 상태 갱신)을 구현한다. **구독/결제 관련 메일(`trial_ending`, `payment_failed`, `subscription_renewed`)은 보류하며 구현하지 않는다.** 실제 메일 발송은 하지 않는다(Resend는 Mock).

## 먼저 읽을 것
- `docs/backend/EMAIL_ARCHITECTURE.md` 1~5장, ADR-0008
- `docs/backend/FREE_LAUNCH_POLICY.md`, `docs/backend/BILLING_DEFERMENT.md`
- `docs/backend/RELEASE_READINESS_TRACKING.md` (REL-01, REL-02)
- Skills: `classtime-email`, `classtime-security`, 공식 `resend`, `email-best-practices`

## 선행·병렬 관계
- 선행: Phase 3, Phase 6E 완료.
- 병렬: Phase 7B, 8A, 8B, 8C, 9B와 완전 병렬.

## 담당 범위 (파일 소유권)
- `workers/api/src/email/**` (신규)
- `workers/api/src/jobs/**` (Cron 핸들러 및 작업 레지스트리 소유)
- `workers/api/src/routes/webhooks-resend.ts` (신규)
- `workers/api/src/index.ts` (라우트·scheduled 핸들러 한 줄 등록)
- `workers/api/wrangler.jsonc` (`triggers.crons` 추가)
- `supabase/migrations/` (M-10 임대 RPC `api.lease_email_deliveries`, 알림 수신 설정 표 필요 시 추가)
- `supabase/tests/` (M-10 회귀 SQL)
- `workers/api/test/email*.test.ts`

## 세부 과제
1. **필수 이메일 템플릿 구현** (한국어 기본, HTML + 텍스트 버전, 본문에 학생 코드·점수·토큰 원문 금지):
   - 계정 보안 알림 (`security_alert`: 비밀번호/세션 전체 로그아웃/주요 계정 변경)
   - 서비스 공지 (`service_notice`: 운영자 공지)
   - 계정 삭제 접수 (`account_deletion_received`)
   - 핵심 수업 알림 (`lesson_published`, `feedback_posted`, `resubmission_requested`)
   - (참고: 회원가입 인증·비밀번호 재설정은 Supabase Auth Custom SMTP 경로이므로, 웹 계정 페이지/Auth 템플릿 안내와 발송 한도 예산만 연동)
2. **Outbox 임대·발송·재시도**:
   - M-10: `api.lease_email_deliveries(limit)` — `queued`/재시도 대상 → `sending`, `lease_until = now + 2분`, `attempt_count + 1`.
   - Auth Admin에서 수신 이메일 조회(DB·로그에 이메일 원문 저장 금지).
   - Resend `POST /emails` 호출 시 `Idempotency-Key = request_id` 전달.
   - 실패 처리: 429/5xx만 지수 백오프(1분·5분·30분·2시간, 최대 5회), 4xx는 재시도 중단 후 `failed`.
3. **플래그 및 일일 예산 가드**:
   - `email_dispatch` 플래그 꺼져 있으면 발송 건너뜀.
   - Resend 무료 한도(하루 100통 중 Auth SMTP 여유분 포함, 권장 전체 85통/일)의 90% 도달 시 일반 알림 메일은 다음 날로 연기하고 보안/계정 필수 메일만 우선.
4. **Resend 웹훅 (`POST /v1/webhooks/resend`)**:
   - Svix 서명 검증 실패 시 400(DB 무기록).
   - `delivered`, `bounced`, `complained` 반영, 반송/신고 주소는 이후 발송 중지.
5. **Cron 작업 레지스트리**:
   - `workers/api/src/jobs/registry.ts` 골격 및 `automation_runs` 기록(Phase 8A R2 정리, Phase 8C 사용량 집계가 작업으로 등록할 수 있는 인터페이스 제공).

## 테스트·완료 조건
- 같은 `request_id` 1회 발송, 임대 만료 재처리, 429/5xx 재시도 vs 4xx 즉시 실패, 일일 예산 초과 보류, 웹훅 서명 실패 무기록, `email_dispatch=false` 무발송 단위 테스트 통과.
- `npm test --prefix workers/api` 통과, `npm.cmd run agent:check` 통과.

## 하지 말 것
- 구독/결제 메일(`trial_ending`, `payment_failed`, `subscription_renewed`) 구현 금지.
- 실제 Resend 발송, 도메인/DNS 변경, API 키/웹훅 생성, Supabase Auth SMTP 설정 변경 금지.
- 이메일 주소 원문 DB 복사 또는 로그 출력 금지.

## 공통 규칙 (모든 Phase 공통)
- `AGENTS.md`가 최우선 기준이다. 최신 `origin/main`에서 새 worktree·브랜치를 만든다(`main` 직접 커밋 금지).
- 담당 디렉터리 밖을 고치지 않는다. 공유 파일(`openapi.yaml`, `index.ts`, `errors.ts` 등)은 항목 추가만.
- 원격 변경(원격 DB 적용, secret 등록, 배포, R2 쓰기, 메일 발송) 금지.
- 검증: `npm test --prefix workers/api`, `npm.cmd run agent:check`, `npm.cmd run agent:sync`.
- 완료 보고는 `AGENTS.md` 10장 형식(한국어).
