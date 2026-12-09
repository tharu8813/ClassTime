# ClassTime 2.0 최소 운영·장애 대응 및 무료 플랜 모니터링 매뉴얼

> 2026-12-10: [비공개 교육 운영 정책](PRIVATE_CLASSROOM_POLICY.md)이 우선한다. 이 관리 기능은 기존 admin 역할 기준 구현이며 단일 승인 교사 강제는 #140에서 검증한다. 자동 메일 발송, 저장소 정리, 원격 변경 및 비용 발생 작업은 별도 승인 전 활성화하지 않는다. 아래 무료 플랜 수치는 당시 설계 참고값이며 운영 확정값이 아니다.

> 기준일: 2026-12-09 · 대상: Phase 8C 1인 개발자 최소 운영 체계 (`#142`)  
> 관련 문서: [COST_AND_OPERATIONS.md](COST_AND_OPERATIONS.md) · [FREE_LAUNCH_POLICY.md](FREE_LAUNCH_POLICY.md) · [API_CONTRACT.md](API_CONTRACT.md) · [DATABASE_SECURITY.md](DATABASE_SECURITY.md)

---

## 1. 역할 분리 및 최소 권한 정책

| 역할 | 권한 판정 기준 | 허용 범위 | 금지 범위 |
|---|---|---|---|
| **학생 (`student`)** | `user_roles.role = 'student'` | 수업 참여, 학습/제출, 본인 문의 접수·조회 (`/v1/support/tickets`) | 타인 문의 열람, 내부 메모 열람, `/v1/admin/*` 접근 (403) |
| **교사 (`teacher`)** | `user_roles.role = 'teacher'` | 본인 워크스페이스·게시·학생 제출 재채점, 본인 문의 | `/v1/admin/*` 접근 (403), 타 교사 워크스페이스 접근 |
| **기관 관리자 (`org admin`)** | `organization_members` (`owner`/`admin`) | 소속 기관 관리(출시 후 보류 `#101`) | `/v1/admin/*` 접근 (403 — 전역 `user_roles.admin`과 엄격 분리) |
| **서비스 운영자 (`admin`)** | `user_roles.role = 'admin'` + `verify_live_session` | 서비스 상태/장애/공지, 운영 플래그(`payment_checkout`·`free_launch_mode` 잠금, 이메일 자동 발송 및 자동 정리 활성화 금지·긴급 비활성화 허용), 문의 답변, 탈퇴 요청 상태, 계정 이용 제한/해제, 마스킹된 오류/감사 로그 | **학생 소스코드·제출 본문·성적 열람 API 없음**, 결제/환불 관리 비활성, 자기 자신 또는 다른 `admin` 정지 금지 |

### 감사 로그 및 비밀값·개인정보 마스킹 원칙
- 모든 `/v1/admin/*` 변경 작업과 권한 거부(`403`) 시도는 `public.audit_logs`에 기록된다(`private.guard_audit_metadata`가 구조화된 코드와 허용 키만 저장하도록 강제).
- `GET /v1/admin/errors` 및 로그 파이프라인은 `redactSensitiveText`로 JWT(`eyJ...`), Supabase 키(`sb_secret_...`), Resend 키(`re_...`), 이메일 주소를 자동 마스킹한다.

---

## 2. 무료 플랜 중심 비용·사용량 모니터링

| 서비스 | 무료 한도 (2026-12-08 기준) | 80% 경보 기준 | 90%+/한도 도달 시 대응 |
|---|---|---|---|
| **Cloudflare Workers** | 100,000 req/일, CPU 10ms/요청 | 80,000 req/일 | 비정상 IP/토큰 요청 차단, 필요 시 Workers Paid($5/월) 전환 |
| **Cloudflare R2** | 저장 10 GB-월, Class A 100만/월, Class B 1,000만/월 | 8 GB | 사용량 확인 및 백업 검증 후 정리 여부 별도 승인 |
| **Supabase Free** | DB 500 MB, MAU 50,000, 송신 5 GB, **7일 비활성 시 일시 중지**, 자동 백업 없음 | DB 400 MB | 중지 정책 확인 및 암호화 백업·복구 검증; 유료 전환 별도 승인 |
| **Resend Free** | 100통/일, 3,000통/월 | 80~85통/일 | 일반 알림 메일 지연 처리, 인증·비밀번호 재설정 메일만 우선 발송 |

