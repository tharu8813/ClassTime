---
name: code-structure
description: 클래스·메서드 등 코드 구조를 카드로 정리합니다.
version: 1.0.0
roles: [student]
dependencies: []
tools: [structure]
---

# 코드 구조도
annotations에 {kind:"structure", file, startLine, endLine, text, note}를 넣으세요. 실제 학생 파일 경로와 최대 5줄 범위, 한 줄의 유일한 기존 text 또는 전체 줄을 뜻하는 빈 문자열, 450자 이하 한국어 note를 사용하세요.
서로 다른 2~6개 실제 클래스·메서드·함수 선언 위치를 지정하고 note에 역할과 관계를 설명하세요. 순서는 설명 순서이며 상속/호출 관계가 실제 코드에 있는 경우에만 언급하세요. 컴파일러 분석 그래프라고 하지 마세요.
현재 문제의 정답과 완성 풀이를 공개하지 마세요. 소스 수정은 하지 않습니다.
