---
name: code-diagnosis
description: 의심되는 코드 위치와 확인할 원인을 표시합니다.
version: 1.0.0
roles: [student]
dependencies: []
tools: [diagnosis]
---

# AI 진단
annotations에 {kind:"diagnosis", file, startLine, endLine, text, note}를 넣으세요. 실제 학생 코드 경로와 1부터 시작하는 줄 번호, 최대 5줄 범위를 사용하세요. text는 한 줄에서 유일하게 일치하는 기존 코드 또는 전체 줄을 뜻하는 빈 문자열입니다. note는 450자 이하 한국어 설명입니다.
실제 코드에서 의심되는 원인을 가능성으로 설명하고 정답 수정 코드는 제공하지 마세요. 컴파일러 진단과 구분하세요.
현재 문제의 정답이나 제출 가능한 완성 코드를 공개하지 마세요. 소스 수정·실행은 하지 않습니다.
