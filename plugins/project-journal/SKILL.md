---
name: project-journal
description: 세션이 끊겨도 남는 프로젝트 기록을 유지한다. 컨텍스트 초과·압축·재시작으로 대화가 요약되면 근거가 사라져 다음 세션이 이미 검증한 것을 재검증하고 이미 막힌 길을 재시도한다. 무언가를 검증했을 때, 어떤 접근이 실패했을 때, 결정을 내렸을 때, 작업 항목을 끝냈을 때, 그리고 세션을 마칠 때 JOURNAL.md 를 갱신하라. 요약하지 말고 기록하라. CHECKLIST.md 항목 추가·시작·완료·막힘, '다음 실행 가능' 고르기, 병렬/단독 triage 를 할 때도 실행한다.
---

# 프로젝트 기록

## 왜

압축은 대화를 요약으로 갈아 끼운다. 요약은 결론을 남기고 **근거를 버린다.**
근거가 없으면 다음 세션의 모델은 확인하러 간다. 그래서 유실은 정보가 사라지는 것보다
**같은 일을 다시 하는 것**으로 나타난다.

예: `skillOverrides` 가 동작하지 않는다는 것을 통제된 실험으로 확인해도,
그 사실이 기록에 없으면 다음 세션이 같은 실험을 다시 한다.

그래서 남기는 건 세 종류뿐이다. 나머지는 남길 가치가 없다.

| 섹션 | 무엇 | 왜 |
|---|---|---|
| `지금` | 진행 중인 항목 | 어디까지 했는지. 끝나면 이관된다 |
| `확정` | 검증된 사실·결정 + **어떻게 확인했는지** | 재검증을 막는다. **이관하지 않는다** |
| `폐기` | 시도했고 안 된 것 + 이유 | 재시도를 막는다. **이관하지 않는다** |

## 언제 쓰는가

**무언가를 확인한 직후에 쓴다.** 세션 끝에 몰아 쓰면 그때는 이미 근거를 잊었고,
남는 건 요약이다. 요약을 남길 거면 이 도구가 필요 없다.

기록해야 할 순간:

- 실험이나 테스트로 사실을 확인했을 때 → `확정`. 명령과 출력의 요지를 같이 적어라
- 접근이 실패했을 때 → `폐기`. **왜** 안 됐는지가 본체다
- 되돌리기 어려운 결정을 내렸을 때 → `확정`. 대안을 왜 버렸는지 한 줄
- worktree에서 자율 완주하고 필수 테스트와 `review_queue` 교차 검수 PASS를 받은 뒤, 근거를 `JOURNAL.md`에 남기고 `지금`의 해당 줄을 `- [x]`로 바꾼다. 이 네 가지를 마치면 완료이며 이관은 자동이다.
- 세션을 마칠 때 → `지금` 을 다음 사람이 읽을 수 있게 정리

## 어떻게 쓰는가

`JOURNAL.md` 는 그냥 마크다운이다. Edit 으로 고쳐라. 형식은 이것뿐이다:

```markdown
## 지금
- [ ] wip-push 판정을 SessionStart 훅에 배선 — 훅 파일까지 작성, 테스트 남음
- [x] release-gate 를 라이브러리로 분리

## 확정
- `skillOverrides` 의 `name-only` 는 이 버전에서 동작하지 않는다 · 완전히 통제한
  자체 스킬에 정확한 이름으로 걸었는데도 description 이 그대로 전달됨 · 2026-08-23
- 게이트는 검사 대상 루트를 인자로 받아야 한다 · wip 워크트리의 옛 게이트를 import 하면
  `runGate is not a function` 이 난다 (실제로 발생) · 2026-08-23

## 폐기
- description 잘림을 막으려 `skillListingBudgetFraction` 을 올리는 방향 → 애초에 잘리지
  않았다. 1,010자 스킬을 파일 원문과 대조해 끝까지 동일함을 확인 · 2026-08-23
```

**규칙 세 개.**

1. **요약하지 말고 기록하라.** "훅을 고쳤다" 는 기록이 아니다. "SessionStart 훅이 판정
   파일을 읽게 했다 — 게이트는 2초 걸려서 세션 시작에 돌리면 사람이 기다린다" 가 기록이다.
2. **`확정` 과 `폐기` 에는 근거를 같이 적어라.** 근거 없는 단정은 다음 세션이 믿지 않고
   다시 확인한다. 그러면 적은 의미가 없다.
3. **`지금` 은 작게 유지하라.** 매 세션 로드되는 곳이다. 끝난 건 `- [x]` 로 표시하면
   종료 시 `.journal/done-YYYY-MM.md` 로 옮겨진다. 직접 지우지 마라.

## 기계가 하는 일

