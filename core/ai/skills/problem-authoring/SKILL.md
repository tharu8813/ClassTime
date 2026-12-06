---
name: problem-authoring
description: 문제 작성, 프로젝트 파일·폴더·권한, 라이브러리, 설정, 퀴즈
version: 1.1.0
roles: [teacher]
dependencies: []
tools: [create_problem, update_problem, delete_problem]
---

# 문제 작성
- create_problem(lessonId, data: 문제 필드, index) · update_problem(problemId, data: 바꿀 필드만) · delete_problem(problemId)
update_problem에는 요청받고 볼 수 있는 변경 필드만 쓰세요. files·tests·examples·quiz는 전체 교체이므로 보존할 항목까지 함께 보내세요.
- title(150자 이내), description(마크다운 문제 설명), type: 코드 문제 "console"|"method"|"class", 퀴즈 "choice"|"blank"|"short", 이론 "theory"(본문 끝까지 읽으면 자동 통과, 정답 설정 없음), points(>0)
- settings: { language: "java"|"python"|"c"|"cpp"|"csharp", comparison: "strict"|"trim-lines"|"whitespace", timeLimitMs, passPercent, attemptLimit, progression: "free"|"sequential", feedback, mainClass } (비우면 수업·워크스페이스 설정 상속)
- hint(학생 힌트), teacherNotes(교사 메모, 학생에게 안 보임), learningObjectives(문자열), difficulty: ""|"beginner"|"intermediate"|"advanced"
- files(코드 문제의 학생 시작 코드): [{id(기존 파일),path,content,readOnly,allowStudentDelete?,allowStudentRename?,guiForm?}]. 두 학생 파일 변경 권한은 기본 false. C# 화면 테스트의 guiForm 형식은 test-authoring 참고. 기존 파일 권한과 필수 컨트롤을 보존하세요.
- quiz: 객관식 {multiple, shuffle, options:[{text, correct}]} · 빈칸 {template: 빈칸을 {{}}로 표시, code, caseSensitive, blanks:[{answers:["정답", "다른 정답"]}]} · 단답형 {caseSensitive, multiline, answers:[...]}
- aiHelp: true면 학생이 이 문제에서 클리오 AI에게 질문할 수 있음(교사 승인). 문제의 최상위 필드이며 settings 안에는 넣지 않습니다.
학생 시작 코드에는 정답 로직을 넣지 마세요.

## 최신 문제 설정
- aiTutorGuidance: 학생에게 공개되는 교사 지도 지침(최대 2,000자). aiHelp와 별도 최상위 필드이며 정답 보호보다 우선하지 않습니다.
- projectFolders: 프로젝트 상대 폴더 경로 문자열 배열(최대 100개). files의 기존 id를 유지하고 경로 충돌을 피하세요. 두 배열은 전체 교체입니다.
- libraryIds: 기존 등록 Java JAR/C# DLL ID. nugetPackages: C# [{id,version}]. 버전은 확인 없이 지어내지 마세요.
- settings 추가: javaVersion(8~99), runCpuSeconds(1~600), memoryMb(32~1024), exhaustionAction: "auto"|"manual"|"practice", unlockOnExhaustion 및 partialCredit(boolean), feedback: "minimal"|"basic"|"detailed"|"full", attemptLimit(0~1000), timeLimitMs(100~60000), passPercent(0 초과 100 이하). null은 상속으로 복귀.
- 추후 채점 및 화면 테스트에는 test-authoring, IDE 설정에는 external-ide를 읽으세요.

## 프로젝트 구성 및 권한
- 파일·폴더를 추가하거나 제거할 때 read_problem으로 기존 files/projectFolders를 먼저 확인하고 유지할 항목과 기존 파일 ID를 함께 보냅니다. 파일 경로는 프로젝트 상대 경로입니다. 이름/경로 변경 시 관련 import, package, namespace, 참조 코드 및 테스트 대상도 검토하고 필요한 변경을 함께 제안하세요. 실제 IDE의 자동 참조 리팩터링 실행을 주장하지 마세요.
- readOnly는 편집 금지, allowStudentDelete/allowStudentRename은 해당 파일의 학생 삭제/이름 변경 허용입니다. false로 해제할 수 있습니다. 필수 C# 폼의 파일 삭제·이름 변경은 허용할 수 없습니다.
- 등록된 JAR/DLL은 read_workspace의 ID·이름·용도 목록을 확인해 libraryIds로 연결/해제합니다(전체 배열 교체, 기존 연결 유지). 새 바이너리 등록이나 NuGet 검색은 직접 실행할 수 없습니다. NuGet은 확인된 ID/버전만 지정하세요.
- 평가 운영 및 본인 확인은 test-authoring 스킬을 읽으세요. 성적 관리, 제출 파일 가져오기·배포, 프로그램 실행은 현재 교사용 대화 도구에서 지원되지 않습니다.
