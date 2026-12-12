# 전체 백업 복구 검토 인수인계

## STEP 16-1 · 신뢰된 DB 카탈로그

- 기준은 PR #297의 `d2477af0`이다. 이 커밋의 ClassTime CI, Worker API, Worker DB integration, Runtime contracts, Cloud database replay가 성공했다.
- 브랜치 `codex/feat-backup-catalog-review`, 커밋 `c46fe9c6`, [Draft PR #298](https://github.com/tharu8813/ClassTime/pull/298). Worker 567개 통과, 9개 로컬 건너뜀. [격리 Worker DB 통합](https://github.com/tharu8813/ClassTime/actions/runs/48932435479)과 [DB 재생](https://github.com/tharu8813/ClassTime/actions/runs/48932435582) 통과.
- `supabase/review/multi_teacher_backup_archive_catalog.sql`은 기존 백업 행에 비공개 봉인 레코드를 결합한다. 보존 기간과 객체 참조는 기존 레지스트리가 관리한다. 봉인 테이블은 서비스 역할의 직접 쓰기를 차단하고, 조회 RPC는 서비스 역할에만 부여한다.
- `workers/api/src/db/backup-archive-catalog.ts`와 `workers/api/src/services/backup-catalog-restore-preflight.ts`는 검증된 세션과 서버 환경을 사용해 기존 아카이브 사전 검증을 호출한다. 조회가 거부되면 아카이브 바이트를 읽지 않는다.
- `workers/api/test/integration/multi-teacher.integration.test.ts`는 일회용 DB의 봉인 행, 저장 레지스트리 및 실제 PostgREST·Auth를 사용한다. 이 단계에서 바이트 리더는 메모리 아카이브를 반환한다. 기존 격리 워크플로에 검토용 SQL을 추가했다.
- 백업 헤더에 기록된 시각과 DB의 보존 시작 시각은 독립적이다. `archive_internal_sha256`은 끝 32바이트를 제외한 CTBK0001의 SHA-256이다. `stored_sha256`과 `stored_bytes`는 암호화된 객체 전체에 적용되는 별도 기록이다.
## STEP 16-2 · 암호화 아카이브

- 브랜치 `codex/feat-backup-archive-encryption`의 최신 커밋과 검증은 [비교 페이지](https://github.com/tharu8813/ClassTime/compare/codex/feat-backup-catalog-review...codex/feat-backup-archive-encryption)에서 확인한다.
- `backup-archive-encryption.ts`는 256비트 환경별 마스터 키에서 HKDF-SHA-256으로 백업별 AES-256-GCM 키를 파생한다. 무작위 96비트 nonce와 128비트 태그를 사용한다. 인증 데이터에는 암호화·아카이브 포맷, 키 버전, 환경, 백업, 원본 수업, 소유자, 결제 계정을 고정 순서로 결합한다. 운영 키 등록은 검토 범위 밖이다. 향후 새 쓰기는 현재 키 버전을 사용하고, 이전 버전은 관련 백업이 만료될 때까지 읽기용으로 유지한다.
- CTBE0001은 8바이트 매직, big-endian 4바이트 키 버전, 12바이트 nonce, 암호문과 16바이트 태그로 구성한다. 최종 크기는 평문 크기 + 40바이트다. 기존 25,000,000바이트 상한 안에 들어간다. 무료 공개 정책의 10,000,000바이트 파일 한도가 적용되면 평문은 9,999,960바이트까지 저장할 수 있다. 실제 저장 예약은 암호화가 끝난 크기를 기존 계정·수업·파일 한도에 대조해야 한다.
- 카탈로그 기반 사전 검증에서 R2의 실제 크기와 전체 SHA-256을 확인한 후 복호화하고, CTBK0001과 대상 권한·충돌을 검증한다. 통합 테스트는 일회용 R2에 암호문을 쓰고 교체를 감지한다. 봉인 행은 일회용 DB 픽스처에서 생성한다.
- 다음 작업은 STEP 16-3의 저장 예약·조건부 생성·재검증·카탈로그 봉인이다. 일반 저장소 RPC는 검토 환경의 `backup` 목적에 접근을 허용하지 않는다. 백업 전용 내부 경로에서 기존 레지스트리 상태·용량·보존 트리거를 공유해야 한다.
- `DEVFLOW_STOP`, `canRestore=false`. 검토용 SQL만 일회용 CI에 적용한다. 운영 및 원격 개발 서비스 변경, 실제 키 설정과 배포는 별도 승인 사항이다.
