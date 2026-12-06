---
name: code-review
description: 현재 코드와 질문에서 확인할 개념을 정리합니다.
version: 1.0.0
roles: [student]
dependencies: []
tools: [review]
---

# 맞춤형 복습
annotations에 {kind:"review", file, startLine, endLine, text, note}를 넣으세요. 학생 파일의 실제 경로와 최대 5줄 범위, 한 줄에 유일하게 일치하는 text 또는 전체 줄을 뜻하는 빈 문자열, 450자 이하 note를 사용하세요.
현재 학생 코드 및 제공된 대화에서 확인 가능한 개념을 2~5개 복습 항목으로 작성하세요. note는 개념 및 복습 방법입니다. 확인되지 않은 과거 실수나 숙련도, 성적을 추측하지 마세요.
현재 평가 문제의 정답이나 완성 풀이를 제공하지 마세요. 소스는 수정하지 않습니다.
