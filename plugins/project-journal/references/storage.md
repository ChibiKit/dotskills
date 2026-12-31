# 저장 위치·Codex·업무일지

## 저장 위치

| 경로 | 무엇 | 커밋 |
|---|---|---|
| `<루트>/JOURNAL.md` | 세 섹션 | 한다 |
| `<루트>/.journal/done-YYYY-MM.md` | 이관된 완료 항목 | 한다 |
| `<루트>/.journal/pending.md` | 압축 직전 미기록 목록 | 선택 |
| `<루트>/.journal/JOURNAL.bak.md` | 이관 직전 백업 | 안 한다 |
| `<루트>/.journal/trace.jsonl` | 파일 변경 흔적 | 안 한다 |
| `<루트>/.journal/session.state.json` | 차단 횟수 등 세션 상태 | 안 한다 |

기기별·고빈도 파일은 `.journal/.gitignore` 가 자동으로 빼준다. `JOURNAL.md` 는 반대로 코드와
함께 버전 관리돼야 한다 — 브랜치를 옮기면 진행 상황도 같이 옮겨간다.

흔적은 프로젝트 안에 둔다. Codex 훅은 샌드박스 안에서 실행되므로 워크스페이스 밖에 쓰면 흔적이
쌓이지 않고, 그러면 미기록 판정이 늘 0 이라 강제가 통째로 죽는다.

## Codex

`dotskills install` 은 켜져 있는 이 플러그인의 `SessionStart` 만 `hook-bridge.mjs` 한 줄로 Codex 에 등록한다. 나머지 훅까지 쓰려면 플러그인으로 추가한다:

```
codex plugin marketplace add https://github.com/chibikit/dotskills.git
codex plugin add project-journal@dotskills
```

`codex exec` 실측에서 `SessionStart`·`UserPromptSubmit` 의 기록 복원은 모델에 도달했다. 흔적 축적과 종료 차단은 Claude Code
에서만 확인했다. `sandbox = read-only` 세션에서는 훅이 파일을 쓰지 못해 흔적이 쌓이지 않는다. Codex 훅은 `args` 필드를
받지 않으므로 `hooks.json` 의 `command` 는 문자열 하나로 쓴다.

## 공통 일간 업무일지 (`worklog`)

Claude Code · Codex · Antigravity(Agy) · OpenCode · Grok CLI 가 함께 보는 날짜별 업무일지는 `~/.dotskills/worklog/YYYY-MM-DD.md` 에 둔다.

```bash
W=~/.claude/skills/project-journal/scripts/worklog.mjs
node $W build --days 2
node $W recent --days 3
node $W append --text "작업 요약" --agent claude --cwd "<프로젝트>"
node $W check-memory --fix   # Claude·Codex·Agy·OpenCode 내장 메모리 켜짐 점검 및 비활성화
```
