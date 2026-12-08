# ClassTime 2.0 온라인 채점 아키텍처 설계 (Phase 6)

> 상태: **설계 확정** (2026-12-09) · 관련 기준: [BACKEND_ARCHITECTURE.md](BACKEND_ARCHITECTURE.md) · [SHARED_ENGINE.md](../SHARED_ENGINE.md) · [RUNTIME_DESIGN.md](../RUNTIME_DESIGN.md)
> 대상: Phase 6A(백엔드), Phase 6B(Student), Phase 6C(Editor), Phase 6D(무결성·보안 검증), Phase 6E(통합·E2E)

---

## 1. 기존 로컬 실행·채점 엔진 분석

ClassTime 데스크톱은 학생용과 교사용이 **단일 공통 실행·채점 엔진(`core/`)**을 공유한다.

### 1.1 핵심 모듈 및 재사용 가능 범위
- `core/runtime/problem-execution.cjs`
  - `executeProblem({ workspace, problem, files, settings, toolchains, signal, checking, input, runners })`: 내장 실행·정답 확인의 단일 진입점. 퀴즈(`choice`, `blank`, `short`, `theory`)는 `gradeQuiz`로 분기하고, 코드 문제는 `workspace.libraries`를 `problem.libraryIds`로 필터링해 `runners.judge` 또는 `runners.runProblem`을 호출한다.
  - `executeLearningProblem(options)`: 예외를 `{ passed: false, score: null, infrastructure: true, details: [], error }`로 변환해 인프라 오류 시 학생 확인 횟수를 환불한다.
- `core/runtime/judge.cjs`
  - `judge(options, { batch, judgeGui })`, `runProblem(options, { batch, judgeGui })`, `supportsGrading(language)`: `assertOfficialRuntime(toolchains, language)` 검사 후 Java Swing(`judgeInternalSwing`), Java(`judgeJava`), Python/C#/C/C++(`judgeBatch`)로 분기한다.
- `core/learning.cjs`
  - 순수 상태 전이 엔진(`sources`, `solutionFiles`, `beginAttempt`, `finishAttempt`, `updateSession`, `keepCharges`, `feedback`). 파일 I/O 없이 `.classtime` 세션 상태와 문제별 코드/시도/충돌/아카이브를 관리한다.
- `core/gradebook.cjs`
  - `verifySubmission(submission, authority, options)`: 교사용 공식 채점 진입점. `{ id, manifest, session }`과 교사의 원본 `authority` 워크스페이스를 받아 `sourceEdits`·`studentProject`·`readOnly` 파일 무결성을 검증하고, 퀴즈(`gradeQuiz`)·내장 코드(`judge`)·외부 IDE(`judgeExternal`)·DB(`captureDbEvidence`)를 실행해 `{ status: 'verified'|'unavailable'|'pending-verification', score, problems[], scoreBreakdown }`을 반환한다.
  - `Gradebook` 클래스: `.classworkspace` SQLite의 `students`, `submissions`, `verifications`, `approvals` 관리 및 성적표 CSV 내보내기.
- `core/official-security.cjs`
  - `withOfficialGrading(task, { confirmLimitedExternal, withOfficialDatabase })`: `AsyncLocalStorage` 기반 공식 채점 보안 컨텍스트.
  - `assertOfficialRuntime`, `assertOfficialIsolation`, `withExternalGrading`, `assertOfficialDatabaseConnection`, `assertHostProcess`.

