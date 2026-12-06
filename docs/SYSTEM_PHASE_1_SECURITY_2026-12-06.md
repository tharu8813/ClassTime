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

## 완료 판정

이번 변경은 안전한 기본 정책과 경계의 첫 구현이다. 실제 Windows 테스트 결과와 남은 격리/DB/IPC 감사를 확인하기 전에는 1단계 전체 완료로 표시하지 않는다.
