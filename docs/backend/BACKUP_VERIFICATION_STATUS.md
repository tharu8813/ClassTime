# 백업 검증 최종 판정과 기존 백업 조사

이 문서의 2026-12-14 판정은 v1이다. [동결 기준 v2](BACKUP_WRITE_FREEZE.md)는 향후 승인된 신규 창에만 적용하고 아래 기록을 소급 변경하지 않는다.

## 2026-12-14 신규 백업 종료 판정

`WriteFreezeVerified=false`, `RestoreVerified=false`, `CanRestore=false`, `BackupStatus=PRELIMINARY_ONLY`, `DeploymentAuthorized=false`.

### 신규 백업과 동결 증거

대상은 CT-20261213T195328526Z 하나다. 2~6장의 이전 백업과 구분한다. 원본을 읽기 전용으로 대조했고 백업 생성이나 VM 실행은 반복하지 않았다. 매니페스트 SHA-256은 `54C449F50E700103A0390D73EB601A15F47A7A26284F3A82BD7FCFC5527710E3`이다. 이번에 보존한 지문이며 생성 당시 외부 봉인과의 일치는 미확인이다.

- 매니페스트 461개 재해시 불일치 0, 추가 파일은 요약과 매니페스트뿐이다. 격리 VM 원본 evidence-new.json에서 COPY 120/120, 권한 878/878, R2 해시 452개 일치, 현재·보존 참조 279개 정상이다. 레지스트리 동등성 FAIL은 4장의 원본에도 없던 미참조 34행에 한해 사용자 승인 예외로 처리했다.
- summary.json과 Cloudflare dev 이력을 대조했다. 한국 시각 04시 54분 45초부터 04시 57분 22초까지 동결 버전, 이후 v19 100%다. Worker 503, PostgREST 405, DB 기본 읽기 전용, 기존 API·Auth 연결 교체, 쓰기 세션과 업로드 예약 0, 합산 튜플 카운터 8709→8709, R2 목록 동일을 기록했다. R2 분석은 04시 54분부터 04시 58분까지 읽기 1,995건, 쓰기 0건이다. 해제 후 두 프로브 401, DB 가드·설정 해제와 v19의 동결 변수 부재를 확인했다. 실제 원격 로그인·쓰기는 재시험하지 않았다.
- [기존 절차](BACKUP_WRITE_FREEZE.md)의 assess 결과는 9개 중 4개 충족(Worker, R2 작업·목록, 해제)이다. 미충족 5개는 당시 동결 승인자·시각 기록 미확인, Cron 생략 기록 0회(v19에는 스케줄 자체가 없음), 네 역할별 전후 읽기 전용 기록 부재, 300초 기준에 실제 60초 대기, 스키마별 전후 카운터 및 종료 시 쓰기 세션 수 부재다. 동결 전체도 157초여서 기존 증거만으로 대기 기준 충족은 불가능하다.
- 최초 수동 집계에서 위 다섯 조건을 충족으로 간주한 결과는 무효다. 최종 판정은 backup-write-freeze.cjs assess 출력을 backup-verification-status.cjs에 입력했다. summary.json의 자동 true로 대체하지 않았다. 동결 미충족으로 복원 승인과 전체 복구 승인이 함께 차단된다. 기준 예외를 별도 승인할지 결정하기 전까지 현 상태를 유지한다.

### VM 결과와 실패 수

serve-A-new.json과 serve-B-new.json의 최종 실행은 각각 18/20, 98/99 통과다. 두 실행 모두 passed=false다. 계정 테스트는 각 8/9다. 각각의 failed 배열에 같은 테스트의 짧은 이름(×)과 전체 경로(FAIL)가 들어가 총 문자열은 4개다. 실제 계정 실패는 실행별 1건씩이며 A의 별도 workerd 실패 1건까지 합쳐 실패 검사는 3건이다. 원본에 네 번째 독립 실패는 없다.

