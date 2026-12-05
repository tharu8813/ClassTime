---
name: test-authoring
description: 채점 테스트, 예제, 기준 코드
---

# 예제·채점
- examples: [{input, output}] 학생에게 보이는 예제
- tests(코드 문제 채점): 콘솔 {type:"console", input, expectedOutput, weight, required} · 메서드 {type:"method", className, methodName, arguments:[...], expected, isStatic, weight, required} · JUnit(Java) {type:"junit", className, source, weight, required} · unittest(Python) {type:"unittest", source, weight, required}. C·C++는 콘솔 테스트만.
- referenceCode: 교사용 테스트 기준 코드. 키는 기존 파일 경로(예: "Main.java"), 값은 소스입니다. 빠진 경로는 유지하고 빈 문자열은 그 파일의 기준 코드를 지웁니다. 테스트를 추가할 때는 권한 범위에서 그 테스트를 통과하는 기준 코드도 작성하세요.
files·tests·examples·quiz는 전체 교체이므로 보존할 항목까지 함께 보내세요. 예제·테스트 기대 출력은 문제 형식과 기준 코드에 맞추고 줄바꿈과 공백까지 확인하세요.
