---
name: code-note
description: 코드 위치에 연결한 팝업 메모
version: 1.0.0
roles: [student]
dependencies: []
tools: [note]
---

highlights의 note에 해당 위치에서 읽을 짧은 설명(500자 이내)을 작성하세요. 실제 파일 경로와 1부터 시작하는 줄 번호, 최대 5줄을 사용하세요. 한 줄이면 endLine: 0, 전체 줄이면 text: "", 일부면 한 번만 나오는 원문을 지정하세요. 위치가 없으면 선택 코드, 현재 파일, 앞 대화에서 기존 줄을 고르세요. TODO가 있어도 메모를 붙일 수 있습니다. 요청한 위치마다 메모를 작성하세요.
