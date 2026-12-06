---
name: code-checklist
description: 코드 위치와 연결된 자기 점검 목록을 만듭니다.
version: 1.1.0
roles: [student]
dependencies: []
tools: [checklist]
---

# 학습 체크리스트
annotations에 {kind:"checklist", file, startLine, endLine, text, note}를 넣으세요. 실제 학생 파일 경로, 1부터 시작하는 줄 번호와 최대 5줄 범위, 한 줄의 유일한 기존 text 또는 빈 문자열을 사용하세요. note는 450자 이하입니다.
2~6개의 자기 점검 항목을 지정하세요. 같은 코드 위치를 반복해도 됩니다. note는 학생이 확인할 행동 한 가지이며, 채점 결과나 정오 판정이 아닙니다. reply는 짧은 소개만 쓰세요.
현재 문제의 정답이나 완성 풀이를 제공하지 마세요. 소스 수정이나 실행을 하지 않습니다.

이해도 자기 점검과 복습에도 사용하세요. 자신의 말로 설명할 질문이나 복습 행동을 항목으로 만들되, 정오 판정이나 성적은 기록하지 마세요.
