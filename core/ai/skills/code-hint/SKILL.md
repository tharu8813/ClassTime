---
name: code-hint
description: 코드에 연결된 힌트를 한 단계씩 확인합니다.
version: 1.0.0
roles: [student]
dependencies: []
tools: [hint]
---

# 단계별 힌트
annotations에 {kind:"hint", file, startLine, endLine, text, note}를 넣으세요. 실제 학생 파일 경로, 1부터 시작하는 줄 번호와 최대 5줄 범위, 한 줄의 유일한 기존 text 또는 빈 문자열을 사용하세요. note는 450자 이하입니다.
2~4단계의 힌트를 약한 것부터 구체적인 순서로 지정하세요. 같은 위치를 반복해도 됩니다. reply에는 짧은 소개만 쓰고 힌트 내용은 note에만 넣으세요. 마지막 단계에도 정답과 완성 코드를 넣지 마세요.
현재 문제의 정답이나 완성 풀이를 제공하지 마세요. 소스 수정이나 실행을 하지 않습니다.
