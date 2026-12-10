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

## 저장소 통합 후 재확인 (2026-12-10 KST)

기준 main `876e2db311aa51fdad074030c3f9586573949265`. 위 원격 조회 기록은 과거 시점의 증거이며 이번에는 원격 재조회하지 않았다. #188 CLI disposable 리허설 및 #189 정식 pending SQL/Worker–DB 운영자 일치 검사, #190 레거시 C# 빌드 격리, #191 체험 신청 차단은 main에 병합되었다. main의 Runtime contracts 48488374712, Worker API 48488374691, ClassTime CI 48488374805 성공. #192 HTTP 캐시 보안 PR은 검증 4종 통과, 사용자 병합 승인 대기. #185 홈페이지 PR은 자동 Pages 배포 경계 때문에 별도 승인 전 보류.

현재 **저장소 manifest 기준** 총 55개(과거 원격 50개, baseline 1개, pending 4개). 위 3개에 추가된 pending은 `20261210042218_classtime_private_classroom_rehearsal.sql` (MD5 `708a03aa01d2d5c950f5b6679d4076d3`, SHA-256 `39cab6bbbb57d0501306a8cc150dbf9d6d2e134e5dff338ab2b15b5eceb92439`). 최신 원격 ledger와 비교하기 전 적용 가능한 목록을 확정하지 않는다. #189의 Cloud database replay 48482490527 및 Worker DB integration 48482490481 성공은 일회용 DB 증거이며 원격 증거가 아니다.

### 승인 및 전환 게이트 (실행 계획, 미실행)

1. #192 사용자 리뷰/병합, 최신 main CI, archive 검증 및 필요 시 disposable replay. 실제 Windows 오프라인 QA는 원격 변경 승인과 독립적으로 진행 가능. C# 30초 컴파일/성적 Electron smoke 간헐 실패는 재실행 성공이 근본 원인 해결을 뜻하지 않음.
2. 읽기 전용 사전 확인: dev 프로젝트/ledger/manifest 일치, 기존 4개 pending 및 baseline 제외, 현재 Worker 버전과 bindings 이름, 위험 플래그 비활성, 기존 active 학생 검토 대상 집계, DB 백업/복구 가능 여부 및 복원 테스트 증거. 학생 정보·owner UUID·secret 원문은 GitHub에 남기지 않는다. 계획에 불일치나 복구 불가가 있으면 중단.
3. 사용자 별도 승인: dev 유지보수 시간과 대상, 백업/복구 계획, 4개 SQL 적용 및 실제 운영자 계정 지정. 검증된 CLI/명령은 연결 대상과 dry-run을 확인한 후 별도 제시. baseline 재적용/ledger repair/reset 금지. 데이터베이스 설정과 Worker binding을 일치시키는 동안 학생 접근 중단; 빈 설정에서 staff 접근이 닫히는 것이 정상. 기존 역할 및 학생 기록 일괄 변경 금지.
4. 별도 Worker 배포 승인: 정확한 main SHA, 이전 배포 버전과 DB 호환성 확인, owner binding 및 필수 secret은 대시보드 또는 안전한 입력 경로 사용. 이전 Worker 단독 복귀는 신규 DB 권한과 호환되는 경우에만 승인된 절차로 수행. DB 변경 후 임의 역방향 SQL/ledger 조작을 롤백으로 간주하지 않는다. 문제가 있으면 접근을 차단하고 확인된 백업/복구 또는 검토된 forward fix를 승인받는다.
5. 합성 계정으로 권한/차단/세션/자료/학생 간 분리/캐시·조건부 GET/게시 및 재참여 E2E를 확인. 실제 인증·메일 발송·Pages 배포는 별도 승인 범위. 기존 파일은 원격 회수되지 않으며 앱 오프라인 보존 정책과 구분한다. #143 Windows 두 PC와 #145 설치본, 학교/보호자/개인정보 절차 및 실제 학생 사용은 각 승인 전 미완료.

### 잔여 캐시 검토

`enrollment-join`의 서버 idempotency cache는 최대 24시간 기존 응답을 재생하므로 승인/차단 후 상태 표시가 오래될 수 있다. 실제 자료/진도/제출 접근은 별도 DB 권한 검사가 필요하고, 이를 접근 권한 증거로 사용하면 안 된다. 동일 키·다른 본문 충돌 및 재참여 멱등성 계약을 보존하는 방안을 설계한 뒤 합성 테스트로 검증한다. 캐시 삭제나 새 RPC가 이번 문서에서 실행된 것은 아니다. #192의 HTTP cache-control 수정과 구분한다.


## 최종 통합 및 백업 게이트 (2026-12-10 KST)

기준 main `23577a07808760937d547c30d9abd623876c384c`. #192~195 병합 및 main CI Runtime contracts 48513296043, Worker API 48513295983, ClassTime CI 48513296031 성공. 위 잔여 join cache 검토는 #194에서 해결하고 #195에서 withdraw replay의 현재 상태 검사를 추가했다. cache hit의 과거 성공은 권한 증명이 아니며 cache miss/만료의 영구 멱등성은 보장하지 않는다. #185는 자동 Pages 배포 경계로 보류.

직전 읽기 전용 조회: remote ledger 50개와 manifest version/name 일치(누락/추가 0), pending 4개, baseline 제외. public 테이블 79개 RLS on; 정책 없는 71개는 anon/authenticated의 SELECT/INSERT/UPDATE/DELETE/TRUNCATE 테이블 권한 없음. anon/authenticated 실행 가능 api RPC 0, 조회 가능 non-invoker public view 0. 보안 advisor INFO 1/WARN 1/ERROR 0 (유출 비밀번호 검사 미활성). 실제 dev 승인 기본 false 및 owner table 미생성; active enrollment 27건(실제/합성 여부 미확인, 보존). 위험 플래그 3개 false. 이 기록은 metadata 검사이며 전체 RLS 의미/실사용 검증이 아니다.

다음 차단 조건: [DB·R2 일관 백업 및 복구 계획](PRIVATE_CLASSROOM_BACKUP_RECOVERY.md). 실제 플랜/백업 목록, 복구 가능성 및 로컬 Windows QA 미확인. 개인 데이터 백업 추출, 새 자원/토큰 생성, 유지보수/복원/원격 적용은 별도 승인. 이전 Worker 조회는 배포 직전 재확인한다. DEVFLOW_STOP 유지.
