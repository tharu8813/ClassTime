# 백업 쓰기 동결 절차

[비공개 백업·복구 승인 게이트](PRIVATE_CLASSROOM_BACKUP_RECOVERY.md) 3장 1단계("승인된 유지보수 절차로 쓰기 중지")의 실행 절차다. **2026-12-14 dev에서 v19용 절차 실행, [최종 판정](BACKUP_VERIFICATION_STATUS.md)은 동결 기준 미충족.** 실제 동결 적용·서비스 중단·운영 백업은 각각 사용자 승인이 필요하다. 2026-12-13 백업은 동결 증거가 없으므로 `PRELIMINARY_ONLY`로 보존하며 이 절차로 소급 승격하지 않는다.

## 신규 창의 기준 v3 (2026-12-14, 사용자 승인으로 설계·구현, 실행은 별도 승인)

호스팅 Supabase에서는 관리형 역할을 바꾸지 않고 `postgres` 연결의 명시적 READ WRITE를 막을 수 없다. v3는 이 사실을 숨기지 않는다. v2를 완화하지 않고 별도 기준으로 둔다. v1·v2 기록과 기존 판정은 그대로다.

- **전체 쓰기 동결이 아니다.** 관리자 경로 네 개(direct, pooler, explicitReadWrite, poolerReadWrite)가 실제로 거부된 증거가 없으면 `fullWriteFreeze=false`이고 `WriteFreezeVerified`는 FALSE로 남는다.
- **v3 통제 16개**(`V3_STEPS`): 승인(criteriaVersion 3, 백업 ID, 환경 일치), Worker 100% 503 동결, Auth 4경로와 PostgREST 2경로의 실제 차단, Cron(N/A 또는 실제 건너뜀), 백업 세션 읽기 전용(pg_dump REPEATABLE READ READ ONLY + `PGOPTIONS=default_transaction_read_only=on`, 쓰기·DDL 0), 관리자 접근 격리, 300초 이상 대기와 쓰기 트랜잭션·업로드 예약 0, 스키마별 카운터, 통계 초기화 없음, 시퀀스 다이제스트 동일, R2 쓰기 0, 목록 동일, R2 객체 무결성, DB↔R2 실제 참조, 안전한 해제.
- **관리자 접근 격리는 가정이 아니다.** 비밀번호 보유자 수가 아니라 실제 세션을 본다. 관리형 서비스 역할과 이 스크립트(`application_name=classtime-backup*`)를 제외한 클라이언트 세션을 창 전체에서 10초 이내 간격으로 표본 조사하며 한 번이라도 1 이상이거나 간격이 비면 실패다. 사전 접근 검토 파일(다른 에이전트·CLI·대시보드 작업 중지, 다른 자격 증명 보유자 0, 미확인 경로 0)이 없으면 스크립트가 비밀번호 입력 전에 멈춘다.
- **잔여 위험**: 모든 통제가 PASS일 때만 `adminExplicitReadWrite` 하나가 이름 붙는다. 통제 실패, 미확인 경로, 실제 데이터 변경, 증거 누락, 복원 실패는 위험이 아니라 FAIL이며 수용할 수 없다.
- **위험 수용**은 별도 사용자 결정이다. `scope=residual-risk`, criteriaVersion 3, 같은 backupId와 environment, 정확히 같은 위험 목록, 승인자·시각·보완 조치 참조가 필요하다. 격리 복원과 최신 마이그레이션 호환이 PASS여야 한다. 다른 백업이나 환경에 자동 적용되지 않는다.

| 상태 | 의미 |
|---|---|
| WriteFreezeVerified / RestoreVerified / CanRestore / DeploymentAuthorized | 기존 의미 그대로. v3 잔여 위험이 있으면 FALSE |
| BackupIntegrityVerified | 파일·PostgreSQL 복원·권한·R2 일치 |
| IsolatedRestoreVerified | 위 + 실제 인증·Worker API 흐름 |
| ControlledFreezeVerified | v3 통제 16개 PASS (전체 동결 아님) |
| ResidualRiskAccepted | 이 백업·환경에 한정한 사용자 수용 기록 일치 |
| CanRestoreWithAcceptedRisk | 위 넷과 최신 마이그레이션 호환이 모두 참. BackupStatus=`VERIFIED_WITH_ACCEPTED_RISK` |
| LimitedDeploymentAuthorized | 항상 FALSE. 제한적 배포는 별도 승인 |

