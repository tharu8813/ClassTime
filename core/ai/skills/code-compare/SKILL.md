---
name: code-compare
description: 직전 질문 이후 바뀐 코드의 실제 차이를 확인합니다.
version: 1.1.0
roles: [student]
dependencies: []
tools: [compare]
---

# 코드 수정 전후 비교
annotations에 {kind:"compare", file, startLine, endLine, text, note}를 넣으세요. 학생 파일의 실제 경로와 최대 5줄 범위, 한 줄에 유일하게 일치하는 text 또는 전체 줄을 뜻하는 빈 문자열, 450자 이하 note를 사용하세요.
현재 코드의 변경 부분이라고 생각되는 파일과 기존 코드 위치를 지정하세요. 이전 코드는 AI가 만들지 않습니다. 호스트가 직전 질문의 학생 코드와 현재 코드의 여러 실제 변경 구간을 비교합니다. 삭제된 줄은 인접한 현재 코드에 연결합니다. 변경 이유나 개선 여부를 단정하지 마세요.
현재 평가 문제의 정답이나 완성 풀이를 제공하지 마세요. 소스는 수정하지 않습니다.