- A는 이전 스키마에서 standard 모드와 교사 생성 503을 확인했다. 최신 Worker를 먼저 붙이면 안 된다.
- B는 마이그레이션 4개와 데이터 보존, 복원 후 동결 해제, 합성 교사·학생 로그인, workerd HTTP 검사 및 저장소 2/2를 통과했다. 실패는 setFreeLaunch의 합성 관리자 변경 요청 400이다. 6.3의 권한 제한과 일치한다. 판정기 외부 입력은 B의 인증·HTTP·마이그레이션별 결과를 사용했다. 전체 테스트 통과나 공동 교사 운영 검증을 의미하지 않는다.
- 호스트 검증기의 실행 전제와 현재 페이지 파일 암호화 1, 크래시 덤프 0, Python·QEMU 로컬 덤프 설정 없음이 일치한다. 최대 절전은 VM 실행 중 꺼졌고 이전 기록과 현재는 켜져 있다. Defender와 방화벽은 활성 상태다. 최초 시스템 전체 설정 스냅샷은 미확인이다.
- #380~#383 병합, main fc40ed53에 포함, CI 워크플로 3개 성공. v19 브랜치와 암호화 원본은 보존한다. 임시 R2 인증 정보 폐기는 사용자 확인 대상이다.

### 온라인 전환 순서와 별도 승인

1. 백업 게이트 해결 후 대상 환경, 유지보수 시간, 롤백 및 단일 교사 선행 운영 여부를 승인받는다. Supabase dev 이력은 50개다. 원격 DB 승인 후 20261209150000(메일), 20261209150100(개인정보), 20261209150200(무료 정책), 20261210042218(비공개 교실) 순서와 소유자 지정·학생 승인 정책을 검토한다. 재구축 baseline과 review SQL은 제외한다.
2. Worker 배포는 별도 승인한다. v19에는 PRIVATE_CLASSROOM_OWNER_ID가 없고 저장된 v23은 임시 동결용이다. 검토한 main 커밋으로 바인딩, 소유자, R2, 메일·Cron, 인증 및 롤백 대상을 확인한다. 계정 Pages dev의 최근 배포는 성공했지만 main 일치와 실제 가입은 미확인이다. 별도 승인 후 웹 설정, Auth 리디렉션, SMTP·메일 확인·재설정, 필요 시 DNS를 검증한다.
3. 기본 설치본은 offline이다. 승인된 주소와 공개 키만 담은 저장소 밖 private-classroom JSON(apiBaseUrl, supabaseUrl, publishableKey, webAccountUrl은 endpoints 아래)에 대해 `npm.cmd run dist:windows -- --private-config "<외부 JSON 절대 경로>"`로 양쪽 설치본을 만든다. 배포 전 합성 계정으로 학생 가입·인증, 지정 교사와 학생 로그인, 게시·참여 코드·승인, 진도·제출·재로그인 후 동기화를 확인한다.
4. [다중 교사 전환 기준](MULTI_TEACHER_PROMOTION_GATES.md)은 별도다. 현재 교사 신청 웹은 닫혀 있고 기본 API는 403이다. 관리자 승인·공동 교사 경로와 권한 전환은 네 마이그레이션만으로 활성화되지 않는다. 검토용 경로의 운영 연결, 권한·롤백 검증 및 별도 승인 전에는 다중 교사 출시를 보류한다.

> 2026-12-14 v3 추가: 기존 네 플래그의 의미는 바뀌지 않는다. 제한적 위험 수용은 BackupIntegrityVerified, IsolatedRestoreVerified, ControlledFreezeVerified, ResidualRiskAccepted, CanRestoreWithAcceptedRisk, LimitedDeploymentAuthorized로 따로 표시한다([쓰기 동결 v3](BACKUP_WRITE_FREEZE.md)).

## 1. 상태 산정

`node scripts/backup-verification-status.cjs <evidence.json>`이 10개 항목을 서로 독립적으로 PASS·FAIL·NOT_RUN·INSUFFICIENT_EVIDENCE로 판정하고, 실패 원인을 CODE·DATA·ENVIRONMENT·EVIDENCE·APPROVAL로 구분한다. 입력은 guest.py의 `CT` 집계 줄과 작은 JSON 기록뿐이다.

