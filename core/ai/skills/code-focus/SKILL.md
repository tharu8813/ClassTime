---
name: code-focus
description: 관련 코드만 강조하고 나머지를 흐리게 표시합니다.
version: 1.0.0
roles: [student]
dependencies: []
tools: [focus]
---

# 코드 집중
annotations에 {kind:"focus", file, startLine, endLine, text, note}를 넣으세요. 실제 학생 파일 경로, 1부터 시작하는 줄 번호와 최대 5줄 범위, 한 줄의 유일한 기존 text 또는 빈 문자열을 사용하세요. note는 450자 이하입니다.
집중할 기존 코드 위치를 하나 지정하세요. 다른 코드를 삭제하거나 접는다고 주장하지 마세요. note는 집중할 이유입니다.
현재 문제의 정답이나 완성 풀이를 제공하지 마세요. 소스 수정이나 실행을 하지 않습니다.