| 시점 | 무엇 |
|---|---|
| 파일 수정 | 무엇이 언제 바뀌었는지 흔적을 쌓는다 (`.journal/trace.jsonl`) |
| 세션 시작 | `지금` 은 전문, `확정`·`폐기` 는 색인으로 넣는다 |
| 세션 종료 | `- [x]` 항목을 이관한다. 미기록이 8건 넘으면 **종료를 막고 기록시킨다** |
| 압축 직전 | 미기록 파일 목록을 `.journal/pending.md` 에 남긴다 |
| 압축 직후 | 저널 세 섹션을 다시 넣는다 |

흔적은 모델의 협조가 필요 없다. 기록을 잊어도, 대화가 날아가도 무엇이 바뀌었는지는 남는다.
그것이 "요약이 아니라 기록" 의 실질이다.

**흔적은 실제 작업 파일만 센다.** 임시 디렉터리(`AppData/`, `Temp/`), 도구 자신의 상태
(`.claude/`, `.codex/`), 빌드 부산물(`node_modules/`, `__pycache__/` 등)은 빼고 센다.
홈 디렉터리가 프로젝트 루트로 잡히면 다른 세션의 스크래치패드까지 들어와서 실제로 미기록
23건(임시 18 · 도구 상태 5 · **실제 작업 0**)으로 종료가 막혔다. 오탐으로 사람을 붙잡는
훅은 꺼지고, 꺼진 훅은 없는 훅이다.

**막는 것에는 안전장치가 있다.** 세션당 최대 3회, 한 번 막은 뒤에는 미기록이 8건 더
쌓여야 다시 막는다. `.journal/config.json` 에 `{"enforce": false}` 를 넣으면 알림만 한다.

## 주입은 색인이다

세션 시작에 들어오는 것은 저널 전문이 아니다. `지금` 만 전문이고 `확정`·`폐기` 는 **주장만
한 줄씩** 들어온다. 근거가 필요하면 그때 펼친다.

```
## 확정 (36건) — 근거는 journal.mjs show 확정-<번호>
  확정-3  claude-mem 은 별도 LLM 호출로 요약을 만든다
  확정-8  셸 명령을 인자로 넘기면 인용이 한 겹 더 벗겨진다
```

**색인에서 짚이는 게 있으면 반드시 펼쳐 보라.** 주장만으로 판단하면 근거 없이 믿는 것이고,
그건 이 도구가 막으려는 바로 그 상태다.

색인으로 넣는 이유: 전문을 이어 붙여 상한에서 자르면 마지막에 오는 `폐기` 가 통째로 빠진다.

예산 안에 들어가는 섹션은 색인하지 않고 근거째로 넣는다. 저널이 작을 때 굳이 한 번 더
부르게 만들 이유가 없다.

## 명령

```bash
node ~/.claude/skills/project-journal/scripts/journal.mjs init          # JOURNAL.md 생성
node ~/.claude/skills/project-journal/scripts/journal.mjs status        # 섹션 크기 + 미기록 수
node ~/.claude/skills/project-journal/scripts/journal.mjs sweep         # 완료 항목 이관
node ~/.claude/skills/project-journal/scripts/journal.mjs check         # 뒤처졌으면 exit 1
node ~/.claude/skills/project-journal/scripts/journal.mjs show 확정-3   # 한 항목 전문
node ~/.claude/skills/project-journal/scripts/journal.mjs show 폐기     # 섹션 전체
node ~/.claude/skills/project-journal/scripts/journal.mjs show all      # 저널 전문
```

프로젝트 루트는 `.git` / `.claude` / `package.json` / `pyproject.toml` / `go.mod` /
`Cargo.toml` / `MODULE_MAP.md` 중 하나가 있는 가장 가까운 상위 디렉터리다.

## 체크리스트 (`CHECKLIST.md`)

저널이 **근거**를 남긴다면 체크리스트는 **방향**을 잡는다 — 무엇이 남았고, 무엇을 지금 할 수 있는가.
git 저장소 루트의 `CHECKLIST.md` 하나를 쓴다. 형식:

```markdown
# CHECKLIST — 친구 알파 (2026-11-08)
목표: <한 줄>
갱신: 2026-11-06 18:40

## 엔진 지원
- [x] E01 RPG Maker MV/MZ 번역·적용·복원 — mode: parallel, evidence: GG-025
- [~] E02 Ren'Py .rpyc 읽기 — mode: solo, after: E01, owner: codex
- [ ] I01 이미지 번역 Unity — mode: parallel, after: E02
- [!] S01 운영 배포 — blocked: 사용자 결정
```