| 항목 | 근거 |
|---|---|
| 파일 무결성 | 매니페스트 누락·불일치 0, 목록 밖 파일은 매니페스트와 요약뿐, R2 해시 검증 |
| PostgreSQL 데이터 복원 | 재덤프 COPY 행 지문 동일 |
| 스키마·권한 동등성 | TOC 동일, 권한 SQL 차이 0, 앱 역할 통계 초기화 권한 0 |
| R2 객체 정합성 | 네 하위 항목으로 보고: 객체 바이트 무결성, 현재·보존 참조 정합성, 레지스트리 전체 동등성, 예외의 서비스 영향. 레지스트리 차이는 원본 버킷에도 없고 참조가 없다는 기록과 **사용자의 예외 승인**이 있을 때만 전체 PASS |
| 계정·인증, API 기능, 최신 마이그레이션 | **이 백업을 복원한 데이터**에서 통과해야 PASS. 합성 스택 통과는 INSUFFICIENT_EVIDENCE |
| 쓰기 동결·시점 일관성 | [쓰기 동결 절차](BACKUP_WRITE_FREEZE.md)의 모든 단계 기록 |
| 전체 복구 가능성 | 위 모두 PASS |
| 운영 배포 승인 | 항상 별도 승인. 복원 증거에서 산정하지 않음 |

`RestoreVerified`에는 동결 확인이 필요하다. `CanRestore`는 여기에 최신 마이그레이션과 전체 복구 가능성까지 요구한다. `DeploymentAuthorized`는 언제나 false다.

## 2. 2026-12-13 백업의 현재 판정

| 항목 | 상태 | 원인 |
|---|---|---|
| 파일 무결성 | PASS | |
| PostgreSQL 데이터 복원 | PASS(120개 테이블) | |
| 스키마·권한 동등성 | FAIL | CODE: 3장. 수정 완료, VM 재실행 필요 |
| R2 객체 정합성 | INSUFFICIENT_EVIDENCE | APPROVAL: 객체 무결성 PASS, 참조 정합성 PASS, 레지스트리 동등성 FAIL(34행), 예외 영향 PASS(4장). 예외 승인 전 |
| 계정·인증 / API 기능 | NOT_RUN | ENVIRONMENT: 복원 데이터에서 실행하지 않음 |
| 최신 마이그레이션 호환성 | NOT_RUN | ENVIRONMENT |
| 쓰기 동결·시점 일관성 | INSUFFICIENT_EVIDENCE | EVIDENCE |
| 전체 복구 가능성 / 운영 배포 | NOT_RUN | EVIDENCE / APPROVAL |

승인 상태: `WriteFreezeVerified=false`, `RestoreVerified=false`, `CanRestore=false`, `DeploymentAuthorized=false`, `BackupStatus=PRELIMINARY_ONLY`. 실행 증거 파일은 Git에 넣지 않았다.

## 3. pg_stat_statements 권한 차이

원인은 복원 순서가 아니라 `pg_init_privs`의 부여자 출처다. guest.py는 일반 `initdb` 뒤 `pg_restore`가 확장을 부트스트랩 슈퍼유저(`supabase_admin`)로 만든다. 그 뒤 멤버 소유자를 `postgres`로 바꿔도 `pg_init_privs`는 `supabase_admin`을 계속 가리킨다. 관리형 원본은 `postgres` 기준으로 기록되어 있다(원격 카탈로그 조회로 확인). pg_dump는 권한을 `pg_init_privs` 대비 차이로 쓰므로 SQL 문장만 달라졌다.

고정 digest Supabase 이미지에서 그대로 재현했다. 기존 방식은 원본에만 3개, 복원본에만 7개로 실제 실행과 같았고, 실효 권한(aclexplode 기준)은 동일했다. guest.py는 소유자 재지정과 같은 트랜잭션에서, 소유자를 바꾼 확장 멤버의 `pg_init_privs`만 부트스트랩 역할에서 현재 소유자로 바꾼다. 그 결과 차이는 0/0이 되었다. 감사는 이제 권한 SQL 완전 일치(`a == b`)를 요구하고, anon·authenticated·service_role·authenticator의 통계 초기화 실행 권한과 `pg_read_all_stats`·`pg_monitor` 보유를 모두 0으로 요구한다. 원본도 이 조건을 만족한다.

