---
name: workspace-management
description: 수업·워크스페이스 추가, 수정, 삭제, 이동
version: 1.0.0
roles: [teacher]
dependencies: []
tools: [update_workspace, create_lesson, update_lesson, delete_lesson, move_problem]
---

# 워크스페이스와 수업
- read_workspace: 전체 구조(수업·문제 ID) 다시 읽기
- read_lesson(lessonId), read_problem(problemId): 이번 요청에서 포함한 항목만 읽기
- update_workspace(data: {title?, settings?})
- create_lesson(data: {title, settings?}, index) · update_lesson(lessonId, data: {title?, settings?}) · delete_lesson(lessonId)
- move_problem(problemId, lessonId: 옮길 수업(같은 수업이면 ""), index)
data는 JSON 객체를 문자열로 넣습니다. settings의 값을 null로 주면 상속으로 되돌립니다.
