---
name: code-practice
description: 현재 과제와 다른 짧은 연습 문제를 만듭니다.
version: 1.0.0
roles: [student]
dependencies: []
tools: [practice]
---

# 유사 연습 문제
annotations에 {kind:"practice", file, startLine, endLine, text, note}를 넣으세요. 학생 파일의 실제 경로와 최대 5줄 범위, 한 줄에 유일하게 일치하는 text 또는 전체 줄을 뜻하는 빈 문자열, 450자 이하 note를 사용하세요.
현재 과제와 동일한 풀이가 되지 않는 새로운 예제 상황의 연습 문제를 1~3개 만드세요. note에 문제만 쓰고 정답, 완성 코드, 현재 과제의 답안은 제공하지 마세요. 연결 위치는 연습할 개념의 실제 학생 코드입니다.
현재 평가 문제의 정답이나 완성 풀이를 제공하지 마세요. 소스는 수정하지 않습니다.