### 1.2 지원 언어·프로젝트 유형
| 분류 | 지원 대상 | 실행/채점 방식 | 비고 |
|---|---|---|---|
| **Tier 1 언어** | Java (Temurin JDK 17/21/25), Python (CPython 3.12–3.15), C# (.NET 10 Roslyn `csc.dll`) | 콘솔, 메서드/함수, JUnit, `unittest`, Java 내부 Swing GUI | `%LOCALAPPDATA%\ClassTime\toolchains` 내장 툴체인 |
| **Tier 2 언어** | C, C++ (WinLibs MinGW-w64 GCC 16.2.0 UCRT) | 콘솔 테스트 | 메서드/단위 테스트 제외 |
| **비코드 퀴즈** | `choice`, `blank`, `short`, `theory` | `core/quiz.cjs` 순수 JS 채점 | 샌드박스 불필요, 즉시 채점 |
| **다중 파일 프로젝트** | 모든 5개 언어 + 학생 파일/폴더 생성(문제당 최대 100개) | 작업 폴더 내 로컬 import/`#include`/패키지 지원 | `allowStudentCreateFile`/`Rename`/`Delete` 정책 반영 |
| **외부 IDE·GUI·DB** | Eclipse(Java/Swing), Visual Studio(C#/WinForms/WPF), `mysql`, `mssql` | `core/external-ide/judge.cjs` + `.csproj` 정화 + 시나리오 하네스 | 제한 격리 승인(`confirmLimitedExternal`) 및 임시 DB 계정 필요 |

---

## 2. 온라인 채점 4가지 방식 비교

| 비교 기준 | (A) 학생 PC 실행·채점 | (B) 교사 PC 다운로드 후 공식 채점 | (C) 클라우드 서버 직접 실행·채점 | (D) **하이브리드 (권장)** |
|---|---|---|---|---|
| **구현 모델** | 학생 PC 결과를 그대로 공식 성적으로 저장 | 학생은 제출만, 교사 PC가 다운로드 후 채점 | Worker/컨테이너가 제출 즉시 서버에서 컴파일·실행 | **학생 PC 학습용 정답 확인 + 교사 PC 로컬 공식 재채점(`teacher_local`) + 서버 원장 보관** |
| **개발·운영 비용** | 매우 낮음 | 낮음 (기존 무료 인프라 내) | **매우 높음** (유료 컨테이너·샌드박스 워커 필수) | **낮음** (기존 Supabase·Workers·R2 무료 한도 내) |
| **부정행위 방지** | **불가** (클라이언트 메모리/네트워크/시계 조작 가능) | 높음 (교사 PC에서 원본 테스트로 재실행) | 높음 (서버 격리 실행) | **높음** (학생 PC 점수 미신뢰, 교사 PC가 최종 공식 채점) |
| **채점 결과 신뢰성** | 낮음 (학생 PC 환경·조작 의존) | **매우 높음** (`withOfficialGrading` + `verifySubmission`) | 높음 (단, Windows GUI/MSBuild는 서버 불가) | **매우 높음** (교사 PC 환경 + 툴체인 버전 기록) |
| **코드 실행 보안** | 학생 PC 내부만 영향 | 교사 PC `ClassTimeSandbox.exe` 격리 실행 | 서버 컨테이너 격리 필요 | 교사 PC `ClassTimeSandbox.exe` 격리 + 비격리 폴백 금지 |
| **언어·GUI 지원 범위** | 전체(로컬 툴체인) | **전체** (Java/Python/C#/C/C++, Swing/WinForms/WPF, DB, 외부 IDE) | 제한적 (Linux 컨테이너에서 WinForms/WPF·SQL Server Express 불가) | **전체 100% 지원** |
| **다수 학생 동시 제출 처리** | 즉시(분산) | 제출 업로드만 서버가 즉시 처리(분산), 교사가 배치 재채점 | 동시 제출 폭주 시 서버 큐·CPU 병목 발생 | **제출 폭주 무관** (R2+DB 업로드만 O(1), 교사는 배치 API로 일괄 채점) |
| **기존 채점 엔진 재사용** | 일부 | **100% 재사용** (`core/gradebook.cjs`) | 0% (리눅스용 실행기·하네스 전면 재작성) | **100% 재사용** (`learning.cjs` + `gradebook.cjs` + `ClassTimeSandbox.exe`) |
| **교사·학생 사용 편의성** | 학생 즉시 점수, 교사 신뢰 불가 | 학생은 제출 후 채점 대기, 교사는 1클릭 일괄 채점 | 학생 즉시 공식 점수 | **학생은 학습 시 즉시 정답 확인 피드백, 교사는 1클릭 일괄 재채점 및 수동 수정/피드백** |

---

## 3. 권장 온라인 채점 아키텍처 (하이브리드)

### 3.1 채점 신뢰 경계 및 흐름
1. **클라우드 인프라 한계**:
   - **Cloudflare Workers**는 V8 Isolate 환경이므로 `javac`, `python`, `csc.dll`, `gcc`, GUI 하네스, DB 드라이버를 직접 실행할 수 없다.
   - **Supabase**는 Postgres 17 + Auth + RLS 데이터 계층이며 코드 실행기가 아니다.
   - **Cloudflare R2**는 불변 파일·매니페스트 저장소다.
2. **학습용 채점 vs 공식 성적의 엄격한 분리**:
   - **학생 PC (`problem_attempts`)**: 기존 `core/learning.cjs` + `core/runtime/problem-execution.cjs`로 학습용 "정답 확인"을 실행하고 `POST /v1/enrollments/{id}/attempts`에 기록한다. `reported_score`는 학습 참고용일 뿐 **`grades` 테이블(공식 성적)에 절대 승격·반영하지 않는다.**
   - **공식 성적 (`grading_runs` + `grades`)**: `private.can_grade_workspace` 권한이 있는 교사/채점자가 ClassTime Editor에서 제출 매니페스트·소스를 내려받아 `withOfficialGrading` + `core/gradebook.cjs` `verifySubmission`으로 재채점한 뒤, `grading_runs(source = 'teacher_local')`, `grading_test_results`, `grades(source = 'verified_run')`을 기록한다. 교사가 직접 수정할 때는 `grades(source = 'manual')`과 필수 사유(`reason`)·감사 로그(`audit_logs`)를 남긴다.
   - **비코드 퀴즈**: 퀴즈 문제도 공식 성적 확정 시 교사 `verifySubmission`이 교사 원본 워크스페이스의 평문 정답과 대조해 `grading_runs(source = 'teacher_local')`을 생성한다(향후 신뢰 서버 채점 `trusted_server` 확장 시 `grading_runs.source` 제약이 이미 준비되어 있으나 Phase 6 범위에서는 구현하지 않는다).

### 3.2 부정행위 방지 및 공개/비공개 테스트 격리
- **비공개 테스트·정답 유출 차단**:
  - Phase 5에서 확정한 `publication_student`(공개 테스트·공개 자료만 포함) vs `publication_private`(참조 답안, 비공개 자료, `officialOnly` 테스트 포함) 분리를 그대로 유지한다.
  - 학생 API(`GET /v1/enrollments/{id}/submissions`, `GET .../submissions/{subId}`)는 `grading_test_results.visibility = 'hidden'` 행을 DB RPC 단계에서 필터링해 **절대 반환하지 않는다**.
  - R2 객체 조회(`api.get_storage_object_for_actor`)는 학생에게 `private_material`, `test`, `publication_private`, `grading` 목적 객체 접근을 차단한다.
- **제출본 변조 방지 및 사후 수정 분리**:
  - `submissions`와 `grades`는 DB 권한 레벨에서 `UPDATE`/`DELETE`가 회수된 **추가 전용(append-only)** 테이블이다.
  - 제출 시점의 코드와 다중 파일 구조는 불변 R2 매니페스트(`manifest_object_key`, `manifest_sha256`)와 `storage_object_dependencies`로 봉인(`z_guard_manifest_scope` 트리거가 참조 이후 자식 목록 변경 차단)된다.
  - 학생이 제출 후 코드를 수정하면 `student_progress.draft_object_key`만 갱신되며, 이미 제출된 `submissions`와 완전히 분리된다.
  - 마감 판정은 클라이언트 시계를 신뢰하지 않고 DB 트리거(`private.guard_learning_record`)의 서버 `now()` 기준으로만 수행한다.

---

## 4. 교사 PC 실행 격리 및 자원 제한 검토 (`native/ClassTimeSandbox.exe`)

교사가 인터넷으로 받은 학생 제출 코드를 로컬 PC에서 실행할 때의 안전성을 `native/ClassTimeSandbox.cs` 및 `core/official-security.cjs` 기준으로 검토한 결과는 다음과 같다.

| 실행 대상 | 격리 수준 | 자원 제한 | 안전성 판단 및 Phase 6 요구사항 |
|---|---|---|---|
| **내장 콘솔/단위/메서드, Eclipse 콘솔** (Java, Python, C#, C, C++) | **Windows AppContainer + Job Object** | 네트워크 완전 차단, 작업 디렉터리+툴체인 읽기/실행 ACL만 허용, 화이트리스트 환경변수, 메모리/프로세스 16개/출력 64KiB/시간(`timeLimitMs`) 제한 | **충분함** — 자동 일괄 재채점 시 별도 확인 없이 안전하게 실행 가능 |
| **Java Swing GUI / Visual Studio C#(WinForms·WPF) / DB(`mysql`, `mssql`)** | **Low Integrity + Job Object** (SQL Server Shared Memory는 Job-only) | 프로세스/메모리/시간 제한, `.csproj` 정화(`sanitizeCsproj`), `javac -proc:none`, 임시 DB 계정(`ct_grade_*`) 강제 | **조건부 충분** — `withExternalGrading`의 `limited = true`에 해당하므로 일괄/단일 재채점 전 **교사의 명시적 확인(`confirmLimitedExternal`)**을 반드시 받아야 함 |
| **비Windows OS 또는 `ClassTimeSandbox.exe` 누락** | – | – | `assertOfficialRuntime`이 비격리 호스트 실행 폴백을 전면 차단하고 `status = 'unavailable'`로 중단함 (유지 필수) |

- **결론**: 기존 `withOfficialGrading` + `ClassTimeSandbox.exe` 격리는 교사 PC 공식 재채점에 충분하다. Phase 6C는 반드시 `withOfficialGrading` 경계를 통과해야 하며, `limited = true` 문제가 포함된 일괄 재채점에서는 IPC 이벤트(`limited-external-confirm`)로 교사 확인을 받은 경우에만 해당 문제를 실행한다.

---

## 5. 향후 서버 직접 실행(`trusted_server`) 도입 대안 및 비용 추정 (참고용)

> **주의**: Phase 6에서는 **클라우드 서버 실행 인프라를 도입·생성·결제하지 않는다.** 아래는 향후 `grading_runs.source = 'trusted_server'` 확장이 필요해질 경우를 대비한 아키텍처 검토 결과다.

| 대안 | 장점 | 한계 | 추정 월 비용 (동시 학생 100~500명 수업 기준) |
|---|---|---|---|
| **Cloudflare Containers** | 기존 Worker와 동일 계정·네트워크 통합, R2 직접 연동 | 언어별 툴체인 이미지 크기, Windows GUI/WinForms 미지원 | 사용량 종량제 (상시 웜 인스턴스 유지 시 월 \$30~\$100+) |
| **Fly.io Machines / AWS Fargate** | 요청당 마이크로VM 기동 가능, 다중 언어 이미지 유연 | Worker와 별도 인증/큐 관리 필요, Windows GUI 미지원 | 월 \$40~\$150+ |
| **Self-hosted Judge0 (VPS/컨테이너)** | 오픈소스 채점 큐·다중 언어 기본 지원 | C# .NET 10/Java Swing/외부 IDE/DB 채점 호환성 부족, 별도 서버 운영 부담 | VPS 2~4대 기준 월 \$40~\$120+ |

- **결정**: 기존 하이브리드 아키텍처로 모든 언어·GUI·외부 IDE·DB 문제를 추가 서버 비용 \$0으로 처리 가능하므로 Phase 6은 하이브리드 방식을 확정한다.
