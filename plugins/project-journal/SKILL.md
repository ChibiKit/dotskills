---
name: project-journal
description: 세션이 끊겨도 남는 프로젝트 기록을 유지한다. 컨텍스트 초과·압축·재시작으로 대화가 요약되면 근거가 사라져 다음 세션이 이미 검증한 것을 재검증하고 이미 막힌 길을 재시도한다. 무언가를 검증했을 때, 어떤 접근이 실패했을 때, 결정을 내렸을 때, 작업 항목을 끝냈을 때, 그리고 세션을 마칠 때 JOURNAL.md 를 갱신하라. 요약하지 말고 기록하라. CHECKLIST.md 항목 추가·시작·완료·막힘, '다음 실행 가능' 고르기, 병렬/단독 triage 를 할 때도 실행한다.
---

# 프로젝트 기록

루트 `JOURNAL.md` 에 `지금`(진행), `확정`(사실과 확인 방법), `폐기`(안 된 것과 이유)를 남긴다.

- 코디네이터와 워커는 착수 전에 `JOURNAL.md`와 `MODULE_MAP.md`를 먼저 읽는다.
- 확인·실패·결정 직후에 근거와 함께 적는다. 요약하지 않는다.
- 규칙과 결정은 `[role/agent]`를 붙여 `JOURNAL.md`에만 적는다.
- 색인에서 짚이면 `node ~/.claude/skills/project-journal/scripts/journal.mjs show 확정-3` 처럼 펼친다.
- 새 일은 `CHECKLIST.md` 항목으로 넣고, 끝나면 `- [x]` 로 바꾼다.

쓰기 전에 맞는 파일을 읽는다.

| 할 일 | 파일 |
|---|---|
| 저널 형식·규칙·명령, 훅, 코디네이터 점검 | [journal](references/journal.md) |
| 체크리스트 형식·명령, triage | [checklist](references/checklist.md) |
| 저장 위치, Codex, 업무일지(worklog) | [storage](references/storage.md) |
