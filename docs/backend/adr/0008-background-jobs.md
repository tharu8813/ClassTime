# ADR-0008 비동기 작업: Cron + DB 임대(outbox)

- 상태: 채택 (2026-12-08)

## 맥락
`email_deliveries`(`next_attempt_at`, `lease_until`, `attempt_count`)와 `automation_runs`(`idempotency_key`, `lease_until`)가 이미 outbox·작업 기록 구조를 갖고 있다. 무료 플랜 Cron Trigger는 계정당 5개, Queues는 무료 플랜에서 하루 1만 작업(메시지당 약 3작업), 보존 24시간이다(2026-12-08 공식 문서).

## 결정
- 비동기 작업은 **Worker Cron(5분 주기 1개)** 이 DB에서 대상 행을 임대(`lease_until`)해 처리한다. 작업 종류(메일 발송, 예약 만료 정리, 예약 게시 시작·종료, 정리 후보 보고)는 하나의 Cron 핸들러 안에서 순서대로, 작업마다 처리 개수 상한을 둔다.
- 각 실행은 `automation_runs`에 기록하고 같은 `idempotency_key`(작업 코드 + 시간 창)로 중복 실행을 막는다.
- 외부 서비스를 호출하는 작업은 대응 플래그(`email_dispatch`, `automatic_storage_cleanup`)가 켜져 있을 때만 실행한다.

## 대안
- Cloudflare Queues: 즉시성이 좋지만 DB와 큐 두 곳의 상태를 맞춰야 하고 24시간 보존 제한이 있다. 메일 즉시성이 필요해지면 "DB 기록 후 큐 알림" 방식으로 추가.
- Supabase `pg_cron`+`pg_net`: 설치되어 있지 않고, DB에서 외부 호출 비밀값을 다뤄야 한다.
- Durable Object 알람: 수업 단위 실시간 기능(출석·현황)에서 다시 검토.

## 결과
메일은 최대 5분 지연된다(인증·재설정 메일은 Supabase Auth가 직접 보내므로 영향 없음, [EMAIL_ARCHITECTURE.md](../EMAIL_ARCHITECTURE.md)).
