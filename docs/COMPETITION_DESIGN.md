# ClassTime 대회 과정 설계 — 외부 IDE 풀이 + DB 연동 (Java·MySQL / C#·MSSQL)

**문서 상태:** 설계 초안 (2026-12-02)
**목적:** 기초 과정 이후에도 쓰이도록, 기능경기대회 정보기술 직종과 같은 방식(Java Swing + MySQL, C# WinForms + MSSQL)으로 연습하고 채점받는 환경을 제공한다.
**관련 문서:** [RUNTIME_DESIGN.md](RUNTIME_DESIGN.md)(툴체인·격리·실행 세션), [REWORK.MD](REWORK.MD)

---

## 0. 확정된 결정

| 번호 | 결정 |
|---|---|
| D1 | DB는 학생 PC에 **직접 설치된** MySQL·SQL Server를 감지해 `localhost`로 사용한다. ClassTime은 DB 서버를 설치하지 않는다. |
| D2 | 대회 문제의 형태는 Java **Swing**, C# **WinForms**이다. |
| D3 | 대상 버전은 대회 PC 기준이다: **MySQL 8.0.16**, **SQL Server 2022 Express**(`.\SQLEXPRESS`), JDK 12, Eclipse 2020-12 + WindowBuilder, Visual Studio(.NET Framework 4.7.2 WinForms, Entity Framework 6). |
| D4 | 교사가 문제에서 **"외부 IDE로 풀이 허용"**을 켜면 Java는 Eclipse, C#은 Visual Studio에서 푼다. 켜면 관련 하위 옵션이 나타난다(§2). |
| D5 | ClassTime은 대회 환경 설정이 맞는지 **자동 점검**한다(§5). |
| D6 | DB 설정을 **자동으로 바꾸지 않는다.** 학생이 대회에서 직접 설정할 수 있도록 단계별 설정 방법을 글로 보여 준다(§5). |

기초 과정(콘솔 문제)은 지금처럼 ClassTime 내장 편집기와 실행 세션을 쓰고, 대회 과정은 실제 IDE와 연동하는 **두 갈래 구조**이다.

---

## 1. 이 개발 PC에서 확인한 대회 환경 (2026-12-02)

| 항목 | 값 |
|---|---|
| MySQL | 8.0.16 Community, 서비스 `MySQL80`(자동 시작), `localhost:3306` |
| SQL Server | 2022 Express 16.0.1000.6, 인스턴스 `SQLEXPRESS`(`MSSQL16.SQLEXPRESS`), 서비스 자동 시작 |
| SQL Server 프로토콜 | Shared Memory만 사용. TCP/IP·Named Pipes 꺼짐, SQL Browser 꺼짐 |
| SQL Server 인증 | 혼합 모드, `sa` 사용·잠김 아님, 암호 1234 일치(PWDCOMPARE로 확인, `sa`로 로그인하지 않음) |
| .NET Framework | 4.8.1 (4.7.2 대상 프로그램 실행 가능) |
| 설치 파일 | `SQL2022-SSEI-Expr.exe`, `mysql-installer-community-8.0.16.0.msi`, `jdk-12.0.1`, Eclipse 2020-12, WindowBuilder, Visual Studio, SSMS |

---

## 2. 교사: "외부 IDE로 풀이 허용" 옵션

문제 속성 › **풀이 방식**에서 켠다. 켜면 아래 하위 옵션이 나타난다. 기본값은 대회 규칙에 맞춘다.

### 2.1 공통
| 옵션 | 선택지 / 기본값 |
|---|---|
| 내장 편집기 병행 | 외부 IDE 전용(기본) / ClassTime 편집기로도 수정 가능 |
| 제공 파일 | 시작 코드·폼·리소스 파일. 파일별 수정 가능/읽기 전용(Q18) |
| 제출 대상 파일 | 기본: 소스, 폼 디자이너 파일, 리소스, 설정 파일, EF 모델. 빌드 결과물(`bin`, `obj`, `.metadata`)은 항상 제외 |
| 채점 방식 | 출력 비교 / DB 상태 검사 / GUI 검사 코드 / 교사 수동 채점(조합 가능, §7) |
| DB 사용 | 사용 안 함 / MySQL / MSSQL (§4) |

### 2.2 Java (Eclipse)
| 옵션 | 기본값 |
|---|---|
| 프로젝트 이름·기본 패키지 | 문제 제목 기반 / `default` |
| Java 준수 수준 | 12 (대회 JDK) |
| 라이브러리 | `mysql-connector-j` JAR(교사가 첨부한 버전, Q23 기존 기능), WindowBuilder 사용 여부 |
| 제공 클래스 | 예: `src/jdbc/DBManager.java`(교사가 연결 정보까지 넣은 대회 형식) |

### 2.3 C# (Visual Studio)
| 옵션 | 기본값 |
|---|---|
| 프로젝트 형식 | Windows Forms 앱(.NET Framework), 대상 **4.7.2** |
| 프로젝트·네임스페이스 이름 | 문제 제목 기반 |
| 라이브러리·자동 완성 | 교사가 연결한 DLL과 NuGet 패키지 ID·버전을 Visual Studio 프로젝트와 ClassTime 편집기의 C# 자동 완성 참조에 반영 |
| EF 모델 | **학생이 직접 생성**(ADO.NET 엔티티 데이터 모델 마법사 연습, 기본) / 교사가 준비한 모델 파일 제공(자동 생성 아님) |
| Entity Framework | 6.x. 인터넷이 없는 PC를 위한 오프라인 패키지 제공 여부 |

---

### EF 모델 제공 방식 검토 (2026-12-06)

- 현재 `efModel`은 EF 모델 생성 안내 여부를 바꿀 뿐, 모델 자동 생성이나 프로젝트 메타데이터 생성 기능은 아니다.
- 교사 소스에 넣은 EDMX는 생성 프로젝트에서 일반 `None` 항목으로 들어간다. 학생이 IDE 마법사에서 만든 `EntityDeploy` 항목과 다르므로 메타데이터 리소스와 실행 결과가 같다고 보장할 수 없다.
- 교사 지정 NuGet은 생성 프로젝트에 PackageReference로 들어가지만 외부 재채점의 프로젝트 정제기는 기존 Reference/HintPath 방식만 처리한다. 동일한 라이브러리 복원·EDMX 메타데이터 처리 및 실제 SQL Server/Visual Studio 검증이 추가로 필요하다.

## 3. 학생: 외부 IDE 풀이 흐름

```
문제 열기 → [Eclipse에서 열기] / [Visual Studio에서 열기]
  ├─ ClassTime이 문제 프로젝트를 학생 작업 폴더에 만든다 (처음 한 번)
  │    Documents\ClassTime\Projects\<수업>\<문제>\
  │    Java: .project/.classpath + src + lib\mysql-connector-j.jar
  │    C#  : .sln/.csproj(net472, WinForms) + Form1.cs/.Designer.cs/.resx + App.config
  ├─ IDE를 찾아 실행한다 (VS: vswhere, Eclipse: 설정 경로 또는 감지)
  ├─ ClassTime 창은 옆에서: 문제 설명 · DB 탐색기 · 쿼리 콘솔 · [DB 초기화] · [채점] · 상태
  └─ 파일 변경을 감시해 학습 DB에 자동 저장(되돌리기·제출에 사용)
```

- 학생은 대회와 똑같이 IDE의 디자이너(VS 폼 디자이너, WindowBuilder)와 F5 실행을 쓴다.
- C#의 EF 모델은 학생이 VS에서 "새 항목 추가 › ADO.NET 엔티티 데이터 모델 › 데이터베이스의 EF 디자이너 › `.\sqlexpress`, SQL Server 인증 `sa/1234`, 신뢰 서버 인증서" 순서로 직접 만든다. ClassTime이 EDMX를 흉내 내 만들 필요가 없다.
- 프로젝트 폴더는 학생 소유이다. ClassTime은 제출할 때 §2.1의 제출 대상 파일만 읽는다.

---

### 3.1 C2 구현 메모 (2026-12-02)

- **구현 위치:** 스키마 `core/workspace.cjs`(`externalIde`), 프로젝트 생성 `core/external-ide/project.cjs`, IDE 감지 `core/external-ide/ide-detect.cjs`, 열기 서비스·IPC `electron/external-ide-ipc.cjs`(`student:external-ide`, `workspace:external-ide`, `externalide:status`, `externalide:choose-eclipse`), 화면 `src/shared/external-ide.mjs`(교사 옵션·학생 패널), 테스트 `tests/external-ide.test.cjs`.
- **교사:** 문제 속성 › "외부 IDE 풀이"에서 켜면 문제 언어에 따라 자동 지정된 IDE(Eclipse·Java / Visual Studio·C#, 별도 선택 없음), 프로젝트 이름, ClassTime 편집기 병행 여부가 나타난다. Java는 준수 수준과 WindowBuilder, C#은 .NET Framework 버전과 EF 모델 방식, 공통으로 DB 엔진·DB 이름을 정한다. [열어 보기]로 교사 시작 파일 그대로 프로젝트를 만들어 IDE에서 확인한다(`Documents\ClassTime\Projects\교사 미리보기`).
- **학생:** 문제 속성 뷰의 [Eclipse/Visual Studio에서 열기]로 IDE를 연다. ClassTime의 작업 화면은 잠기며, IDE에서 파일을 저장하면 읽기 전용 미리보기에서 내용과 최근 변경 파일을 확인할 수 있다. IDE에서 프로젝트를 실행해 확인하고, 작업이 끝나면 저장 후 IDE를 종료한다. ClassTime의 최종 저장이 끝나면 [정답 확인]과 제출을 할 수 있다. ClassTime 내 편집은 IDE 작업이 끝난 뒤 교사가 허용한 문제에서 사용할 수 있다.
- **Eclipse 프로젝트:** `.project`, `.classpath`(JRE 실행 환경 `JavaSE-<버전>`, `src`, `lib/*.jar`, `bin`), 준수 수준 설정, **프로젝트 인코딩 UTF-8**(한국어 Windows의 Eclipse 기본값은 MS949). `module-info.java`는 만들지 않는다.
- **Visual Studio 프로젝트:** VS 템플릿과 같은 .NET Framework WinForms 솔루션(`<이름>.sln` + `<이름>\<이름>.csproj`). 교사 파일이 없으면 Program.cs·Form1·App.config·AssemblyInfo를 만들고, `X.Designer.cs`·`X.resx`는 `DependentUpon`, 폼은 `SubType Form`으로 연결한다. BOM·CRLF는 VS와 같고, GUID는 문제마다 고정이다.
- **덮어쓰지 않음:** 한 번 만든 폴더의 파일은 다시 열어도 덮어쓰지 않는다. 폴더에 `.classtime` 표시 파일을 두어, 같은 프로젝트 이름을 쓰는 다른 문제나 ClassTime이 만들지 않은 폴더는 사용하지 않는다.
- **Eclipse 가져오기 — 설계와 달라진 점:** Eclipse는 명령줄로 프로젝트를 가져오지 못한다. 이 PC의 Eclipse 4.41에서 폴더 경로를 인수로 주는 방식과 작업 공간 메타데이터를 미리 만드는 방식을 시험했지만, 두 방식 모두 프로젝트가 등록되지 않았다. 그래서 ClassTime은 Eclipse를 해당 작업 공간(`-data`)으로 실행하고, 처음 한 번 **File › Import › Existing Projects into Workspace** 절차와 폴더 경로(복사 버튼)를 보여 준다. 대회에서도 쓰는 절차이다.
- **검증(이 PC):** VS Community 2026 MSBuild로 생성한 C# 솔루션 빌드 성공(`MemberApp.exe`). `.classpath`대로 `javac`(src + lib JAR, `--release 12`) 컴파일·실행 성공. 다시 열었을 때 학생 파일 보존. 감지: VS 2026(.NET 데스크톱 워크로드, 4.7.2 대상 팩 있음), Eclipse 4.41(WindowBuilder 없음 경고). 전체 테스트 211개 중 205개 통과, 실패 0개, 6개 건너뜀.
- **아직 확인하지 않음:** Visual Studio 디자이너에서 폼을 여는 화면, 대회 버전 Eclipse 2020-12에서 가져오기(이 PC에는 4.41만 있음), EF 마법사 동작(C3 이후 DB와 함께 확인).

### 3.2 자동 가져오기와 IDE 안내 (2026-12-03)

Eclipse는 프로젝트를 명령줄로 작업 공간에 넣지 않는다. 폴더 경로를 넘기는 방법과 `.metadata`를 미리 만드는 방법은 Eclipse 4.41에서 프로젝트가 등록되지 않았다. 그래서 ClassTime이 그 Eclipse의 플러그인으로 작은 가져오기 번들을 컴파일하고, `dropins/classtime.import_1.0.0.jar` 하나만 넣는다. 사용자 Eclipse의 다른 파일은 바꾸지 않는다.

- 번들은 작업 공간의 `.classtime-import` 파일(프로젝트 폴더 경로)이 있을 때만 그 프로젝트를 연다. 없으면 1초마다 확인만 한다.
- 넣기에 성공하면 Package Explorer에 나타나고, ClassTime에는 가져오기 순서를 보이지 않는다. 이미 `.metadata`에 있는 프로젝트는 다시 넣지 않는다.
- Eclipse가 그 작업 공간으로 이미 켜져 있으면 두 번째 창을 띄우지 않고, 켜져 있는 쪽의 번들이 파일을 읽게 한다. 방금 설치한 번들은 켜져 있던 Eclipse에는 없으므로, 그때는 가져오기 순서를 안내한다.
- 컴파일할 JDK가 없거나 `dropins`에 쓸 수 없으면 자동 가져오기를 포기하고, 지금처럼 File › Import(파일 › 가져오기) 순서를 보여 준다. 첫 설치 때만 Eclipse를 `-clean`으로 연다.
- Visual Studio는 솔루션 파일에 프로젝트가 들어 있으므로 `devenv.exe`에 솔루션을 넘겨 연다. 프로젝트를 추가하는 단계는 없다.
- DB 서버 설정은 그대로 자동으로 바꾸지 않는다(D6). `.NET 워크로드`와 WindowBuilder도 감지와 경고만 한다.
- 학생이 손댈 일이 남을 때만 IDE 창 오른쪽 위에 안내 카드를 붙인다. Eclipse 자동 가져오기가 실패했을 때, 그리고 C# 문제에서 EF 모델을 학생이 만들도록 한 경우(문제마다 한 번)이다. IDE를 찾지 못하면 카드는 띄우지 않고 ClassTime 창의 경고만 보여 준다.

## 4. 교사: DB 정의와 데이터

- **스키마:** 엔진별 DDL 쿼리로 작성한다(`CREATE DATABASE`, `CREATE TABLE`, 기본키·외래키·제약 조건). 저장 전에 교사 PC의 DB에서 시험 실행해 오류를 바로 보여 준다.
- **데이터:** 테이블별 표 편집기.
  - 엑셀에서 복사한 범위를 붙여넣으면 셀 그대로 들어간다(클립보드의 탭 구분 텍스트).
  - `.xlsx` 가져오기(시트 → 테이블, 첫 행은 컬럼 이름).
  - 붙여넣을 때 자료형·NULL·기본키 중복·외래키(참조 테이블 값 존재)를 검사하고, 문제 있는 셀을 표시한다. 저장 시 외래키 순서에 맞춰 넣는다.
- **패키지:** DB 서버 덤프가 아니라 "DDL + 테이블 데이터(JSON)"로 `.classtime`에 넣는다. 학생 PC에서 같은 DB를 다시 만들 수 있다.
- **DB 이름 충돌:** 대회처럼 고정 DB 이름을 쓴다. 학생 PC에 같은 이름의 DB가 있으면 ClassTime이 만든 DB(확장 속성·주석 표시)만 다시 만들고, 직접 만든 DB는 덮어쓰기 전에 확인한다.

---

### 4.1 C3 구현 메모 (2026-12-02)

- **구현 위치:** 쿼리 분리·안전 검사 `core/db/sql-script.cjs`, DB 연결 `core/db/connection.cjs`(MSSQL: PowerShell 5.1 + `System.Data.SqlClient`, MySQL: 서버의 `mysql.exe`), 구조 확인·DB 만들기 `core/db/provision.cjs`, 데이터 정규화·검사 `core/db/data.mjs`(화면과 주 프로세스가 함께 사용), 엑셀 읽기 `core/db/xlsx.cjs`, IPC `electron/db-ipc.cjs`(`db:inspect`, `db:provision`, `db:import-xlsx`), 화면 `src/shared/db-designer.mjs`, 테스트 `tests/db-authoring.test.cjs`. 새 npm 의존성은 없다.
- **구조는 서버가 정한다:** ClassTime은 SQL을 해석하지 않는다. [구조 확인]은 교사 쿼리를 이 PC의 DB 서버에서 임시 DB(`classtime_check_xxxxxxxx`)에 실행하고, 서버가 만든 열 형식·NULL 허용·자동 증가·기본값·기본키·고유 키·외래키를 `information_schema`(SQL Server는 `sys.foreign_keys` 포함)에서 읽은 뒤 임시 DB를 지운다. 오류는 교사 쿼리의 줄 번호로 알려 준다.
- **MySQL 경고:** `열 INT REFERENCES 표(열)`처럼 열 뒤에 쓴 REFERENCES는 MySQL이 오류 없이 무시해 외래키가 생기지 않는다. 이런 경우 경고하고 `FOREIGN KEY (열) REFERENCES …` 형식을 안내한다.
- **허용하는 쿼리:** `.classtime`의 SQL은 학생 PC에서 대회 관리자 계정으로 실행되므로 `CREATE/ALTER/DROP TABLE`, `CREATE INDEX`, `CREATE VIEW`, `INSERT`, 일부 `SET`만 허용한다. `CREATE DATABASE`·`USE`는 빼도록 안내하고(DB는 ClassTime이 만든다), 문자열·주석 밖의 `EXEC`·`xp_`·`OPENROWSET`·`LOAD DATA`·파일 쓰기·계정·권한·트리거·프로시저와 다른 DB 개체 참조(`master.dbo.x`, `mysql.user`)를 막는다. SQL Server의 `dbo.` 접두사는 허용한다.
- **데이터:** 표마다 칸을 텍스트 또는 NULL로 저장한다(빈 칸 = NULL, 기본값이 있는 열은 DEFAULT). 엑셀 붙여넣기(탭 구분, 따옴표 안 탭·줄바꿈 포함)는 고른 칸부터 채우며, 첫 칸에 붙이면 첫 줄이 열 이름인지 판단한다(절반 이상 일치). `.xlsx`는 시트 이름 = 테이블 이름으로 가져오며, 한국어 엑셀의 날짜 서식(예: `yyyy"년" m"월" d"일"`)도 날짜로 읽는다.
- **값 정규화:** 천 단위 쉼표, `2024. 3. 1.`·`2024/3/1`·엑셀 날짜 일련번호, `오후 1:05`, 참/거짓·TRUE/FALSE를 받는다. 정수 범위(SQL Server tinyint는 0~255, MySQL UNSIGNED 포함), decimal 자릿수, 날짜 유효성, enum 값, 길이(SQL Server `varchar/char`는 바이트로, 한글 2바이트)를 검사한다.
- **관계 검사:** 기본키·고유 키 중복(대소문자 무시, 서버 기본 정렬과 같게), 기본키 빈 값, 외래키(복합 키 포함) 참조 값 존재, 자동 증가 열은 "모두 비움 또는 모두 채움"을 검사한다. 오류 칸은 빨간색과 이유로 표시하고, 목록을 누르면 그 행으로 간다.
- **DB 만들기:** DB를 지우고 다시 만든 뒤(MySQL `utf8mb4`), 정의 쿼리와 데이터를 외래키 순서(부모 먼저)로 넣는다. 500행 단위로 넣고, SQL Server에서 채운 IDENTITY 열은 `IDENTITY_INSERT`를 쓰며, 날짜시간은 언어 설정과 무관한 ISO 형식으로 넣는다. 순환 참조는 MySQL `FOREIGN_KEY_CHECKS=0`, SQL Server `NOCHECK` 후 `WITH CHECK CHECK CONSTRAINT`로 다시 검증한다. SQL Server는 한 트랜잭션으로 넣는다. 실패하면 만들던 DB를 지우고 실패한 줄 또는 테이블·행을 알려 준다.
- **덮어쓰기 보호:** ClassTime이 만든 DB는 `db-registry.json`에 기록한다. 같은 이름의 다른 DB가 있으면 지우기 전에 확인을 받는다. DB 안에 표시용 테이블을 만들지 않는다(EF 마법사의 "모든 테이블"에 섞이지 않게).
- **검증(이 PC):** MySQL 8.0.16과 SQL Server 2022 Express에서 구조 확인(기본키·고유·외래키·자동 증가), 쿼리 오류 줄 번호, `.classtime` 패키지로 내보낸 정의로 같은 DB 다시 만들기, JOIN 결과, 다시 만들기를 자동 테스트로 확인했다. 실제 교사 앱에서 정의 쿼리 → 구조 확인 → 엑셀 붙여넣기(머리글 인식, `C9` 외래키 오류 칸 표시) → 수정 → DB 만들기(학과 2행, 학생 2행)를 확인했다. 실제 Excel로 만든 `.xlsx`를 테스트 자료로 쓴다(`tests/fixtures/competition-sample.xlsx`). 전체 테스트 223개 중 217개 통과, 실패 0개, 6개 건너뜀.
- **연결 계정:** 앱은 대회 계정(`sa/1234`, `root/1234`)으로 DB 서버에 접속한다. 자동 테스트는 MSSQL을 Windows 인증으로, MySQL을 대회 계정으로 접속하며, 서버가 없거나 계정이 다르면 건너뛴다.
- **남은 범위:** 학생 PC의 [DB 초기화]·DB 탐색기·쿼리 콘솔(C4, §4.2에서 구현), 이미 있는 DB에서 정의·데이터 가져오기, 문제마다 같은 DB 정의를 복사하는 기능.

### 4.2 C4 구현 메모 (2026-12-02): 학생 DB 탐색기·쿼리 콘솔·DB 초기화

- **구현 위치:** 콘솔 문 검사 `core/db/sql-script.cjs`(`checkConsoleScript`, `splitMssqlBatches`), 탐색·테이블 보기·콘솔 실행 `core/db/console.cjs`, 연결의 콘솔 모드 `core/db/connection.cjs`(`console`, `columnNames`), 서비스 `electron/db-ipc.cjs`(`createDbService().forProblem`), IPC `student:db`(`electron/learning-ipc.cjs`), 화면 `src/shared/db-console.mjs`(하단 패널 "DB"), 테스트 `tests/db-console.test.cjs`.
- **화면:** DB를 쓰는 외부 IDE 문제를 열면 속성 뷰에 DB 카드가 보이고, 하단 패널에 **DB** 탭이 생긴다. 왼쪽은 탐색기(테이블별 행 수, 🔑 기본키, → 외래키, 자동 증가, 뷰)이고, 테이블 이름을 누르면 처음 200행을 보여 주며 더블클릭하면 쿼리 창에 이름을 넣는다. 오른쪽은 쿼리 창(Ctrl+Enter로 실행하고, 선택한 부분만 실행할 수도 있음)과 결과이다. 결과는 SSMS·Workbench처럼 결과 집합(최대 1,000행, NULL 표시), "N개 행이 적용되었습니다", 완료, PRINT 메시지, 오류(학생 쿼리의 줄 번호와 서버 오류 번호)를 순서대로 보여 준다. 데이터를 바꾼 뒤에는 탐색기의 행 수를 새로 읽는다.
- **[DB 만들기]/[DB 초기화]:** 수업 파일의 정의(구조·데이터)로 DB를 지우고 다시 만든다. 초기화는 확인을 받는다. ClassTime이 만들지 않은 같은 이름 DB는 C3와 같이 따로 확인을 받는다. 교사가 구조 확인을 하지 않은 문제는 버튼을 숨기고 안내한다. DB 정의는 열린 수업에서 주 프로세스가 직접 읽고, 화면이 보낸 엔진·DB 이름은 쓰지 않는다.
- **콘솔에서 쓸 수 있는 문:**
  - 허용: `SELECT`, `WITH`, `INSERT`, `UPDATE`, `DELETE`, `TRUNCATE TABLE`, 테이블·뷰·인덱스의 `CREATE/ALTER/DROP`. SQL Server는 `DECLARE`, `SET @`, `PRINT`, `MERGE`도 쓸 수 있고, MySQL은 `SHOW TABLES/COLUMNS/CREATE TABLE`, `DESC`, `EXPLAIN`, `REPLACE`도 쓸 수 있다. `information_schema`(SQL Server는 `sys`도)는 읽을 수 있다.
  - 막음: `USE`, DB 생성·삭제, 트랜잭션 문, `EXEC`·`xp_`, 파일 읽기·쓰기, 계정·권한, 프로시저·트리거, 다른 DB의 개체.
  - 콘솔은 대회 관리자 계정으로 실행되므로, 이 문제의 DB 밖으로 나가지 못하게 했다. 다른 DB는 학생이 SSMS·Workbench로 직접 다룬다.
- **실행 방식:**
  - SQL Server는 문마다 배치로 실행하고 `StatementCompleted`로 문마다 적용된 행 수를 받는다. 스크립트에 `DECLARE`가 있으면 변수가 배치 안에서만 살아 있으므로 SSMS처럼 `GO` 단위로 실행한다.
  - MySQL은 문마다 다음 줄에 `SELECT ROW_COUNT()` 표시를 넣어 결과를 문별로 나눈다. `mysql --xml`은 빈 결과의 열 이름을 내보내지 않으므로 그 문만 한 번 더 실행해 열 이름을 읽는다.
  - 각 문은 바로 적용된다(자동 커밋). 실패한 문 앞의 결과는 그대로 남겨 보여 준다. 실행 시간은 60초로 제한한다.
- **함께 고친 것:** C3 정의 쿼리 검사의 "다른 DB 개체" 판정이 `학생 s JOIN 학과 d ON d.학과코드`를 `DB.개체`로 잘못 읽었다. 따옴표 없는 이름에 공백을 허용하지 않게 하고, `ON` 다음 이름은 `CREATE INDEX … ON`에서만 검사하도록 고쳤다.
- **검증(이 PC):** 자동 테스트로 MySQL 8.0.16과 SQL Server 2022 Express에서 다음을 확인했다. 실행 후 테스트 DB가 남지 않았다.
  - [DB 만들기] → 탐색기(외래키·행 수) → 테이블 보기(NULL)
  - 콘솔에서 UPDATE·DELETE·INSERT·JOIN 실행, 빈 결과의 열 이름, 외래키 위반을 3번째 줄로 표시
  - [DB 초기화] 후 원래 데이터로 돌아옴
  - 실제 학생 앱(MySQL): 프로필 → 수업 → DB 탭 → [DB 만들기](학과 2행, 학생 3행) → 테이블 보기 → 콘솔에서 수정·JOIN·외래키 오류(줄 6) → [DB 초기화] → `USE mysql; SELECT * FROM mysql.user` 차단 안내
  - 전체 테스트 231개 중 225개 통과, 실패 0개, 6개 건너뜀
- **아직 확인하지 않음:** 실제 학생 앱에서 SQL Server 문제의 화면(대회 계정 `sa`로 접속해야 해서 자동 테스트에서 Windows 인증으로 대신 확인함), 결과 표를 직접 고치는 편집, 실행 중 쿼리 취소(지금은 60초 제한만 있음).

## 5. DB 환경 점검 (MSSQL·MySQL)

학생이 DB 문제를 처음 열 때, 그리고 앱 설정 › 실행 환경 › **대회 DB 점검**에서 실행한다. 항목마다 통과/실패와 **고치는 방법**(SSMS 메뉴 경로)을 보여 준다.

### 5.1 MSSQL (대회 기준)
| 점검 | 방법(로그인 없이 가능한 것을 우선) | 실패 시 안내 |
|---|---|---|
| 설치·인스턴스 | 레지스트리 `Instance Names\SQL`에 `SQLEXPRESS`, 버전 16.x | 설치 파일 위치 안내 |
| 서비스 | `MSSQL$SQLEXPRESS` 실행 중·자동 시작 | 서비스 시작 |
| 혼합 인증 | Windows 인증 연결로 `SERVERPROPERTY('IsIntegratedSecurityOnly') = 0`. 레지스트리 `LoginMode = 2`인데 서버 값이 1이면 "서비스 재시작 필요" | `.\sqlexpress` › 속성 › 보안 › SQL Server 및 Windows 인증 모드 |
| `sa` 사용 | `sys.server_principals.is_disabled = 0`, `LOGINPROPERTY('sa','IsLocked') = 0` | 보안 › 로그인 › sa › 속성 › 상태 › 로그인: 사용 |
| `sa` 암호 | `PWDCOMPARE(N'1234', password_hash) = 1` (`sa`로 로그인하지 않고 확인) | sa › 속성 › 암호 1234 |
| 실제 접속 | 마지막으로 `sa/1234` SQL 인증 접속을 한 번 해 본다 | 위 항목 다시 확인 |

Windows 인증 점검은 현재 Windows 사용자가 sysadmin이어야 한다(설치한 사용자는 보통 sysadmin). 아니면 "실제 접속" 항목만으로 판정한다. 이 PC에서는 위 항목을 모두 통과했다(§1).

**자동 설정은 하지 않는다(D6).** 학생이 대회장에서 설치·설정 과정을 스스로 할 수 있어야 하므로, ClassTime은 점검과 **글로 된 설정 방법**만 제공한다. 앱 설정 › 대회 DB 환경의 "설정 방법 보기"에 설치부터 확인까지 단계별 절차가 있다(`src/shared/db-setup-guide.mjs`). 실패한 항목에는 해당 단계를 바로 안내한다.

### 5.2 MySQL (대회 기준)
| 점검 | 방법 |
|---|---|
| 설치·버전 | 서비스(`MySQL80` 등)의 `mysqld.exe --version` → 8.0.x |
| 서비스·포트 | 실행 중, `localhost:3306` 수신. 접속 직후 서버 인사 패킷의 버전 |
| 계정 | `root/1234` 접속(MySQL은 Windows 인증이 없으므로 실제 접속으로 확인) |

### 5.3 C1 구현 메모 (2026-12-02)
- 구현 위치: `core/db/env-check.cjs`, IPC `dbcheck:run`(`electron/main.cjs`), 화면 `src/shared/db-check.mjs`(앱 설정 › 대회 DB 환경), 테스트 `tests/db-env-check.test.cjs`.
- MSSQL: Windows PowerShell 5.1의 `System.Data.SqlClient`로 점검한다(설치나 빌드 없이 모든 Windows 10/11에서 동작). 레지스트리·서비스·Windows 인증 조회를 거쳐 마지막에 대회 계정으로 한 번 접속한다. 계정과 암호는 스크립트 본문이 아니라 환경 변수로 넘기고, `PWDCOMPARE`는 SQL 매개변수로만 비교한다.
- MySQL: 서비스(`mysqld` 경로)와 `--version` → 포트의 서버 인사 패킷(로그인 없음) → 같은 폴더의 `mysql.exe`로 실제 접속(`MYSQL_PWD` 환경 변수, 명령줄에 암호를 쓰지 않음).
- 점검 버튼을 누를 때마다 실제 접속은 한 번만 시도한다. 반복해 시도하지 않으므로, 암호 정책이 걸린 계정이 잠길 위험을 줄인다.
- 이 PC 검증: 틀린 암호로 점검했을 때 설치·버전·서비스·인증 모드·`sa` 사용·포트는 통과하고, 암호·로그인 항목만 18456·1045로 실패하며 고치는 방법이 표시됨을 확인했다. 실제 대회 암호로 누르는 점검(통과 화면)은 사용자가 앱에서 직접 확인한다.
- 아직 없음: 문제별 계정·인스턴스 설정(C2에서 문제 옵션과 함께).

---

## 6. 실행·격리

이 PC에서 직접 시험한 결과(2026-12-02, 실제 계정으로 로그인하지 않음):

| | 그냥 실행 | AppContainer(R2 격리) | Low Integrity |
|---|---|---|---|
| Swing / WinForms 창 | ✅ | ✅ | ✅ |
| MySQL `localhost:3306` | ✅ | ❌ (localhost 연결 차단) | ✅ |
| MSSQL `.\SQLEXPRESS` | ✅ | ❌ (`SqlConnection` 초기화 실패) | ❌ 오류 26 (Shared Memory 차단 → SQL Browser 꺼짐) |
| 사용자 파일 쓰기 | 가능 | 차단 | 차단 |

- **대회 과정 실행 모드:** ClassTime이 직접 실행하는 경우(채점, [실행] 버튼)에는 **Low Integrity + Job Object**(메모리·프로세스 수·시간 제한)를 기본으로 쓴다. 사용자 파일 쓰기는 막지만, **읽기와 인터넷은 막지 못한다.** 기초 과정의 AppContainer보다 약하다는 점을 화면과 문서에 표시한다.
- **MSSQL:** Low Integrity에서는 Shared Memory 접속이 막힌다. 대안은 둘이다.
  1. TCP/IP와 SQL Browser를 켠다. 연결 문자열은 그대로 두고 Low Integrity로 실행할 수 있을 것으로 보지만 **아직 검증하지 않았다.** 대회 PC 설정과 달라진다.
  2. C# DB 문제의 채점 실행만 일반 권한 + Job Object로 한다(파일 쓰기 보호 없음).
  - 외부 IDE 문제에서는 학생이 어차피 VS에서 F5로 같은 코드를 일반 권한으로 실행하므로, 2번이 실제 위험을 크게 늘리지는 않는다. **2번을 기본으로 하고, 1번은 학교가 원할 때 고르는 선택 사항**으로 둔다.
- 기초 과정(콘솔, DB 없음)은 지금처럼 AppContainer 격리를 쓴다.

---

## 7. 채점

| 방식 | 내용 |
|---|---|
| 출력 비교 | 기존 콘솔 채점(콘솔 출력이 있는 문제) |
| DB 상태 검사 | 테스트마다 DB를 새로 만든다 → 학생 프로그램이나 검사 코드를 실행한다 → 교사의 검사 쿼리 결과를 기대값과 비교한다(INSERT·UPDATE·DELETE 문제) |
| GUI 검사 코드 | 교사가 쓴 검사 코드가 학생 폼을 같은 프로세스에서 띄우고, **컨트롤 이름**(대회 명세의 이름 규칙)으로 찾아 값을 넣고 버튼을 누른다. 그 결과로 컨트롤 값이나 DB 상태를 확인한다. C#은 학생 어셈블리를 참조한 검사 프로그램(리플렉션 + `PerformClick`), Java는 Swing 컴포넌트 이름 + `doClick`(EDT에서 실행) |
| 교사 수동 채점 | 제출된 코드와 실행 화면 캡처를 교사가 보고 점수를 준다(기존 공식 성적 화면) |

빌드: Java는 내장 JDK 대신 대회와 같은 JDK(교사 설정, 툴체인 관리자에서 가져온 JDK 12)로 `javac`를 실행한다. C#은 학생 PC의 Visual Studio에 있는 **MSBuild**(vswhere로 탐색)로 `.csproj`를 빌드한다. 폼 디자이너·리소스·EF 모델을 VS와 똑같이 처리하기 위해서이다.

### 7.1 C5 구현 메모 (2026-12-02): 프로젝트 자동 저장·제출·채점

- **구현 위치:**
  - 폴더 읽기·교사 파일 분리·채점 파일 구성: `core/external-ide/project-sync.cjs`
  - 빌드·실행·DB 검사: `core/external-ide/judge.cjs`
  - 폴더 감시: `electron/project-watch.cjs`
  - 학습 기록: `core/learning.cjs`(`session.projects`, `solutionFiles`, `applyProjectScan`)
  - 제출: `core/submission.cjs`(`project/<문제 ID>.json`)
  - 재채점: `core/gradebook.cjs`(`verifySubmission`의 `judgeExternal`·`databaseFor`)
  - IPC: `student:project`, 이벤트 `student:project-sync`
  - 실행 도우미: `native/ClassTimeSandbox.cs`의 `isolation`
  - 테스트: `tests/external-grading.test.cjs`
- **프로젝트 폴더가 기준이다:**
  - IDE가 저장하면 ClassTime이 파일 변경을 모아 약 0.4초 뒤 읽는다. 편집 중 감시 이벤트를 놓친 경우에도 약 5초 간격으로 다시 확인한다. IDE에서 아직 저장하지 않은 입력은 IDE 안에만 있다.
  - 교사 파일(Eclipse `src/<경로>`, VS `<프로젝트>/<경로>`)은 학습 코드에, 학생이 추가한 파일(폼, DAO, `.csproj`, `.sln`, `.classpath` 등)은 문제별 프로젝트 스냅샷에 저장한다. BOM·CRLF는 정리해 저장한다.
  - 읽기 전용 교사 파일을 IDE에서 바꾸면 경고하고 원래 내용으로 채점한다. 교사 파일을 지우면 채점에서 빼고 알려 준다.
  - IDE 종료를 확인하면 마지막으로 프로젝트를 읽어 `.classtime`에 저장한다. 저장한 뒤 폴더를 한 번 더 확인하고, 다시 열 때 복원할 수 있는 임시 프로젝트 폴더만 정리한다. 파일을 읽거나 저장하지 못했거나, 제출 대상 외 파일, 읽기 전용 파일의 변경, 로컬 NuGet 패키지가 있으면 프로젝트 폴더를 보관하고 이유를 안내한다. 같은 IDE를 별도 창에서도 실행 중인 경우에는 그 IDE까지 종료해야 최종 저장이 시작될 수 있다.
  - [정답 확인]과 제출은 정리한 프로젝트의 최종 저장본을 사용한다. 폴더를 보관한 프로젝트는 [정답 확인]과 제출 직전에 다시 읽는다. IDE를 다시 열면 마지막 저장본으로 프로젝트를 복원한다.
  - 정답 상태의 소스 해시에 스냅샷이 들어가므로, 추가 파일만 바꿔도 "재확인 필요"가 된다.
- **제외 파일:** `bin`, `obj`, `out`, `.vs`, `.metadata`, `.settings`, `packages`, `.git`과 `.user`·`.suo`. 이미지·DLL·JAR 같은 이진 파일은 제출하지 않고 학생에게 목록을 보여 준다(교사가 연결한 JAR·DLL은 제외). 파일 300개, 파일당 15만 자, 전체 400만 자까지이다.
- **채점 순서(학생 [정답 확인], 교사 [정답 확인], `.classresult` 재채점 모두 같음):**
  1. 스냅샷 + 교사 파일로 임시 폴더에 프로젝트를 다시 만든다. 한 번도 열지 않은 학생은 ClassTime이 만들었을 프로젝트를 쓴다.
  2. 빌드한다.
     - Java: `javac --release <준수 수준> -proc:none`, 교사 JAR, `.classpath`의 소스 폴더. main 클래스는 문제 설정의 main 클래스이고, 없으면 main이 하나인 클래스를 쓴다.
     - C#: MSBuild. 학생 `.csproj`에서 항목(Compile·EmbeddedResource·None·Content·EntityDeploy·Reference)과 일부 속성만 옮긴 새 프로젝트 파일로 빌드한다. Target·Exec·Import·UsingTask는 버린다.
     - NuGet DLL(`..\packages\…`)은 학생 프로젝트의 `packages` 폴더나 사용자 NuGet 캐시에서 찾는다.
  3. 테스트마다 문제 DB를 정의대로 다시 만든다.
  4. 표준 입력을 주고 실행한다(최소 10초). 출력을 비교하고(끌 수 있음), 교사의 DB 검사 쿼리 결과를 기대 결과와 비교한다.
- **DB 검사:**
  - 기대 결과는 SSMS·Workbench 결과 표를 복사한 탭 구분 텍스트이고, 첫 줄이 열 이름이면 무시한다.
  - 숫자는 값으로(`1500` = `1500.00`), 날짜는 형식과 무관하게(`2024-03-01 09:00:00.000` = `2024-03-01 09:00:00`), NULL과 참/거짓(`True` = `1`)도 맞춰 비교한다.
  - 틀리면 첫 차이(행·열·기대값·실제값)와 실제 결과 표를 보여 준다. 학생 피드백 수준이 "자세히"면 결과 표는 숨긴다.
- **실행 격리(§6 결정 적용):**
  - MySQL 문제와 DB 없는 문제는 **Low Integrity + Job Object**로 실행한다. 이 PC에서 사용자 폴더 쓰기가 막히고 작업 폴더 쓰기는 되는 것을 확인했다.
  - SQL Server 문제는 Shared Memory 때문에 **Job Object만** 쓴다(일반 권한). 이것은 교사 PC의 재채점에도 적용된다. 그래서 SQL Server 문제의 재채점은 학생 프로그램을 교사 계정 권한으로 실행한다.
- **채점 환경 오류:** DB 서버 연결·DB 다시 만들기 실패, MSBuild 없음은 학생 책임이 아니므로 확인 횟수를 돌려준다. 빌드 오류는 학생 책임이다.
- **검증(이 PC):**
  - 자동 테스트: Eclipse 프로젝트 + JDK 12.0.2 + Connector/J 8.0.16 + MySQL 8.0.16을 Low Integrity로 채점했다. VS 2026 MSBuild로 빌드한 WinForms 프로젝트(`SqlClient`)를 SQL Server 2022에서 채점했다.
  - 두 경우 모두 학생 확인과 `.classresult` 교사 재채점의 점수·소스 해시가 같았다. 학생 `.csproj`에 넣은 `Exec`는 실행되지 않았다.
  - 실제 학생 앱: 프로젝트 폴더에 파일을 저장하면 상태가 바뀌고(추가 파일 2→3개, `bin` 무시), [정답 확인]이 DB 차이를 보여 준 뒤 수정 후 10점 통과했다. [실행]은 IDE에서 F5로 실행하라고 안내한다.
  - 실제 교사 앱: DB 검사 입력란과 교사 채점 결과를 확인했다.
  - 테스트 DB는 남기지 않았다. 앱 확인은 `--classtime-documents=`(개발용)로 임시 폴더를 써서 사용자 문서 폴더와 Eclipse를 건드리지 않았다.
- **한계·남은 것:**
  - 창(폼)을 띄우는 프로그램은 콘솔 테스트로는 시간 제한으로 끝난다. 화면 테스트(§7.2)로 채점한다.
  - C# 콘솔 입력의 한글(2026-12-02 고침): .NET Framework는 리디렉션된 입력을 콘솔 코드 페이지(이 PC에서 CP949)로 읽어서 "홍길동"이 깨졌다(재현함). 이제 채점이 실행 격리 도우미에 `consoleCodePage: 65001`을 넘기면, 학생 프로그램이 UTF-8로 맞춘 도우미의 창 없는 콘솔을 이어받는다. Low Integrity·Job·AppContainer에서 모두 그대로 받는 것을 확인했다(`tests/windows-sandbox.test.cjs`).
  - 프로젝트 폴더 되돌리기: ClassTime 기록을 폴더에 다시 쓰는 기능은 아직 없다.
  - 실제 Eclipse·Visual Studio 화면에서 저장해 본 흐름은 확인하지 않았다(파일 쓰기로 대신함).

### 7.2 C6 구현 메모 (2026-12-02): 화면(폼) 채점

- **결정(§9 열린 사항 4):** 교사는 코드를 쓰지 않고 **시나리오 표**로 화면 테스트를 만든다. 대회 명세가 컨트롤 이름과 동작으로 쓰여 있어 그대로 옮기기 쉽고, Swing·WinForms에 같은 표를 쓸 수 있다. 코드로 쓰는 검사는 필요해지면 추가한다.
- **구현 위치:**
  - 시나리오 형식·판정·두 하네스 소스: `core/external-ide/gui-harness.cjs`
  - 빌드·실행 연결: `core/external-ide/judge.cjs`
  - 결과 비교(DB 검사와 공용): `core/external-ide/judge-compare.cjs`
  - 스키마(`type: 'gui'`): `core/workspace.cjs`
  - 숨은 데스크톱: `native/ClassTimeSandbox.cs`의 `desktop`
  - 화면: 교사 편집기 `src/shared/gui-scenario.mjs`, 결과 표시 `src/shared/external-ide.mjs`
  - 테스트: `tests/gui-grading.test.cjs`
- **시나리오 표:**
  - 폼 클래스(예: `MemberFrame`, `Form1`)와 단계 목록으로 이루어진다.
  - 단계 동작:
    - **입력·선택:** 텍스트 상자, 콤보·목록 항목, 체크(예/아니오), 표 행 번호(1부터)
    - **클릭:** 버튼, 메뉴
    - **값 확인:** 컨트롤 값. 표(JTable·DataGridView)는 결과 표를 붙여 넣고 DB 검사와 같은 규칙으로 비교한다.
    - **메시지 확인:** 직전 메시지 확인 이후에 뜬 메시지 상자에 그 글자가 들어 있는지 본다.
    - **대화 상자 응답:** 이후 메시지 상자에 누를 버튼(예/아니오/확인/취소)이나 입력 상자에 넣을 글자를 정한다. 기본은 확인·예이다.
  - 컨트롤은 명세의 변수 이름으로 찾는다(Java: 필드 이름, 없으면 `setName`; C#: `Name`, 없으면 필드). `텍스트:등록`처럼 쓰면 버튼·레이블의 글자로 찾는다.
  - DB 검사 쿼리를 붙이면 시나리오 뒤에 확인한다. 테스트마다 DB를 정의대로 다시 만든다(C5와 같음).
  - 편집 중에는 빈 칸도 저장된다. 폼 클래스나 컨트롤 이름이 빈 테스트는 채점할 때 "교사가 아직 완성하지 않음"(채점 환경 오류, 학생 확인 횟수 복구)으로 처리한다.
- **하네스(학생 프로그램 안에서 실행):**
  - Java: `classtime.gui.GuiCheck`를 학생 클래스와 함께 javac로 컴파일한다. 이벤트 스레드에서 폼을 만들고 단계를 실행한다. 핸들러가 띄운 JOptionPane은 이벤트 스레드를 막으므로, 바깥 스레드가 열린 창을 살펴 메시지를 읽고 `setValue`로 닫는다. WindowBuilder의 "Application Window"처럼 창이 필드(`frame`)인 클래스도 연다.
  - C#: `ClassTimeGui.exe`를 Windows에 들어 있는 .NET Framework 4 `csc`(C# 5)로 컴파일한다. 학생 `.exe`를 불러와 폼을 `Application.Run`으로 띄우고, `Shown` 뒤에 UI 스레드에서 단계를 실행한다(`PerformClick`, DataGridView 행 선택은 `OnCellClick`까지). MessageBox(`#32770`)는 감시 스레드가 글자를 읽고 버튼을 누른다. 학생의 `App.config`를 하네스 설정으로 복사해 연결 문자열·EF 설정이 그대로 쓰인다.
  - 출력은 `@@CT` 줄(단계 결과, 읽은 값, 메시지)로 보내고 판정은 ClassTime이 한다. 시나리오마다 새 프로세스를 쓰고, 단계 하나는 15초, 시나리오 전체는 40초까지 기다린다.
- **실행 격리:** C5와 같다. MySQL·DB 없는 문제는 Low Integrity + Job Object, SQL Server 문제는 Job Object만 쓴다. 여기에 실행 도우미가 새 데스크톱을 만들어 그 위에서 실행한다. 창과 메시지 상자가 사용자 화면에 나타나지 않는다. 이 PC에서 확인했다(기본 `Default`, 화면 테스트 `ClassTime-<id>`).
- **검증(이 PC):**
  - 자동 테스트: 대회형 "회원 관리" 예제로 확인했다.
    - 흐름: 이름 없이 등록 → 경고 메시지 → 등록 → "등록되었습니다." → 회원 수·표 갱신 → DB 확인. 두 번째 테스트는 행 선택 → 삭제 확인 "아니오" → 그대로 → "예" → 삭제.
    - Swing(JDK 12, Connector/J 8.0.16, MySQL 8.0.16)과 WinForms(VS 2026 MSBuild, .NET Framework 4.7.2, SQL Server 2022) 양쪽 모두 학생 확인 10점, `.classresult` 교사 재채점 10점이었다.
    - 다른 메시지를 띄우는 답안은 그 "메시지 확인" 단계 하나만 실패했다.
  - 실제 학생 앱: 시작 코드는 단계마다 "컨트롤을 찾지 못했습니다"로 실패하고, IDE 폴더에 폼을 저장한 뒤 8단계와 DB 검사가 모두 통과했다(10점).
  - 실제 교사 앱: 시나리오 편집기 표시, 빈 화면 테스트 추가 후 자동 저장을 확인했다.
  - 전체 테스트 247개 중 241개 통과, 실패 0개, 6개 건너뜀. 테스트 DB와 프로세스는 남기지 않았다.
- **한계·남은 것:**
  - 학생이 만든 다른 폼을 `ShowDialog`로 띄우는 흐름(예: 로그인 → 메인 폼), 마우스 더블클릭·키 입력 이벤트에만 반응하는 코드, 생성자에 인수가 필요한 폼은 지원하지 않는다.
  - Java 표 행 선택은 선택 변경 이벤트만 일어난다(마우스 클릭 리스너는 호출되지 않음).
  - 화면 캡처(교사 수동 채점용)는 아직 없다.
  - 실제 Eclipse·Visual Studio에서 디자이너로 만든 폼으로는 확인하지 않았다(같은 형식의 코드를 직접 작성해 확인함).

---

## 8. 단계

| 단계 | 내용 | 완료 기준 |
|---|---|---|
| C1 | DB 환경 점검(§5) + 앱 설정 화면 | 이 PC에서 MSSQL·MySQL 점검 통과. 설정을 하나씩 틀리게 한 VM에서 각 실패 항목과 안내가 맞게 나옴 |
| C2 | 문제 옵션 "외부 IDE로 풀이 허용"(§2) + 프로젝트 생성 | 생성된 프로젝트가 Eclipse 2020-12·VS에서 열리고 빌드·실행됨 |
| C3 | 교사 DB 정의·표 편집기·엑셀 붙여넣기·`.xlsx`(§4) | 기본키·외래키 위반 셀 표시, 패키지에서 같은 DB가 다시 만들어짐 |
| C4 | 학생 DB 탐색기·쿼리 콘솔·DB 초기화 | 대회 예제 DB로 조회·수정·초기화 |
| C5 | 파일 감시·자동 저장·제출, 채점(출력·DB 상태) | 외부 IDE로 푼 결과가 `.classresult`로 제출되고 교사 재채점과 일치 |
| C6 | GUI 검사 코드(§7) | 대회 예제 문제 하나를 Swing·WinForms 양쪽에서 자동 채점 |

R3(대화형 실행 세션)와는 독립적이다. C1·C2부터 진행할 수 있다.

## 9. 열린 사항

1. EF6 오프라인 패키지: 인터넷이 없는 대회 PC에서 VS의 EF 마법사가 쓸 EntityFramework 6 패키지를 어떻게 제공할지(로컬 NuGet 원본 또는 VS 기본 캐시).
2. Eclipse 위치 감지: 대회 설치 방식(Eclipse Installer)은 설치 경로가 일정하지 않다. 처음 한 번 사용자가 지정하는 방식이 현실적이다.
3. MSSQL Low Integrity 접속(§6 대안 1)을 검증할지: 이 PC의 SQL Server 설정 변경과 서비스 재시작이 필요하다.
4. ~~GUI 검사 코드의 작성 도구~~ → C6에서 시나리오 표로 정함(§7.2). 코드로 쓰는 검사는 필요해지면 추가한다.

### 교사용 완성 코드와 예상 출력

외부 IDE를 사용하는 Java/C# 문제에서도 [채점 테스트]의 완성 코드 편집기를 제공합니다. 시작 파일이 없는 경우 기본 소스 파일을 명시적으로 가져온 후 완성 코드를 작성할 수 있습니다. 교사 전용 완성 코드는 시작 파일과 별도로 보관하며 학생용 배포 파일에는 포함되지 않습니다. 콘솔 테스트의 예상 출력 자동 채우기는 동일한 외부 IDE 채점 프로젝트를 임시로 구성해 실행 결과를 사용합니다. 화면 테스트의 기대 동작·DB 검사 쿼리 및 기대 결과는 기존 방식으로 지정합니다. 외부 IDE 미리보기 프로젝트의 채점은 별도로 유지하며, 미리보기 폴더에서만 추가한 파일은 완성 코드 편집기에 자동으로 가져오지 않습니다.

### 프로젝트 유형 및 탐색기

새 C# 문제는 콘솔(Exe) 또는 화면(WinExe) 프로젝트를 선택합니다. 콘솔은 Program.cs만, 화면은 Program.cs·Form1.cs·Form1.Designer.cs·Form1.resx·App.config·Properties/AssemblyInfo.cs를 기본 생성합니다. 화면 프로젝트는 Visual Studio 풀이를 기본으로 활성화합니다. 기존 외부 IDE 문제는 유형 미지정 시 기존 화면 프로젝트 템플릿을 유지합니다. 명시적 유형의 프로젝트는 등록된 파일이 있는 경우 그 목록을 기준으로 생성합니다. 기존 프로젝트 유형 변경은 소스 자동 변환을 하지 않습니다.

교사와 학생의 프로젝트 탐색기는 상대 경로로 트리를 구성하고, C# 폼의 디자이너/리소스 파일을 폼 아래 묶습니다. 교사는 폴더·Java 패키지·클래스·파일·C# 폼을 추가하고, 파일 경로 변경/삭제 및 빈 폴더 삭제를 할 수 있습니다. Java 패키지는 소스 루트 기준 경로로 저장하며 클래스 생성 시 package 문을 포함합니다. 폴더는 workspace의 선택적 projectFolders 필드로 저장되고 외부 IDE 프로젝트에도 생성됩니다. 파일 탭은 열린 파일만 표시하며 닫아도 원본이 삭제되지 않습니다. 학생은 기존 제출 규칙대로 배포된 파일 및 외부 IDE 동기화 파일을 읽고 편집합니다. 교사와 학생의 임의 프로젝트 구조 변경 권한은 구분합니다.

후속 범위: 패키지/폴더 이동 및 참조 자동 리팩터링, 학생 내장 편집기 임의 파일 생성/삭제와 제출 형식 확장, 의존성 트리 고도화. 실제 Visual Studio/Eclipse 및 GUI/DB/외부 패키지 통합 검증이 필요합니다.

문제 추가 창에서 Java 일반 콘솔 또는 Swing 화면 앱, C# .NET SDK 콘솔 또는 .NET Framework 콘솔/Windows Forms 앱을 선택합니다. Java Swing은 app/Main.java(진입점 app.Main)와 ui/MainFrame.java를 저장하며 Eclipse 프로젝트 생성 시 src/ 아래에 배치합니다. .NET Framework 프로젝트는 4.7.2/4.8/4.8.1을 선택할 수 있습니다. 화면 앱과 .NET Framework 콘솔은 외부 IDE를 기본 활성화합니다. 현대 .NET SDK 기반 Windows Forms, WPF, ASP.NET 등은 현재 채점 경로가 검증되지 않았으므로 제공하지 않습니다.

ClassTime 자체 시각적 폼 디자이너는 개발 범위에서 제외합니다. 화면 배치는 Visual Studio의 폼 디자이너 또는 Eclipse WindowBuilder에서 진행하며 ClassTime은 소스 편집과 프로젝트 관리 및 채점을 담당합니다.