카탈로그 직접 수정의 위험과 범위:
- `pg_init_privs` 갱신은 슈퍼유저만 할 수 있는 시스템 카탈로그 DML이다. 잘못된 `aclitem`을 쓰면 이후 덤프가 실패하거나 권한이 틀어질 수 있다.
- 그래서 다음으로 범위를 좁혔다.
  - 격리 VM의 일회용 복원본에만 적용한다.
  - 대상은 소유자를 바꾼 세 확장의 멤버뿐이다.
  - 역할 이름은 정규식으로 검사한다.
  - 결과는 `aclitem[]` 형변환으로 검증한다.
  - 소유자 재지정과 같은 트랜잭션에서 실행한다.
- 원격 DB에는 적용하지 않는다. 실효 권한은 바뀌지 않고, 덤프 비교용 출처 정보만 원본과 같아진다.

공식 지원 방식 검토:
- Supabase가 지원하는 복원 경로는 새로 만든 Supabase 프로젝트(또는 같은 이미지로 띄운 Supabase 스택)에 `pg_dump`/`pg_restore`로 넣는 것이다.
- 이때 확장과 `pg_init_privs`는 플랫폼 부트스트랩이 원본과 같은 방식으로 만든다. 그러면 이 정렬 단계가 필요 없다.
- 오프라인 VM은 일반 `initdb`로 시작하므로 그 부트스트랩을 재현할 수 없다. 정렬 단계는 이 차이만 흉내 낸다.
- 실제 복구 리허설은 새 프로젝트 경로로 하는 것이 맞다. 이는 원격 리소스 생성이므로 별도 승인 대상이다.

남는 위험(원본과 동일, 변경하지 않음): `PUBLIC`이 통계 뷰를 조회할 수 있고, anon·authenticated는 `extensions` 스키마 USAGE를 갖는다. `pg_read_all_stats`가 없으면 자기 역할의 쿼리 문장만 보이며, `extensions`는 PostgREST 노출 스키마가 아니다. 운영 권한 변경은 별도 결정 사항이다.

## 4. R2 객체 34개

- 원격 현재 상태도 백업과 같다. DB `ready` 486개, R2 452개, R2에만 있는 객체 0. 따라서 백업 시점 차이가 아니다.
- 34개는 모두 2026-12-08 15:19~15:25 UTC에 생성된 테스트 워크스페이스 8개의 전체 객체다(워크스페이스 파일 18, 테스트 8, 첨부 8).
- 8개 워크스페이스는 모두 삭제되어 휴지통에 있고(보존 기한 2027-01-07), 수업·문제·노드·테스트·수강·제출·게시·버전·백업·의존성이 0이다. 휴지통에서 복원해도 이 객체를 참조하는 행이 없다.
- R2 분석상 2026-12-08~14 기간의 삭제는 2026-12-08 15시(UTC) 한 시간의 `DeleteObject` 110건뿐이고, 같은 시간에 이 워크스페이스들의 업로드가 있었다. [Phase 4D 원격 E2E 기록](REMOTE_DEPLOYMENT_PHASE_4D.md)의 "E2E에서 생성한 R2 객체 정리 완료"와 일치한다. `service_role`에는 `storage_objects` DELETE 권한이 없어 행은 `ready`로 남았다.
- 자동 정리 작업은 Cron에 등록되어 있지 않고 플래그도 꺼져 있어 원인이 아니다. 다만 정리 작업은 R2에 객체가 없는 행을 `delete_pending`으로 바꾼 뒤 아무 보고 없이 건너뛰었다. 이제 `absentR2Objects`·`heldR2Objects`로 집계하며, 없는 객체를 deleted로 표시하지 않는 기존 격리는 유지한다.

결론: 실제 데이터 손실은 없다(사용 중·보존 의무 참조 0). 레지스트리 정합화(34행 상태 변경)는 원격 데이터 변경이므로 별도 승인 대상이며 이번에 하지 않았다.

재발 방지: E2E 정리는 R2 객체를 직접 지우지 않는다. 워크스페이스를 API로 삭제(휴지통)하고, 레지스트리가 `delete_pending`을 거쳐 정리 작업이 R2 삭제와 `deleted` 표시를 함께 하게 둔다. `workspace-storage.integration.test.ts`는 흐름이 끝난 뒤 두 가지를 확인한다. 범위 안의 `ready` 행은 모두 버킷에 객체가 있어야 하고, 버킷 객체는 모두 삭제되지 않은 행이 있어야 한다.

