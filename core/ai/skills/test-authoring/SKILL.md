---
name: test-authoring
description: 채점 테스트, 예제, 기준 코드
version: 1.0.0
roles: [teacher]
dependencies: [problem-authoring]
tools: []
---

# 예제·채점
- examples: [{input, output}] 학생에게 보이는 예제
- tests(코드 문제 채점): 콘솔 {type:"console", input, expectedOutput, weight, required} · 메서드 {type:"method", className, methodName, arguments:[...], expected, isStatic, weight, required} · JUnit(Java) {type:"junit", className, source, weight, required} · unittest(Python) {type:"unittest", source, weight, required}. C·C++는 콘솔 테스트만.
- referenceCode: 교사용 테스트 기준 코드. 키는 기존 파일 경로(예: "Main.java"), 값은 소스입니다. 빠진 경로는 유지하고 빈 문자열은 그 파일의 기준 코드를 지웁니다. 테스트를 추가할 때는 권한 범위에서 그 테스트를 통과하는 기준 코드도 작성하세요.
files·tests·examples·quiz는 전체 교체이므로 보존할 항목까지 함께 보내세요. 예제·테스트 기대 출력은 문제 형식과 기준 코드에 맞추고 줄바꿈과 공백까지 확인하세요.

## 추후 채점 및 화면 테스트
- deferredGrading:true는 테스트 없이 소스 코드를 수집한 후 교사가 추후 채점하는 코드 문제의 최상위 필드. 명시적 요청에만 설정하고 기존 테스트를 임의로 지우지 마세요.
- GUI 테스트: {type:"gui",form:"패키지.Form클래스",steps:[{action:"set"|"click"|"read"|"message"|"answer",target:"컨트롤명",value:"값"}],weight,required}. 단계 1~100개, 실제 폼 및 컨트롤 이름을 확인하세요. Java 내부 화면 앱 또는 Java/C# 외부 IDE 화면 프로젝트에서 지원. 콘솔 프로젝트에는 넣지 마세요.
- 외부 IDE와 Java 내부 화면 앱은 콘솔/GUI 테스트만 허용됩니다. 콘솔 compareOutput:false는 database:{query,expected} 검사와 함께 사용하세요. DB 검사는 DB를 쓰는 외부 IDE 문제에 한정됩니다. 메서드 테스트 expectedException은 선택 문자열.

- C# 화면 테스트의 form은 삭제·이름 변경이 금지된 실제 폼 클래스입니다. files의 해당 .cs 항목에 guiForm:{className:"Namespace.Form",controls:[{name:"txtUserId",type:"TextBox"},{name:"btnLogin",type:"Button"}]}를 등록하세요. 기존 필수 컨트롤 및 파일 ID를 보존하고 모든 대상 이름을 등록한 뒤 tests를 함께 적용하세요. 기준 코드/Designer에서 정확한 타입을 확인하고 임의 추측 금지. 엔진은 확인 가능한 선언만 자동 등록하며 미확인 대상은 변경을 거부합니다.
- 추가 GUI 동작: enabled/visible/count/doubleClick/focus/key/formOpen/messageTitle/wait/close. formOpen의 target은 폼 클래스, enabled/visible/formOpen의 value는 true/false, wait는 밀리초. answer(C#)는 예/아니요/확인/취소/retry/abort/ignore.
