---
name: code-relation
description: 선언·사용 및 호출·정의 위치를 순서대로 표시합니다.
version: 1.0.0
roles: [student]
dependencies: []
tools: [relation]
---

# 코드 관계
annotations에 {kind:"relation", file, startLine, endLine, text, note}를 넣으세요. 실제 학생 코드 경로와 1부터 시작하는 줄 번호, 최대 5줄 범위를 사용하세요. text는 한 줄에서 유일하게 일치하는 기존 코드 또는 전체 줄을 뜻하는 빈 문자열입니다. note는 450자 이하 한국어 설명입니다.
서로 다른 관련 위치를 2개 이상 지정하고 각각 선언, 사용, 호출, 정의 등 관계를 설명하세요.
현재 문제의 정답이나 제출 가능한 완성 코드를 공개하지 마세요. 소스 수정·실행은 하지 않습니다.