스크립트가 직접 수집하지 못하는 항목(Auth 테스트 계정 차단 확인, Cron 기록, R2 분석 조회, 실제 참조 검증, 해제 후 로그인·쓰기 확인)은 `freeze-records.v3.json`의 `operatorSupplied`에 나열되며, 채워지기 전에는 판정기가 FAIL을 낸다.

## 신규 창의 기준 v2 (2026-12-14, 실행 보류)

버전 없는 기존 기록은 v1으로만 재현한다. 기존 판정이나 과거 승인을 v2로 옮기지 않는다. 신규 창은 최상위와 writeFreeze 원본에 동일한 숫자 criteriaVersion=2와 고유한 backupId를 둔다. 승인 JSON에도 같은 backupId(CT- 뒤 UTC yyyyMMddTHHmmssfffZ), scope=write-freeze, 실제 approvedBy와 시간대 포함 approvedAt을 기록한다. 승인 파일은 승인 후에만 만든다. 승인 일시는 동결보다 늦을 수 없다. 실행기는 승인된 backupId를 새 백업 폴더와 summary의 부분 증거에 그대로 사용한다. 이미 존재하는 폴더는 덮어쓰지 않는다. 부분 FreezeRecords는 전체 v2 원본을 대신하지 않는다.

| 조건 | v1 | v2 |
|---|---|---|
| 예약 작업 | 생략 1회 이상 필수 | 등록 수가 양수이고 scheduled 핸들러가 있으면 창의 예정 횟수 전부 실제 생략, 실행 0, 생략 로그 및 해제 후 재개가 필요하다. 등록 0, 핸들러 없음, 예정·생략·실행 모두 0일 때만 N/A다. 두 경우 모두 해당 버전의 전 구간 설정 불변과 완전한 실행 로그가 필요하다. 설정 화면 한 장이나 로그 미수집은 FAIL이다. |
| 자체 호스팅 | 네 역할 설정 | self-hosted는 네 역할의 양쪽 설정과 아래 경로별 실측을 모두 요구한다. |
| Supabase | 역할 설정 동일 요구 | supabase-hosted는 관리 역할을 변경하지 않은 상태로 관리 서비스 검토 기록과 공통 실측을 요구한다. 역할 설정 강제 변경, 권한 상승, 시스템 카탈로그 수정 금지. |
| 시간과 원본 | 불리언 집계 | 서버 시각, 승인 범위, 배포 버전 및 백업 ID를 대조한다. 시작→전 스냅샷→후 스냅샷→해제 순서다. Cron·R2·백그라운드 증거는 전체 구간을 포함한다. 누락·불일치 FAIL, N/A는 예약 작업만 가능하다. |

### 공통 실측과 지원 범위

1. Worker 100% 동결과 시작·종료 503, DB 읽기 전용 및 PostgREST 가드, 세션 교체를 확인한다. 차단 시각부터 최소 300초와 최대 요청 시간 이상 대기한다. 진행 중 예약 업로드와 양쪽 쓰기 세션은 0이어야 한다. 일곱 스키마별 튜플 수를 비교한다. 누락을 0으로 간주하지 않는다. 카탈로그에 존재하며 통계 대상 표가 없는 스키마의 합계는 문자열 '0'으로 수집한다. 존재하지 않는 스키마 또는 NULL 통계는 불합격이다.
2. 가입, 로그인, 토큰 갱신, 계정 수정, PostgREST 사용자·서비스 역할, 직접·풀러 일반 및 명시적 READ WRITE 각각에 대해 정상→차단→정상 대조와 변경 0, 근거 참조를 남긴다. 동결 중 시험은 전 스냅샷 전에 한다. 장애나 인증 실패는 증거가 아니다. Auth는 DB 읽기 전용 오류 25006 연계, PostgREST는 405와 25006, DB는 25006 또는 권한 거부 42501 또는 검증된 네트워크 거부를 확인한다. 별도 승인된 합성 계정과 격리 환경만 쓴다.
3. 관리 작업, 내부 작업 큐, DB 예약 작업, 웹훅, Storage, 관리 콘솔, 기존 연결과 백업 계정을 검토한다. 관리형 서비스의 미확인 경로 또는 쓰기가 하나라도 있으면 FAIL이다. R2는 분석상 쓰기 0과 전후 목록 일치를 모두 요구한다. 원본 증거와 로그 참조의 진위는 검토자가 대조한다. 판정기는 외부 로그를 직접 조회하지 않는다.
4. 해제 후 원래 배포와 응답, DB 설정·가드 제거, 로그인과 쓰기 복구를 확인한다. 동결 PASS만으로 복원·배포를 승인하지 않는다. 매니페스트, R2, 실제 격리 복원과 데이터·권한·인증·API·마이그레이션 검증은 그대로다.

