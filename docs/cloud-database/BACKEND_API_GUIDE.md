# Workers API 연동 가이드 (설계, 미구현)

## 공통
모든 민감 작업은 서버가 JWT의 서명/issuer/audience/expiry/sub/session_id 및 live session을 확인한 후 수행한다. 사용자 입력의 user_id, admin_id, billing_account_id를 권한으로 신뢰하지 않는다. DB의 서비스 키는 Workers secret으로만 보관하며 R2는 binding을 통해 접근한다. 공개 카탈로그 이외에는 일반 사용자에게 테이블 직접 접근을 열지 않는다. 요청 식별자, 오류 코드, 페이지네이션, 재시도 및 감사 로그 정제 규약을 정한다. 다단계 변경은 단일 DB transaction/RPC로 구현한다.

| 예정 API 영역 | DB 기준 | 주요 검증 |
|---|---|---|
| 계정/세션 | profiles, user_roles, verify_live_session | JWT, 자기 자신, 관리자 역할 |
| 구독 | billing_entitlements, claim_pro_trial | 교사, 유효 구독, quota |
| 기관 | organizations, organization_members, licenses | 기관별 관리자, 교사 좌석, 보관 상태 |
| 초안 | workspaces, lessons, problems | 편집 권한, draft_revision 충돌 |
| 게시 | publication_snapshots, publications, join_codes | 스냅샷 seal, 버전 일치, 발급자 |
| 참여 | enrollments, enrollment_problem_visibility | 코드 HMAC, rate limit, 인원, 승인 |
| 저장 | storage_objects, student_progress | 계정/학생/문제 범위, 예약 크기, 실제 R2 해시 |
| 제출 | submissions, problem_attempts | idempotency, 현재 게시본, 가시성, 횟수 |
| 채점 | grading_runs, grades, current_official_grades | 신뢰된 채점자, 동일 제출/점수 |
| 결제 | billing_invoices, payments, fulfill_paid_invoice | PG 검증, 상태 전이, 중복 결제 방지 |
| 갱신 실패 | mark_renewal_payment_failed | 실제 실패 기록, 최초 실패 기준 유예 |
| 지원/운영 | support_tickets, service_feature_flags, automation_runs | 역할 검사, 내부 메모 분리, 작업 중복 방지 |
| 개인정보 | privacy_requests | 실제 본인 확인 및 완료 검증 |

경로와 HTTP 계약은 후속 API 단계에서 확정한다. 위 표는 현재 DB와의 연결 명세이며 실제 HTTP endpoint 목록이 아니다.

## R2 업로드/다운로드
예약 → R2 private 업로드 → 실제 크기·SHA-256 확인 → ready 기록 → 자료와 참조 연결. 삭제는 후보 조회 → 다시 참조 검사 → delete_pending → R2 제거 확인 → deleted. 다른 학생/기관/문제의 경로와 교사 비공개 manifest를 내려주지 않는다. DB와 R2는 단일 트랜잭션이 아니므로 실패 보상 및 재처리 필요.

## 운영 안전
실제 결제, 자동 파일 삭제, 이메일, AI 지원 스위치는 초기 OFF. 플래그만 바꿔도 외부 서비스가 자동 실행되는 것은 아니다. 스케줄러 및 API가 명시적으로 검증할 것. 쿠폰, PG 이벤트, 초대 토큰은 원문 비밀을 로그에 남기지 않는다. 환경변수 이름 예시: SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, SUPABASE_SERVICE_ROLE_KEY (서버 전용, 실제 이름은 구현 단계에서 확정), RESEND_API_KEY, JOIN_CODE_HMAC_SECRET. R2 binding: CLASSTIME_STORAGE. 실제 값은 문서와 Git에 포함하지 않는다.
