# Workers API 연동 가이드 (설계, Phase 3 일부 구현)

> **STEP 10(2026-12-08)에서 HTTP 계약이 확정되어 이 문서의 역할은 아래 문서로 옮겨졌다.** 이 파일은 DB 영역 ↔ API 영역 대응표만 남긴다.
> - 공통 규격·API 목록: [docs/backend/API_CONTRACT.md](../backend/API_CONTRACT.md), [openapi.yaml](../backend/openapi.yaml)
> - DB 접근 방식·최소 권한·계획된 마이그레이션: [docs/backend/DATABASE_ACCESS.md](../backend/DATABASE_ACCESS.md)
> - R2 업로드·삭제 흐름: [docs/backend/STORAGE_ARCHITECTURE.md](../backend/STORAGE_ARCHITECTURE.md)
> - 운영 스위치·메일·결제: [docs/backend/EMAIL_ARCHITECTURE.md](../backend/EMAIL_ARCHITECTURE.md), [COST_AND_OPERATIONS.md](../backend/COST_AND_OPERATIONS.md)

## DB 영역 ↔ API 영역

| DB 기준 | API 영역(API_CONTRACT 절) | 주요 검증 |
|---|---|---|
| profiles, user_roles, verify_live_session, api.list_my_sessions | 2.2 사용자·인증 (Phase 3 구현·미배포) | JWT, 자기 자신, 세션 생존 |
| profiles 역할별 열(20261215090000, 원격 미적용), Auth 관리자 generate_link | `PATCH /v1/me/profile` 역할 검사, `POST /v1/me/web-sign-in-link`(2026-12-15 구현·미배포) | 역할별 열은 학생·교사만, 일회용 링크는 자기 계정·메일 없음·분당 10회 |
| billing_entitlements, claim_pro_trial, 카탈로그 표 | 2.3 구독 (권한·카탈로그 유지, 비공개 운영에서 Worker 체험 신청 거부) | 기존 DB 함수 보존, 유효 구독, quota |
| organizations, organization_members, licenses | 2.4 교육기관 | 기관별 관리자, 교사 좌석, 보관 상태 |
| workspaces, lessons, problems | 2.5 워크스페이스 | 편집 권한, draft_revision 충돌 |
| publication_snapshots, publications, join_codes | 2.5 게시 | 스냅샷 seal, 버전 일치, 발급자 |
| enrollments, enrollment_problem_visibility | 2.5 참여 | 코드 HMAC, rate limit, 인원, 승인 |
| storage_objects, student_progress | 2.7 저장소, 2.6 학습 | 계정/학생/문제 범위, 예약 크기, 실제 R2 해시 |
| submissions, problem_attempts | 2.6 제출 | idempotency, 현재 게시본, 가시성, 횟수 |
| grading_runs, grades, current_official_grades | 2.6 채점 | 채점 권한, 동일 제출/점수 |
| billing_invoices, payments, fulfill_paid_invoice, mark_renewal_payment_failed | 2.3 결제 | PG 검증, 상태 전이, 중복 결제 방지 |
| support_tickets, service_feature_flags, automation_runs | 2.9 관리자 | 역할 검사, 내부 메모 분리, 작업 중복 방지 |
| privacy_requests | 2.2·2.9 | 실제 본인 확인 및 완료 검증 |

환경 변수 이름은 확정되었다: `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`(공개), `SUPABASE_SECRET_KEY`(서버 secret, 아직 등록 안 됨), `RESEND_API_KEY`, `RESEND_WEBHOOK_SECRET`(계획), `JOIN_CODE_HMAC_SECRET`(계획), R2 바인딩 `CLASSTIME_STORAGE`. 실제 값은 문서와 Git에 포함하지 않는다.

선택 공개 변수 `WRITE_FREEZE='true'`는 백업 쓰기 동결 창에서만 승인 후 배포한다. 이 동안 모든 비안전 메서드가 DB·R2 호출 전에 503 `maintenance`로 거부되고 Cron도 실행되지 않는다. 읽기 요청도 부수효과 있는 Supabase 호출과 R2 쓰기는 거부된다(`db/upstream.ts`, 읽기 전용 R2 보기). 클라이언트의 Auth·PostgREST 직접 쓰기는 이 변수로 막히지 않으므로 DB 기본값 읽기 전용 설정을 함께 쓴다. `MAINTENANCE_MODE`는 점검 표시용이며 쓰기를 막지 않는다([백업 쓰기 동결](../backend/BACKUP_WRITE_FREEZE.md)).


검토 전용 복구 운영 조회는 관리자 환경 매핑을 트랜잭션 내 공유 행 잠금으로 고정한다. 범위 변경 중에는 조회를 거부한다. 운영 API 공개 및 물리 삭제 권한은 부여하지 않는다. [STEP 16 운영 검토](../backend/STEP16_OPERATIONS.md) 참조.

검토용 복구 조회 DTO의 `reservedBytes`는 최초 예약량, `heldBytes`는 현재 해제되지 않은 예약량이다. 만료만으로 보류량을 0으로 만들지 않는다. 두 값 모두 십진수 문자열이며 실제 R2 사용량을 의미하지 않는다.

저장소 전체 원장 집계는 DB 소유자 검토 전용이며 Worker API에 노출하지 않는다. 환경 범위 없는 일반 registry 수치를 기존 복구 목록에 합치지 않는다. 운영 설명은 [STEP 16](../backend/STEP16_OPERATIONS.md) 참조.


## 실시간 학습 현황 (2026-12-14, 원격 미적용)

학생 접속 heartbeat·본인 실시간 채점 결과와 교사 현황·상세·추후 채점 결과 기록 API 6개. 설계·권한·동시성: [LIVE_LEARNING_MONITOR.md](../backend/LIVE_LEARNING_MONITOR.md). RPC는 `api.touch_student_presence`, `api.list_my_live_review_grades`, `api.get_live_learning_overview`, `api.get_live_student_detail`, `api.list_live_review_grades`, `api.record_live_review_grade`(모두 service_role 전용, 교사 권한은 `private.can_grade_workspace`). 채점 이력 항목은 채점한 리비전의 불변 초안 manifest(`reviewObjectId`·`reviewSha256`)를 함께 돌려주어 과거 채점 시점 코드를 다시 열 수 있다. 통합 적용 순서는 설계 문서 11장.