상태는 `[ ]` 할 일 · `[~]` 진행 중 · `[x]` 완료 · `[!]` 막힘. ` — ` 뒤는 `키: 값` 을 `, ` 로 잇는다
(`mode` parallel|solo, `after` 선행 id 를 `+` 로, `owner`, `evidence`, `blocked`, `jev`).
항목이 아닌 줄은 손대지 않는다. **다음 실행 가능** = `[ ]` 중 `after` 가 모두 완료인 새 후보(`[!]` 막힘은 사용자 결정 대기 등이라 뺀다). `[~]` 진행 중 항목은 후보와 섞지 않고 **진행 중(이어서)** 묶음으로 따로 보인다(정렬 규칙은 같다).

```bash
J=~/.claude/skills/project-journal/scripts/journal.mjs
node $J checklist show [--all]                                   # 섹션별 진행·진행 중·막힘·다음 실행 가능
node $J checklist add "엔진 지원" "Unity 자산 읽기" --kind feature [--id E|E05] [--mode parallel|solo] [--after E01+E02]
node $J checklist start E02                                      # [~]
node $J checklist done E02 --evidence "pytest 12 passed"         # [x] 선행이 미완료면 거절 (--force)
node $J checklist block S01 --reason "사용자 결정"                # [!]
node $J checklist todo S01                                       # [ ] (막힘 사유는 지운다)
node $J checklist triage [E02 I01]                               # mode·after 를 Jev 에 묻는다
```

- id 를 안 주면 그 섹션 마지막 항목의 접두사로 다음 번호를 붙인다(`--id E` 는 접두사만 지정).
- 모든 쓰기는 `CHECKLIST.md.lock` 잠금 안에서 읽고-고치고-쓴다(10분 넘은 잠금은 낡은 것으로 치운다).
  고유한 임시 파일에 쓴 뒤 rename 하고, CRLF/LF·BOM 을 지킨다. 쓰면 `갱신:` 줄이 바뀐다.
- `triage` 는 mode 가 없는 할 일(또는 준 id)마다 Jev `choice` 를 두 번 부른다 — 병렬/단독, 그리고
  목록 안의 가장 이른 선행 항목(없으면 none). 체크리스트 전체가 state 로 나간다. **확신 0.5 이상일 때만**
  `mode:`·`after:` 를 쓰고 `jev: <답> <확신>` 을 남긴다. 낮으면 "Jev 판정 보류" 만 찍고 그대로 둔다.
  Jev 를 못 쓰면(키 없음·exit 3) 알리고 아무것도 바꾸지 않는다(exit 3). 추측하지 않는다.
- 세션 시작·압축 전후 훅이 진행 중·막힘·다음 실행 가능 3개를 짧게 넣는다. session-workflow 는 매 프롬프트에 넣는다.

**규칙.** 새 일·사용자가 말한 요구는 먼저 체크리스트에 항목으로 넣고, 끝나면 바로 완료로 바꾼다.
다음 할 일은 체크리스트의 '다음 실행 가능' 항목에서 고른다. 병렬/단독/순서는 triage(Jev)로 정하고
확신이 낮으면 직접 판단 근거를 남긴다. 서로 파일·브랜치·자원이 충돌하지 않는 병행 가능 작업은 `parallel-orchestration` 스킬을 따라 PC 자원(CPU·RAM·VRAM·디스크)과 다른 활성 세션을 점검하며(`orchestration` 스킬·멀티에이전트·워크트리 활용) 자동으로 병행 배치한다.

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

## Codex 에서도 같다

Codex 0.149.0 은 훅을 지원한다. 이벤트는 `PreToolUse` `PermissionRequest` `PostToolUse`
`PreCompact` `PostCompact` `SessionStart` `SessionEnd` `UserPromptSubmit` `SubagentStart`
`SubagentStop` `Stop` 이고, 입력·출력 규약은 Claude Code 와 같다.

세 가지가 다르다.

**훅은 플러그인에서만 온다.** `~/.codex/hooks.json` 도 `~/.codex/hooks/hooks.json` 도 읽지
않는다. 둘 다 넣고 돌려봤고 발동하지 않았다. 마켓플레이스로 설치해야 한다:

```
codex plugin marketplace add https://github.com/chibikit/dotskills.git
codex plugin add project-journal@dotskills
```

**`args` 필드가 없다.** Codex 의 훅 스키마는 `type` `command` `commandWindows` `timeout`
`async` `statusMessage` `additionalContextLimit` 뿐이다. `command` 를 실행 파일 이름으로 두고
인자를 `args` 배열로 넘기는 형식은 통째로 무시된다. 그래서 이 플러그인의 `hooks.json` 은
`node "${CLAUDE_PLUGIN_ROOT}/..."` 문자열 하나로 쓴다 — 양쪽 다 이 형식을 받는다.

