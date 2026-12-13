# 백업 쓰기 동결 절차

[비공개 백업·복구 승인 게이트](PRIVATE_CLASSROOM_BACKUP_RECOVERY.md) 3장 1단계("승인된 유지보수 절차로 쓰기 중지")의 실행 절차다. **준비만 완료, 미실행.** 실제 동결 적용·서비스 중단·운영 백업은 각각 사용자 승인이 필요하다. 2026-12-13 백업은 동결 증거가 없으므로 `PRELIMINARY_ONLY`로 보존하며 이 절차로 소급 승격하지 않는다.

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
| Supabase 직접 쓰기 | 대시보드 SQL, `service_role` 보유자, Auth 서버 | 해당 역할 `default_transaction_read_only=on` 후 유휴 세션 종료 | 역할 설정, 트랜잭션 ID 보유 세션 0 |
| 진행 중 요청·대기열 | 배포 전 시작된 요청, Cron 실행 중 작업 | 5분 이상 및 Cron 1주기 대기 | `writers=0`, 프로브 |

`MAINTENANCE_MODE`·DB `maintenance_mode` 플래그는 `/v1/client-compat`에 점검 표시만 하고 **아무 쓰기도 막지 않는다.** 그래서 이번 변경으로 `workers/api/src/middleware/write-freeze.ts`를 추가했다. 이 게이트는 배포 변수만 보며(DB 쓰기로 해제될 수 없음), 정확히 `'true'`일 때만 동작하고, 본문·버전 검사보다 먼저 모든 쓰기를 같은 방식으로 거부한다. 읽기(GET·HEAD·OPTIONS)와 `/v1/health`는 유지한다.

## 2. 자동화와 판정

`node scripts/backup-write-freeze.cjs plan`은 10단계를, `sql`은 읽기 전용 스냅샷 SQL을 출력한다. `assess <records.json>`은 운영자가 모은 기록을 단계별 참/거짓으로 바꾸고, `scripts/backup-verification-status.cjs`가 그 결과로 `WriteFreezeVerified`를 산정한다. 원격에 접속하거나 동결을 켜는 코드는 없다.

다음이 모두 참이어야 동결로 인정한다: 사용자 승인 기록, 동결 버전의 쓰기 프로브 503, Cron 생략, 네 역할 읽기 전용, 대기 시간과 트랜잭션 ID 보유 세션 0, 백업 전후 스키마별 튜플 카운터 동일, R2 분석의 읽기 외 작업 0건, 목록 동일, 해제 후 쓰기 정상. **목록이 같다는 것만으로는 동결이 아니다**(테스트로 고정).

R2 분석은 2026-12-14에 읽기 전용으로 확인했다. 2026-12-11~14 `classtime-dev`에는 읽기 작업만 있었다. 스냅샷 SQL도 원격에서 읽기 전용으로 실행해 문법과 현재 기준값(쓰기 세션 0, 읽기 전용 역할 0)을 확인했다.

## 3. 실행 절차(승인 후)

1. 승인·안전 조건: 창 시작 시각, 진행 중 배포·마이그레이션·다른 에이전트 작업 없음 확인.
2. 차단: 같은 Worker 코드를 `WRITE_FREEZE=true`로 배포하고 버전 ID 기록 → 네 역할에 읽기 전용 설정 → 해당 유휴 세션 종료.
3. 종료 확인: 5분 이상 및 Cron 1주기 대기, `writers=0`, POST 프로브 503.
4. 백업: `pg_dump` CUSTOM, 비밀번호 없는 역할 SQL, rclone 복사와 전후 목록. 원본 delete·sync·overwrite 금지.
5. 전후 검증: 스냅샷 재실행, R2 분석 조회, 목록 비교.
6. SHA-256 매니페스트 생성, 매니페스트 해시는 백업 볼륨 밖에 보관.
7. 기록(집계만)을 암호화 볼륨에 보존. Git·CI 금지.
8. 실패 시: 복사 중지, 부분 백업은 FAILED 표시 후 보존, 9단계로 해제, 실패 단계만 보고.
9. 복구: 운영자 세션에서 `set default_transaction_read_only = off` 후 역할 설정 해제 → 변수 제거 배포 → 쓰기 프로브 정상 → Cron 재개 확인.

`default_transaction_read_only`는 기본값이라 세션이 스스로 끌 수 있다. 강제 경계가 아니므로 동결 성공은 설정이 아니라 5단계의 카운터·분석 증거로만 판정한다.
10. 독립 VM 복원 검증과 상태 산정 실행.

## 4. 예상 서비스 영향

창 동안 로그인·토큰 갱신·가입·재설정이 실패하고, 모든 저장·제출·게시·관리 작업이 503을 받는다. 읽기 API는 DB가 응답하는 한 유지된다. Resend 웹훅은 재시도되고, Cron 메일 발송은 해제 후로 밀린다. 현재 데이터 규모(DB 약 20MiB, R2 452개 약 6MB)에서 백업 자체는 수 분이며, 대기 포함 창은 15~30분으로 예상한다(실측 아님). 원격은 개발 환경 하나뿐이므로 영향 대상은 개발·검증 사용자다.
