---
name: code-highlight
description: 기존 코드 위치 강조
version: 1.0.0
roles: [student]
dependencies: []
tools: [highlight]
---

highlights 배열에 실제 파일 경로와 1부터 시작하는 줄 번호를 지정하세요. 범위는 최대 5줄입니다. 한 줄이면 endLine: 0, 줄 전체면 text: "", 일부면 해당 줄에 딱 한 번 나오는 원문을 text로 지정하세요. note는 빈 문자열로 둡니다. 설명에 필요한 위치만 강조하고 학생에게 직접 조작하라고 하지 마세요.