## 5. 이용 제한 계정과 삭제된 워크스페이스

- 원격 계정 64개 중 62개는 2026-12-08에 생성된 테스트 형식 이메일 계정이며, 모두 같은 100년(`876000h`) 이용 제한 상태다. Phase 4D·5D 원격 기록이 "FK 때문에 삭제할 수 없는 테스트 계정은 `ban_duration: 876000h`로 비활성화"라고 남긴 절차와 일치한다. 실제 서비스 이상 상태가 아니라 의도된 E2E 정리 결과다.
- 이용 제한이 없는 2개는 2026-12-09 생성, 교사 역할 없음. 워크스페이스 41개는 모두 이용 제한된 테스트 계정이 만들었고 20개가 삭제(휴지통)되었다. 제출 23건은 모두 삭제된 워크스페이스와 이용 제한된 학생 계정에 속한다(Phase 6E 기록: E2E 워크스페이스 게시 해제·정리).
- 원격 DB 마지막 마이그레이션은 `20261209140000`(50개)이며, 2026-12-09 04:39 UTC 이후 새 객체·제출이 없다. 저장소 main에는 55개가 있다.
- 따라서 이 백업에는 정상 로그인 가능한 교사가 없다. 복원 데이터 기능 검증에는 격리 환경의 합성 계정이 필요하다. 원본 계정의 제한 해제·비밀번호 변경은 하지 않는다.
- 로그인·HTTP 경로는 `workers/api/test/integration`의 일회용 스택 테스트(CI `Worker DB integration`)가 최신 main 마이그레이션과 합성 계정으로 검증한다. 이번에 "이용 제한 계정의 유효 토큰 거부" 회귀를 추가했다.
- 정정: 이전 보고의 "`GET /v1/me`는 토큰만 확인해 프로필을 읽을 수 있다"는 틀렸다. RLS 정책(`profiles_select_own`·`roles_select_own`)이 이미 살아 있는 세션을 요구해 행을 숨겼고, 응답은 404였다. 데이터 노출은 없었다. 다만 클라이언트가 404를 로그아웃 신호로 보지 않으므로, 이제 이 경로도 `verify_live_session`을 먼저 확인해 401 `session_revoked`를 준다.
- 세션 생존 확인을 하지 않는 인증 경로는 `POST /v1/me/roles:request-teacher` 하나다. 항상 403을 주고 아무것도 쓰지 않는다.
- R2 접근은 모두 세션 생존 확인을 거치는 Worker 경로뿐이며, 서명 URL은 없다.
- 공개 경로(카탈로그, 상태, 상태 확인)는 인증과 무관하다.

## 6. 2026-12-14 격리 VM 재검증 결과

검증 코드: PR #383의 `34b559b7`(검토 고정 래퍼 `Verify-ClassTime-v2.ps1`는 `4fe60605`). 키트 봉인 `ee5761c2…`. 함께 고정한 서버:
- GoTrue v2.199.0: 원격 `auth.schema_migrations` 최신 버전과 일치하는 버전
- PostgREST v14.5

원본 백업 X:는 읽기 전용으로 마운트했다. VM 네트워크는 `restrict=on`이고, 호스트 127.0.0.1로 들어오는 포트 2개만 열었다. VM 안에서 외부로의 연결 차단을 확인했다. 실제 사용자 비밀번호와 기존 인증정보는 쓰지 않았고, 실행마다 새로 만든 ES256 키와 합성 계정만 사용했다. 이메일 키는 설정하지 않았다.

### 6.1 실제 백업 데이터 검증(증거 모드, 계정·인증 없음)

결과는 `REVIEW_REQUIRED`다. 이 모드의 정상 종료이며, 승인 플래그는 모두 FALSE로 유지된다.
- 권한 비교: `catalog 0 0`(이전 3/7). 권한 874/874 일치, 차이 0. stats 전용 차이 0, 재설정 권한 0, 통계 읽기 역할 0, 확장 소유자 0, `pg_init_privs` 부트스트랩 권한 부여자 0.
- 데이터: COPY 120/120 일치, 표 불일치 0, R2 해시 452, 고아·불일치 0.
- 이용 제한 계정 62개, 삭제 계정 0개. 4장·5장의 판단과 같다.
- R2 34개: `EVIDENCE_ONLY 34`. 4장의 네 하위 상태는 바뀌지 않았다.

