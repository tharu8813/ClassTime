# 백업 쓰기 동결 절차

[비공개 백업·복구 승인 게이트](PRIVATE_CLASSROOM_BACKUP_RECOVERY.md) 3장 1단계("승인된 유지보수 절차로 쓰기 중지")의 실행 절차다. **2026-12-14 dev에서 v19용 절차 실행, [최종 판정](BACKUP_VERIFICATION_STATUS.md)은 동결 기준 미충족.** 실제 동결 적용·서비스 중단·운영 백업은 각각 사용자 승인이 필요하다. 2026-12-13 백업은 동결 증거가 없으므로 `PRELIMINARY_ONLY`로 보존하며 이 절차로 소급 승격하지 않는다.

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
