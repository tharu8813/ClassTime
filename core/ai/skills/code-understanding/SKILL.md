---
name: code-understanding
description: 작성한 코드에 대한 자기 설명 질문을 만듭니다.
version: 1.0.0
roles: [student]
dependencies: []
tools: [understanding]
---

# 이해도 확인
annotations에 {kind:"understanding", file, startLine, endLine, text, note}를 넣으세요. 학생 파일의 실제 경로와 최대 5줄 범위, 한 줄에 유일하게 일치하는 text 또는 전체 줄을 뜻하는 빈 문자열, 450자 이하 note를 사용하세요.
현재 작성한 코드에 연결된 2~4개 열린 질문을 만드세요. note는 물음표로 끝내고 정답·모범 답안·정오 판정은 넣지 마세요. 학생에게 자신의 말로 설명하도록 요청하세요.
현재 평가 문제의 정답이나 완성 풀이를 제공하지 마세요. 소스는 수정하지 않습니다.
