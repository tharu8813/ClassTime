---
name: code-trace
description: 간단한 정수 코드의 단계별 계산을 시각화합니다.
version: 1.0.0
roles: [student]
dependencies: []
tools: [trace]
---

# 변수 변화 시각화
annotations에 {kind:"trace", file, startLine, endLine, text, note}를 넣으세요. 실제 학생 파일 경로와 최대 5줄 범위, 한 줄의 유일한 기존 text 또는 전체 줄을 뜻하는 빈 문자열, 450자 이하 한국어 note를 사용하세요.
연속된 2~5줄의 정수 선언/대입/증감 코드 전체를 text 빈 문자열로 하나 지정하세요. Java/C#/C/C++의 int 또는 Python의 단순 정수 대입만 지원합니다. 조건문, 반복문, 함수, 입력, 배열, 나눗셈은 지원하지 않습니다. 코드 범위에 실제로 존재하는 값만 호스트가 계산하며 실제 실행 결과라고 하지 마세요. 지원하지 않는 코드라면 설명만 하며 결과를 만들어 내지 마세요.
현재 문제의 정답과 완성 풀이를 공개하지 마세요. 소스 수정은 하지 않습니다.