### 6.2 환경 A: 백업 시점 스키마 + 합성 계정

검증 대상:
- Auth 생성·로그인
- workerd에서 실행한 운영 진입점: 상태 확인, JWKS로 JWT 검증, `/v1/me`, 권한, 위조 키 거부
- 학생의 워크스페이스 생성 403, 다른 사용자 읽기 차단
- `WRITE_FREEZE`: 쓰기 503, 읽기 유지
- 이용 제한 401, 로그아웃 401, 다른 계정 영향 없음
- 실행 전 행 보존

계정 통합 테스트 결과는 8/9이고, DB 쓰기 동결 테스트가 통과했다. 실패 2건은 백업 이후에 추가된 마이그레이션이 필요한 경로다.
- `free_open_launch` 모드: `20261209150200`이 필요하다.
- 교사 워크스페이스 생성의 `classroom_owner_matches`: `20261210042218`이 필요하다.

최신 Worker를 이 백업 스키마에 그대로 붙일 수 없다는 뜻이며, 복구 절차에서는 마이그레이션 적용이 먼저다.

### 6.3 환경 B: 별도 복원본 + 최신 main 마이그레이션 4개 + 검토 SQL

- 마이그레이션 4개를 CLI와 같은 방식(파일별 트랜잭션)으로 적용했다. 롤백 리허설 후 커밋했다.
- 실행 전 행 보존을 확인했다. 54개 표의 행 수와 ID 해시가 같았다.
- 검토 SQL 34개를 CI 순서대로 적용했다(롤백 리허설 후 커밋).
- workspace-storage 통합 테스트 2/2. 레지스트리와 버킷의 일치도 포함한다.
- workerd 스모크 전 항목 통과. 교사 생성 201, 다른 사용자 403을 포함한다.
- 계정 통합 테스트 8/9: 동결 테스트가 복원 데이터에서 통과했다.

실패 1건은 의도된 보안 동작이다. 복원 데이터에서는 실제 수업 소유자만 관리자이므로, 합성 관리자의 서비스 플래그 변경은 400으로 거부된다(`private.is_service_admin`).

다중 교사 HTTP 테스트는 실행하지 않았다(NOT_RUN). 이 테스트는 빈 DB를 전제로 하며, 검토 단계 Worker가 필요하다.

### 6.4 이번 재검증에서 찾아 고친 결함

DB 기본값 `default_transaction_read_only`만으로는 PostgREST 쓰기가 막히지 않았다. CI와 VM에서 같은 결과가 재현되었다. [BACKUP_WRITE_FREEZE.md](BACKUP_WRITE_FREEZE.md)의 사전 요청 가드(`scripts/backup-write-freeze/`)로 고쳤고, VM의 환경 A·B와 CI에서 검증했다.

## 7. 도구 정리

| 도구 | 역할 | 정리 |
|---|---|---|
| `offline-backup-inventory.cjs` | 내용을 읽지 않는 호스트 사전 검사 | 유지(guest 검사 전 단계) |
| `windows-recovery-status.cjs` | WSL2·Docker 준비 검사 | 실제 경로(QEMU·WHPX)는 `host.py check()`가 검사하므로 보조 정보로만 사용 |
| `synthetic-pg17-recovery.cjs`, `synthetic-supabase-container.cjs` | 합성 복원·고정 이미지 | 권한 정렬 회귀도 같은 컨테이너 도구를 재사용 |
| `offline-restore/host.py`·`guest.py`·`init.sh` | 실제 백업 VM 검증 | 권한 정렬·엄격 감사 반영 |
| `backup-verification-status.cjs` | 항목별 판정·승인 산정 | host.py의 고정 승인값 대신 사용 |
| `backup-write-freeze.cjs` | 동결 계획·SQL·판정 | 새 백업 전용 |

`D:\CT-VM-Prep-20261214\Verify-ClassTime.ps1`은 검증기 리비전 `ec5e6d31`을 고정한다. 수정된 guest.py로 재실행하려면 새 리비전을 검토하고 고정값을 바꿔야 한다(사용자 승인). host.py는 최대 절전이 꺼져 있어야 실행되며, 현재는 켜져 있다.