**실제로 확인된 이벤트는 둘이다.** `codex exec` 로 실측했을 때 `SessionStart` 와
`UserPromptSubmit` 은 `additionalContext` 가 모델에 도달했다. `PreToolUse` `PostToolUse`
`Stop` `SessionEnd` 는 발동을 관측하지 못했다 — 다만 관측 수단(파일 쓰기, `systemMessage`)이
둘 다 별도 제약을 받아서 "동작하지 않는다" 가 아니라 **"확인하지 못했다"** 다. 대화형 모드는
다를 수 있다.

그래서 Codex 에서 확실한 것은 **지난 기록의 복원**이다. 흔적 축적과 종료 차단은 Claude Code
쪽에서만 검증됐다. 훅이 샌드박스 안에서 돌기 때문에 `sandbox = read-only` 세션에서는 어차피
흔적이 쌓이지 않는다.

## MODULE_MAP 과의 관계

`MODULE_MAP.md` 는 **구조**를 적는다 — 무엇이 어디 있는가.
`JOURNAL.md` 는 **진행과 근거**를 적는다 — 무엇을 왜 했고 무엇이 막혔는가.

지도를 보고 파일을 찾고, 저널을 보고 같은 실수를 피한다. 겹치면 지도가 이긴다 —
구조는 지도에만 적어라.

## 변명과 실제

> 형식 출처: addyosmani/agent-skills(MIT)의 Rationalizations·Red Flags·Verification 절. 줄은 우리 기록에서 새로 썼다.

| 변명 | 실제 | 근거 |
|---|---|---|
| 압축 요약이 있으니 저널은 다시 읽지 않아도 된다 | 요약하지 말고 기록한다. 압축 직후에 저널·확정 기록을 다시 읽는다 | 2026-11-11 사용자 "우리가 규칙으로 정한것도 안보는거 같은데... 애초에 /compact 때문에 나온 규칙을 우리 스킬안에 넣어놧는데". 이 스킬을 읽지 않고 인계 기록과 새 세션을 새 방식처럼 제안했다 |
| 저널·체크리스트·결정 기록은 통째로 읽어야 정확하다 | 지금·확정만 가져오고 근거는 번호로 필요한 것만 연다 | 2026-11-11 `journal.mjs show 지금` 한 번이 135,930자(항목 221개)였다. 사용자 "한번 읽으면 11~18만씩 사용해버리니까 자꾸 컨텍스트루프가 발생하잖아" |
| 끝난 일의 표시는 한꺼번에 나중에 한다 | 끝낸 항목은 바로 완료로 바꾼다. 안 그러면 목록이 실제와 어긋난다 | 2026-11-12 구현이 이미 착지했는데 체크리스트가 "할 일"로 남아 있었다. 착지 과제 40건 중 32건이 항목과 연결이 없었다 |
| 세션이 초기화돼도 지난 일은 기억하니 기록은 안 봐도 된다 | 세션 초기화는 대화를 지운다. 루트의 JOURNAL.md 는 코드와 함께 버전 관리되므로 새 세션 시작에서 다시 읽는다 | 2026-10-21 사용자 "저널은 세션 초기화를 했을때 방지하는 용도야." |
| 당장 안 할 것은 "나중에 볼 것"으로 따로 빼 둔다 | 나중 일도 항목과 담당을 붙여 체크리스트에 올린다. 항목 없는 "나중에"는 잊힌다 | 2026-11-12 보고서에서 "나중에 볼 것 넷"을 항목·담당 없이 따로 뺐다. 사용자가 매번 겪은 일이다 |
| 체크리스트는 하던 일을 끝낸 뒤에 갱신한다 | 방향 확인용이라 하던 일 중에도 최신으로 둔다 | 2026-11-06 사용자 "체크리스트도 항상 최신화가 기준이고". 그날 한 가지에 몰두하는 동안 최소 조건 항목이 진행되지 않았다 |

## 위험 신호

- 압축·재시작 뒤 저널을 읽지 않고 바로 다음 일을 말한다
- 저널·기록을 통째로 출력하려 한다
- "나중에" 라는 말에 항목 번호가 없다
- 끝난 일인데 체크리스트가 "할 일"이다

## 증거

- [ ] 저널(또는 확정) 갱신 항목 번호
- [ ] 체크리스트에서 바꾼 항목 번호와 상태
- [ ] 새로 생긴 "나중" 일의 항목 번호

## 공통 일간 업무일지 (`worklog`)

Claude Code · Codex · Antigravity(Agy) · OpenCode · Grok CLI 가 함께 보는 날짜별 업무일지는 `~/.dotskills/worklog/YYYY-MM-DD.md` 에 둔다.

```bash
W=~/.claude/skills/project-journal/scripts/worklog.mjs
node $W build --days 2
node $W recent --days 3
node $W append --text "작업 요약" --agent claude --cwd "<프로젝트>"
node $W check-memory --fix   # Claude·Codex·Agy·OpenCode 내장 메모리 켜짐 점검 및 비활성화
```
