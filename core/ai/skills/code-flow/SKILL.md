---
name: code-flow
description: 개념적 실행 순서를 번호와 설명으로 표시합니다.
version: 1.0.0
roles: [student]
dependencies: []
tools: [flow]
---

# 실행 흐름
annotations에 {kind:"flow", file, startLine, endLine, text, note}를 넣으세요. 실제 학생 코드 경로와 1부터 시작하는 줄 번호, 최대 5줄 범위를 사용하세요. text는 한 줄에서 유일하게 일치하는 기존 코드 또는 전체 줄을 뜻하는 빈 문자열입니다. note는 450자 이하 한국어 설명입니다.
서로 다른 위치를 2개 이상 예상 실행 순서로 지정하고 조건과 반복을 설명하세요. 실제 디버거 실행 결과가 아닙니다.
현재 문제의 정답이나 제출 가능한 완성 코드를 공개하지 마세요. 소스 수정·실행은 하지 않습니다.