[Supabase 권한 안내](https://supabase.com/kb/troubleshooting/permission-errors-when-granting-custom-roles-access-to-the-auth-schema-9e32e7)에 따르면 postgres는 슈퍼유저가 아니며 예약된 Auth 관리 역할을 취득할 수 없다. [네트워크 제한](https://supabase.com/docs/guides/platform/network-restrictions)은 직접 연결과 풀러에 적용되며 HTTPS Auth·PostgREST·Storage는 별도로 검증한다. 제한된 출발지와 쓰기 권한이 없는 전용 백업 계정으로 필요한 덤프 범위가 확보되는지 격리 검증한다. 기존 연결과 관리형 쓰기까지 입증할 수 없다면 Supabase 지원을 통해 유지보수 범위와 증거 제공 가능성을 확인한다. 어느 방식도 검증 전에는 통과 근거가 아니다.

### 호스팅 읽기 전용 조회 결과 (2026-12-14)

원격 dev의 카탈로그만 SELECT로 조회했다. 기존 `supabase_read_only_user`는 LOGIN 및 BYPASSRLS 역할이고 pg_monitor·pg_read_all_data를 상속한다. 조사한 비시스템 스키마의 테이블·파티션·물리화 뷰 121개에 SELECT 권한이 있고 직접 INSERT/UPDATE/DELETE/TRUNCATE 권한과 조사 범위의 시퀀스 USAGE/UPDATE 권한은 0건이다. 스키마 CREATE와 역할 생성·DB 생성·복제 권한도 없었다. api/private는 존재하지만 통계 대상 표가 없다. pg_cron/pg_net/pgmq 확장은 설치 목록에 없었다. 이 결과는 권한 메타데이터일 뿐 해당 관리형 계정의 접속 지원, 실제 덤프·역할 덤프·복원, 함수 및 관리 경로의 쓰기 차단, 관리자 연결의 격리를 보장하지 않는다. 관리형 계정의 비밀번호·권한을 변경하거나 추정하지 않는다. 기존 postgres의 읽기 전용 기본값은 현재 off였다. 데이터·개인정보는 조회하지 않았다.

[공식 복원 안내](https://supabase.com/docs/guides/self-hosting/restore-from-platform)와 [역할 안내](https://supabase.com/docs/guides/database/postgres/roles)를 확인했다. 관리형 계정의 외부 연결과 전체 덤프에 대한 지원은 미확인이다. 읽기 전용 후보의 존재만으로 기존 관리자 연결의 쓰기가 막히지 않는다. 지원되는 백업 경로와 격리를 확인하기 전 실행 중단을 유지한다.

현재 실행기의 postgres 연결은 격리 DB에서 기본값 on에도 명시적 READ WRITE 삽입이 가능했다. 롤백 후 잔여 행은 0이었다. 실행기는 원격 접속 전에 중단한다. v19에서 fetch만 확인한 과거 조회는 신규 창의 미실행 증거가 아니다. 아래는 원격 변경이 없는 점검·판정 명령이다. JSON은 암호화된 증거 볼륨에서만 읽는다. 새 백업 실행 명령은 아직 유효하지 않다.

```powershell
powershell.exe -NoProfile -NonInteractive -File .\scripts\backup-write-freeze\run-final-backup.ps1 -PreflightOnly
node scripts/backup-write-freeze.cjs assess B:\evidence\freeze-v2.json
node scripts/backup-verification-status.cjs B:\evidence\review-v2.json
```

freeze-v2.json은 원본 집계이며 review-v2.json의 writeFreeze에 같은 객체를 넣는다. 판정 결과를 입력으로 재사용하지 않는다. [회귀 테스트](../../tests/backup-write-freeze.test.cjs)의 hosted 함수는 필드 형식 설명용 합성 예시다. 실측값으로 대체하지 않은 예시는 승인 증거로 쓸 수 없다.

## v1 후속 사전 점검 이력 (아래는 개정 전 기록)

저장소 루트에서 아래 명령만 실행한다. 네트워크, 인증 정보, 볼륨이 필요 없다. 현재 조합에서 종료 코드 1이 예상된다. 이는 로컬 차단 조건 검사이며 원격 검증 성공이나 실행 허가를 뜻하지 않는다.

```powershell
powershell.exe -NoProfile -NonInteractive -File .\scripts\backup-write-freeze\run-final-backup.ps1 -PreflightOnly
```

| 판정 필드 | 수집 방법과 현재 제약 |
|---|---|
| approval | 신규 창을 명시적으로 승인할 때만 원본 승인 기록을 보존한다. 별도 암호화 볼륨의 JSON을 -ApprovalFile로 전달한다. scope는 write-freeze, approvedBy는 실제 승인자 식별자, approvedAt은 원래 승인 시각(시간대가 있는 ISO 8601)이다. 형식 검사는 신원 확인을 대신하지 않는다. 현재 미승인이다. |
| workerFrozen | 해당 실행의 동결 버전 ID, WRITE_FREEZE=true, 시작·종료 쓰기 거부 503과 PostgREST 405를 확인한다. |
| cronSkipped | Cloudflare MCP 조회에서 dev 활성 v19 100%, handlers=[fetch], schedules=[]였다. 동결 소스 8fa8b6fa에도 scheduled 핸들러가 없다. 생략 0회는 기준 1회 미달이다. 대기 시간을 늘리거나 가상 실행을 추가해 통과시킬 수 없다. |
| databaseWritesBlocked | 기존 freeze.sql은 DB 기본값과 PostgREST 가드를 설정한다. SNAPSHOT_SQL은 네 역할 각각의 pg_db_role_setting을 요구한다. DB 기본값만으로는 모두 false다. 격리 postgres는 supabase_auth_admin 설정을 바꿀 수 없었고 dev에서도 직접 ADMIN OPTION은 없었다. 원격 변경 가능 여부는 미검증이다. 역할별 설정과 원상 복구가 모두 가능한 승인된 관리 경로가 필요하다. |
| inflightDrained | 실제 300초 이상, 최대 요청 시간과 예약 주기 이상 대기 후 쓰기 세션·업로드 예약 0을 확인한다. |
| dbWriteCountersStable | 동결 중 덤프 직전과 복사 직후 새 세션에서 동일한 SNAPSHOT_SQL을 실행한다. public, private, api, auth, storage, vault, supabase_migrations 중 표가 있는 스키마별 합계를 각각 비교하고 양쪽 writers=0을 확인한다. |
| r2WriteOpsZero | 전체 창의 R2 분석 결과를 actionType, requests 단위로 별도 보존한다. 누락·빈 응답·쓰기 발생은 불합격이다. |
| listingStable | 동결 후 목록과 복사 후 목록을 대소문자까지 비교한다. 동결 전 접근 시험 목록은 증거로 쓰지 않는다. |
| released | 실패해도 DB 해제와 v19 복귀를 각각 시도하고 가드·설정 제거, 실제 배포와 프로브를 확인한다. 실제 로그인·쓰기와 예약 재개는 별도 확인한다. |

격리 실측은 고정 Supabase 이미지와 disposableSupabase를 사용했다. 네트워크 없는 일회용 DB에서만 관리자로 네 역할을 설정하고 실제 300초 대기했다. 한국 시각 06시 12분 18초에 연속 채취한 두 스냅샷은 네 역할 모두 true, writers 0, vault 2 및 나머지 여섯 스키마 0으로 동일했다. assessFreeze에서 DB 관련 3개 조건을 통과했다. 역할 설정과 DB 기본값을 복구하고 컨테이너를 정리했다. 이 실험은 백업 구간이나 원격 권한을 입증하지 않는다. 나머지 6개를 합성 값으로 채우지 않았다.

기존 기준으로는 현재 v19에서 9/9가 불가능하다. 실제 예약 실행을 생략할 수 있는 승인된 환경과 DB 역할별 설정·복구 수단을 확보한 뒤 수집·해제 절차 전체를 다시 격리 점검한다. 승인 전 신규 배포, 트리거 생성, 권한 변경은 하지 않는다. 이전 백업의 증거는 수정하지 않는다.

실행 준비가 끝나면 이전 컨테이너를 분리하고 새 빈 VeraCrypt 볼륨(예: B:, 읽기·쓰기, 암호 캐시 끔)을 사용한다. 복원 검증 시 해당 새 볼륨을 X: 읽기 전용으로, 별도 빈 작업 볼륨을 R: 읽기·쓰기로 연결한다. 준비 항목은 로컬 Docker, 고정 이미지, Wrangler 인증, 승인된 Supabase 세션 풀러 주소와 DB 암호, 임시 버킷 한정 읽기 키, R2 분석 조회 권한이다. 비밀값은 대화·명령 인수·승인 파일에 넣지 않는다.

summary.json의 FreezeRecords는 부분 기록이다. 실제 Cron 생략 및 R2 분석 원본을 같은 창 기준으로 합쳐 별도 암호화 기록으로 보존하고 assess와 최종 판정기를 순서대로 사용한다. 요약의 자동 승인은 금지한다. 실제 중단 중 로그인·갱신·저장·제출이 실패한다. 해제 실패 시 해당 실행에 사용한 풀러 주소로 -ReleaseOnly를 실행하고 기존 v19 100%와 DB 설정 복구를 독립 확인한다. 정상 서비스에서 해제 명령을 시험하지 않는다.

## 1. 쓰기 경로 조사 (2026-12-14, main `fb8c9f17` 기준)

| 경로 | 실제 쓰기 | 차단 수단 | 증거 |
|---|---|---|---|
| 교사·학생 데스크톱 | 앱 데이터는 모두 Worker `/v1`. Auth만 직접 호출(`electron/cloud/auth.cjs`: 로그인·토큰 갱신·로그아웃 → `auth.*` 쓰기) | Worker 게이트 + Auth DB 역할 읽기 전용 | POST 503, `auth` 튜플 카운터 불변 |
| 웹 계정·관리자 페이지 | Supabase Auth 직접(가입·재설정·로그인), 나머지는 Worker | 위와 동일 | 위와 동일 |
| Worker API(관리자 기능 포함) | 모든 비안전 메서드(POST·PUT·PATCH·DELETE) | `WRITE_FREEZE='true'` 배포 → 503 `maintenance`/`write_freeze` | 고정 버전 ID, 쓰기 프로브 |
| Resend 웹훅 | `POST /v1/webhooks/resend` | Worker 게이트(Resend가 재시도) | 위와 동일 |
| Cron(5분) | 이메일 발송 작업과 `automation_runs` 기록. 저장소 정리 작업은 Cron에 등록되어 있지 않음 | 같은 변수로 Cron 전체 생략 | `automation_runs` 공백 |
| 이메일 발송 | Cron 발송 작업(위), Auth 메일은 Auth 쓰기 경로 | 위 두 수단 | 위 두 증거 |
| R2 업로드·삭제 | Worker 바인딩만. 다른 쓰기 토큰은 확인되지 않음(미확인으로 취급) | Worker 게이트 | R2 분석에서 읽기 외 작업 0건 |
| Supabase 직접 쓰기 | 사용자 토큰의 PostgREST 직접 쓰기(예: `profiles` 갱신), `service_role` 보유자, Auth 서버, 대시보드 SQL | [`freeze.sql`](../../scripts/backup-write-freeze/freeze.sql): PostgREST 사전 요청 가드(읽기-쓰기 트랜잭션 거부, 25006) + DB 기본 읽기 전용 + API 역할 연결 교체 | 쓰기 거부(405/25006), 트랜잭션 ID 보유 세션 0 |
| 진행 중 요청·대기열 | 배포 전 시작된 요청, Cron 실행 중 작업 | 5분 이상 및 Cron 1주기 대기 | `writers=0`, 프로브 |

클라이언트는 Auth와 PostgREST에 Worker 없이 접근할 수 있으므로 Worker 게이트만으로는 동결이 아니다.

`MAINTENANCE_MODE`·DB `maintenance_mode` 플래그는 `/v1/client-compat`에 점검 표시만 하고 **아무 쓰기도 막지 않는다.** 그래서 이번 변경으로 `workers/api/src/middleware/write-freeze.ts`를 추가했다. 이 게이트는 배포 변수만 보며(DB 쓰기로 해제될 수 없음), 정확히 `'true'`일 때만 동작하고, 본문·버전 검사보다 먼저 모든 쓰기를 같은 방식으로 거부한다. 읽기(GET·HEAD·OPTIONS)와 `/v1/health`는 유지한다. 동결 중 읽기 요청 안에서도 쓰기가 일어나지 않도록 두 겹을 더 두었다. 하나는 Supabase로 가는 단일 경로(`db/upstream.ts`)로, 부수효과 있는 호출(GET이 아니고 재시도 불가로 표시된 호출)을 나가기 전에 거부한다. 다른 하나는 안전 메서드에 R2를 읽기 전용으로만 주는 것이다. 읽기로 표시된 RPC는 모두 SQL에서 `stable`이거나 해당 분기에 쓰기가 없음을 확인했다.

### 1.1 검증(격리 환경)

| 확인 항목 | 방법 | 결과 |
|---|---|---|
| 모든 쓰기 HTTP 차단 | 등록된 모든 비안전 경로를 요청(`write-freeze.test.ts`) | 503, 업스트림 호출 0 |
| GET 내부 쓰기 | 쓰기를 시도하는 GET 처리기로 DB RPC·R2 put 시도 | 503, 읽기 RPC만 나감, 객체 미생성 |
| Cron·백그라운드 | `handleScheduled` | 작업·기록 0 |
| Auth·PostgREST 직접 쓰기, RPC | 일회용 실제 Auth·PostgREST 스택에서 DB 기본값 적용(`account-api.integration.test.ts`) | 사용자·service_role 쓰기 405/25006, 로그인·갱신·관리자 생성 실패, 행 불변 |
| API로 설정 해제 시도 | `rpc/set_config` 호출 | 노출되지 않음 |
| 해제 후 복구 | 설정 제거·연결 교체 뒤 쓰기·로그인 | 정상 |

DB 기본값만으로는 부족하다(2026-12-14 CI와 복원 VM에서 확인): PostgREST는 변경 요청마다 `BEGIN ... READ WRITE`를 명시해 기본값을 덮어쓰므로, 기본값만 켠 상태에서 사용자 토큰의 `profiles` PATCH가 성공했다. 그래서 PostgREST 사전 요청 가드를 함께 쓴다. GET과 STABLE 함수 RPC는 PostgREST가 읽기 전용으로 열기 때문에 계속 동작한다(Worker의 세션 생존 확인 포함). dev 백업 기록에서 authenticator 사전 요청 설정과 해제를 확인했다. 실행 전 승인 단계에서 같은 권한으로 리허설한다.

남는 우회 경로: DB 비밀번호를 가진 운영자의 직접 연결(대시보드 SQL 포함)은 세션에서 `set default_transaction_read_only = off`로 끌 수 있다. 이것은 API로는 도달할 수 없다. 그래서 동결 판정은 설정값이 아니라 쓰기 거부 프로브, 트랜잭션 ID 보유 세션 0, 튜플 카운터 불변, R2 분석을 함께 쓴다. 카운터와 분석은 보조 증거이며 단독으로 판정하지 않는다. 이전 Worker 버전은 배포 교체로 사라지고, 배포 시점에 진행 중이던 요청은 3단계 대기로 끝난다. R2 쓰기 토큰은 Worker 바인딩 외에 확인되지 않았다. 확인할 수 없는 경우를 대비해 R2 분석 0건을 함께 요구한다.

## 2. 자동화와 판정

`node scripts/backup-write-freeze.cjs plan`은 10단계를, `sql`은 읽기 전용 스냅샷 SQL을 출력한다. `assess <records.json>`은 운영자가 모은 기록을 단계별 참/거짓으로 바꾸고, `scripts/backup-verification-status.cjs`가 그 결과로 `WriteFreezeVerified`를 산정한다. 원격에 접속하거나 동결을 켜는 코드는 없다.

다음이 모두 참이어야 동결로 인정한다: 사용자 승인 기록, 동결 버전의 쓰기 프로브 503, Cron 생략, 네 역할 읽기 전용, 대기 시간과 트랜잭션 ID 보유 세션 0, 백업 전후 스키마별 튜플 카운터 동일, R2 분석의 읽기 외 작업 0건, 목록 동일, 해제 후 쓰기 정상. **목록이 같다는 것만으로는 동결이 아니다**(테스트로 고정).

R2 분석은 2026-12-14에 읽기 전용으로 확인했다. 2026-12-11~14 `classtime-dev`에는 읽기 작업만 있었다. 스냅샷 SQL도 원격에서 읽기 전용으로 실행해 문법과 현재 기준값(쓰기 세션 0, 읽기 전용 역할 0)을 확인했다.

## 3. 실행 절차(승인 후)

1. 승인·안전 조건: 창 시작 시각, 진행 중 배포·마이그레이션·다른 에이전트 작업 없음 확인.
2. 차단: 같은 Worker 코드를 `WRITE_FREEZE=true`로 배포하고 버전 ID 기록 → `postgres`(DB 소유자) 세션에서 [`freeze.sql`](../../scripts/backup-write-freeze/freeze.sql) 실행(가드 함수·`pgrst.db_pre_request`·DB 기본 읽기 전용·설정 재적재·`authenticator`·`supabase_auth_admin` 연결 교체).
3. 종료 확인: 5분 이상 및 Cron 1주기 대기, `writers=0`, POST 프로브 503.
4. 백업: `pg_dump` CUSTOM, 비밀번호 없는 역할 SQL, rclone 복사와 전후 목록. 원본 delete·sync·overwrite 금지.
5. 전후 검증: 스냅샷 재실행, R2 분석 조회, 목록 비교.
6. SHA-256 매니페스트 생성, 매니페스트 해시는 백업 볼륨 밖에 보관.
7. 기록(집계만)을 암호화 볼륨에 보존. Git·CI 금지.
8. 실패 시: 복사 중지, 부분 백업은 FAILED 표시 후 보존, 9단계로 해제, 실패 단계만 보고.
9. 복구: [`release.sql`](../../scripts/backup-write-freeze/release.sql) 실행(새 세션도 읽기 전용이라 먼저 세션에서 해제 → DB 기본값·사전 요청 설정 제거 → 설정 재적재·연결 교체 → 가드 함수 삭제) → 변수 제거 배포 → 쓰기·로그인 프로브 정상 → Cron 재개 확인. 실패해도 이 단계는 항상 실행한다. CI 통합 테스트가 이 두 파일을 그대로 실행해 검증한다.
10. 독립 VM 복원 검증과 상태 산정 실행.

## 4. 예상 서비스 영향

창 동안 로그인·토큰 갱신·가입·재설정이 실패하고(토큰 갱신 실패로 1시간 넘는 창에서는 클라이언트가 로그아웃될 수 있음), 모든 저장·제출·게시·관리 작업이 503을 받는다. 읽기 API는 DB가 응답하는 한 유지된다. Resend 웹훅은 재시도되고, Cron 메일 발송은 해제 후로 밀린다. 현재 데이터 규모(DB 약 20MiB, R2 452개 약 6MB)에서 백업 자체는 수 분이며, 대기 포함 창은 15~30분으로 예상한다(실측 아님). 원격은 개발 환경 하나뿐이므로 영향 대상은 개발·검증 사용자다.

## 동결 중 백업의 복원

동결 중에 만든 백업에는 그 시점 상태가 그대로 들어 있습니다(가드 함수 `public.classtime_write_freeze_guard`, `roles-no-passwords.sql`의 `ALTER ROLE authenticator SET pgrst.db_pre_request`). 복원한 뒤 `postgres`로 `release.sql`을 그대로 실행해야 쓰기가 열립니다. 격리 검증(`serve-run.cjs` A·B 모드)은 가드 함수가 있으면 이 단계를 자동으로 실행하고 결과를 확인 항목으로 남깁니다.
