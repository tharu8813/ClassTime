---
name: code-question
description: 생각해 볼 질문을 코드에 붙입니다.
version: 1.0.0
roles: [student]
dependencies: []
tools: [question]
---

# 인라인 질문
annotations에 {kind:"question", file, startLine, endLine, text, note}를 넣으세요. 실제 학생 코드 경로와 1부터 시작하는 줄 번호, 최대 5줄 범위를 사용하세요. text는 한 줄에서 유일하게 일치하는 기존 코드 또는 전체 줄을 뜻하는 빈 문자열입니다. note는 450자 이하 한국어 설명입니다.
학생이 스스로 판단할 질문을 물음표로 끝내세요. 정답이나 수정 코드를 함께 적지 마세요.
현재 문제의 정답이나 제출 가능한 완성 코드를 공개하지 마세요. 소스 수정·실행은 하지 않습니다.