### 수동 사용량 수집 (`service_usage_samples`)
- `daily_usage_collect` Cron 연결은 검증 및 별도 승인까지 보류한다. 기존 이메일 Cron과 자동 저장소 정리 플래그는 변경하지 않는다.
- `collectDailyUsageMetrics` (`workers/api/src/services/usage.ts`)가 현재 운영자 수동 실행(`POST /v1/admin/usage:collect`)으로 R2 저장 바이트, DB 행 수 추정치, 일일 이메일 발송 수를 `service_usage_samples`에 기록한다.
- `service_budget_status`가 `warning`(80% 이상) 또는 `exceeded` 상태가 되면 운영자 대상 `ops_budget_alert` 메일 큐(`email_deliveries`)에 멱등하게 적재한다.

---

## 3. 장애 대응 및 데이터 복구 절차

### 3.1 장애 감지 및 공지 전환
1. **모니터링 확인**: `GET /v1/health` (외부 감시), `GET /v1/admin/overview`, `GET /v1/admin/errors` 확인.
2. **장애 등록**: 운영자 콘솔(`web/admin`) 또는 `POST /v1/admin/incidents`로 장애를 등록(`public_visible: true`)하고 해당 `service_components` 상태를 `degraded` 또는 `outage`로 변경한다.
3. **유지보수 모드 전환(필요 시)**: `PATCH /v1/admin/feature-flags/maintenance_mode`를 `true`로 설정한다. 데스크톱 앱과 `GET /v1/service-status`가 즉시 점검 배너를 표시하며, **로컬 오프라인 기능(`.classtime`, `.classworkspace`, `.classresult`)은 중단 없이 계속 동작**함을 안내한다.

### 3.2 Worker 배포 장애 롤백
1. 사용자 승인 후 `workers/api` 디렉터리에서 직전 정상 버전으로 롤백한다:
   ```bash
   npx wrangler rollback
   ```
2. `GET /v1/health` 및 `GET /v1/service-status` 200 응답 확인 후 장애 상태를 `resolved`로 갱신한다.

### 3.3 Supabase DB 장애 및 백업 복구
1. 이미 적용된 `supabase/migrations/*.sql`은 절대 수정하지 않는다. 스키마 수정이 필요하면 새 타임스탬프 보정 마이그레이션만 추가한다.
2. Free 플랜 사용 중 7일 비활성 중지가 발생하면 Supabase 대시보드에서 프로젝트 재개(Restore) 후 `GET /v1/health`를 확인한다.
3. 데이터 손상 시 가장 최근 암호화 `pg_dump` 또는 Supabase Pro 일일 백업으로 복원한 뒤, `supabase/tests/*.sql` 무결성 회귀 테스트를 실행한다.

### 3.4 비정상 요청 및 악용 대응
1. **증상**: `GET /v1/admin/overview`의 `abuseIndicators`(`elevated_denied_requests`), `audit_logs`의 반복 `denied`, 또는 Rate Limit `429` 급증.
2. **대응**:
   - 특정 계정의 악용이 확인되면 `GET /v1/admin/users?q=`로 계정 UUID를 확인한 뒤 `POST /v1/admin/users/{userId}:suspend`로 즉시 이용 제한(Auth ban + `verify_live_session` 즉시 거부)을 적용한다.
   - 오탐/소명 완료 시 `POST /v1/admin/users/{userId}:unsuspend`로 해제한다(모든 조치 `audit_logs` 기록).
   - IP 단위 폭주는 Cloudflare WAF / Rate Limiting 규칙으로 차단한다.

---

## 4. 고객 문의 및 개인정보/탈퇴 요청 처리
- **문의 처리**: `GET /v1/admin/support-tickets` → 상세 확인 → `POST /v1/admin/support-tickets/{ticketId}/messages`(`customer` 공개 답변 또는 `internal` 메모) → 상태(`in_progress` → `resolved` → `closed`) 갱신.
- **탈퇴/개인정보 요청**: `GET /v1/admin/privacy-requests` → 본인 확인(`verified`) → 실제 데이터 파기/익명화 절차 수행 → `completed` + `resolutionCode: 'fulfilled'` 기록. (`privacy_requests` 상태 변경만으로 자동 삭제가 실행되지 않으므로 실제 파기 절차를 반드시 선행한다.)
