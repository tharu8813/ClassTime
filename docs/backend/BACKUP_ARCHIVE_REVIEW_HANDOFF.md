# 전체 백업 복구 검토 인수인계

## STEP 16-1 · 신뢰된 DB 카탈로그

- 기준은 PR #297의 `d2477af0`이다. 이 커밋의 ClassTime CI, Worker API, Worker DB integration, Runtime contracts, Cloud database replay가 성공했다.
- 브랜치 `codex/feat-backup-catalog-review`, 커밋 `c46fe9c6`, [Draft PR #298](https://github.com/tharu8813/ClassTime/pull/298). Worker 567개 통과, 9개 로컬 건너뜀. [격리 Worker DB 통합](https://github.com/tharu8813/ClassTime/actions/runs/48932435479)과 [DB 재생](https://github.com/tharu8813/ClassTime/actions/runs/48932435582) 통과.
- `supabase/review/multi_teacher_backup_archive_catalog.sql`은 기존 백업 행에 비공개 봉인 레코드를 결합한다. 보존 기간과 객체 참조는 기존 레지스트리가 관리한다. 봉인 테이블은 서비스 역할의 직접 쓰기를 차단하고, 조회 RPC는 서비스 역할에만 부여한다.
- `workers/api/src/db/backup-archive-catalog.ts`와 `workers/api/src/services/backup-catalog-restore-preflight.ts`는 검증된 세션과 서버 환경을 사용해 기존 아카이브 사전 검증을 호출한다. 조회가 거부되면 아카이브 바이트를 읽지 않는다.
- `workers/api/test/integration/multi-teacher.integration.test.ts`는 일회용 DB의 봉인 행, 저장 레지스트리 및 실제 PostgREST·Auth를 사용한다. 이 단계에서 바이트 리더는 메모리 아카이브를 반환한다. 기존 격리 워크플로에 검토용 SQL을 추가했다.
- 백업 헤더에 기록된 시각과 DB의 보존 시작 시각은 독립적이다. `archive_internal_sha256`은 끝 32바이트를 제외한 CTBK0001의 SHA-256이다. `stored_sha256`과 `stored_bytes`는 암호화된 객체 전체에 적용되는 별도 기록이다.
## STEP 16-2 · 암호화 아카이브

- 브랜치 `codex/feat-backup-archive-encryption`, 커밋 `a47225fd`, [Draft PR #299](https://github.com/tharu8813/ClassTime/pull/299). Worker 577개 통과, 9개 건너뜀. [격리 Worker DB 통합](https://github.com/tharu8813/ClassTime/actions/runs/48933525474)과 [DB 재생](https://github.com/tharu8813/ClassTime/actions/runs/48933525463) 통과.
- `backup-archive-encryption.ts`는 256비트 환경별 마스터 키에서 HKDF-SHA-256으로 백업별 AES-256-GCM 키를 파생한다. 무작위 96비트 nonce와 128비트 태그를 사용한다. 인증 데이터에는 암호화·아카이브 포맷, 키 버전, 환경, 백업, 원본 수업, 소유자, 결제 계정을 고정 순서로 결합한다. 운영 키 등록은 검토 범위 밖이다. 향후 새 쓰기는 현재 키 버전을 사용하고, 이전 버전은 관련 백업이 만료될 때까지 읽기용으로 유지한다.
- CTBE0001은 8바이트 매직, big-endian 4바이트 키 버전, 12바이트 nonce, 암호문과 16바이트 태그로 구성한다. 최종 크기는 평문 크기 + 40바이트다. 기존 25,000,000바이트 상한 안에 들어간다. 무료 공개 정책의 10,000,000바이트 파일 한도가 적용되면 평문은 9,999,960바이트까지 저장할 수 있다. 실제 저장 예약은 암호화가 끝난 크기를 기존 계정·수업·파일 한도에 대조해야 한다.
- 카탈로그 기반 사전 검증에서 R2의 실제 크기와 전체 SHA-256을 확인한 후 복호화하고, CTBK0001과 대상 권한·충돌을 검증한다. 통합 테스트는 일회용 R2에 암호문을 쓰고 교체를 감지한다. 봉인 행은 일회용 DB 픽스처에서 생성한다.
## STEP 16-3 · 저장 예약 및 봉인

- 브랜치 `codex/feat-backup-archive-storage`, 커밋 `ac024d45`, [Draft PR #300](https://github.com/tharu8813/ClassTime/pull/300). Worker 577개 통과, 9개 건너뜀. [격리 Worker DB 통합](https://github.com/tharu8813/ClassTime/actions/runs/48934257630)과 [DB 재생](https://github.com/tharu8813/ClassTime/actions/runs/48934257764) 통과.
- `multi_teacher_backup_archive_storage.sql`과 `backup-archive-jobs.ts`는 내부 작업 UUID로 불변 증적을 고정하고 기존 저장 객체·할당량·보존 트리거를 사용한다. 일반 업로드 RPC는 검토 환경의 백업 목적에 접근을 허용하지 않는다.
- `backup-archive-storage.ts`는 캡처·인코딩 후 DB가 할당한 경로에 `If-None-Match: *`로 생성한다. 작성된 객체의 작업 소속·크기·해시와 복호화 결과를 확인하고 최종 트랜잭션에서 권한·리비전·용량을 재검사한다. 통합 픽스처는 PUT 직후 중단과 동일 UUID 재시도를 포함한다.
## STEP 16-4 · 미봉인 예약 보상

- 브랜치 `codex/feat-backup-archive-cleanup`, 커밋 `26f18d05`, [Draft PR #301](https://github.com/tharu8813/ClassTime/pull/301). Worker 577개 통과, 9개 건너뜀. [격리 Worker DB 통합](https://github.com/tharu8813/ClassTime/actions/runs/48934892352)과 [DB 재생](https://github.com/tharu8813/ClassTime/actions/runs/48934892318) 통과.
- `multi_teacher_backup_archive_cleanup.sql`, `backup-archive-cleanup.ts`는 만료된 작업을 봉인과 직렬화하여 `cleanup_pending`으로 옮긴다. 레지스트리와 R2에 기록한 작업별 쓰기 토큰이 일치하는 객체만 삭제한다. 바이트가 없거나 다른 객체가 있으면 해당 작업의 예약만 닫는다. R2 장애 후 동일 작업을 재실행한다. 이미 봉인된 백업은 기존 보존 정책과 삭제 유예 기간을 사용한다.
- 업로드 성공 이후 의심스러운 응답은 동일 작업으로 읽어 봉인을 재시도할 수 있다. R2 생성 전 중단으로 바이트가 없으면 만료 시 해당 작업을 종료한다. 이후 백업을 다시 만들 때 새 작업 UUID를 사용한다. 최대 25개의 만료 작업을 찾는 내부 보상 진입점을 제공한다. 호스팅 환경 실행 시간 상한과 지연 PUT·정리 경합 검증은 남아 있다. 사용자 API와 예약 자동화에 연결하지 않았다.
## STEP 16-5 · 관계 행 재작성

- 브랜치 `codex/feat-backup-restore-relations`, 커밋 `f5b34f36`, [Draft PR #302](https://github.com/tharu8813/ClassTime/pull/302). [격리 Worker DB 통합](https://github.com/tharu8813/ClassTime/actions/runs/48936383468)과 [Worker API](https://github.com/tharu8813/ClassTime/actions/runs/48936384011) 통과.
- `backup-restore-relations.ts`는 검증된 원본 행, 신규 UUID, 현재 계정 확인 및 매니페스트 변경을 동일한 대상 관계 계획으로 결합한다. 보존된 삭제 시각과 bigint 문자열, 재작성된 매니페스트 해시와 크기, 기존 학생·교사 계정 참조를 명시적으로 처리한다. 캡처 외 필드와 관계가 나타나면 검증을 종료한다.
- 게시와 입장은 비활성 상태로 계획한다. 활성 수강 등록은 검토 대기로 전환하고 원래 수강 상태와 승인 시각은 이력에 남긴다. 원본의 제출 및 성적 일련번호는 이력에 두고, 대상 DB가 새 일련번호를 생성할 삽입 순서에 사용한다.
## STEP 16-6 · 빈 워크스페이스 복구 트랜잭션

- 브랜치 `codex/feat-backup-restore-transaction`, 커밋 `160c2dae`, [Draft PR #303](https://github.com/tharu8813/ClassTime/pull/303). [격리 Worker DB 통합](https://github.com/tharu8813/ClassTime/actions/runs/48937387275)과 [Worker API](https://github.com/tharu8813/ClassTime/actions/runs/48937387285) 통과.
- `multi_teacher_restore_empty_archive.sql`과 Worker 내부 저장소·서비스는 대상 행이 워크스페이스 하나뿐인 경우 현재 권한·카탈로그·대상 ID를 트랜잭션 안에서 확인하고, 기존 소유권·용량 트리거를 유지하면서 새 워크스페이스와 멱등성 영수증을 함께 저장한다.
- 일회용 통합은 빈 워크스페이스의 캡처·암호화 저장·봉인·복호화·실제 삽입을 연결한다. 같은 작업의 동시 요청, 학생 거부, 원본 동일성, 공개와 수강 행 미생성, 객체가 있는 백업의 거부를 검증한다.
## STEP 16-6 · 객체 복구 용량과 ID 예약

- 브랜치 `codex/feat-backup-restore-reservations`의 최신 커밋과 CI는 [비교 페이지](https://github.com/tharu8813/ClassTime/compare/codex/feat-backup-restore-transaction...codex/feat-backup-restore-reservations)에서 확인한다.
- `multi_teacher_restore_reservations.sql`은 복구 관계 계획의 해시, 신규 UUID, 대상 키와 필요한 바이트를 비공개 예약으로 고정한다. 기존 저장소와 동일한 결제 행 잠금을 사용하여 다른 업로드가 확보한 용량을 다시 사용하지 못하도록 한다. 이 단계의 예약은 R2 쓰기를 허가하지 않으며 만료 시 예약 자체만 해제한다.
- 다음 시작점은 작업별 조건부 생성과 검증이다. R2 쓰기가 허용되는 상태를 추가할 때 쓰기 중단, 키 소유 증명, 늦은 쓰기와 보상 경합을 다뤄야 한다. 최종 트랜잭션에서 예약을 기존 저장 레지스트리로 전환하고 역사적 게시·수강·성적·버전 삽입 시 기존 무결성 가드를 재사용해야 한다. STEP 16-7 전체 데이터 왕복 및 STEP 16-8 집중 검증, STEP 17~18은 남아 있다.
- `DEVFLOW_STOP`, `canRestore=false`. 검토용 SQL만 일회용 CI에 적용한다. 운영 및 원격 개발 서비스 변경, 실제 키 설정과 배포는 별도 승인 사항이다.

## STEP 16-6 · 예약된 복구 계획 재생 및 대상 바이트 준비

- #304 (`0291e938`)의 5개 CI 워크플로 통과를 확인했다. 후속 브랜치 `feat/multi-teacher-backup-restore-held-plan`은 예약의 신규 ID 할당 순서, 계정 목록, 원본 아카이브 해시, 관계 해시, 객체 증적을 고정한다. 같은 작업의 다른 계획 제출은 거부한다.
- `prepareHeldReviewRestoreObjects`는 서버의 기존 예약을 읽어 정확한 ID 순서로 다시 계산하고 권한, 카탈로그, R2 대상 부재, 관계/객체 해시 및 용량을 검증한다. 원본 아카이브의 리프와 재작성 매니페스트의 대상 바이트를 메모리에서 준비하며 예약을 다시 읽어 만료/해제/증적 변경을 차단한다. 현재는 미작성 키만 허용한다.
- 격리 테스트에 재생, 파일별 해시/크기, 다른 계획 제출, 관계 해시 변조, 물리 충돌, 만료 차단을 추가했다. 로컬 실행 없음, CI 대기. 아직 쓰기 권한, 쓰기 상태/토큰, 조건부 PUT, 지연 쓰기/보상, 레지스트리 전환 및 역사적 관계 삽입은 미구현이다. 포인트인타임 검사로 쓰기 허가를 대신하면 안 된다. `DEVFLOW_STOP`, `canRestore=false`.

## STEP 16-6 · 복구 쓰기 의도와 작업 소유권

- #305 (`56e338c`)의 CI 5개 통과를 확인했다. 후속 `feat/multi-teacher-backup-restore-write-claim`은 예약 계정 증적을 보존하고 `api.review_claim_archive_restore_write`에서 동일한 예약·원본·관계 해시와 현재 DB 증적, 모든 활성 예약을 포함한 용량을 다시 확인한다. 작업 행 잠금으로 같은 작업에 동일한 DB 발급 토큰을 반환한다.
- `prepareReviewRestoreWriteClaim`은 아카이브 재생 및 바이트 검증을 선행한다. 소유권 토큰은 향후 조건부 생성에 사용할 내부 작업 식별자이며 사용자 인증 토큰 또는 PUT 실행 권한이 아니다. 만료된 미청구 예약만 일반 만료 해제 대상으로 둔다. 청구한 작업은 만료 후에도 용량·ID를 유지하고 재청구를 거부한다.
- 격리 테스트에 동일 토큰 재조회, 잘못된 환경·사용자·관계 해시, 만료 및 ACL 검사를 추가했다. 실제 파일 생성이나 삭제는 없다. 아직 PUT 직전 재검증/실행 수명 제한, 조건부 생성, 재시도 시 작업 소유 객체 허용, 지연 PUT 경합 및 전용 보상/해제, 최종 관계 트랜잭션이 필요하다. 청구한 만료 작업은 이 단계에서 자동 복구되지 않으므로 출시 불가. CI 대기, 로컬 실행 없음. DEVFLOW_STOP, canRestore=false.

## STEP 16-6 · 복구 대상 객체 조건부 스테이징

- #306 (`54396dc`)의 5개 CI 워크플로가 통과했다. 후속 브랜치 `feat/multi-teacher-backup-restore-object-staging`은 `stageReviewRestoreObjects`에서 봉인 아카이브와 기존 예약을 재생하고, DB 쓰기 토큰을 대조하며 각 신규 PUT 직전에 권한/용량/충돌 증적을 다시 읽는다.
- 최대 10개 대상 키에 `If-None-Match: *`와 SHA-256을 사용한다. 객체에는 내부 작업 ID 및 쓰기 토큰을 기록한다. 이미 존재하는 키는 해당 작업의 DB 토큰과 실제 GET 바이트의 크기 및 해시가 모두 일치할 때만 재사용한다. 일반 사전 검증은 계속 대상 부재를 요구한다. 마지막으로 전체 바이트와 DB 증적을 다시 검사한다.
- 일회용 DB/R2 통합에 외부 충돌, PUT 응답 유실 후 재시도, 올바른 토큰을 가진 손상 바이트 거부, 중복 실행 시 덮어쓰기 방지 및 만료 거부를 추가했다. 공개 API/스케줄 연결, 레지스트리 쓰기, 워크스페이스 삽입은 없다. 로컬 실행 없음, CI 대기.
- 실패 후 예약과 객체를 그대로 보존한다. 이 단계는 쓰기 실행의 시간 상한 또는 지연 PUT 종료를 보장하지 않는다. 전용 보상은 늦은 쓰기가 끝났다는 증거와 작업 토큰을 검증한 뒤에만 예약을 해제해야 한다. 최종 트랜잭션 및 운영 승격은 별도 게이트. DEVFLOW_STOP, canRestore=false.

## STEP 16-6 · 복구 쓰기 종료 증적 및 만료 동결

- #307 (`dd2d7ce`)의 CI 5개 통과를 확인했다. 후속 `feat/multi-teacher-backup-restore-write-drain`은 각 물리 PUT 직전 DB에 신규 단회 시도 UUID를 기록한다. 기존 작업 잠금 아래 토큰/대상 키/현재 권한/용량을 검사하며 같은 시도 UUID의 재발급은 거부한다. 최대 100개 시도/작업.
- 실제 PUT의 정상 반환(생성 또는 조건 불충족)만 해당 호출의 종료로 기록한다. 예외나 응답 유실, 이후 HEAD/GET 성공, 시간 경과 또는 다른 시도의 성공으로 미확정 시도를 종료하지 않는다. 종료 기록은 만료/동결 이후에도 원래 작업·세션·토큰에 한해 가능하며 새 쓰기 권한을 주지 않는다.
- 만료된 청구 작업의 내부 동결 RPC는 작업 행 잠금으로 신규 쓰기 시작을 차단한다. 미확정 시도가 남으면 blocked, 없으면 drained를 반환한다. 둘 다 현재 단계에서는 삭제·예약 해제 권한이 아니다. 미확정 시도는 외부 실행 종료 증명이 확보되지 않는 한 자동 정리할 수 없다. 다음 단계는 동결/종료가 확인된 작업에 대한 전용 보상과 키 소유권 검증, 최종 관계 트랜잭션이다.
- 격리 테스트에 응답 유실 후 재시도에도 미확정 기록 보존, 중복 시도 및 외부 키 차단, 쓰기 직전 만료·동결, 지연 PUT 정상 반환 후 drain, 잘못된 세션 종료 차단, ACL을 추가했다. CI 대기, 로컬 실행 없음. 실제 호스팅 시간 상한이나 분산 실행 종료 증명은 미확립. DEVFLOW_STOP, canRestore=false.

## STEP 16-6 · 종료 확인된 복구 작업 보상

- #308 (`1a03501`)의 CI 5개 통과를 확인했다. 후속 `feat/multi-teacher-backup-restore-compensation`은 만료·동결된 청구 작업에서 미확정 PUT이 없고 대상 워크스페이스/레지스트리 충돌이 없는 경우에만 단회 정리 토큰을 발급한다. 동시에 시작한 정리 작업이나 이전 정리 응답이 유실된 작업에 토큰을 재발급하지 않는다.
- `compensateReviewRestoreObjects`는 모든 대상 키를 먼저 검사하고 작업 ID/쓰기 토큰과 실제 바이트 크기 및 SHA-256이 일치하는 객체만 삭제한다. 외부 객체나 손상 바이트는 정리하지 않는다. 삭제 정상 반환 후 전체 키 부재를 확인하고 DB에서 정리 토큰/정확한 키 집합/현재 충돌/미확정 PUT을 대조한 뒤 예약을 해제한다. 완료 영수증 재조회는 삭제를 재실행하지 않는다.
- 격리 테스트에 미확정 PUT 차단, 중복 정리, 잘못된 환경 및 불완전 부재 증적, 완료 후 재사용된 키 보호, 외부 충돌, DELETE 응답 유실 시 예약 보존 및 ACL을 추가했다. 로컬 실행 없음, CI 대기.
- 제한: R2 DELETE는 무조건 삭제 API이므로 다른 쓰기 주체가 없는 격리 네임스페이스 전제에서만 검토한다. 외부 쓰기 주체 및 최종 DB 트랜잭션을 같은 fence에 연결하기 전 호스팅 금지. 미확정 PUT/DELETE 및 정리 토큰 유실은 자동 복구하지 않고 예약을 보존한다. 후속 작업은 레지스트리 전환 및 관계 행 삽입 트랜잭션과 정리 경합 검증이다. DEVFLOW_STOP, canRestore=false.

## STEP 16-6 · 최종 커밋 준비와 레지스트리 전환

- #309 (`1dafb64`)의 CI 5개 통과를 확인했다. 후속 `feat/multi-teacher-backup-restore-registry-transfer`는 `prepareReviewRestoreRegistryTransfer`에서 봉인 아카이브와 고정된 관계 계획을 재현하고 모든 대상 객체의 소유권 및 실제 바이트를 확인한다. DB가 현재 권한·용량·해시·정확한 객체 증적을 다시 대조하고 모든 PUT이 종료됐으며 각 키에 확정 생성 기록이 있을 때만 쓰기를 동결하고 커밋 준비 시각을 기록한다.
- `private.review_transfer_restore_registry`는 후속 단일 최종 트랜잭션 내부에서만 사용할 비공개 빌딩 블록이다. 대상 워크스페이스와 계정 범위, 토큰, 만료, 동결 및 미확정 쓰기, 정리 상태, 레지스트리 충돌을 검사한다. 결제 행 잠금 아래 현재 작업의 예약을 해제하고 기존 reserved → ready 트리거를 그대로 실행한다. 별도 RPC/HTTP 노출 없음. 이 함수 단독으로 커밋 금지.
- 격리 테스트는 미확정 및 미생성 객체의 커밋 준비 거부, 정확한 증적 비교, 쓰기 동결, 잘못된 토큰 거부, 실제 레지스트리 행과 바이트 용량 대조, 전체 트랜잭션 롤백 및 준비된 만료 작업의 보상을 검사한다. 로컬 실행 없음, CI 대기.
- 아직 최종 트랜잭션에서 현재 권한·카탈로그·계정·전체 관계 해시 재검증, 정확한 신규 워크스페이스/모든 관계 행 삽입, 복구 이력과 완료 영수증, 실제 원자적 커밋 및 동시 정리 경합 검증을 연결해야 한다. 준비 응답 유실 및 미확정 PUT/DELETE는 보수적으로 차단한다. DEVFLOW_STOP, canRestore=false.

## STEP 16-6 · 초안 관계 삽입 빌딩 블록

- #310의 핵심 Worker API/DB integration/Runtime contracts/Cloud replay 통과를 확인하고 별도 후속 브랜치 `feat/multi-teacher-backup-restore-draft-insert`를 작성했다. `private.review_insert_restore_draft`는 원래 서버 관계 계획의 정확한 UTF-8 SHA-256과 동결·토큰·만료·정리 상태를 확인한다. jsonb를 다시 직렬화한 문자열의 해시로 대체하지 않는다.
- 고정 열 목록/대상 범위/할당 ID를 검사하고 워크스페이스와 기존 레지스트리 전환, 수업·문제·라이브러리·교사 비공개 자료·프로젝트 노드·테스트·문제 라이브러리 관계를 기존 DB 제약/트리거로 삽입한다. 지원하지 않는 과거 상태는 기존 가드에서 실패하도록 유지한다. 독립 커밋 및 외부 호출 금지.
- 격리 테스트에서 정확한 계획 해시 변경 거부, 실제 삽입 행 수, 삭제된 문제의 bigint 정밀도, 숨은 테스트와 비공개 정답, 공유/게시 미생성, 후속 예외 시 워크스페이스·레지스트리·예약 롤백 및 ACL을 검사한다. 로컬 실행 없음, CI 대기.
- 다음 단계는 의존성·게시 스냅샷·수강/학생 역사·제출/채점 행의 안전한 삽입 순서와 현재 권한/카탈로그/계정/용량 최종 검증, 완료 영수증을 포함한 전체 원자적 커밋이다. 기존 트리거가 역사적 행을 거부하는 경우 정책을 별도 검토하고 우회하지 않는다. DEVFLOW_STOP, canRestore=false.

## STEP 16-6 · 의존 관계 및 게시본 복구 빌딩 블록

- #311 (`31cb29e`)의 CI 5개 통과를 확인했다. 후속 `feat/multi-teacher-backup-restore-publication-insert`는 초안 자식 행 삽입 시 발생하는 정상 리비전 증가를 고려해 신규 워크스페이스의 초기 리비전을 계산하고 최종 리비전 및 갱신 시각을 복원한다. 초기 리비전이 양수가 될 수 없는 계획은 거부한다. 기존 트리거 비활성화나 리비전 감소 없음.
- `private.review_insert_restore_publications`는 기존 정확한 계획 해시 검증/초안 삽입/레지스트리 전환을 호출하고 고정 열 목록과 예약 객체 범위를 대조한다. 매니페스트 의존 관계를 먼저 삽입하고 스냅샷 생성·문제 설정 대조·봉인 후 offline/join=false/approval=true 게시 행을 삽입한다. 독립 커밋 금지. 참여 코드·수강 행 생성 없음.
- 현재 일반 스냅샷 가드는 현재 초안 리비전/문제 버전/작성자 권한과 일치하는 스냅샷만 허용한다. 학습 설정 캡처 트리거가 원본과 다른 값을 산출하면 실패한다. 봉인 시각 및 게시 updated_at은 기존 트리거가 새 시각을 부여하므로 과거 시각 보존을 위한 별도 역사 영수증/정책 필요. 과거 스냅샷 전체 지원 미완료. 또한 일반 수강 가드는 offline 게시에서 pending/active 삽입을 거부한다. 권한 우회 없이 안전한 역사 수강 복원 경로를 별도로 검토해야 한다.
- 격리 롤백 테스트에 초안 리비전 보존, 의존 관계, 스냅샷 매니페스트/봉인 및 offline·가입 금지·승인 필요, 수강/참여 코드 미생성, 전체 롤백 및 ACL을 추가했다. 로컬 실행 없음, CI 대기. 후속 단계는 역사적 스냅샷/수강 경로와 학생 학습 기록 및 최종 원자적 커밋. DEVFLOW_STOP, canRestore=false.

## STEP 16-6 · 역사적 게시본 및 비활성 수강 행 복원

- #312 (`58e8c11`)의 CI 5개 통과를 확인했다. 후속 브랜치 `feat/multi-teacher-backup-restore-historical-publications`는 정확한 관계 계획 해시 검증 및 레지스트리 전환 이후, 현재 DB 트랜잭션 ID/작업/행 종류/연산/행 키/타입 정규화된 전체 행과 결합된 비공개 증적을 생성한다. 증적은 해당 복원 함수에서만 생성·삭제하며 서비스 역할 및 일반 사용자는 테이블에 접근할 수 없다. 세션 GUC는 권한이 아니다.
- 일반 스냅샷/설정 캡처/수강 가드의 기존 분기를 유지한다. 일치하는 역사 행에만 원래 리비전, 문제 버전, 점수, 시도 제한, exhaustion action 및 봉인 시각을 보존한다. 기존 FK/스토리지/불변성/미래 버전 차단을 유지한다. 수강 행은 동일 학생 계정의 현재 학생 역할 및 offline/join=false/approval=true 게시를 확인하고 pending/blocked/withdrawn/rejected 상태와 승인 시각 null만 삽입한다. active는 기존 관계 계획에서 pending으로 변환하며, 가입 코드나 활성 수강은 생성하지 않는다.
- 격리 롤백 테스트는 실제 게시 후 현재 초안의 리비전/문제 버전/점수/시도 제한을 변경한 과거 게시본과 수강 기록의 원래 증적, 복원 후 비활성 상태, 증적 제거, 임의 GUC에 의한 일반 요청 가드 우회 차단 및 ACL을 검사한다. 로컬 실행 없음, CI 대기.
- 제한: 기존 게시 guard가 부여하는 publications.updated_at과 별도 과거 상태 이력 영수증은 후속 게이트. 현재 계정/카탈로그/권한 및 용량 최종 재검증, 학생 학습/제출/채점 관계, 완료 영수증, 전체 커밋은 미완료. 비공개 역사 함수 단독 커밋 금지. 트리거 변경은 review SQL/격리 CI 후보로만 유지하고 운영 승격하지 않는다. DEVFLOW_STOP, canRestore=false.

## STEP 16-6 · 학생 학습 진행·코드 버전·풀이 시도 복원

- #313 (`e9e6d66`)의 CI 5개 통과를 확인했다. 후속 `feat/multi-teacher-backup-restore-learning-insert`는 기존 비공개 복구 합성 함수 뒤에서 student_progress, student_code_versions, problem_attempts를 정확한 고정 열/할당 ID/객체 키와 트랜잭션 전용 전체 행 증적으로 삽입한다. 일반 live/visible 가드의 기존 분기는 그대로 유지하고, 역사 행에만 오프라인·비활성 수강·봉인 스냅샷 관계를 검사하는 분기를 추가한다.
- 진행 상태/시간/리비전/파일 해시, 과거 코드 버전의 생성 및 보존 시각, 풀이의 원래 시각/점수/결과를 보존한다. 기존 스토리지 범위·FK·점수 상한과 counted attempt 제한 트리거 유지. 시도는 recorded_at,id 순서로 삽입하며 원본 요청 ID가 캡처되지 않았으므로 새 시도 ID를 새 request_id로 사용한다. 과거 동시 시도의 순서가 모호해 기존 제한 가드에서 거부되면 전체 롤백한다. 코드 버전 보존 기간은 연장하지 않고 현재 entitlement의 history 기간 범위를 초과하는 행은 거부한다.
- 격리 테스트에 실제 학생 API를 통해 생성한 소스 및 매니페스트, 두 코드 버전과 풀이 시도를 백업에 포함했다. 복구된 행 전체 증적, 오프라인 새 시도 거부, 비활성 수강, 증적 제거 및 전체 롤백을 검사한다. 로컬 실행 없음, CI 대기.
- 제출/채점/성적/피드백/재제출/공지/워크스페이스 버전, 과거 상태 영수증 및 현재 권한 최종 검증은 후속 게이트. 독립 커밋 금지, review SQL 및 격리 CI 전용. DEVFLOW_STOP, canRestore=false.

## STEP 16-6 · 역사적 제출 및 채점 실행 복원

- #314 (`374d70e`)의 CI 5개 통과를 확인했다. 후속 `feat/multi-teacher-backup-restore-assessment-insert`는 `private.review_insert_restore_assessment`에서 정확한 관계 계획 검증 및 학습 행 복원에 제출/채점 실행/테스트 결과 삽입을 연결한다. 고정 열 목록, 할당 ID, 예약 객체, 대상 제출 범위를 검사한다. 제출·채점 요청 ID는 원본에서 캡처하지 않았으므로 새 행 UUID를 새 요청 ID로 사용한다.
- 제출은 원본 history.submissionSourceOrder의 순서와 개수를 검증한 뒤 신규 DB identity 값을 순차 할당한다. 원래 전역 순번을 덮어쓰거나 시퀀스를 되감지 않는다. 롤백 시 시퀀스 간격은 정상이며 원래 순번은 계획에 보존된다. 실제 행 비교 시 신규 순번만 제외한다.
- 기존 live/권한 가드의 일반 분기를 유지하고, 정확한 비공개 트랜잭션 증적에 일치하는 역사 제출 및 채점만 허용한다. 비활성 수강/오프라인 게시/봉인 스냅샷, 원래 배점 상한 및 현재 교사 역할을 확인한다. 채점 상세 저장 키 및 해시, 비공개 테스트 라벨과 결과를 보존한다. 이 단계는 공식 성적·검증 채점 영수증을 생성하지 않는다.
- 격리 테스트에는 두 실제 학생 제출, 비공개 채점 상세 및 hidden 결과를 추가해 실제 암호화 백업/복구 준비와 관계 삽입, 신규 순번의 원래 상대 순서, 정확한 데이터 행, 증적 제거, 일반 오프라인 제출 거부 및 전체 롤백을 확인한다. 로컬 실행 없음, CI 대기. 다음은 공식 성적 순서, 피드백·재제출·공지·워크스페이스 버전 및 최종 권한/영수증/원자적 커밋이다. 독립 커밋 및 운영 승격 금지, DEVFLOW_STOP, canRestore=false.

## STEP 16-6 · 역사적 공식 성적·피드백·재제출 복원

- #315 (`a93b4b8`) CI 5개 통과 확인. 후속 `feat/multi-teacher-backup-restore-grade-history`에서 `private.review_insert_restore_grade_history`를 기존 assessment 합성 함수와 연결했다. 정확한 관계 계획, 고정 열, 복구 대상 제출/채점 범위와 현재 교사 계정 역할을 검사한다. 원본 gradeSourceId의 엄격한 순서를 확인하고 기존 identity 시퀀스에서 새 ID를 발급한다. 기존 전역 ID를 덮어쓰거나 시퀀스를 되감지 않는다.
- 역사적 성적은 비공개 트랜잭션 정확 행 증적에 한정한다. verified_run 성적은 기존 완료 채점 실행의 점수/통과 여부와 일치해야 하며 과거 배점 상한을 유지한다. 기존 recorded_at, reason, 기록 교사, 수동/검증 출처를 보존한다. 기존 채점/수동 수정 영수증은 새 작업으로 재발급하지 않는다.
- 학생 피드백의 파일 경로/줄 범위/작성자/시각, 재제출 요청의 요청/만료/완료 시각 및 대체 제출을 복원한다. 기존 FK, 동일 학생/문제의 대체 제출 검사 및 미완료 요청 unique 제약을 유지한다. 일반 INSERT/UPDATE 가드 분기는 기존 동작을 유지한다. 비활성 수강/오프라인 게시 전제.
- 격리 테스트는 실제 검증 채점 9점과 수동 수정 8점, 줄 피드백, 완료/미완료 요청, 신규 순번의 원래 상대 순서, 현재 공식 성적, 전체 행 일치, 검증 영수증 미생성, 잘못된 검증 성적 거부 및 전체 롤백을 검사한다. 로컬 실행 없음, CI 대기.
- 남은 작업: 마감·개별 문제 가시성·공지·워크스페이스 버전, 과거 게시/수강 상태 및 원본 순번의 지속적 복구 영수증, 최종 현재 권한/카탈로그/계정/용량 재검증 및 전체 원자적 커밋. 독립 커밋 및 운영 승격 금지. DEVFLOW_STOP, canRestore=false.

## STEP 16-6 · 나머지 강의 관리 관계 및 워크스페이스 버전 복원

- #316 (`bbeea35`) CI 5개 통과 확인. 후속 `feat/multi-teacher-backup-restore-classroom-history`는 `private.review_insert_restore_classroom_history`에서 기존 성적 복구 합성에 마감, 학생별 문제 가시성, 공지 및 워크스페이스 버전 삽입을 연결한다. 고정 열, 예약 ID/객체, 대상 게시 범위, 현재 교사 역할 및 오프라인/비활성 수강 전제를 검사한다. 정상 가드 분기는 유지하고 정확한 트랜잭션 증적이 있는 INSERT만 역사 행으로 처리한다.
- 기존 마감/가시성 갱신 시각, 공지 작성/철회 시각과 내용, 과거 워크스페이스 리비전/버전 라벨/작성자/생성 및 보존 시각을 보존한다. 워크스페이스 버전은 기존 ready 객체 및 현재 entitlement 보존 일수(정수 변환) 범위를 확인하고 미래 리비전이나 임의 보존 연장은 거부한다. 일반 버전 생성 가드는 기존대로 현재 리비전만 허용한다.
- 마지막 함수는 관계 계획의 모든 테이블 배열과 삽입 건수를 양방향 대조하고 임시 증적 미잔류를 확인한다. 이는 현재 계획의 관계 삽입 범위 완료 후보이지 실제 복구 성공 영수증이 아니다. 과거 게시 updated_at, 원본 상태/순번의 지속적인 영수증, 현재 권한/계정/카탈로그/용량 재검증과 실제 커밋은 후속 게이트다.
- 격리 통합 테스트에 실제 서버 생성 워크스페이스 버전을 현재 초안 변경 이전으로 옮겨 포함하고, 과거 마감/숨김 설정/활성 및 철회 공지 2개를 추가한다. 객체 10개, 의존성 7개, 전체 관계 건수 및 역사 행 메타데이터, 기존 가드와 ACL, 롤백을 검증한다. 로컬 실행 없음, CI 대기. 독립 커밋/운영 승격 금지. DEVFLOW_STOP, canRestore=false.

## STEP 16-6 · 최종 복구 권한 재검증 (review only)

- #317의 Runtime contracts, Worker API, Worker DB integration 및 Cloud database replay 통과 확인; ClassTime CI는 확인 시 실행 중이었다. 후속 브랜치에서 비공개 `private.review_validate_restore_final_authority`를 추가한다.
- 기존 namespace/billing/hold 잠금과 계정·역할·승인·세션·원본 카탈로그 행 잠금 아래 현재 owner/edit 권한, 계정 증적, 봉인 해시, 보존 기한, 대상 ID/키 충돌, 정확한 UTF-8 계획 해시, 종료된 PUT 및 대상 객체 증적, 현재 용량을 재검증한다. 한도 미확인도 거부한다. 예약 해제나 복구 행 삽입은 하지 않는다.
- 격리 테스트에서 정상 검증, 변경 계획/객체 증적/세션/만료/봉인 해시/계정 증적/예약 크기 거부, ACL, 상태 불변을 검사한다. 로컬 실행 없음, CI 대기.
- 제한: DB 증적 비교는 R2 실제 바이트의 신규 읽기를 대신하지 않는다. 최종 Worker 호출의 JWT 검증 및 R2 재검증, 권한·정책 변경/정리 경합과 잠금 순서 검증, 과거 상태/순번 및 게시 updated_at 영수증, 단일 최종 트랜잭션/멱등 재조회는 아직 후속 게이트다. 이 함수 단독 성공은 복구 허가가 아니다. DEVFLOW_STOP, canRestore=false.

## STEP 16-6 · 최종 트랜잭션 및 지속적 복구 영수증

- #318 (b23a54c) 전체 CI 5/5 통과 확인. 후속 후보는 `private.review_finalize_archive_restore`에서 최종 권한 재검증, 레지스트리 전환, 모든 계획 관계 삽입, 영수증을 단일 DB 트랜잭션으로 연결한다. `private.review_archive_restore_receipts`는 작업 ID 및 대상 ID 중복을 차단하고 봉인/계획 해시, 실제 관계 건수, 원본 게시/수강 상태, 원본 게시 갱신 시각 및 실제 갱신 시각, 신규 제출 순번/성적 ID 매핑을 저장한다. 활성 게시/수강/참여 코드는 생성하지 않는다.
- 같은 작업의 정확한 계획/객체 증적을 재전송하면 현재 원본 및 대상 owner/edit 권한, 세션과 대상 범위를 재검증한 뒤 기존 영수증만 반환한다. 오래된 원본 백업이 만료돼도 과거 영수증은 살아 있을 수 있다. 다른 토큰/계획/계정은 거부한다. 완료 후 정리 경로는 해제된 hold를 거부한다.
- 격리 테스트: 영수증 작성 이후 강제 예외 시 전체 롤백, 실제 커밋 및 재호출, 관계 건수와 과거 증적, 잘못된 세션/계획, 만료된 완료 작업의 정리 차단, ACL. 로컬 실행 없음, CI 대기.
- 원본 publication.updated_at은 비공개 영수증에 보존하지만 운영 행에는 정상 트리거 시각이 유지된다. 아직 동일 작업의 실제 동시 커밋/정리 경합, Worker의 신규 JWT 및 R2 실제 바이트 확인, 정책 변경 잠금, receipt-only 조회 프로토콜, 전체 왕복 및 보안 검증이 필요하다. 공개 RPC/HTTP, 운영 SQL 승격 또는 배포 없음. DEVFLOW_STOP, canRestore=false.

## STEP 16-6 · 복구 완료 영수증 전용 재조회

- #319 (66179a9) 전체 CI 5/5 통과 확인. `api.review_read_archive_restore_receipt`와 Worker DB repository `readReviewArchiveRestoreReceipt`는 현재 원본/대상 owner/edit, 세션, 개인 billing scope, 환경/작업/백업/원본/billing ID 및 해제된 hold와 영수증 일치를 재검증한다. 보존 기간이 지난 원본 백업 또는 만료된 완료 hold 때문에 과거 영수증 조회를 다시 실행하지 않는다.
- 읽기 전용 service-role RPC; 복구 계획, 쓰기 토큰, R2, 암호화 키가 필요하지 않다. 기존 성공 영수증의 최소 필드(작업/대상 ID, 완료 시각, 관계 건수)만 반환하고 과거 상태, 해시, 키, 내부 hold 정보는 반환하지 않는다. pending/failed/cleaned hold 및 없는 작업은 성공이 아니다. Worker 응답 스키마는 엄격하며 missing은 쓰기 재시도 권한이 아니다.
- 격리 테스트: 커밋 전 missing, 커밋/hold 만료 이후 동일 영수증, 잘못된 scope/계정/세션 거부, 삭제된 대상 거부, ACL 및 중복 영수증 방지. 로컬 실행 없음, CI 대기. 별도 실행 RPC, 새 JWT/R2 바이트 검증, 실제 경합, receipt-only 재시도 오케스트레이션 및 보존 정책은 후속 단계. HTTP/운영 DB/배포 없음. DEVFLOW_STOP, canRestore=false.

## STEP 16-6 · 내부 복구 실행 RPC

- #320 (8ca7a0c) 전체 CI 5/5 통과 확인. `api.review_execute_archive_restore`와 Worker repository `executeReviewArchiveRestore`를 연결했다. 정확한 actor/session/environment/job/backup/source/billing/target/해시/토큰/계획/객체 증적을 검증하고 기존 비공개 최종 트랜잭션을 호출한다. 알려진 권한/충돌/용량 오류만 상태로 매핑하며 예외 블록에서 모든 하위 쓰기를 롤백한다. 예상 밖 SQL 오류는 전파한다.
- service_role만 실행 가능하며 Worker repository는 쓰기 자동 재시도를 금지하고 완료 영수증의 작업/대상 ID와 전체 엄격 스키마를 확인한다. 복구가 완료됐는지 불명확할 때에는 영수증 조회 경로를 활용해야 하며 missing은 재실행 허가가 아니다.
- 격리 통합 테스트는 실제 PostgREST 호출로 커밋 및 정확한 재호출을 수행하고 변조된 scope, 계획, 해시, 토큰, 객체 목록과 권한을 거부하는 후보를 추가했다. 로컬 실행 없음, CI 대기.
- 이 RPC 자체는 JWT 서명이나 R2 실제 바이트를 확인하지 않는다. Worker 최종 JWT/물리 바이트 재검증 및 오케스트레이션, 동시 요청/정리 경합, 정책 변경과 장애 검증은 후속 작업. 공개 HTTP 연결/운영 SQL/배포 없음. DEVFLOW_STOP; canRestore=false.

## STEP 16-6 · Worker 최종 JWT / R2 바이트 재검증

- #321 (c13fed9) 전체 CI 5/5 통과 확인. `finalizePreparedReviewArchiveRestore`는 내부에서 생성된 prepared 증적과 정확한 계획 SHA-256을 확인하고, 기존 비대칭 JWT 검증기 및 캐시되지 않은 세션 생존 검사를 다시 호출한다. 기존 완료 영수증이 있으면 R2를 읽지 않고 반환한다.
- 미완료 작업은 쓰기 동결 이후 모든 R2 GET의 실제 길이/SHA-256 및 동일 작업/쓰기 토큰 소유권을 재검증한다. 파일 검증 이후 토큰 서명, actor/session 일치, 엄격한 만료 및 실제 세션을 다시 확인한 다음 실행 RPC를 호출한다. DB 최종 권한/예약/증적 검증은 유지된다. 물리 검증은 시점 검증이며 R2와 DB 간 분산 트랜잭션을 의미하지 않는다.
- 격리 테스트 후보: 실제 ES256 서명 검증기, 불일치 actor/session 및 서명, 만료 토큰, 동일 크기 손상 바이트, 누락 객체, 다른 쓰기 토큰, 물리 검증 중 세션 만료, 실제 RPC 커밋 후 응답 유실과 자동 쓰기 재시도 방지, R2 없이 기존 영수증 회수. 로컬 실행 없음, CI 대기.
- prepared-to-commit 내부 경계만 구현했다. 신규 예약/스테이징부터 이어지는 단일 오케스트레이터, prepared 응답 유실/재기동 복구 정책, 실제 동시 실행/정리 경합 및 권한·정책 변경 검증은 후속 작업이다. 공개 HTTP/운영 SQL/배포 없음. DEVFLOW_STOP; canRestore=false.

## STEP 16-6 · Worker 복구 실행 오케스트레이션

- #322 (99a5b20) 실행 대상 CI 4/4 통과 확인. Cloud database replay는 SQL 변경 없는 PR이라 경로 필터에 의해 실행 대상이 아니다. `restoreReviewHistoricalArchive`는 내부 역사 복구 작업의 시작/영수증 조회/예약/스테이징/동결 준비/최종 검증 및 커밋을 연결한다. 시작과 스테이징 전 서명된 JWT/세션을 다시 확인하며 작업 ID와 대상 일치 및 객체 건수를 검증한다.
- 이미 완료된 작업은 계획/원본/대상 객체를 읽지 않고 기존 영수증을 반환한다. 예약 응답 유실 후 미청구 hold는 같은 ID로 재개 가능하다. 기존 쓰기 청구, 만료/동결/해제된 hold는 이 경로에서 실패 폐쇄한다. 스테이징 또는 준비 응답 유실 시 자동 재시도/정리/새 작업 생성 금지. 준비된 미완료 작업의 재기동 복구는 후속 별도 정책이 필요하다. 경합에서 DB 게이트가 최종 권한이며 입구의 읽기는 잠금이 아니다.
- 격리 통합 테스트 후보: 새 작업 전체 실행, 단일 영수증 및 정확한 10개 저장 객체, R2 없는 완료 재조회, 다른 서명 주체 차단, 기존 미청구 예약 재사용, 실제 준비 후 응답 유실, 동결 hold에서 재실행 차단 및 격리 만료 보상. 로컬 실행 없음, CI 대기. 실제 동시 복구/보상/정책 경합 및 왕복/보안 검증은 후속. 공개 HTTP/운영 SQL/배포 없음. DEVFLOW_STOP; canRestore=false.

## STEP 16-6 · 동결된 준비 작업 명시적 재시작

- #323 (fc4abc8) 실행 대상 CI 4/4 통과 확인. Cloud database replay는 경로 필터로 미실행. `api.review_read_prepared_archive_restore`는 service_role 전용 읽기 RPC로 현재 actor/session, 원본 owner/edit, 개인 billing, 환경/작업/백업/원본 ID, 유효한 archive seal/보존 기간 및 만료되지 않은 동결·준비 hold를 확인한다. 확정된 created 증거가 모든 키에 있어야 하고 미정산 PUT, cleanup claim, release 또는 완료 영수증이 있으면 준비 증적을 반환하지 않는다. 만료 연장이나 쓰기 권한 부여 없음.
- `resumePreparedReviewHistoricalArchive`는 명시적 내부 재시작 경로다. 먼저 엄격한 JWT/session 및 기존 영수증을 확인하고, 미완료 작업은 봉인된 원본과 동일한 예약 ID 순서로 계획을 재구성하며 두 번의 준비 증적 조회, 계획/객체 해시 비교와 최종 R2/JWT 재검증을 거친다. 새 예약/claim/PUT/prepare/cleanup 호출 없이 기존 최종 RPC만 실행한다. 일반 복구 시작 함수는 기존 claimed/frozen 작업에서 계속 실패 폐쇄한다. 읽기 증적은 잠금이나 쓰기 권한이 아니다.
- 격리 통합 테스트 후보: 실제 준비 응답 유실 뒤 메모리 없는 재개, 잘못된 scope/계정 거부, 만료/미준비/미정산 PUT/cleanup claim 차단, R2 put 미제공, 재개 시 동일 대상·영수증/객체 수, R2 없는 완료 재조회, 정확한 전체 bucket 목록. 이전 만료 준비 hold의 보상 검증은 transferJob에 남아 있다. 로컬 실행 없음, CI 대기.
- 미확정 스테이징은 재개하지 않으며 보존 기간이 지나거나 파일/권한/계획이 달라지면 실패 폐쇄한다. 동시 finalization/cleanup 및 권한·정책 경합은 후속 검증. 공개 HTTP/운영 SQL/배포 없음. DEVFLOW_STOP; canRestore=false.

## STEP 16-6 · 동일 복구 요청 동시 실행 검증

- #324 (db64e8c) Runtime contracts, Worker API, Cloud database replay, Worker DB integration 성공 확인; ClassTime CI 최종 상태 별도 확인 필요. 동시 요청 검증은 별도 Draft 후보에서 진행하며 실행 코드는 변경하지 않는다.
- 격리 통합 테스트에서 같은 job에 서로 다른 대상 ID를 할당한 두 예약 요청을 실제 PostgREST 쓰기 직전 rendezvous에 모아 동시에 전송한다. 한 요청만 성공하고 다른 요청은 state_conflict여야 한다. 단일 hold와 대상 namespace, 생성되지 않은 강의/registry를 검증한다.
- 기존 실제 준비 응답 유실 fixture에 독립적인 두 prepared restart를 실행한다. 둘 모두 최종 RPC 직전까지 새 JWT/session, frozen evidence, 정확한 plan 및 R2 실제 바이트 검증을 완료한 뒤 동일 payload를 실제 DB에 동시에 전송한다. 두 영수증 일치, 한 번의 복구 결과, 10개 ready 객체/2개 제출/2개 채점, 단일 hold release/receipt, 정확한 용량 증가 및 R2 없는 완료 재조회 검증. 4초 bounded rendezvous는 테스트 전용으로 운영 코드와 자동 재시도에는 영향 없음.
- 로컬 실행 없음, CI 대기. 실제 요청 중첩 검증 후보이며 아직 결과를 확정하지 않는다. 최종화와 실패 보상 간 경합, fresh ordinary-start 전체 경합, 권한·정책 변경/보존 기간과 round-trip/security gates는 후속이다. 운영 SQL/배포/공개 HTTP 없음. DEVFLOW_STOP; canRestore=false.

## STEP 16-6 · 복구 커밋과 실패 보상 경합 검증

- #325 (93afecb) 실행 대상 CI 4/4 통과 확인. SQL 미변경으로 Cloud database replay는 경로 필터 대상 아님. #324 (db64e8c)도 최종 CI 5/5 통과 확인.
- 살아 있는 준비 hold의 두 독립 복구 재시작과 보상 claim 요청을 실제 PostgREST 전송 직전 3자 rendezvous에 모은다. 정리 요청은 ineligible이며 R2 GET/HEAD/DELETE를 호출하면 테스트 실패. 두 복구 결과는 동일한 영수증, 단일 대상·정확한 관계/객체 수·용량 증가를 유지해야 한다. 완료 hold의 과거 만료 이후에도 보상은 불가능하며 R2와 영수증이 유지되어야 한다.
- 만료된 별도 준비 hold에서는 정확한 기존 실행 payload와 실제 보상 claim을 2자 rendezvous로 겹쳐 전송한다. 복구는 state_conflict, 보상은 complete여야 한다. 최초 실제 DELETE 직전 cleanup token의 영속성과 미해제 상태를 확인하고 독립 실행 RPC를 다시 호출해 차단을 검증한다. 정확한 삭제 키 집합, registry/강의/영수증 미생성, used bytes 불변, 최종 hold release, 완료 보상의 R2 없는 재조회와 이후 복구 거부를 확인한다.
- 격리 테스트 코드만 변경; 실제 PostgreSQL 잠금 획득 순서까지 강제하지는 않는다. 만료 경계의 잠금/권한·정책 변경, ordinary-start 전체 동시성, 왕복 및 보안 검증은 후속이다. 로컬 실행 없음, 신규 CI 대기. 공개 HTTP/운영 SQL/배포 없음. DEVFLOW_STOP; canRestore=false.

## STEP 16-6 · 일반 시작 요청 동시성 및 최종 실행 직전 만료

- #326 (125cec1) 실행 대상 CI 4/4 통과 확인. 3자 rendezvous의 중간 도착 처리 오류는 수정 후 검증 완료. Cloud database replay는 SQL 미변경으로 미실행.
- 기존 신규 전체 복구 fixture를 같은 job의 독립적인 두 일반 시작 호출로 확장한다. 서로 다른 대상 allocation payload가 실제 예약 RPC 직전에 만나며 한 요청만 전체 restore 완료, 다른 요청은 state_conflict여야 한다. 단일 hold release/receipt/ready 객체, 패배 namespace 미생성, 정확한 used-byte 증가, 완료 영수증 재조회 및 정확한 bucket inventory 유지.
- 별도 준비 작업은 Worker 최종 R2 읽기 전체 완료 뒤 실제 실행 RPC 직전에만 격리 DB의 hold를 만료시킨다. 실제 SQL은 conflict를 반환해야 하며 강의/registry/receipt 미생성, hold 미해제 및 R2 유지, 명시적 재시작 거부를 확인한다. 이후 별도 보상으로만 파일 삭제 및 hold release, used bytes 불변을 검증한다.
- 테스트 전용 변경으로 운영 코드/SQL 변경 없음. 이미 예약된 미청구 hold의 동시 ordinary-start, PostgreSQL 실제 잠금 대기 중의 만료, 권한·정책 변경 및 왕복/보안 게이트는 아직 별도 검증 필요. 로컬 실행 없음, 신규 CI 대기. DEVFLOW_STOP; canRestore=false.

## STEP 16-6 · 공유 예약 동시 시작 및 실제 DB 잠금 대기 만료

- #327 (655d066) 실행 대상 CI 4/4 통과 확인. Cloud database replay는 SQL 미변경으로 미실행.
- 미청구 hold 하나를 두 ordinary-start 호출이 공유하는 테스트를 추가한다. 서로 다른 호출의 첫 conditional PUT을 실제 R2 호출 직전에 rendezvous시켜 동일 키에 대한 충돌을 보장한다. 적어도 한 호출이 완료되고 나머지는 동일 영수증 또는 state_conflict여야 한다. 정확한 10개 created 키 및 최소 한 condition_failed, 미정산 permit 없음, 단일 receipt/release/ready registry, 정확한 용량 증가와 R2 없는 완료 재조회 및 전체 bucket inventory를 확인한다.
- 기존 최종 실행 직전 만료 테스트의 변경 없는 격리 fixture에만 새 테스트 deadline을 설정한 후 별도 psql 연결이 실제 advisory xact lock 260601을 보유하도록 한다. pg_locks 및 pg_blocking_pids로 PostgREST 실행 요청의 실제 대기를 관찰하고, 유효한 hold가 대기 중 자연 만료된 것을 확인한 다음 rollback으로 잠금을 해제한다. 동일 실행 RPC는 conflict여야 하고 강의/registry/receipt 없음, 파일 및 미해제 hold 유지, 별도 정리 이후 정확한 용량 불변을 검증한다. 서버 idle timeout과 bounded polling 사용. 운영 만료 연장 기능이 아니다.
- 테스트 후보만 변경; 운영 SQL/코드/배포 없음. 로컬 실행 없음, CI 대기. 권한·정책 변경과 최종 왕복/보안 검증은 후속이다. DEVFLOW_STOP; canRestore=false.

## STEP 16-6 · 최종 실행 직전 권한 및 정책 변경 검증

- #328 (fd64838) 실행 대상 CI 4/4 통과 확인. 공유 hold 동시 ordinary-start 및 실제 DB 잠금 대기 중 자연 만료 검증 성공. Cloud database replay는 SQL 미변경으로 미실행.
- 기존 준비 완료 복구 fixture에 실제 Worker 최종 JWT/session 두 번 검증과 모든 R2 바이트 검증 이후, 실제 execution RPC 직전 격리 DB에서 각각 세션 만료, 교사 정지, 계정 storage limit 축소, 원본 backup retention 만료를 주입한다. 각 경우 not_found 또는 quota_exceeded를 기대하며 실제 PostgREST 응답을 사용한다. 강의/registry/receipt 미생성, hold 미해제 및 R2 원본 유지, used bytes 불변, 단일 실행 RPC를 검증한다. finally에서 원래 정책을 복원하고 기존 성공 커밋 및 영수증 재조회 테스트까지 유지한다.
- 테스트 전용 변경. 최종 RPC 전 변경 검증이며 트랜잭션 내부 모든 정책 변경 순서 또는 외부 운영 writer에 대한 증명은 아니다. 로컬 실행 없음, CI 대기. 통과 후 STEP 16-6 종료 게이트 검토 및 STEP 16-7 왕복 검증. 운영 SQL/배포/공개 HTTP 없음. DEVFLOW_STOP; canRestore=false.

## STEP 16-6 · 무료 공개 정책 잠금 보강

- #329 (d8f8c2d) 실행 대상 CI 4/4 통과 확인. 승인된 교사 상태는 active이며 기존 11개 핵심 검증 항목의 테스트는 통과했다. 다만 최종 정책 잠금 검토에서 free_launch_mode 플래그와 free_open_launch 정책 행 자체에 대한 잠금 누락을 발견했다.
- 검토용 final authority SQL에서 기존 namespace/account/hold 잠금 이후 두 seeded 정책 행을 FOR SHARE로 잠근다. 비활성 상태도 잠그며 행이 없으면 conflict. 실제 쿼리의 최신 정책 재검증 전부터 트랜잭션 종료까지 UPDATE/DELETE와 충돌한다. 읽기 영수증의 기존 권한 검사는 유지한다.
- 별도 psql 세션으로 실제 final authority helper를 실행하고 transaction을 유지한 상태에서 두 정책 행의 FOR UPDATE NOWAIT 실패를 검증한다. 반대 순서로 별도 정책 변경 transaction을 먼저 열고 실제 execution RPC가 pg_blocking_pids로 확인되는 잠금 대기에 진입한 후 축소된 용량을 commit한다. 신규 정책 기준 quota_exceeded, 강의/registry/receipt 미생성, hold 및 R2 파일 유지, 용량 불변, 원래 정책 복원 후 기존 정상 복구를 검증한다.
- 현재 무료 공개 정책 범위의 행 잠금이다. 유료 plan/subscription/add-on 변경, 부재 행 삽입, 관리자 writer 간 잠금 순서, 외부 storage writer 및 운영 전환은 별도 승격 게이트에서 검토해야 한다. 로컬 실행 없음, 신규 CI 대기. STEP 16-6 종료는 검증 결과 확인 후 판단. 운영 migration/배포/공개 route 없음. DEVFLOW_STOP; canRestore=false.

## STEP 16-6 종료 및 STEP 16-7 · 원본/복구 강의 왕복 비교

- #330 (df897c8) 전체 CI 5/5 통과 확인. 현재 무료 공개 및 격리 review 범위의 STEP 16-6 핵심 12개 검증 항목 완료. 유료 entitlement writer, 관리자 잠금 순서 및 외부 R2 writer, 공개 route, 운영 승격은 별도 게이트이며 DEVFLOW_STOP/canRestore=false 유지.
- STEP 16-7 첫 후보는 실제 저장·봉인된 백업에서 생성한 복구 작업의 바이트/ID 계획을 파일 생성 전에 확보한다. 원본 강의를 실제 closure capture RPC와 integrity bundle로 다시 읽고, 복구 완료 후 대상 강의를 같은 경로로 재캡처한다. 모든 객체의 실제 bytes/hash/size/key 및 새 object ID, raw leaf 바이트 동일성, dependency/manifest/version/grading record 요약을 검증한다.
- 전체 관계 테이블을 명시적인 workspace scope로 조회하고 계획된 행의 필드들을 실제 SQL 타입으로 정규화한 뒤 EXCEPT ALL 양방향 비교한다. 관계 수뿐 아니라 내용 및 참조 ID를 비교하며, publication.updated_at만 기존 정상 트리거가 재생성하는 필드로 제외한다. 기존 receipt history 검사와 전체 bucket inventory 유지. 원본 closure 및 실제 원본 바이트 불변 확인.
- 로컬 실행 없음, 신규 CI 대기. 재캡처 자체가 실패하면 검증 조건을 약화시키지 말고 원인을 수정한다. 이후 재백업/2세대 복구, 실제 접근 경계와 복구 데이터 사용 검증, STEP 16-8 보안 집중 검증은 후속이다. 운영 SQL/배포/공개 HTTP 없음.

## STEP 16-7 · 재백업 및 2세대 복구 후보

- #331 (0c0f152) 실행 대상 CI 4/4 통과 확인. 실제 복구 강의 재캡처, 전체 관계 행의 양방향 비교, 10개 파일 바이트와 원본 불변 검증 통과. Cloud database replay는 SQL 미변경으로 미실행.
- 1세대 강의를 실제 backup writer로 다시 백업하고 동일 job 재호출을 검증한다. 신규 seal에서 선택한 R2 암호문을 직접 읽어 SHA-256/크기, 복호화된 archive의 원본 capture 및 모든 payload를 비교한다. 신규 backup만으로 별도 2세대 hold/ID/byte plan을 만들고 실제 Worker 전체 복구를 실행한다.
- 2세대의 새 ID가 원본/1세대 ID와 겹치지 않으며 이전 ID를 정확히 매핑하는지, 26개 관계 테이블의 typed multiset 및 10개 파일의 실제 바이트/키/해시/크기, closure/manifest 요약 count가 일치하는지 확인한다. 자동 게시/수강 활성화/입장 코드 없음, 단일 receipt 및 storage-free replay, 새 백업 크기+복구 크기만큼 정확한 used bytes 증가, 원본/1세대 closure 및 파일 불변, 전체 bucket inventory 확인.
- 테스트 전용 후보, 로컬 실행 없음, 신규 CI 대기. 2세대 성공을 아직 확정하지 않는다. 이후 실제 교사·학생 접근 경계 및 학습/채점 기록 사용 검증, STEP 16-8 집중 검증과 승격 게이트가 남아 있다. DEVFLOW_STOP; canRestore=false. 운영 SQL/공개 HTTP/배포/main 병합 없음.

## STEP 16-7 · 복구 강의 접근 및 역사적 기록 조회 후보

- #332 (6b85e59) 실행 대상 CI 4/4 통과 확인. 실제 재백업/2세대 복구, 새 ID/관계/파일 및 정확한 용량 반영 검증 완료.
- 동일 격리 review app의 실제 Auth 계정과 HTTP read route를 1·2세대 복구 강의에서 사용한다. owner 강의/draft/gradebook/제출 상세 조회, 원본 gradebook의 매핑된 관계와 요약값, 과거 snapshot 10점/현재 draft 20점 분리, 원래 채점 9점/공식 수동 성적 8점, 피드백과 재제출 요청 조회를 확인한다. pending 학생의 자기 제출 이력은 조회 가능하되 실시간 lesson은 403이어야 한다. 학생 응답에 hidden test/details/gradingRuns가 없어야 한다.
- 초대되지 않은 교사 및 학생의 staff route, 다른 세대의 제출 ID 혼용, 정답/hidden test/private publication/grading 객체 직접 다운로드 및 조건부 GET을 차단한다. owner는 비공개 파일 실제 바이트 및 private,no-store/304 확인. 조회 전후 capture/used bytes/전체 inventory 불변 확인.
- 테스트 전용 후보, 로컬 실행 없음, CI 대기. 조회 검증이며 실제 편집·채점 쓰기 및 명시적 재활성화 후 학습 재개 테스트는 후속이다. STEP 16-8 및 승격 게이트 남음. DEVFLOW_STOP; canRestore=false. 운영 SQL/배포/공개 restore route/main 병합 없음.

## STEP 16-7 · 복구 강의 편집 및 성적 변경 후보

- #333 (a45d564) 실행 대상 CI 4/4 통과 확인. 1·2세대 실제 HTTP 조회, 역사적 학습 기록과 비공개 파일 접근 경계 검증 완료.
- 2세대 강의에 한정하여 실제 owner draft PATCH로 기존 lesson 제목을 수정하고 stale revision 요청을 거부한다. 역사적 제출에 현재 grade revision으로 수동 성적 7점을 기록하고 동일 요청 replay, 변경 payload 충돌, stale grade revision, 다른 세대 submission ID 및 미초대 교사/학생의 쓰기 거부를 검증한다. 기존 9점/8점 역사적 성적 행 보존, 신규 성적/receipt/audit 각 1개, 학생 본인 성적 조회 및 hidden test 비노출, lesson 접근 차단을 확인한다.
- 기존 snapshot 채점 정책(10점, 버전 1), 복구 receipt 및 storage-free replay 불변, 수정 후 실제 closure/integrity 재검증, recordCount +1, 원본·1세대 capture와 세 세대 파일 바이트 및 사용량/전체 inventory 불변을 확인한다.
- 테스트 전용 후보, 로컬 실행 없음, 신규 CI 대기. 명시적 수업 재활성화 및 학생 학습 재개 검증은 후속이며 STEP 16-8/승격 게이트 남음. DEVFLOW_STOP; canRestore=false. 운영 SQL/배포/공개 restore route/main 병합 없음.

## STEP 16-7 · 복구 강의 명시적 재활성화 및 학생 학습 재개 후보

- #334 (77c9159) 실행 대상 CI 4/4 통과 확인. 2세대 실제 draft 편집 및 역사적 성적 변경, 이전 세대 불변 검증 완료.
- 격리 review app에서 owner가 기존 복구 snapshot을 명시적으로 게시하되 joinEnabled=false 유지. 미초대 교사/학생의 게시·승인 요청 거부, 게시만으로 pending 학생의 lesson/progress 접근 불가, 별도 수강 승인 뒤 lesson 조회 및 여전히 숨겨진 문제의 progress 쓰기 차단을 확인한다. owner가 문제 공개 및 마감일을 명시적으로 변경한 후 기존 draft 포인터/시간/버전에서 실제 학생 progress PUT을 진행하고 stale revision을 거부한다.
- 실제 학생 storage reserve/PUT과 submission POST로 새 manifest 하나를 생성하며 복구된 동일 범위 raw source를 재사용한다. 동일 제출 요청 replay, 3번째 제출 순서, 기존 재제출 요청 이행, 완료 progress, 원래 snapshot의 10점 채점 기준, 기존 성적 행 보존을 검증한다. 원본/1세대 capture 불변, 정확한 추가 용량 및 inventory, 기존 restore receipt replay를 확인한다.
- 새 제출 뒤 closure는 11개 객체이므로 현재 review archive 10개 제한을 우회하거나 확대하지 않는다. 실제 closure 및 전 객체 bytes/hash 검증만 수행한다. 새 게시 스냅샷 생성 및 11개 이상 재백업은 이 후보의 검증 범위가 아니다. 신규 CI 대기, 로컬 실행 없음. STEP 16-7 종료는 CI 확인 후 판단. DEVFLOW_STOP; canRestore=false; 운영 SQL/배포/공개 restore route/main 병합 없음.

## STEP 16-7 종료 / STEP 16-8 · 암호화 원본 장애 검증 후보

- #335 (7926fa7) 실행 대상 CI 4/4 통과 확인. 기존 snapshot 명시적 재게시, 별도 학생 승인/문제 공개/마감 변경, 실제 progress 및 신규 제출, 기존 이력/용량/객체 검증 통과. 계획된 review 범위 STEP 16-7 10/10 완료. 10개 archive 객체 제한 및 신규 snapshot 생성 검증 범위는 그대로 남긴다.
- STEP 16-8 첫 후보: 실제 writer 봉인 백업과 전체 Worker restore 진입점에서 누락, 동일 크기 암호문 손상, 다른 백업 암호문, 잘못된 크기, 짧거나 긴 body, GET/stream 장애, 이전 키 버전 누락, 잘못된 master key 등 10개 장애를 주입한다. 원본 R2 바이트는 변경하지 않고 read 경계만 주입한다. 실제 SQL receipt/hold 조회 및 seal 검증 사용. 모든 경우 source GET 1회, target HEAD/PUT/계획 예약 RPC/실행 RPC 0회, DB workspace/registry/hold/attempt/receipt/usage 불변, 정확한 bucket inventory 확인.
- 기존 키를 유지한 keyring rotation의 사전 검증 성공, 완료 receipt의 빈 keyring 및 storage-free replay 검증, 원본 closure 및 암호문 hash 불변 확인. GET/stream 장애는 현재 내부 예외 전파 계약을 그대로 검사하며 HTTP 오류 계약 승격을 의미하지 않는다.
- 로컬 실행 없음, 신규 CI 대기. 이후 scope/identity/metadata 및 DB/R2 경계 장애, 정리/재시작/제한 검증과 운영 승격 게이트가 남음. DEVFLOW_STOP; canRestore=false. 운영 SQL/배포/공개 restore route/main 병합 없음.

## STEP 16-8 · 접근 범위 및 카탈로그 변조 검증 후보

- #336 (2d1a7ed) 실행 대상 CI 4/4 통과 확인. 원본 암호문/크기/스트림/키 장애 10개 및 rotation/완료 receipt replay 검증 완료.
- 실제 서명 JWT 및 DB 권한 조회로 미초대 교사/학생, 잘못된 환경·백업·원본 강의·billing 계정의 fresh/완료 작업 12개 scope 사례를 일반 복구 및 prepared restart 양쪽에서 검증한다. 모든 경우 not_found, R2 접근 금지, DB counts/usage/inventory 불변. 정상 완료 영수증은 두 경로에서 storage-free replay.
- 실제 seal RPC 응답만 바꿔 20개 카탈로그 변조를 주입한다. outer schema/creator/path/request ID/format/key version, provenance schema/format/environment/backup/source/owner/session/length, ciphertext hash/billing identity/archive hash/metadata hash/draft revision/timestamp 검증. 앞 14개는 source GET 없이, 뒤 6개는 정확한 source GET 1회 이후 거부되며 대상 HEAD/PUT/계획 예약/실행 없음. 실제 SQL 권한/예약 조회 및 원본 물리 데이터 유지, receipt 없음 및 DB/usage/inventory 불변 확인.
- 로컬 실행 없음, 신규 CI 대기. 이는 Worker 수신 응답 경계 검증이며 완전히 악성인 DB/service-role을 신뢰하지 않아도 된다는 보장은 아니다. 운영 승격·실제 DB/R2 추가 장애·복구/제한 테스트 남음. DEVFLOW_STOP; canRestore=false. 운영 SQL/배포/공개 restore route/main 병합 없음.

## STEP 16-8 · 준비된 복구 데이터 위변조 검증 후보

- #337 (dbb0cf0) 실행 대상 CI 4/4 통과 확인. 실제 접근 범위 및 카탈로그 응답 변조 검증 완료.
- 기존 lost preparation reply의 실제 frozen hold를 사용한다. 정상 HEAD에도 불구하고 누락, 동일 길이 바이트 변조, 선언 크기/짧은/긴 stream, 다른 job/token 및 소유 metadata 누락의 8개 GET 장애를 prepared restart에 주입하고 실행 RPC 0회를 확인한다.
- 정상 복구 plan 재구성/실제 파일 읽기 이후 최종 Worker 실행 요청만 변조하여 실제 SQL RPC로 전달한다. plan 변경 및 digest 재계산, target workspace/token/archive hash, 객체 hash/size/key/billing, 누락/중복/순서 변경 등 12개 상황에서 실제 DB conflict 및 단일 실행 요청을 요구한다. 정상 read-only 재시작 경로 사용, 자동 보상/재예약 없음.
- 각 실패 후 hold 전체/PUT attempt/receipt 및 DB counts/usage/bucket inventory 불변, 대상 workspace/registry 없음, 모든 staged bytes와 소유 metadata 불변 검증. 이어지는 기존 정상 동시 재시작 테스트가 같은 hold에서 단일 receipt/용량 반영을 검사한다.
- 로컬 실행 없음, 신규 CI 대기. 주입한 GET/실행 요청 변조에 대한 방어이며 R2 실제 검증 후 외부 writer 경합을 원자적으로 차단한다는 보장은 아니다. DB 연결 장애/R2 쓰기/복구 및 제한 집중 검증과 승격 조건 남음. DEVFLOW_STOP; canRestore=false. 운영 SQL/배포/공개 restore route/main 병합 없음.

## STEP 16-8 · DB 전송 장애 및 재시도 경계 후보

- #338 (2b10985) 실행 대상 CI 4/4 통과 확인. 대상 파일 8개 및 최종 실행 payload 12개 변조 방어와 정상 동일 작업 재시작 검증 완료.
- 기존 실제 frozen hold에서 receipt/준비 evidence/catalog/target evidence 조회의 네트워크·timeout·503·JSON 장애와 최종 실행의 네트워크·timeout·503·statement timeout 응답 등 9개 전송 장애를 주입한다. 조회의 network/5xx 최대 2회 시도, 잘못된 JSON 1회, 쓰기 1회 시도, 실행 요청 DB 전달 0회, 새 예약/쓰기/정리 없음. hold/attempt/DB/usage/inventory 및 receipt absence 확인. 기존 정상 동시 재시작으로 같은 hold 성공 검증.
- 기존 실제 commit 후 응답 유실 테스트에 독립 SQL 완료 증명을 추가한다. 실제 완료 작업의 receipt 조회 첫 network/503 실패 후 정상 DB 응답으로 2회 조회만 허용, 동일 receipt, storage-free, 추가 복구 RPC/용량 변경 없음. 물리 파일/metadata/inventory 불변.
- 로컬 실행 없음, 신규 CI 대기. 전송 경계 fault injection이며 실제 hosted DB 중단이나 실제 SQL statement timeout 실행을 의미하지 않는다. R2 쓰기/재시작 및 정리/한도/최종 검증 남음. DEVFLOW_STOP; canRestore=false. 운영 SQL/배포/main 병합 없음.

## STEP 16-8 · R2 부분 쓰기 및 응답 유실 검증 후보

- #339 (546c64a) 실행 대상 CI 4/4 통과 확인. DB 전송 장애 및 성공 후 응답 유실 경계 검증 완료.
- 실제 봉인 백업과 신규 hold/일반 복구 전체 경로에서 6개 R2 fault를 주입한다: 첫/중간 PUT 전 실패, 중간/마지막 PUT 성공 후 응답 유실, 객체 없는 conditional 실패, 확정 PUT 이후 검증 GET 실패. 10개 대상 중 실제 존재 객체 수, 확정 created/condition_failed/미확정 attempt 수, 정확한 파일 bytes/소유 metadata 및 후속 PUT 중단을 검증한다. 최종 prepare/execute 호출 없음, 대상 DB workspace/registry/receipt 없음, 용량 hold 유지 및 사용량 불변.
- 일반 재호출 및 prepared restart 거부, 만료 전 정리 금지. 만료 후 미확정 PUT은 freeze blocked 및 cleanup blocked_writes, 확정 결과만 있는 경우 실제 compensator로 정확히 존재하는 파일만 삭제하고 hold 해제/반복 호출 확인. 미확정 fixture는 모든 주입 promise 종료 후 격리 테스트 teardown으로만 삭제하며 제품 복구 경로가 아니다. 전체 inventory/DB counts/원본 closure 불변.
- 신규 CI 대기, 로컬 실행 없음. 메모리 R2 binding fault injection이며 실제 Cloudflare 장애 검증 또는 외부 writer fencing을 보장하지 않는다. 장애 재시작/정리, 리소스 제한, 최종 보안 및 승격 조건 남음. DEVFLOW_STOP; canRestore=false. 운영 SQL/배포/main 병합 없음.

## STEP 16-8 · 재시작 및 정리 전송 경계 검증 후보

- #340 (a384ec9) 실행 대상 CI 4/4 통과 확인. R2 부분 쓰기 6개 장애 검증 완료, 테스트 타입 오류 수정 반영.
- 신규 hold의 실제 예약 응답 유실 후 동일 작업/동일 target을 재사용하고 새 allocator가 호출되지 않는지 확인한다. 실제 PUT 두 건 확정 후 검증 GET 장애로 부분 작업을 만들고, 만료/쓰기 drain 이후 정리 경계 세 가지(정리 권한 응답 유실, 완료 RPC 전송 실패, 실제 완료 후 응답 유실)를 검증한다. 각 claim/finish 쓰기는 자동 재시도 없이 한 번만 호출한다.
- 권한 응답 유실은 R2 검사/삭제 0회와 원래 bytes 보존, 완료 RPC 전송 실패는 정확한 대상 파일 삭제 후에도 hold/cleanup token 유지 및 재호출 차단, 실제 완료 응답 유실은 DB 해제/완료 기록 및 storage-free complete 재조회 요구. 실제 finish RPC에 누락/중복/외부 key 및 잘못된 token/environment를 전달하여 conflict 확인. 모두 restore receipt 없음, ordinary/prepared restart 거부, 사용량 불변, 원본 closure 및 전체 inventory/counts 유지. 미확정 cleanup fixture의 직접 삭제는 격리 테스트 teardown 전용이며 운영 복구가 아니다.
- 로컬 실행 없음, 신규 CI 대기. 실제 외부 writer fencing 및 미확정 정리의 운영 해소 절차는 미승격 상태. 리소스 제한/최종 보안 회귀/승격 조건 남음. DEVFLOW_STOP; canRestore=false. 운영 SQL/배포/main 병합 없음.

## STEP 16-8 · 백업 리소스 한도 경계 검증 후보

- #341 (e749bf1) Worker API/DB integration/runtime contracts 통과 확인, ClassTime Windows shard 마지막 결과 대기 상태에서 독립 단위 테스트 후보를 작성한다. 최종 선행 CI 확인 전 완료 판정/승격 금지.
- synthetic library-only fixture로 정확히 10 objects, 합계 12,000,000 bytes, 단일 10,000,000-byte leaf를 실제 해시/stream 검증 및 archive encode/decode까지 확인한다. 11번째 객체, 합계 +1 byte, 단일 객체 +1 byte는 R2 GET 없이 거부한다 (closure schema 위반은 state_conflict).
- UTF-8 한글 padding으로 metadata 정확히 12,000,000 bytes 허용 및 round trip, +1 byte는 GET 이전 차단. Encoder metadata 및 decoder archive 전체 크기 초과도 거부한다. Padding은 synthetic metadata 경계 테스트 전용이며 공개 DB 필드가 아니다. 기존 정확한 quota/암호화 envelope 테스트와 상호 보완한다.
- 신규 CI 대기, 로컬 실행 없음. 실제 Worker 메모리/CPU 동시 부하 측정이나 서비스 한도 확대가 아니다. 최종 보안 회귀 및 운영 승격 조건 남음. DEVFLOW_STOP; canRestore=false. 운영 SQL/배포/main 병합 없음.

## STEP 16-8 · 최종 보안 회귀 후보

- #341 (e749bf1) 취소된 ClassTime CI 재실행 후 4/4 통과, #342 (82458ca) 실행 대상 CI 4/4 통과. 마지막 후보는 추적하는 16개 archive RPC 이름의 모든 overload 실효 권한과 4개 private 표의 anon/authenticated 권한 7종, owner 백업 카탈로그 필드 및 canRestore=false, 공개 생성/복구 후보 HTTP 경로 차단을 실제 격리 환경에서 확인한다.
- 두 내부 경로의 storage-free 완료 영수증 재조회, DB/사용량/전체 inventory/원본 capture/암호문 해시 불변 검증을 장애 시나리오 후 반복한다. 테스트 전용 변경, 로컬 실행 없음, CI 대기. 모든 공개 경로 탐색이나 운영 환경 인증을 의미하지 않는다. 외부 R2 writer fencing 및 불확정 작업 운영 처리 등 승격 게이트 유지. DEVFLOW_STOP; canRestore=false.

## STEP 16-8 종료 및 외부 저장소 쓰기 경계 후보

- #343 (194b749) 실행 대상 CI 4/4 통과, 격리 보안·장애 검증 10/10 완료. 새 후보는 레지스트리 전환 전 실제 스테이징 파일 전체에 소유자/교사/학생의 GET·조건부 GET·PUT을 시도하고 404 및 물리 버전·바이트·소유권·예약·용량·전체 inventory 불변을 검증한다.
- 일반 업로드의 무조건 PUT, 복구/백업 조건부 PUT, 두 정리 서비스의 DELETE, 최종 GET 이후 SQL 커밋 경계를 확인했다. grading 키는 workspace prefix가 아닌 제출/채점 실행 ID로 구성된다. 기본 스케줄러는 이메일 작업만 등록한다. 이 조사는 일부 소스 경로에 한하며 외부 자격증명/배포/스크립트/lifecycle rule까지 검증한 것은 아니다. 외부 writer 공통 fence 및 불확정 작업 처리 정책은 여전히 승격 차단 조건이다. 로컬 실행 없음, CI 대기. DEVFLOW_STOP; canRestore=false.

## 동일 결제 계정 복구 예약 ID 보호 후보

- #344 (821adda) CI 4/4 통과. 검토 SQL의 기존 결제 행 잠금 아래 미해제 복구 예약의 대상 ID, 객체 키, 대상 workspace ID를 일반 레지스트리 INSERT에서 차단한다. 만료된 청구 예약도 보호하고, 정상 최종 전환의 동일 트랜잭션 내 예약 해제 후 INSERT는 유지한다.
- 실제 격리 SQL에서 기존 강의의 일반 예약으로 대상 객체 UUID 전체 재사용을 시도하고 정확한 충돌 오류, 독립 예약 성공(롤백), 만료 청구 예약 차단 및 상태/용량/inventory 불변을 검증한다. 계정 간 동시성, 다른 관계 ID writer 및 R2 외부 쓰기 fence는 별도 미완료 게이트다. 로컬 실행 없음, CI 대기. DEVFLOW_STOP; canRestore=false.

## 계정 간 레지스트리 ID 보호 후보

- #345 (d223971) CI 5/5 통과. 검토용 INSERT guard에서 기존 namespace advisory lock을 try 방식으로 확보하고 미해제 예약 전체의 ID/키/대상 강의 충돌을 차단한다. 용량은 기존 계정별 계산 유지. 기존 잠금을 보유한 호출자의 역순 대기를 피하기 위해 경합 시 기존 멱등 충돌로 종료한다. 독립 일반 업로드도 경합 중 거부될 수 있다.
- 다른 교사의 별도 결제 계정/강의 롤백 fixture, 전체 객체 UUID 충돌, 독립 예약 성공, 별도 세션 namespace lock과 선행 결제 잠금의 fail-fast 검증을 추가했다. 외부 R2 및 다른 엔티티 writer, 격리 수준/동시성 전체 검증은 미완료. 로컬 실행 없음, CI 대기. DEVFLOW_STOP; canRestore=false.

- #346 최초 CI 4/5, 게시 스냅샷 POST 201 대신 409. 학생/교사 매니페스트 병렬 예약에 일반 INSERT의 배타 try-lock이 경합할 수 있어 동일 namespace의 공유 try-lock으로 변경했다. 복구 배타 잠금 및 계정별 용량 잠금 유지. 별도 세션 공유 잠금 호환/배타 잠금 배제 테스트 추가, 기존 201 및 배타 경합 검증 유지. 원인 가설 및 수정 결과는 신규 CI 확인 필요. 외부 R2 fence 미완료.

## 일반 저장 예약 선행 경합 검증 후보

- #346 수정 head 53bf280 CI 5/5 통과. 실제 일반 예약 RPC 트랜잭션의 공유 잠금 상태에서 같은 UUID의 복구 예약 RPC가 배타 잠금을 기다리는 것을 관찰한다. 일반 예약 커밋 시 복구 충돌, 롤백 시 미청구 복구 예약 성공을 검증한다. 일회용 fixture 정리 후 기존 상태 및 bucket inventory 불변 확인. 신규 CI 대기, 로컬 실행 없음. 외부 R2 및 기타 entity writer fence 미완료. DEVFLOW_STOP; canRestore=false.

## 수업·문제 ID 보호 후보

- #347 (8589ac9) CI 4/4 통과. lessons/problems INSERT 및 ID 변경 UPDATE에 공유 try namespace lock과 미해제 복구 UUID 충돌 검사를 추가했다. 일반 내용 수정 및 동일 ID UPDATE는 차단하지 않는다. 두 관계의 정상 복구 삽입은 배타 트랜잭션 내 예약 해제 후 수행된다. workspaces는 예약 해제 전에 삽입되므로 이번 guard에서 제외했다.
- 격리 롤백 SQL에서 예약된 저장소 UUID를 수업/문제 ID로 사용하거나 문제 ID를 변경하는 시도를 거부하고 독립 삽입/일반 수정 및 revision/hold/usage/inventory 불변을 확인한다. CI 대기, 로컬 실행 없음. 다른 엔티티와 외부 R2 fence 미완료. DEVFLOW_STOP; canRestore=false.

- #348 최초 CI 4/5: 검토 SQL 적용에서 새 트리거의 `$$` 구분자가 코드 삽입 과정에서 `$`로 축소되어 문법 오류. 태그 달러 인용으로 수정하고 저장된 SQL을 재조회해 구분자 일치 확인. OLD 접근도 UPDATE 분기 내부로 제한. 기존 충돌 테스트 유지, 수정 후 CI 확인 필요.

## 프로젝트 노드·테스트·라이브러리 ID 보호 후보

- #348 (6ff585c) Docker 포트 충돌 재실행 후 CI 5/5 통과. 기존 검토용 공유 try UUID guard를 problem_project_nodes, problem_tests, workspace_libraries의 INSERT 및 ID 변경 UPDATE에 적용한다. 정상 복구 삽입은 배타 트랜잭션 내 예약 해제 후 수행된다.
- 일회용 롤백 fixture에서 예약 UUID 충돌, 독립 생성 및 수정, 리비전/예약/용량/inventory 불변 검증을 추가했다. SQL ready 참조는 실제 R2 바이트 검증을 의미하지 않는다. 나머지 엔티티와 외부 R2 fence 미완료, 신규 CI 대기. DEVFLOW_STOP; canRestore=false.

## 게시·수강 등록 ID 보호 후보

- #349 (1effc67) CI 5/5 통과. publication_snapshots, publications, enrollments에 기존 공유 try UUID guard 적용. 예약 해제 이후 정상 복구 삽입 순서 유지. 충돌 INSERT/ID UPDATE, 독립 offline 게시 생성 및 일반 수정, 기존 게시/수강/결제/예약/용량/inventory 불변 검증 추가. 신규 CI 대기, 로컬 실행 없음. 외부 R2 및 기타 엔티티 보호 미완료. DEVFLOW_STOP; canRestore=false.

## 학생 학습 데이터 ID 보호 후보

- #350 (e5551af) CI 5/5 통과. student_code_versions, problem_attempts, submissions에 기존 공유 try UUID guard 적용. 복구 예약 해제 후 정상 삽입 순서 유지. 실제 fixture 행의 ID를 예약 UUID로 바꾼 INSERT/UPDATE를 차단하고 학습 진행/기록/예약/용량/inventory 불변을 확인하는 롤백 테스트 추가. 기존 학습 RPC 및 복구 회귀 테스트 유지. request_id 변경, 기타 엔티티 및 외부 R2 보호는 별도 검토 필요. 신규 CI 대기, 로컬 실행 없음. DEVFLOW_STOP; canRestore=false.

## 채점·피드백·재제출 ID 보호 후보

- #351 (0506f2d) CI 5/5 통과. SDK 네트워크 오류 대응으로 고정 버전 npm 대체 경로 추가 및 기존 SHA-384 유지, 제출 fixture의 자동 생성 submission_order 제외. 대체 경로 실제 실행은 미검증.
- grading_runs, student_feedback, resubmission_requests INSERT 및 ID 변경 UPDATE에 기존 공유 try UUID guard 적용. 정상 복구는 배타 트랜잭션 내 예약 해제 후 삽입한다. 명시적 열 기반 충돌 INSERT/UPDATE 롤백 테스트 및 공식 성적·피드백·재제출·예약·용량·inventory 불변 검증 추가. 신규 CI 대기, 로컬 실행 없음. DEVFLOW_STOP; canRestore=false.

## 공지사항·강의 버전 ID 보호 후보

- #352 (7d7dfcb) CI 5/5 통과. classroom_announcements와 workspace_versions INSERT 및 ID 변경 UPDATE에 기존 공유 try UUID guard 적용. 복구 예약 해제 후 정상 삽입 순서 유지. 충돌 INSERT/UPDATE, 독립 공지 생성 및 기존 공지/버전/의존성/예약/용량/inventory 불변 검증 추가. 신규 CI 대기, 로컬 실행 없음. workspaces 및 계정/인증/결제/기관 ID 보호, 외부 R2 fence 별도 검토 필요. DEVFLOW_STOP; canRestore=false.

## 강의 ID 보호 후보

- #353 (f828c17) CI 5/5 통과. workspaces는 registry transfer보다 먼저 생성하므로 검증된 draft 복구 함수에서만 동일 트랜잭션·정확한 행·일회용 private INSERT permit을 발급한다. 일반 UUID 충돌 및 잘못된 permit은 거부하며 기존 소유권 guard 유지. 격리 rollback fixture로 permit 부재/불일치/소비 및 권한 검증을 추가했다. 전체 복구 회귀와 신규 CI 필요. 계정/인증/기관/결제 및 R2 보호 미완료. DEVFLOW_STOP; canRestore=false.


- #354 (65ad793) passed all five workflows. Application account identity candidate applies the existing review shared try UUID guard to profiles, billing_accounts and organizations INSERT and changed-ID UPDATE. Rollback fixture rejects held IDs and checks ordinary profile edits and unchanged account/hold/usage/inventory evidence. Profile creation is also invoked by Auth signup; contention can fail closed and requires lifecycle regression. Auth users/sessions themselves remain unfenced; provider compatibility, request IDs, higher isolation and physical R2 remain open. Local execution and skills sync not run; CI pending. DEVFLOW_STOP; canRestore=false.


- #355 (c5a2f89) passed all five workflows. Auth boundary candidate tests real disposable Admin create-user under exclusive restore namespace contention (expected fail closed via profile trigger and no partial auth user), existing password login during contention, same-email account creation after release, profile/student role creation, password login, refresh and local logout. Do not modify provider-managed auth.users/auth.sessions in this patch. Session UUID exclusion remains uncertified: final evidence recheck alone cannot serialize an unfenced session writer. Hosted compatibility, supported mitigation or explicit risk/availability policy, public signup variants, higher isolation, request IDs and physical R2 remain gates. See https://supabase.com/docs/guides/auth/managing-user-data and https://supabase.com/kb/troubleshooting/database-error-saving-new-user-RU_EwB. Local execution and skills sync not run; CI pending. DEVFLOW_STOP; canRestore=false.


- #356 (19e4097) passed all four triggered workflows, including disposable Auth lifecycle during restore contention. Session collision evidence candidate checks an existing other-user session UUID, rejects the authorizing session UUID as invalid input, and observes a synthetic session insertion after an earlier available result in a rollback fixture. No provider-managed trigger or hosted Auth changes. Evidence detects already-visible collisions but does not serialize provider session allocation with final restore; this remains a promotion blocker until an approved supported mitigation or namespace policy is certified. Local execution and skills sync not run; CI pending. DEVFLOW_STOP; canRestore=false.


- #357 corrected head 9a159d6 passed all four triggered workflows. Isolation fence candidate requires READ COMMITTED at the three shared namespace guard paths and nine exclusive restore namespace lock sites. Reject transaction-wide snapshots before lock acquisition; retain unchanged-ID update early return. Rollback tests exercise REPEATABLE READ and SERIALIZABLE rejection of independent registry/lesson/workspace creation and reservation/claim, preserving hold/usage/inventory. Existing READ COMMITTED lifecycle remains required. This is not a proof of every mutation path or provider session/R2 serialization; request IDs, higher-isolation availability impact, stale-snapshot interleaving and remaining promotion gates require separate review. Local execution and skills sync not run; CI pending. DEVFLOW_STOP; canRestore=false.


- #358 (1ffe62f) passed all five workflows. Stale snapshot regression candidate establishes REPEATABLE READ and SERIALIZABLE snapshots before separate real PostgREST hold allocation commits; observes backend_xmin, verifies stale invisibility and available shared namespace lock, requires exact conflict on registry and lesson UUID writes, and verifies held state/usage/inventory after rollback and fixture teardown. No SQL changes. This does not certify every writer, provider-managed session allocation or physical R2 concurrency. Local execution and skills sync not run; CI pending. DEVFLOW_STOP; canRestore=false.

## #359 인수 및 복구 작업 판정

#202–359는 main에서 이어진 Draft 체인이다. #359 c086f36e에서 DB 통합(두 연결의 오래된 스냅샷 포함)과 Windows를 포함한 체크 8개가 통과했다. 아래 변경은 별도 검증 대상이다. DEVFLOW_STOP, canRestore=false 유지.

- 일반 쓰기는 Read Committed와 공유 try 잠금 260601을 사용한다. 복구는 같은 키의 배타 잠금을 사용한다. 강의는 행과 트랜잭션이 일치하는 일회용 승인만 허용한다. 풀이·제출·채점은 ID와 request_id를 모두 사전 조회하고 INSERT와 변경 UPDATE에서 확인한다. ON CONFLICT도 INSERT와 UPDATE 트리거를 거친다. 코드 버전은 별도 요청 열이 없고 저장 객체의 키·요청·강의는 불변이다.
- Auth 세션은 기존 충돌 조회를 유지한다. 독립적인 균등 UUIDv4 두 집합의 충돌 상한은 대상 수 × 새 세션 수 / 2^122이다. 외부 입력에는 이 추정을 적용하지 않는다. 서버 재할당과 확정 직전 재검사는 노출 구간만 줄인다. [공식 Auth hooks](https://supabase.com/docs/guides/auth/auth-hooks)에서 세션 INSERT와 예약을 원자적으로 묶는 계약은 확인하지 못했다. 별도 네임스페이스는 양측 생성 규칙을 보장해야 한다. 세션을 별도 도메인으로 인정할지 승인 전까지 전역 유일성을 보장하지 않는다.
- [R2 바인딩](https://developers.cloudflare.com/r2/api/workers/workers-api-reference/)에서 일반 업로드도 If-None-Match *를 사용한다. 이미 ready인 동일 요청은 기존 응답을 재사용한다. reserved 상태에서 키가 있으면 409로 보류한다. 메타데이터가 같아도 자동 인수하지 않는다. PUT 응답 유실 후에도 같다. DELETE에는 조건이 없다. HEAD/GET 직후 교체나 마지막 검증과 DB 커밋 사이의 외부 쓰기를 막으려면 별도 버킷의 모든 Writer(Worker, S3 키, 대시보드, 수명 주기)를 통제해야 한다. 실제 권한은 미확인이다.

### 일회용 DB 운영자 점검

DB 소유자가 아래 조회로 작업을 구분한다. API 역할에 직접 권한을 주지 않는다.

~~~sql
select environment_id, job_id, phase, pending_puts, expires_at, released_at
from private.review_restore_operations order by expires_at, job_id;
~~~

- inspect_put, inspect_cleanup, inspect_release는 조사 대상이다. 진행 중일 수도 있다. 작업자 중단과 요청 종료를 확인할 때까지 예약과 객체를 격리한다. DELETE 재호출, 수동 예약 해제, 만료만으로 성공 판정을 금지한다.
- expired_held, frozen, staging, reserved는 완료 증거가 없다. prepared는 기존 재개 서비스에서 현재 계정·세션·권한·만료·객체 증거를 재검증한다. restored는 영수증, cleaned는 정리 완료 기록이 근거다. 응답 유실 시 동일 작업의 영수증부터 조회한다.
- 관리자 화면 연결 전 기존 관리자 세션과 이메일 재확인, 환경·작업별 승인, 사유와 결과 감사 기록이 필요하다. 토큰과 객체 키를 기록하지 않는다. 이 뷰는 조회 전용이며 재시도 또는 파괴적 조치 권한을 부여하지 않는다.

미봉인 백업은 private.review_backup_archive_jobs의 cleanup_pending 상태를 별도로 조회한다. 최초 선점 후에는 일괄 목록에서 제외하고 재선점을 거절한다. 객체가 이미 사라졌더라도 완료 기록이 없으면 delete_pending을 유지한다. 정상 완료된 요청은 저장된 결과를 반환한다.

일반 업로드·게시·강의 버전은 createReservedObject로 조건부 생성한다. 일반 정리에서 객체가 없거나 요청 메타데이터와 키가 다르거나 전용 백업·복구 표시가 있으면 삭제와 DB 완료를 보류한다. 이 경우 delete_pending 용량이 남아 운영자 확인이 필요하다. 요청 ID는 소유권 증명이 아니며 외부 Writer 차단은 여전히 필수다.

현재 운영자 조회·격리·승격 판단은 [STEP 16 운영 검토](STEP16_OPERATIONS.md)를 따른다.
