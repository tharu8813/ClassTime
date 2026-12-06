# 시스템 1단계: 실행 보안 및 IPC 격리 (P0)

기준 main: 920ff2cfd99eb837c82a4fa3dcb61e7f3bed1bd1. 다른 단계와 분리하여 작업한다. 이 문서는 보안 인증이나 침투 테스트 결과가 아니다.

## 위협 모델 및 현재 정책

| 경로 | 신뢰 경계 / 격리 | 공식 채점 |
| --- | --- | --- |
| 학생 일반 코드 (Java/Python/C#/C/C++) | AppContainer + Job Object, 작업 폴더 및 런타임 권한, 제한된 환경 블록 | 교사 일반 코드와 같은 격리만 허용 |
| 교사 공식 일반 코드 | 컴파일과 테스트 모두 AppContainer + Job Object, 네이티브 도우미 격리 확인 | 도우미 누락·실패·불일치 시 검증 불가 |
| 교사 작성 문제 실행 / 학생 미리보기 | 연습 경로, 일반 코드는 AppContainer; GUI는 아래 제한 적용 | 공식 점수 아님 |
| 외부 IDE / Java 화면 앱 | 컴파일은 호스트, 실행은 Low Integrity + Job (파일 읽기/네트워크 격리 미보장) | 차단 (빌드/실행 전) |
| MSSQL 연결 외부 IDE | 컴파일은 호스트, 실행은 Job Object (파일·네트워크 격리 미보장) | 차단 (DB 초기화 전) |
| 외부 IDE 직접 실행 | IDE와 Windows 사용자 권한에 의존 | 공식 자동 채점 아님 |
| AI CLI | 임시 작업 경로 및 도구 옵션, OS 격리 미보장 | 공식 채점 경로 아님; 별도 보안 작업 필요 |

## 적용 변경

- 교사 성적 IPC의 공식 채점 호출을 서버 측 비동기 보안 컨텍스트로 감쌈. 학생 연습과 동시 실행해도 정책이 공유되지 않는다.
- AppContainer 이외의 실행 및 일반 호스트 프로세스 호출 거부. 네이티브 도우미는 격리 종류를 상태 파일에 보고하며 공식 채점은 누락/불일치 시 실패 처리한다. 구형 도우미를 새 버전으로 재빌드해야 공식 채점 가능하다.
- 외부 IDE/GUI/DB 공식 자동 채점은 현재 격리 수준으로는 안전하지 않으므로 중단. 기존 연습, 교사 작성 테스트, 수동 IDE 실행, 제출 파일 및 정적 문항은 변경하지 않는다. 실패한 공식 검증은 기존 gradebook의 unavailable/null 경로를 사용하며 이전 확정 점수는 보존된다.
- 실행 결과에 실제 요청한 격리 종류와 확인 여부, 런타임에 컴파일 격리 종류를 구분하여 기록. 기존 isolated 값은 호환용으로 유지하며 단독으로 보안 수준을 증명하지 않는다.
- 교사 전용 IPC(teacher/workspace/db authoring/AI authoring)는 빌드 역할, 등록된 교사 WebContents 및 최상위 교사 문서 검사. 학생 미리보기와 하위 프레임의 직접 호출을 거부한다. 검증용 교사 리뷰 창은 명시적으로 등록한다.

## 검증 계획 및 남은 위험

- 신규 단위 회귀: 공식/연습 비동기 분리, 약한 격리/호스트 실행 거부, 외부 실행 전 차단, 교사 IPC의 역할/호출자 검사.
- 기존 Windows 실제 AppContainer 테스트를 공식 정책 컨텍스트에서 실행하고 도우미의 격리 수준 확인을 추가. 외부 파일 읽기/쓰기, 루프백, 환경 비밀 미노출은 실제 Windows CI에서 검증해야 한다.
- 실행 명령: node --test tests/official-security.test.cjs tests/windows-sandbox.test.cjs; 전체 npm test 및 npm run build:ui. 이 변경을 작성한 환경에는 Windows 실행/설치본이 없으므로 결과를 통과로 기록하지 않는다. CI 및 skip 여부를 확인한다.
- **미완료**: 독립 DB 최소 권한 계정과 세션별 임시 DB, GUI/외부 IDE의 컴파일부터 실행까지 격리된 전용 작업 환경, AI CLI OS 격리, 네이티브 자식 프로세스·정리·실제 패키징 및 모든 IPC 입력/경로 권한 전수 감사. DB 초기화 위험은 공식 경로 차단으로만 완화했으며 일반 실습 DB의 소유권/권한 변경은 아직 하지 않았다.
- 교사 전용 IPC 경계를 추가했지만 허용된 교사 창 안의 입력 검증 및 사용자 동의는 개별 핸들러의 책임이다. 기존 파일 형식·인증·공식 채점 기준 버전·AI 기능 설계는 다른 단계 담당 범위로 유지한다.

## 2차 보안 강화

- 교사 앱의 run:* IPC에 교사 호출자 검사를 추가. 교사 정답 코드 실행 경로는 학생 미리보기에서 호출할 수 없다. 실행 입력·EOF·취소는 시작한 WebContents에만 허용하고 창 종료 시 실행 정리를 요청한다.
- OS 필수 환경 변수 허용 목록을 공통화. 공식 채점 도우미, DB 클라이언트 및 AI CLI가 불필요한 상위 프로세스 비밀을 상속하지 않도록 한다. CLI의 계정 로그인에 필요한 홈/프로필은 보존한다. 네트워크/파일 접근 제한이 아니며 사용자 환경의 프록시·인증서·별도 설정 경로는 호환성 확인이 필요하다.
- MySQL 클라이언트의 기본 옵션 파일, 비대화형 클라이언트 명령, LOCAL INFILE, 자동 재연결을 제한한다. 시스템 DB 이름은 수업 DB 조회·생성·초기화·삭제에 사용하지 못한다. SQL 서버/권한 변경 패턴도 추가 차단한다.
- SQL 키워드 검사는 심층 방어에 불과하다. 실제 최소 권한 DB 계정과 DB 소유권 확인을 대신하지 않으며, 기존 대회 계정의 관리자 권한 및 외부 IDE 직접 연결은 남은 위험이다. 5단계의 DB 세션 분리·프로젝트 기능은 여기에서 수정하지 않는다.
- Windows Job Object의 최종 자식 프로세스 종료를 확인한 후 성공 상태를 기록한다. 종료 확인에 실패하면 실행 오류를 반환한다.
- 1차 커밋 CI #47579623043: Ubuntu 성공, Windows 진행 중(2차 작업 시점). 2차 커밋의 신규 테스트 및 Windows 실제 실행 결과는 별도 CI 확인 필요.

## 3차 보안 강화: SQL Server 권한 경계

- 실제 SQL Server 클라이언트에 제한 계정 실행 경로를 추가했다. 수업 DDL·초기 데이터, SQL 콘솔·테이블 조회·탐색은 DB 범위 사용자로 실행한다. 실패 시 관리자 실행으로 폴백하지 않는다.
- 로그인 없는 임시 사용자, dbo 스키마 제한 권한, 연결마다 EXECUTE AS USER WITH NO REVERT 및 USER_NAME 확인, TRUSTWORTHY/DB_CHAINING/서버 교차 DB 체인 검사, 종료 시 DROP USER. DB 재생성 전 서버 체인 설정을 먼저 확인한다.
- MySQL 8.0의 기본 로그인 파일을 임시 빈 경로로 분리한다. MySQL의 제한 계정 적용은 아직 완료하지 않았다. VIEW DEFINER 계정의 수명 및 DB 이름의 밑줄 권한 와일드카드 처리 등은 별도 설계·검증이 필요하며 기존 뷰를 임의 변경하지 않는다.
- MSSQL 관리자 계정은 DB 생성/삭제, 메타데이터 관리 및 제한 계정 설정에 여전히 필요하다. 임시 사용자 정리 실패, 비정상 종료, 기존 DB의 공개 권한/모듈 검토, 실제 서버 호환성, 기존 초기화 시 데이터 보존 및 외부 IDE 연결 문자열은 남은 위험이다. 공식 외부 IDE/GUI/DB 자동 검증은 계속 차단한다.
- 공식 문서: https://learn.microsoft.com/en-us/sql/t-sql/statements/execute-as-transact-sql , https://dev.mysql.com/doc/refman/8.0/en/grant.html , https://dev.mysql.com/doc/refman/8.0/en/stored-objects-security.html .
- 2차 CI #47580138281 성공. 3차 모의 서버 회귀 테스트를 추가했으나 실제 MySQL/SQL Server 실행 및 CI/skip 확인은 미완료다.

- 실제 SQL Server 회귀 테스트를 추가: 수업 DB의 정상 DDL/DML, 다른 DB 읽기 차단, REVERT 거부, 임시 사용자 삭제. 로컬 SQL Server가 없는 Windows 및 비 Windows 환경에서는 명시적으로 skip된다.

## 4차 보안 강화: MySQL 권한 경계

- MySQL 8.0.21+ 수업 SQL·DDL·콘솔·조회 경로에 DB별 최소 권한 계정을 적용했다. 실제 권한 검증 실패 시 관리자 실행으로 대체하지 않는다.
- DB별 계정은 서버의 사용자 속성으로 식별한다. 동일 이름의 외부 계정을 변경하지 않으며, 필수 역할·예상 밖 권한·고권한 DEFINER 뷰·기존 저장 프로그램·남은 연결을 확인한다. GRANT의 밑줄 와일드카드와 partial_revokes 설정을 구분한다.
- 뷰의 DEFINER 호환성을 위해 계정은 유지하되 사용하지 않을 때 잠그고 무작위 비밀번호를 교체한다. 다음 실행에서도 먼저 잠가 이전 비밀번호를 무효화한다. 임시 구조 확인 DB를 삭제할 때 소유권 확인 후 제한 계정을 삭제한다.
- 기존 관리자 DEFINER 뷰는 자동 변경하지 않고 해당 DB 작업을 중단한다. 관리자 DB 생성·삭제, 외부 IDE 직접 연결 문자열, 계정 잠금 전 비정상 종료 및 별도 앱 프로세스 간 경쟁, 서버 전역 옵션 변경, 기존 DB 소유권 문제는 남은 위험이다. 계정 잠금은 기존 연결을 종료하지 않으므로 남은 연결이 있으면 작업을 거부한다.
- MySQL 공식 문서: https://dev.mysql.com/doc/refman/8.0/en/grant.html , https://dev.mysql.com/doc/refman/8.0/en/account-locking.html , https://dev.mysql.com/doc/refman/8.0/en/information-schema-user-attributes-table.html .
- 3차 Ubuntu CI 실패 원인: 임시 DB 이름을 8자리에서 24자리 난수로 변경했으나 기존 테스트 정규식이 이전 길이를 요구함. 회귀 테스트 갱신. 신규 MySQL 모의 및 실서버 테스트를 추가했으나 이번 커밋의 실행 결과는 미확인.

## 5차 보안 강화: GUI·외부 프로젝트 빌드 경계

- 4차 CI #47581730010 Ubuntu 및 Windows 성공. Windows 614 pass, 0 fail, 11 skip. 실제 SQL Server/MySQL 제한 계정 테스트는 서버 또는 관리자 로그인 부재로 skip되었다.
- 제품에서 요구하는 Windows 도우미가 없으면 외부 프로젝트의 레이아웃 준비·컴파일·DB 초기화 전에 실패한다. 개발용 모의 실행 경로는 유지한다.
- 네이티브 도우미가 있는 Windows에서는 외부 Java 소스 및 Swing 검사 도구를 AppContainer에서 컴파일한다. 작업 폴더 상대 경로를 사용하고 JDK는 기존 보호 캐시를 재사용한다. 실패 시 호스트 컴파일로 폴백하지 않는다.
- C# MSBuild의 응답 파일 및 Directory.Build.props/targets·프로젝트 확장·사용자 위치 와일드카드 가져오기를 비활성화한다. 학생이 제공한 빌드 설정 파일을 임시 빌드 폴더에 배치하지 않으며 항목 메타데이터의 MSBuild 확장 표현식, NuGet 경로 탈출, 중복·장치명·예약 내부 경로를 검사한다. 호스트 컴파일러에 불필요한 환경 변수와 실제 사용자 프로필을 상속하지 않는다.
- 근거: https://learn.microsoft.com/en-us/visualstudio/msbuild/customize-by-directory , https://learn.microsoft.com/en-us/visualstudio/msbuild/msbuild-response-files .
- C# MSBuild는 아직 호스트 프로세스다. 리소스/EDMX/어셈블리 입력 처리 및 설치된 빌드 확장에 대한 완전한 OS 격리가 필요하다. GUI 실행의 Low Integrity는 파일 읽기/네트워크 격리가 아니며 MSSQL Job Object는 자원 제한에 불과하다. 런타임 메타데이터에서 이를 완전 격리로 표시하지 않는다. 공식 교사 재채점의 외부 IDE·GUI·DB 거부는 그대로 유지한다. 외부 IDE 직접 실행은 여전히 사용자 권한이다. 5단계의 GUI/DB 세션 기능·채점 결과 구조는 수정하지 않는다.
- 신규 테스트는 경로·빌드 옵션·환경 변수·도우미 부재 차단을 검사한다. 실제 Windows Java 컴파일/GUI/MSBuild 호환성은 새 CI 확인 전에는 완료로 확정하지 않는다.

## 6차 보안 강화: AI CLI 실행 승인 및 IPC 호출자 경계

- 5차 CI #47610621752 Ubuntu/Windows 실패 원인: 빈 프로젝트 목록에 대한 사전 검사가 필수 폼 누락의 비차감 응답을 가로막았다. 빈 목록은 기존 필수 폼 검사에 전달하되 실제 빌드는 시작하지 않는다.
- AI CLI는 네트워크 및 기존 OS 로그인 설정이 필요하여 AppContainer 격리를 적용했다고 주장할 수 없다. 첫 호출 시 메인 프로세스의 네이티브 경고창에서 명시 승인받는다. 승인은 현재 앱 실행 중 사용자 프로필·제공자별로만 유지하며 동시 승인 중복 및 승인 중 계정 전환을 검사한다. 기본값은 거부이며 API/로컬 모델은 영향 없다.
- CLI 취소/시간 초과/출력 초과 시 후속 출력 무시, 프로세스 그룹/트리 종료 요청, close 이후 임시 폴더 삭제. 종료 확인 실패 시 폴더 보존 및 오류 반환. 정상 종료 후 독립 자식 프로세스가 남지 않는다는 보장은 아직 없다. Windows npm shim은 기존 shell 실행 방식을 유지하며 완전한 OS 격리 및 CLI 자체 도구 정책 검증은 미완료다.
- 모든 registerHandlers 등록 IPC에 메인에서 등록한 WebContents 및 정확한 최상위 페이지 검사를 적용한다. 미리보기는 별도 읽기/편집 허용 목록과 preview:*만 허용한다. iframe/외부 페이지/등록되지 않은 팝업의 파일·설정·AI IPC 접근을 거부한다. 분리 패널 및 미리보기의 실제 UI 동선은 추가 검증 필요. 개별 파일 경로 및 초기 상위 IPC 핸들러의 전수 검사는 남아 있다.
- 신규 회귀 테스트: CLI 승인 범위/기본 거부/취소/계정 전환, 종료 전 폴더 삭제 금지, IPC 역할·프레임·페이지·미리보기 제한. 최신 CI는 아직 미확인.

- 파일 놓기 경로에 일반 파일·확장자·파일 수·Windows 장치/대체 스트림 검사를 추가했다. Windows 네트워크 파일은 드래그 대신 네이티브 열기 대화상자를 사용한다. 심볼릭 링크 자체를 거부하지만 경로 교체(TOCTOU)와 부모 디렉터리 재분석 지점 전수 검증은 남아 있다. preload의 파일 놓기 권한은 일회성/60초로 제한한다. 앱 초기화와 네이티브 확인 IPC에도 최상위 호출자 검사를 적용한다.
- 기존 CLI 계정 테스트는 명시적인 승인 모의 구현을 주입하고 계정 전환 후 이전 요청을 거부하는지 확인한다.

## 7차 보안 강화: 실행 소유자 수명 및 파일 경로

- 6차 CI #47618403649 Windows/Ubuntu 모두 성공.
- 네이티브 실행 도우미가 호스트 PID의 동기화 핸들을 열고, 프로그램 시작 전과 실행 중 호스트 종료를 확인한다. 호스트가 비정상 종료되면 Job Object 전체를 종료하고 기존 정리 루틴으로 진입한다. 소유자 핸들이 없으면 실행을 거부한다. Node 측 요청 생성 실패 시 메타데이터 폴더도 정리하며 도우미 상태 파일의 크기를 제한한다. 이전 도우미와 새 앱의 혼합 배포는 지원하지 않는다.
- IDE 프로젝트 생성 및 학생 코드/복원 동기화에서 하위 폴더·파일의 심볼릭 링크/정션 및 하드 링크를 거부하고 일반 경로만 사용한다. 수업 파일 열기/업데이트/놓기 및 교사 제출 가져오기는 단일 파일 핸들에서 일반 파일 여부와 최대 바이트 수를 검증한다.
- Windows 실제 소유자 종료 테스트 및 링크/경로·파일 크기 회귀 테스트를 추가했다. 이번 CI는 확인 전이다.
- 동시 악성 로컬 프로세스가 경로를 교체하는 TOCTOU까지 방지하는 핸들 상대 경로 API는 미구현이다. 도우미 자체 강제 종료 시 남은 AppContainer 프로필/ACL/드라이브 매핑의 복구, AI CLI 독립 자식 종료 및 임시 폴더 재수집, DB 비정상 종료 계정 복구, 실제 설치본 테스트가 남아 있다. 사용자 문서·복구 데이터를 무차별 삭제하지 않는다.

## 8차 보안 강화: AppContainer 잔여 자원 복구

- 7차 Ubuntu CI 실패 원인: 크기 제한 오류 문구가 기존 대량 제출 가져오기 회귀 테스트와 달랐다. 기존 '크기 제한 초과' 구절을 유지하도록 수정했다. Windows 결과는 이 작업 시작 시 검사 중이었다.
- AppContainer 프로필 생성, 임시 DOS 드라이브 매핑, 고유 SID 파일 권한 부여 전에 호스트 메타데이터 폴더의 배타적 복구 로그에 기록하고 디스크에 flush한다. 실행 중인 도우미의 로그는 파일 잠금으로 건너뛴다.
- 앱 시작·다음 드라이브 할당 전 및 비정상 도우미 종료 후 복구를 시도한다. 원래 Windows 사용자/세션, 프로필 이름, 기록된 경로와 권한 범위를 검증한다. 기존 DACL 전체를 덮어쓰지 않고 고유 AppContainer SID의 ACE만 제거하며, 현재 정확히 일치하는 임시 드라이브 매핑만 제거한다. 실패한 기록을 삭제하지 않는다.
- Windows API 근거: https://learn.microsoft.com/en-us/windows/win32/api/userenv/nf-userenv-deriveappcontainersidfromappcontainername , https://learn.microsoft.com/en-us/windows/win32/api/userenv/nf-userenv-deleteappcontainerprofile , https://learn.microsoft.com/en-us/windows/win32/api/fileapi/nf-fileapi-definedosdevicew .
- 복구는 새 버전의 기록이 있는 AppContainer 실행만 대상으로 한다. 오래된 기록 없는 자원, 다른 Windows 세션, Low Integrity 라벨, 사용자 작업 폴더/임시 작업 디렉터리의 재귀 삭제, 동일 OS 계정의 악성 프로세스에 의한 기록 변경 및 파일 경로 경쟁은 자동 복구 범위가 아니다. 정상 종료 시 정리 실패는 실행 오류로 처리한다. 실제 Windows 강제 종료 테스트 및 새 CI 확인 전이다.

- Windows 회귀 테스트 추가: 실제 Java AppContainer 실행 중 복구 명령을 호출해 활성 기록을 보존하고, 도우미를 강제 종료한 뒤 정확한 매핑 제거·기록 삭제·원본 파일 보존 및 반복 복구를 검사한다. ACL 경로는 변경 전에도 일반 디렉터리/부모 재분석 지점을 검사하고, 이 조건을 충족하지 않는 경로는 실행을 거부한다. 실제 CI는 아직 미확인이다.

## 9차 보안 강화: DB 프로세스 간 잠금과 제한 계정 복구

- 8차 CI #47620598868 Windows/Ubuntu 성공. Windows 626 pass, 0 fail, 12 skip. 호스트 종료 테스트는 통과했고 실제 DB 제한 계정 및 신규 AppContainer 강제 종료 복구 테스트는 환경 조건으로 skip되었다.
- Windows 네이티브 도우미에 엔진별 머신 전역 mutex를 추가했다. DB 구조 확인·초기화·삭제·제한 계정 작업·탐색은 동일 엔진의 다른 ClassTime 프로세스와 동시에 진행하지 않는다. 파괴적 초기화의 기존 DB 확인/사용자 확인/등록도 동일 잠금 범위에 둔다. 같은 작업 내부의 순차 호출만 잠금을 재사용한다. 도우미 부재/잠금 실패 시 비보호 DB 작업으로 우회하지 않는다.
- MySQL 초기화·삭제 전에 기존 관리 계정의 비밀번호를 회전하고 잠근 뒤 남은 연결을 확인한다. 소유권이 다른 계정은 건드리지 않는다. 연결이 남으면 DB 삭제/계정 삭제를 거부하며 관리자가 연결을 확인하도록 한다. 작업 종료 때도 잠금·연결 상태를 확인한다. 실패한 초기화의 삭제 경로에 동일한 정책을 적용한다.
- SQL Server 제한 연결에 구별 가능한 Application Name을 추가했다. 기존 로그인 없는 고아 사용자의 자동 삭제는 실제 서버의 소유권/세션 검증 후 별도 진행한다.
- 머신 단위 잠금은 ClassTime 내부 협력 프로세스에만 적용된다. 외부 IDE 및 타사 DB 도구의 세션을 잠그거나 여러 PC의 공유 DB를 보호하지 않는다. 제한 경로는 로컬 서버만 허용한다. 잠금 도우미 자체 강제 종료 시 이미 진행 중인 SQL을 강제로 중단하는 기능은 없으며 MySQL의 남은 연결을 거부하고 SQL Server의 추가 확인은 남아 있다. 동시 잠금 회귀 및 실제 Windows mutex 테스트를 추가했으며 CI는 미확인이다.

## 10차 보안 강화: SQL Server 잔여 사용자 복구 및 제한 계정 수명

- 9차 CI #47622576683 Windows/Ubuntu 성공. 네이티브 DB mutex 테스트가 실행되는 경로를 유지한다.
- 신규 SQL Server 제한 사용자에 생성 트랜잭션 안에서 ClassTime 소유권 확장 속성을 부여한다. 다음 동일 DB 사용 시 모든 ClassTime DB 세션이 종료되었는지 서버의 sysadmin 가시성으로 확인하고, 소유권 속성·사용자 이름·로그인 없음·dbo 기본 스키마가 일치하는 계정만 트랜잭션으로 정리한다. 삭제 SQL에서도 동일한 메타데이터 조건을 재검사한다. 표시 없는 구버전/외부 사용자는 자동 삭제하지 않는다.
- 초기화/DB 삭제/정상 제한 계정 정리에도 SQL Server의 남은 ClassTime 연결 확인을 추가한다. 다른 연결을 강제로 종료하지 않고 작업을 거부한다. SQL Server 관리 연결에 별도 Application Name을 추가한다. 구버전 연결의 Application Name이 다르면 탐지하지 못할 수 있다.
- 양 DB 제한 계정의 facade 사용 수명을 명시적으로 종료한다. 호출자가 참조를 보관하더라도 작업 종료 후 새 SQL을 실행할 수 없고, 이미 시작된 비동기 SQL이 완료된 뒤 계정을 정리한다.
- SQL Server의 메타데이터/세션 가시성 근거: https://learn.microsoft.com/sql/relational-databases/system-stored-procedures/sp-addextendedproperty-transact-sql , https://learn.microsoft.com/sql/relational-databases/system-catalog-views/extended-properties-catalog-views-sys-extended-properties , https://learn.microsoft.com/sql/relational-databases/system-dynamic-management-views/sys-dm-exec-sessions-transact-sql .
- 소유권 표시가 변조된 외부 관리자 또는 타사 프로세스, 구버전 미표시 계정은 자동 복구 범위가 아니다. SQL Server 실제 서버에서의 복구 검증 및 최신 CI는 남아 있다. 사용자 데이터 삭제 또는 세션 강제 종료를 추가하지 않았다.

- 9차 Windows 실제 mutex 테스트 통과, 전체 630 pass / 0 fail / 12 skip. 10차 실제 SQL Server 테스트에 표시된 잔여 계정과 표시 없는 외부 계정을 함께 만들고 전자만 제거하는 검사를 추가했다. Windows 강제 종료 복구 테스트는 내장 JDK가 없을 때 JAVA_HOME 또는 PATH의 JDK를 찾고 실제 런타임 복사 루틴을 사용하도록 개선했다. 실제 서버는 여전히 별도 필요하다.

## 11차 보안 강화: 외부 C# 빌드 및 실행 격리

- 10차 CI #47623803683 Ubuntu 성공, Windows 실패. 새 복구 테스트에서 임시 폴더 경로 비교가 실패해 네이티브 로그의 실제 작업 경로를 기준으로 비교하도록 수정했다.
- 보호된 Windows 경로에서 MSBuild와 C# GUI 검사 도구 컴파일을 Low Integrity + Job Object로 실행한다. 호스트 쓰기 권한을 낮추고 격리 실행 실패 시 일반 호스트 빌드로 재시도하지 않는다. MSBuild 병렬 노드·프로젝트 참조·분석기를 비활성화한다.
- DB/GUI 의존성이 없는 외부 콘솔 실행은 AppContainer로 전환한다. DB/GUI는 기존 호환 경로(Low Integrity 또는 SQL Server Job)이며 완전 격리로 표시하지 않는다. 공식 채점의 외부 실행 금지 정책은 유지한다.
- C# 빌드 XML의 외부 엔티티/DTD, ResXFileRef, 임의 리소스 타입·직렬화 객체·어셈블리 별칭, 컴파일된 .resources 입력을 거부한다. 일반 문자열·정수 등 제한된 리소스 형식은 허용한다. 기존 리소스 호환성은 실제 Visual Studio 프로젝트로 확인해야 한다.
- Low Integrity는 호스트 읽기/네트워크를 차단하지 않으며 XML 사전 검사도 완전한 XML 파서/격리 경계가 아니다. MSBuild·GUI 완전 격리는 별도 실행 환경과 추가 호환성 검증이 필요하다. 최신 CI 및 실제 Visual Studio 빌드 결과는 미확인이다.

## 12차 보안 강화: AI CLI 프로세스 수명 제한

- 11차 CI #47625029775 Windows/Ubuntu 모두 성공. Windows 635 pass, 0 fail, 11 skip. 실제 AppContainer 강제 종료 복구 테스트도 통과했다.
- Windows AI CLI는 전용 네이티브 Job Object 경로를 사용한다. 프로세스 생성 시 Job List 속성으로 할당하고, 자식 프로세스 수·메모리·실행 시간을 제한한다. 호스트 종료/취소 시 Job 전체를 종료하고 남은 프로세스가 없는 상태를 확인한다. 도우미가 없으면 보호 없는 실행으로 폴백하지 않는다.
- 절대 PATH의 EXE/CMD만 찾고, CMD shim은 고정된 cmd.exe와 제한된 인수로 실행한다. 요청 본문은 stdin으로만 전달한다. CLI stderr는 반환하지 않으며 SSH_AUTH_SOCK을 상속하지 않는다.
- CLI 로그인/네트워크 호환성을 위해 Windows 사용자 프로필은 유지한다. Job Object는 파일 접근이나 네트워크를 차단하는 보안 경계가 아니며 동일 계정 CLI가 호스트 파일 및 로그인 설정을 읽거나 수정할 수 있다. 사용자 승인 경고를 유지한다. Linux/macOS 기존 프로세스 그룹 처리와 Windows Job 정책은 다르다.
- 최신 CI 및 실제 Windows CLI 도우미 실행 테스트 결과는 미확인이다. OS 계정 분리·별도 VM 등 완전 격리 및 이전 임시 작업 폴더 재수집은 남아 있다.

- Windows 실제 네이티브 Job 회귀 테스트 추가: 테스트용 EXE와 npm 형태 CMD shim에서 자식 프로세스를 생성한 뒤 정상 종료 및 취소를 재현하고 Job 비움 상태와 자식 PID 종료를 검사한다. 공급자 계정 로그인은 테스트하지 않는다.

## 13차: PR #57 개발 방향 조정 반영 (교육용 제품)

- 소유자 댓글 https://github.com/tharu8813/ClassTime/pull/57#issuecomment-7454352943 에 따라 기업급 완전 격리를 필수 요구사항으로 두지 않고 기능 호환성과 실제 위험에 비례한 보호를 우선한다. 기존 학생 실행·IPC·자원 제한 및 공식 채점의 호스트 직접 실행 금지를 유지한다.
- 공식 외부 Java 콘솔은 AppContainer 컴파일/실행이 준비된 경우 복원한다. Java Swing 및 C# 외부 프로젝트는 교사가 네이티브 확인창에서 제한 격리 수준을 명시적으로 승인한 경우 허용한다. 승인 범위는 앱 실행 중 동일 워크스페이스와 동일 교사 채점 기준이며, 렌더러 제출 데이터로 변경할 수 없다. Job-only 및 일반 호스트 실행은 공식 경로에서 금지한다. 보호 실패는 점수 미확정 상태로 둔다.
- 화면 앱은 숨은 데스크톱 및 Low Integrity + Job Object, C# 빌드는 Low Integrity + Job Object, 비GUI 콘솔 실행은 AppContainer를 사용한다. 제한 격리는 호스트 파일 읽기/네트워크까지 막지 않으므로 runtime.securityPolicy/securityNotice 및 compileIsolation/isolation으로 구분한다.
- 직접 DB 연결은 기존 제출이 관리자 인증 정보를 사용하거나 다른 DB에 접속할 수 있고 SQL Server는 Job-only를 요구하는 경우도 있어 교사 PC의 공식 자동 재채점은 아직 보류한다. 별도 실습 PC에 개인 자료 없는 DB/전용 계정을 구성해 기존 수업 미리보기·DB 검사 흐름으로 확인하고 공식 자동 점수는 미확정 상태로 유지한다. 이는 자동 점수 등록을 구현한 것이 아니다. 직접 DB 계정 최소 권한 실행 경로를 추가로 검토해야 한다. 학생/교사 일반 실습 경로는 유지한다.
- 테스트에서 보호 경로 누락, DB/Job-only/호스트 실행 거부, 제한 승인 범위 등을 확인한다. 실제 Windows Swing/C# 공식 재채점과 DB 전용 계정 호환성은 아직 검증 전이다. VM을 강제하지 않는다.

- 12차 CI #47626900903 Windows/Ubuntu 성공 (Windows 638 pass, 0 fail, 11 skip). 실제 Windows AI CLI EXE/CMD 자식 프로세스 종료와 AppContainer 강제 종료 복구 테스트 통과. 13차에는 실제 Windows Java 콘솔과 Swing 공식 채점 승인/거부 및 격리 보고, Visual Studio가 설치된 경우 C# 콘솔 공식 채점 검사를 추가했다. 최신 CI 결과 확인 전이다.

## 14차: 전용 MySQL 임시 DB 공식 채점 (선택적 학교 실습 환경)

- 13차 CI #47628200869 Windows/Ubuntu 성공. Windows 642 pass, 0 fail, 11 skip. 실제 Java 콘솔/Swing 공식 채점 복원 테스트 통과.
- 기본 대회 환경에서 root 공용 암호를 쓰는 직접 DB 연결은 기존처럼 검증 대기다. 실습 PC 운영자가 별도 로컬 MySQL 서버를 구성한 경우에만 새 경로를 선택할 수 있다. SQL Server 직접 연결은 이번 변경으로 허용하지 않는다.
- 실행 전 환경 변수 CLASSTIME_GRADING_MYSQL=1 및 CLASSTIME_GRADING_MYSQL_ADMIN_PASSWORD(공용 암호와 다른 16자 이상)를 설정한다. 프로그램은 127.0.0.1:3306 root로 관리 연결을 시도하고, 공용 암호 로그인 거부/기존 사용자 DB 없음/local_infile 및 skip_grant_tables 비활성화를 확인한다. 개인 자료와 다른 서비스가 없는 전용 실습 PC를 사용하며 네이티브 승인도 필요하다. 환경 변수는 CLI/학생 실행 환경에 상속하지 않는다.
- 교사 제공 시작 소스에 CLASSTIME_DB_NAME, CLASSTIME_DB_USER, CLASSTIME_DB_PASSWORD 환경 변수 사용 계약을 명시한다. Java System.getenv 또는 C# Environment.GetEnvironmentVariable로 값을 읽어 로컬 MySQL에 연결한다. 원래 문제 DB를 덮어쓰지 않고 임의 이름의 임시 DB를 매 테스트 초기화하며, 학생 실행 동안에만 제한 계정의 임시 자격 증명을 주입한다. 실행 종료 후 잠금/회전하고 마지막에 임시 DB 및 계정을 정리한다. 기존 학생 제출의 연결 문자열을 자동 수정하지 않는다.
- 새 경로도 Low Integrity + Job Object이므로 호스트 파일 읽기와 다른 네트워크 접근 자체를 막지는 못한다. 전용 PC의 다른 서비스/계정까지 보안 상태를 증명하지 못하며, 기본 교사 PC에 강제 활성화하지 않는다. 기존 공용 계정/하드코딩 DB 이름의 수업은 기존 실습 경로에서 확인한다. DB 서버가 없는 CI에서 실제 통합 검증은 남아 있다. 임시 DB가 비정상 종료로 남으면 다음 실행은 기존 사용자 DB 존재를 감지해 보류하고 운영자 확인을 요청한다.

- 추가 회귀: 전용 서버의 공용 암호 및 기존 DB 거부, 임시 DB 이름·계정 폐기·실패 정리, 공식 MySQL 범위 밖 연결 정보 주입 거부, 실제 Windows Low Integrity 프로세스에 임시 정보만 전달되는지 확인한다. 실제 MySQL 통합 검사는 전용 서버 환경 변수가 명시적으로 설정된 경우만 실행한다. 현재 CI 및 실제 DB 연동 검증 전이다. MySQL 제한 계정 소유권 표시는 USER_ATTRIBUTES 지원 버전(8.0.21 이상)을 요구하므로 기존 대회 버전 8.0.16은 이 경로와 호환되지 않을 수 있다.

## 15차: 전용 SQL Server 임시 DB 공식 채점

- 학교용 제품 방향을 유지한다. 기존 공용 sa/Windows 통합 인증을 쓰는 학생 실습은 변경하지 않고 일반 교사 PC 공식 채점은 검증 대기로 유지한다. 별도 VM을 요구하지 않는다.
- 전용 SQL Server TCP 127.0.0.1,1433 환경을 운영자가 준비하고 CLASSTIME_GRADING_MSSQL=1 및 CLASSTIME_GRADING_MSSQL_ADMIN_PASSWORD(공용 암호와 다른 16자 이상)를 설정해야 한다. 공용 sa 로그인 및 현재 Windows 계정의 통합 인증이 실제로 거부되고, 기존 사용자 DB/잔여 임시 로그인 및 외부 실행 기능이 없을 때만 진행한다. 서버 설정을 자동 변경하지 않는다.
- MySQL과 동일한 교사 시작 코드 연결 계약(CLASS­TIME_DB_NAME/USER/PASSWORD, 실제 변수명 CLASSTIME_DB_NAME, CLASSTIME_DB_USER, CLASSTIME_DB_PASSWORD)을 사용하고, SQL 인증으로 로컬 TCP에 연결한다. 실행마다 새 SQL 로그인 및 해당 임시 DB의 dbo 스키마 SELECT/INSERT/UPDATE/DELETE 권한만 부여한다. 로그인으로 실제 접속하여 사용자, DB, 관리자 권한 부재 및 DML 권한을 확인한다. 종료 시 로그인 비활성화, 세션 종료 확인, DB 사용자 및 로그인 제거를 수행한다.
- SQL Server 직접 연결의 기존 Job-only 실습 경로는 유지하되 공식 임시 DB 채점은 Low Integrity + Job Object만 허용한다. 로그인 정리가 불확실하면 DB를 강제 삭제하지 않고 공식 점수를 미확정으로 두며 전용 서버에서 운영자가 확인하도록 안내한다.
- 전용 서버는 다른 사용자 데이터/서비스/개인 파일이 없는 실습 PC를 전제로 한다. Low Integrity가 다른 네트워크 서비스나 호스트 읽기를 차단하는 것은 아니다. 기존 대회 환경의 하드코딩 연결 문자열을 자동 교체하지 않으며 실제 SQL Server 통합 검증 전이다.

- 14차 CI #47629659609 Windows/Ubuntu 성공, Windows 648 pass / 0 fail / 12 skip. 임시 MySQL 정보 전달 Windows 테스트 성공. 실제 전용 MySQL 서버 테스트는 skip.
- 15차 회귀 테스트에 전용 SQL Server 인증 거부·사용자 DB/위험 설정 검사, 임시 로그인 DML 권한, 로그인 생성 이후 설정 실패의 정리, 세션이 남은 경우 삭제 중지, 공식 Job-only 거부를 추가했다. 실제 SQL Server 통합 검사는 전용 환경 변수가 명시적으로 설정된 Windows에서만 실행한다.
- 기존 대회 MySQL 8.0.16에는 USER_ATTRIBUTES 기반 소유권 검증이 없어 현재 제한 계정 경로를 그대로 지원할 수 없다. 보안 검사를 제거하거나 서버 권한을 자동 변경하지 않는다. 기존 실습 호환성 개선 및 실제 통합 검증은 미완료다.

## 16차: MySQL 8.0.16 대회 환경 호환성

- MySQL 8.0.16부터 partial_revokes를 지원하지만 USER_ATTRIBUTES 및 CREATE USER ATTRIBUTE는 8.0.21부터 지원된다. 공식 MySQL 문서: https://dev.mysql.com/doc/relnotes/mysql/8.0/en/news-8-0-16.html 및 https://dev.mysql.com/doc/refman/8.0/en/information-schema-user-attributes-table.html
- 실제 버전과 기능을 확인해 8.0.16~20은 랜덤 계정명과 로컬 소유 기록으로 제한 계정의 재사용을 지원한다. 서버 UUID 및 DB 이름을 기록하며 암호는 저장하지 않는다. 계정 생성 성공 후에만 소유권을 기록하고 이름 충돌, 기록 유실, 잔여 권한이 확인되면 관리자 작업으로 폴백하지 않는다. 서버 업그레이드 후 기존 기록도 확인한다. 현대 서버는 기존 서버측 ATTRIBUTE 정책을 유지한다.
- 구형 계정 역시 권한 설정/검증, 로그인 확인, 암호 회전 및 잠금, 동시 실행 제한, 외부 저장 개체 제한을 유지한다. 소유 기록이 손상되거나 유실되면 기존 계정을 자동 수정하지 않는다. 기록은 OS 사용자별로 공유되며 동일 OS 계정의 악성 프로세스에 대한 보안 경계는 아니다.
- 신규 경로의 실제 MySQL 8.0.16 통합 검증 전이다. 이 변경은 일반 DB 작성/조회/콘솔 및 전용 MySQL 채점의 버전 회귀를 개선하며 공용 root/sa를 통한 교사 PC 공식 채점은 재개하지 않는다.

- 회귀 테스트: MySQL 8.0.16 계정 생성·잠금·재사용·삭제, 소유 기록 유실/계정 충돌/기능 누락 거부, 기록 파일 중복 및 내용 검증. 실제 서버 회귀 테스트는 현재 접속한 계정명을 직접 확인하도록 변경해 구형·신형에 모두 대응한다. 기록된 계정이 서버에서 삭제됐거나 기록이 손상된 경우 관리자가 계정과 뷰 의존성을 확인해야 하며 자동 재생성하지 않는다.

## 17차: 비정상 종료 후 실행 메타데이터 정리 및 격리 보고

- 신규 ct-host / ct-ai-host 실행 정보 폴더에 소유 PID와 생성 시각의 기록을 추가한다. 앱 시작 시 기존 네이티브 ACL/드라이브 복구가 성공한 후, 24시간 이상 경과하고 소유 프로세스가 확실히 종료됐으며 Job 종료가 확인된 메타데이터만 제거한다.
- 기록 없는 예전 폴더, PID가 살아 있거나 확인할 수 없는 경우, 복구 저널이 남은 경우, 상태 누락/실패, 링크/하드링크, 알 수 없는 파일 또는 하위 폴더는 보존한다. 시작 시 재귀 삭제하지 않으며 프로젝트/캐시/AI 작업 디렉터리/DB 임시 폴더 자체는 이번 자동 정리 대상이 아니다. 같은 OS 계정에서 동시에 경로를 변조하는 공격을 완전히 막는 경계는 아니다.
- 네이티브 결과의 isolated는 AppContainer만 true로 표시하고 공식 실행은 격리 종류 및 Job 종료 확인을 요구한다. Low Integrity와 Job-only의 실제 보호 수준은 별도로 기록한다.
- 회귀 테스트에 활성 세션, 오래되지 않은 기록, 복구 기록, 알 수 없는 폴더, 하드링크, 비정상 상태 보존을 추가했다. 최신 CI 확인 전이다.

- 15차 CI #47630983439 Windows/Ubuntu 성공 (Windows 653 pass, 0 fail, 13 skip). SQL Server 공식 승인 정책 테스트 성공. 실제 전용 SQL Server/MySQL 통합 테스트는 skip. 16차 Ubuntu 성공, Windows 검사 진행 중.
- 추가 감사: AI CLI에서 이미 사용하는 PROC_THREAD_ATTRIBUTE_JOB_LIST를 일반 AppContainer/Low Integrity/Job 실행에도 적용한다. 프로세스 생성 시점부터 Job에 속하게 하여 도우미가 CreateProcess와 AssignProcessToJobObject 사이에 종료돼도 미할당 프로세스가 남지 않도록 한다. Windows 10/11에서 기존 실제 테스트로 호환성을 확인할 필요가 있다. Low Integrity 및 Job-only UTF-8 콘솔 테스트에도 실제 격리 보고 검사를 추가했다.

## 18차: 공식 채점 경계 및 C# 리소스 검증 재감사

- C# 리소스 XML의 태그 검사에서 속성에 포함된 '>'로 위험한 후속 속성이 누락될 수 있던 경로를 보강한다. 따옴표를 고려한 완전한 태그 토큰화, 중복 속성 및 비정상 종료 태그 검사, namespace를 통한 data/metadata/assembly 우회 차단을 추가한다. 일반 문자열, 주석, CDATA, 표준 리소스는 허용한다. 범용 XML 파서나 완전한 MSBuild 보안 경계는 아니며 Low Integrity 제한도 유지한다.
- DB 서비스 준비 및 외부 프로젝트 파일 구성 실패를 문제별 오류로 수집한다. 채점 전체가 예외로 중단되지 않고 나머지 문제는 계속 검사하되 공식 점수는 미확정으로 둔다. 취소/호스트 종료/명시된 인프라 오류 결과는 확정 점수로 저장하지 않는다.
- 외부 Java/C# 실행에서 메모리 제한 및 호스트 종료 결과를 성공으로 계산하지 않는다. 리소스 우회, DB 준비 실패 이후 다른 문제 검사, 공식 채점 취소 결과에 대한 회귀를 추가한다. 16/17차 Ubuntu CI는 통과했으며 Windows 및 최신 CI 확인 전이다.

## 19차: 설치본 역할 분리 및 IPC 재점검

- 16차 CI #47631801808 Windows/Ubuntu 성공 (Windows 656 pass, 0 fail, 13 skip). 17/18차 Ubuntu 성공, Windows 검사 진행 중.
- 설치 패키징 공유 역할 표식 및 UI 출력 충돌을 방지하기 위해 release/.package-role.lock을 배타적으로 생성한다. 잠금이 남으면 빌드 종료 여부를 확인한 후 운영자가 제거해야 하며 자동 탈취하지 않는다. 정상/실패 종료 시 표식과 잠금을 정리한다. Inno Setup 호출 전에 실제 app.asar 내부 역할 표식과 진입 파일을 검증한다.
- 학생 앱의 classtime://app 프로토콜은 교사 HTML 진입 파일을 제공하지 않으며 교사 앱의 학생 미리보기는 유지한다. 이는 역할 분리 및 방어 심화이며 배포된 모든 소스가 기밀이라는 의미는 아니다. 설치본의 기존 ASAR 무결성 및 Electron fuse 정책은 유지한다.
- 창 테마 변경 IPC에도 등록된 최상위 문서 검사를 적용하고, 권한 요청과 권한 확인을 모두 거부한다. handleOnce에도 동일한 IPC 역할 검사를 적용하며 보호 래퍼를 통한 이벤트형 직접 수신 등록을 금지한다.
- 실제 ASAR fixture의 역할 불일치 거부, 동시 패키징 잠금, 학생/교사 페이지 접근 및 일회성 IPC 검사 회귀를 추가했다. 실제 Inno Setup 설치본 제작·설치·역할별 시작은 아직 수행하지 않았다.

## 20차: 배포 보안 검증 게이트 및 완료 조건

- Inno Setup 제작 전에 실제 win-unpacked 실행 파일의 Electron fuse wire를 읽어 RunAsNode/NodeOptions/NodeCliInspect 비활성, CookieEncryption/EmbeddedAsarIntegrityValidation/OnlyLoadAppFromAsar 활성인지 검증한다. 누락/제거/알 수 없는 버전은 실패다. 공식 API @electron/fuses 1.8.0을 사용한다. https://www.electronjs.org/docs/latest/tutorial/fuses
- ASAR 역할 표식과 필수 파일을 함께 검사하며 대체 resources/app 또는 default_app.asar가 남은 빌드를 거부한다. 별도 재검사: node scripts/verify-package-security.cjs all (또는 student/teacher). 검증 통과 후에만 기존 설치 파일 제작을 진행한다.
- 회귀는 실제 fuse wire 파서가 잘못된 설정·버전·누락을 거부하는지, Windows에 설치된 Electron 개발 바이너리의 별도 복사본에 해당 fuse를 적용하고 읽을 수 있는지를 확인한다. 이는 완성된 설치본이나 서명/ASAR PE 무결성 리소스 자체의 실증은 아니다.

### 1단계 완료 기준 재점검 (현재 판정: 검증 진행 중)

| 기준 | 코드 반영 | 실증/남은 조건 |
|---|---|---|
| 실행 경로별 위협 모델 | 반영 | 본 문서 및 기존 보안 경계 목록 |
| 공식 채점 격리·실패 처리 | 반영 | AppContainer와 제한 실행 Windows 회귀, 최신 CI 필요 |
| 컴파일/실행/자식/환경/파일 접근 | 반영 | 실제 Windows 회귀, Low Integrity 호스트 읽기·네트워크 한계 유지 |
| DB 최소 권한·교사 데이터 | 조건부 반영 | 실제 MySQL 8.0.16 및 전용 MySQL/SQL Server 필요 |
| IPC·역할·패키징 | 반영 | 실제 ASAR fixture, 완성 EXE fuse 및 설치 검증 필요 |
| Windows 실제 격리 및 회귀 | 일부 실증 | 최신 CI 및 실제 배포본 재검증 필요 |

### 배포본 운영자 검증 절차

1. Windows x64에서 기존 JDK/runtime 준비 절차 및 Inno Setup을 구성하고 npm run dist:windows 실행. 두 역할의 역할 표식 및 fuse 검사 결과가 성공인지 확인.
2. node scripts/verify-package-security.cjs all 실행. 학생/교사별 JSON 성공 여부를 기록.
3. 생성된 설치 프로그램을 별도 테스트 Windows 사용자 또는 실습 PC에 설치. 학생 EXE에 --teacher를 전달하거나 이름을 변경해도 학생으로 시작하는지 확인. 교사용 EXE는 Editor로 시작하고 학생 미리보기는 작동해야 한다. 기존 실제 사용자 데이터로 검증하지 않는다.
4. 디버거 및 사용자 데이터 경로 변경 스위치 거부, 교사 전용 IPC/파일 등록 거부, 정상 학생 수업 열기·교사 수업 배포·공식 재채점, 격리 실패의 미확정 처리 확인.
5. 지원되는 DB 전용 실습 환경 및 WinForms에서 실제 통합 테스트를 실행하고 남은 계정/데이터/파일이 없는지 확인. 공용 관리자 인증을 사용한 기존 DB 제출은 공식 자동 채점의 지원 범위가 아니다.
6. 실제 Windows 실행 결과와 실패·건너뜀을 기록한 후 병합 판단. 8단계의 설치·배포 전체 자동화와 코드 서명은 여기서 수정하지 않는다.

## 21차: WinForms 호환성 보완 및 병합 전 검증

- 17차 CI #47632391808 Windows/Ubuntu 성공 (Windows 657 pass, 0 fail, 14 skip). 실제 Java 콘솔/Swing 및 C# 콘솔 공식 채점, 임시 메타데이터 정리 회귀 통과. 18차 Windows/Ubuntu 성공 확인. 19/20차 Ubuntu 성공, Windows 검사 진행 중.
- WinForms 디자이너가 생성하는 표준 .NET Framework 어셈블리 별칭은 정확한 동일 이름·버전·공개 키 토큰에 한해 허용한다. 다른 어셈블리로 재지정하거나 중복 별칭/추가 어셈블리 메타데이터/잘못된 유형 매핑은 거부한다. 외부 파일 참조 및 위험한 역직렬화 차단 유지. 일반적인 문자열/크기 리소스를 사용하는 실제 WinForms 공식 채점 Windows 회귀를 추가했다. 최신 CI 전이며 모든 .resx 형식의 호환성을 보장하지 않는다.
- GUI 프로젝트의 콘솔 테스트 경로에서 테스트 유형 변수에 의해 숨김 데스크톱 설정이 누락되던 부분을 수정했다. 직접 보기 옵션은 유지한다.
- 기존 공용 DB 연결을 사용하는 제출, 전용 DB 서버의 실제 통합 검증, 설치본 실증이 남아 있으므로 1단계 전체 완료 및 자동 병합은 아직 불가하다. 초기 PR 설명의 일괄 차단 정책은 최신 정책으로 정정한다.

## 22차: main 통합

- main `8d59246`의 2/5단계 공식 평가 및 DB/GUI/NuGet 개선과 1단계 `0854009`를 병합한다. 10개 중복 변경 파일을 조정했다.
- DB 생성 기본 비파괴 정책과 명시적 교체 승인, DB 세션/복구 기록, 오프라인 의존성 및 교사 환경 지문·본인 확인 정책을 유지한다. 1단계의 네이티브 DB 잠금/최소 권한, 공식 격리 범위, 제한 승인 및 파일 검사도 유지한다.
- 학생 DB 복구는 학생 역할 로컬 기록과 기존 소유권 재확인·네이티브 확인 경로만 공유한다. 학생 미리보기와 임의 DB 관리 IPC는 차단한다.
- 공식 전용 DB는 자체 제한 계정 경로를 유지하고 일반 연습의 세션 DB 기능이 공식 격리 결정을 우회하지 않는다. 공식 scratch DB는 생성 성공 후 다음 초기화에서만 명시적 교체를 허용하고 생성 실패 시 소유권이 불확실한 DB를 자동 삭제하지 않는다.
- 통합 CI 확인 전. main 자체는 수정하지 않는다.

## 23차: 6단계 AI 통합

- main `adfe727`의 AI 요청 보호, 구조화 응답 검증, 비용 제한, 사용량 기록, 계정 전환 검사, CLI 도구 이벤트 감시를 1단계의 네이티브 Windows Job 및 세션 승인과 결합한다. 사용자가 CLI를 차단한 경우 승인 대화상자도 띄우지 않고 중단하며, 승인 중 계정·권한이 변경되면 실행하지 않는다.
- 실제 Windows CLI는 보호 도우미가 없으면 실행하지 않는다. 취소 및 도구 이벤트 감지 후 Job 종료 검증을 기다리며 종료 불확실 시 작업 폴더를 보존한다. POSIX 프로세스 그룹은 실제 자식 프로세스에만 적용한다.
- 6단계 테스트와 1단계 승인 테스트를 함께 유지하고 통합 CI로 확인한다. Job은 수명 및 자원 제한이며 파일/네트워크 격리를 보장하지 않는다.
- 최신 통합 CI 및 실제 DB/설치본 실증은 별도 확인이 필요하다. main 직접 수정 없음.

## 24차: 통합 CI 회귀 수정

- 통합 CI #47635359244 Ubuntu 727 pass, 3 fail, 70 skip. 테스트 삽입 위치 오류 및 정상 프로젝트 입력·DB lease 테스트 fixture 수정.
- DB CI #47635359227 MySQL/SQL Server 실패: Linux에서 Windows 전용 broker 요청, LocalDB 이름 거부. Windows integrated named LocalDB만 추가 허용하며 임의 원격 주소/파이프는 거부한다.
- Linux 전용 실제 DB CI는 별도 fixture의 커널 flock을 사용하고, Windows CI는 실제 네이티브 broker 및 경쟁 작업 대기를 사용한다. 프로덕션 잠금 및 제한 계정은 그대로 유지한다. MySQL CI 서버를 loopback 전용 host network로 실행해 제한 계정의 127.0.0.1 접속을 Docker bridge 주소 변환과 분리한다.
- 실제 통합 CI 확인 필요. Linux GUI fixture는 신뢰하는 테스트 코드이며 공식 격리 실행 검증이 아니다. LocalDB 통합은 전용 SQL Server 공식 제한 로그인 경로의 실증과 구분한다.

## 완료 판정

이번 변경은 안전한 기본 정책과 경계의 첫 구현이다. 실제 Windows 테스트 결과와 남은 격리/DB/IPC 감사를 확인하기 전에는 1단계 전체 완료로 표시하지 않는다.
