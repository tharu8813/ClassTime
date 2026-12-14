# PostgreSQL 17 합성 복원 리허설

[비공개 백업 승인 조건](PRIVATE_CLASSROOM_BACKUP_RECOVERY.md)을 유지한다. 실제 백업·접속 URL·사용자 입력을 받지 않는다. DEVFLOW_STOP.

일반 권한으로 `node scripts/synthetic-pg17-recovery.cjs`를 실행한다. Windows 시스템 드라이브의 ClassTime-Tools/PostgreSQL/bin 또는 Linux /usr/lib/postgresql/17/bin에 신뢰할 수 있는 PG17 도구가 필요하다. 로컬 전용 임시 폴더와 신뢰할 수 있는 작업 트리에서 실행한다. Docker 없이 실행하는 합성 전용 경로다. 네트워크 차단 컨테이너 검증은 기존 `scripts/backup-db-rehearsal.sh`를 사용한다.

- 두 임시 클러스터를 순서대로 생성한다. 루프백 임의 포트, 개별 SCRAM 인증, 명시적 DB 경로 대조를 사용한다. 환경의 DB 접속 변수는 전달하지 않는다.
- 기존 역할 SQL 및 합성 객체 두 개로 원본을 구성한다. 실제 PG17 CUSTOM 덤프의 목차와 전체 스트림을 검사한다. 객체 키·길이·해시를 복사 전후에 대조하고 SQL·덤프·객체의 크기, SHA-256, 파일 집합을 검사한다.
- 별도 클러스터에 역할 SQL을 재생하고 단일 트랜잭션으로 복원한다. 원본과 복원본의 스냅샷, 제출 참조, 역할 속성, ACL·RLS 동작, 제약, 시퀀스를 검사한다. 역할은 합성 명세에서 재생하며 실제 관리형 역할 추출 완전성은 평가하지 않는다.
- `tests/fixtures/backup-db/compatibility.sql`은 건수와 불리언만 반환하는 카탈로그 조회다. 향후 격리된 Supabase PG17 합성 대상에서도 실행한다. 확장 설치 여부, Vault 객체, 기본 역할, Auth·Storage·마이그레이션 테이블 존재는 필요조건이다. 버전·ACL·복호화·API 호환성은 별도 실증한다.
- 종료 코드 0과 JSON의 completed·cleaned는 합성 실행과 정리만 의미한다. supabasePrerequisites가 false이면 Supabase 검증 단계로 진행하지 않는다. 비밀정보나 원격 연결은 필요하지 않다.
- 오류 시 단계명만 보고하고 종료 코드 1을 반환한다. 정상 종료를 확인할 수 없는 임시 클러스터는 보존한다. 강제 종료나 호스트 장애 후에는 현재 실행의 임시 경로와 프로세스 소유를 확인한다. 다른 클러스터나 일괄 경로 삭제 금지.

회귀 검증은 `node --test tests/backup-rehearsal.test.cjs tests/synthetic-pg17-recovery.test.cjs`로 실행한다.

## Windows Docker Desktop에서 Supabase 확장 검증

공식 [supabase/postgres](https://github.com/supabase/postgres) 17.12.0.006의 고정 digest를 로컬 Linux 엔진에 미리 준비한다. 아래 첫 명령만 레지스트리에 접근한다.

```powershell
docker --host npipe:////./pipe/dockerDesktopLinuxEngine pull supabase/postgres@sha256:1fe65f6411963e7aee04b9bbf4dbec784879cf179e447ca54b040454bb01e6a7
node scripts/synthetic-pg17-recovery.cjs --supabase
```

사용자별 설치의 로컬 Linux 엔진 파이프만 사용한다. 추가 인수를 거부한다. 원본·대상 컨테이너는 별도로 생성하며 네트워크, 포트 게시, 호스트 바인드, Docker 로그를 사용하지 않는다. 데이터와 WAL 및 /tmp는 tmpfs에 둔다. 각 컨테이너의 실제 Vault에서 무작위 합성 값의 암호화와 복호화를 확인하고 롤백 후 잔여 행이 없는지 검사한다. 원본 키를 가져오거나 서로 다른 키 간 복호화를 검증하지 않는다.

기본 이미지의 내부 스키마는 양쪽에 이미 있으므로 이 모드의 CUSTOM 덤프는 합성 rehearsal 스키마만 포함한다. 호스트의 임시 파일과 WSL 스왑은 암호화가 보장되지 않는다. 실제 덤프에 이 범위를 적용하지 않는다. Supabase 사전 검사에서 Storage나 마이그레이션 이력이 없으면 전체 호환성은 미확인이다. 실제 서비스 버전에 맞는 초기화와 별도 검증이 필요하며 대체 테이블을 만들지 않는다.

오류 시 현재 실행에서 생성한 컨테이너 ID만 정상 종료하고 제거한다. containerCleaned와 cleaned를 모두 확인한다. Docker 응답 단절이나 강제 종료로 정리가 미확인된 경우 기존 자원을 일괄 삭제하지 않는다.
