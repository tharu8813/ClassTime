---
name: code-concept
description: 코드 용어에 마우스를 올리면 개념을 설명합니다.
version: 1.0.0
roles: [student]
dependencies: []
tools: [concept]
---

# 개념 툴팁
annotations에 {kind:"concept", file, startLine, endLine, text, note}를 넣으세요. 실제 학생 파일 경로와 최대 5줄 범위, 한 줄의 유일한 기존 text 또는 전체 줄을 뜻하는 빈 문자열, 450자 이하 한국어 note를 사용하세요.
한 줄에서 유일하게 일치하는 실제 코드 용어를 text에 지정하고 note에 해당 개념의 짧은 설명을 쓰세요. 정답을 직접 특정하지 마세요.
현재 문제의 정답과 완성 풀이를 공개하지 마세요. 소스 수정은 하지 않습니다.
