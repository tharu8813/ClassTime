# 비공개 교육 dev 인프라 읽기 전용 점검

2026-12-10 KST, repository main `da34cec` 기준. #95 / #118 / #140 / #143 / #145. 조회 시점의 증거이며 실제 이용 승인이나 배포 검증을 뜻하지 않는다. 원격 DB, Worker, Pages, DNS, R2, 이메일 설정 및 데이터는 수정하지 않았다. 학생 개인정보, 키 원문 및 운영자 UUID는 조회 결과에 기록하지 않았다.

## 확인 결과

| 대상 | 조회 방법 | 확인 결과 |
|---|---|---|
| Supabase dev | 프로젝트 목록 | ACTIVE_HEALTHY, Seoul 리전 |
| 마이그레이션 | list_migrations 및 main manifest의 version/name 비교 | 원격 50개 = manifest remote_migrations 50개, 불일치 0; SQL 바이트 동등성은 이번 조회에서 미검증 |
| 로컬 재구축 baseline | manifest | 1개, 의도적 원격 미적용 |
| 대기 migration | manifest 및 실제 이력 비교 | 3개, 아래 목록 참고 |
| public 테이블 | pg_class/pg_namespace 집계 | 79개, RLS 미활성 0개; 정책의 의미 및 실사용 접근 검증은 별도 |
| 학생 승인 | information_schema.columns | publications.approval_required 기본값 false: 비공개 운영 차단 |
| 게시 RPC | pg_proc 메타데이터 | set_publication_state의 p_expected_revision 인수 존재; 본문 전체·동작 미검증 |
| 위험 기능 플래그 | service_feature_flags의 code/enabled만 | email_dispatch=false, automatic_storage_cleanup=false, payment_checkout=false. free_launch_mode 행은 조회되지 않음 |
| Worker | Cloudflare deployments/settings | 활성 version `23d5cbdd` 100%, 2026-12-09 15:23:38 UTC 배포. BUILD_COMMIT=dev (정확한 소스 SHA 추적 불가) |
| 단일 교사 설정 | Worker binding 이름 확인 | PRIVATE_CLASSROOM_OWNER_ID 없음. 원격 보호가 완성되었다고 판단하지 않음 |
| 기존 Worker 연결 | binding 이름/타입만 확인 | R2, Supabase secret/public key, join HMAC, Resend API/webhook secret 및 rate limit 3종 존재. 값의 일치/유효성 미검증 |
| API custom domain | Worker domains | api-dev.class-time.app → classtime-api-dev |
| R2 | bucket metadata | classtime-dev, APAC, Standard. 객체/파일 내용 조회하지 않음 |
| Resend | 도메인 목록 | mail.class-time.app / notify.class-time.app 모두 verified, Tokyo, sending enabled, open/click tracking disabled. 실제 발송 또는 웹훅 E2E 미실행 |

## 마이그레이션 전환 순서

저장소 54개 SQL은 적용된 50개 + 재구축 전용 baseline 1개 + pending 3개로 구성된다. baseline `20261207144638`을 기존 dev에 재적용하거나 이력을 임의 repair하지 않는다. 대기 목록:

- `20261209150000_classtime_phase7a_email_outbox_rpcs.sql`
- `20261209150100_classtime_phase7b_privacy_rpcs.sql`
- `20261209150200_classtime_free_launch_policy.sql`

위 세 파일과 별개로 `supabase/review/private_classroom_approval.sql`, `supabase/review/private_classroom_owner.sql`은 정식 migration이 아니다. 로컬 Supabase CLI로 새 migration을 생성하고 기존 SQL 재생·권한 회귀·승인 전환·단일 운영자 설정·롤백 검토를 완료해야 한다. 기존 자동 승인 학생을 일괄 삭제/재설정하지 않는다. 실제 owner 식별값은 사용자 승인 후 신뢰된 서버 설정으로 등록하고 DB와 Worker 일치를 검증한다.

## 배포 차단 및 다음 단계

1. #186 CI 및 실제 로컬 Windows QA/패키징, 별도 격리 DB에서 migration 전환 검증. 온라인 실험은 합성 계정만 사용한다.
2. 정식 migration 생성과 전체 replay 이후 백업 및 복구 절차 확인, 실제 dev DB 적용과 단일 교사 설정에 대한 명시적 사용자 승인. 위험 기능 플래그는 꺼진 상태 유지. 이미 적용된 migration은 수정하지 않는다.
3. Worker 배포 전 필요한 bindings와 owner 설정 검증, 승인된 commit SHA 주입, 이전 배포 버전 보관. 새 Worker 및 계정 페이지 배포는 별도 승인 필요. 실제 서버에서 권한·승인·세션/타인 데이터 차단·메일·CORS를 확인한다.
4. #143 실제 Windows 두 PC 및 학생 A/B 격리 검증, #145 수동 설치/업그레이드, 법률·학교·보호자 절차 확정 후 실제 학생 사용 승인.
5. #185 홈페이지 수정은 main 병합 시 자동 Pages 배포되므로 별도 명시적 승인 전 draft 유지.

현재 원격 서비스가 접근 가능하다는 사실과 최신 기능이 배포되어 안전하게 동작한다는 사실은 별개다. 이 점검은 공개 HTTP health/version 요청, Pages 배포 버전, 실제 로그인, 이메일 발송, 웹훅, R2 쓰기, 학생 데이터 및 GUI E2E를 새로 실행하지 않았다. 외부 서비스 연결 상태는 변경될 수 있으므로 배포 직전에 다시 점검한다.
