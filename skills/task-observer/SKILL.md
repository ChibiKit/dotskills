---
name: task-observer
version: 1.0.0
license: CC-BY-4.0
description: 스킬을 개선하거나 새 스킬 후보를 발굴하거나, 주 1회 읽기 전용 스킬 리뷰를 할 때 쓴다. 사용자가 "스킬 개선·스킬 후보·스킬 리뷰·관찰 기록·공통 원칙"을 요청하거나, 작업에서 반복되는 마찰·규칙 위반·반복 워크플로를 스킬로 승격하고 싶을 때 실행한다. 이미 쌓인 기록(`~/.dotskills/worklog/*.md`, 프로젝트 `JOURNAL.md`·`CHECKLIST.md`, decision-memory(`dm`), `~/.dotskills/state/skill-review-*.json`)만 읽어 (1) 기존 `SKILL.md` 수정 제안, (2) 신규 스킬 후보, (3) 공통 원칙 후보를 근거와 함께 내놓는다. 상시 훅·세션 시작 스캔·매 턴 활성화 블록 없이 온디맨드로만 동작하며, 어떤 `SKILL.md` 도 사용자 명시 승인 전에는 자동 수정하지 않는다.
metadata:
  author: Eoghan Henn and contributors (rebelytics.com)
  source: https://github.com/rebelytics/one-skill-to-rule-them-all
  adapted_by: dotskills — 경량 온디맨드 재작성(기존 기록 저장소 재사용, 상시 관찰 로그 미사용)
---

# task-observer — 온디맨드 스킬 발굴·개선

실제 작업에서 생긴 마찰(반복되는 교정, 되풀이되는 워크플로, 같은 판단의 반복, 규칙
위반)을 **작은 근거 있는 스킬 변경**으로 바꾼다. 원본 "One Skill to Rule Them All"
(task-observer, Eoghan Henn / rebelytics.com, CC BY 4.0)의 개념을 dotskills 환경에
맞춰 **경량·온디맨드**로 재작성했다. 출처·라이선스는 이 파일 맨 아래와 `SOURCE.md`·
저장소 `NOTICE` 에 있다.

## 원본과 다른 점 (설계 확정 사항)

- **상시 감시를 하지 않는다.** 원본의 세션 시작 스캔·3턴마다 체크포인트·전용 관찰
  로그(`skill-observations/`)·`SessionStart` 훅은 쓰지 않는다. `korean-reply`·`dm`·
  `project-journal`·`gortex`·`modular-build` 가 이미 매 턴 동작하므로 프롬프트 비대화와
  토큰 낭비를 피하려고 상시 활성화 블록을 넣지 않는다.
- **새 저장소를 만들지 않는다.** 이미 쌓인 기록만 읽는다(아래 "읽는 기록").
- **온디맨드 + 주간 리뷰.** 사용자가 요청할 때만, 또는 주 1회 읽기 전용 리뷰로만 돈다.
- **승인 게이트 필수.** 어떤 `SKILL.md` 도 사용자가 명시적으로 승인하기 전에는 수정하지
  않는다. 이 스킬은 제안만 하고 멈춘다.

## 언제 쓰나 (트리거)

- 사용자가 "스킬 개선해줘 / 이거 스킬로 만들자 / 스킬 후보 찾아줘 / 스킬 리뷰 / 관찰
  기록 / 공통 원칙 뽑아줘" 라고 할 때.
- 작업을 돌아보며 반복된 마찰·규칙 위반·반복 워크플로를 스킬로 승격하고 싶을 때.
- 주 1회(또는 사용자가 정한 주기) **읽기 전용** 리뷰를 돌릴 때.

**하위 에이전트로 디스패치되어 특정 작업만 수행 중이라면 이 스킬을 실행하지 않는다.**
아무것도 쓰지 말고 발견은 보고서에만 적는다.

## 읽는 기록 (모두 읽기 전용)

이 스킬은 아래를 **읽기만** 한다. 어느 것도 수정·생성하지 않는다.

1. **워크로그** — `~/.dotskills/worklog/*.md`.
   최근 며칠은 project-journal 의 도구로 읽는다:
   `node ~/.claude/skills/project-journal/scripts/worklog.mjs recent --days 7`
2. **프로젝트 기록** — 현재 작업 중인 저장소의 `JOURNAL.md`·`CHECKLIST.md`(있으면),
   그리고 `JOURNAL.md` 의 "확정/폐기" 근거.
3. **결정 기억(decision-memory)** — 읽기 전용 명령만 쓴다:
   `node <dm.mjs> search "<검색어>" --kind decision` 과 `... list-pending`.
   (`dm.mjs` 위치는 설치 호스트에 따라 다르다. Claude Code 는
   `~/.claude/skills/korean-reply` 훅이 `~/.dotskills/decision-memory` 를 쓴다.)
   `add`·`close` 같은 **쓰기 명령은 쓰지 않는다**.
4. **레거시 스킬 리뷰 상태** — `~/.dotskills/state/skill-review-*.json`(있으면).
   `attention.review`·`attention.spector` 의 `state`(`stale` 등)·`detail` 을 신호로만
   읽는다. 이 파일은 폐기된 skill-reviewer/skillspector 의 잔재일 수 있으니 **보조
   신호**로만 쓰고, 없거나 낡았으면 조용히 건너뛴다.

경로·호스트 위치는 환경마다 다르므로 절대 경로를 코드에 박지 말고 `~`/환경변수로
해석한다. 읽기에 실패한 저장소는 한 줄로 건너뛴 사유를 남기고 계속 진행한다(짐작으로
내용을 지어내지 않는다).

## 산출물 3종

리뷰든 단건 요청이든, 결과는 아래 세 묶음으로만 낸다. 각 항목에는 **근거(어느 기록의
어느 줄/날짜)** 를 반드시 붙인다. 근거 없는 항목은 내지 않는다.

### 1) 기존 `SKILL.md` 수정 제안
- **대상 스킬**: 정확한 스킬 이름(두 스킬이 이름을 공유하면 `plugin:name`).
- **근거 기록**: 어느 워크로그/JOURNAL/dm 결정/skill-review 가 이 변경을 가리키는지.
- **제안 diff 요약**: 어느 절·규칙을 어떻게 바꾸는지(실제 diff 가 아니라 요약).
- **사유**: 왜 이 변경이 일반화 가능한지(한 번뿐인 교정은 제외).
- 같은 규칙을 **두 번째로** 어긴 정황이면, 문구를 더 세게 쓰는 제안 대신 **구조적
  차단**(훅·린트·기본값)으로 제안한다(원본의 "second violation → barrier" 원칙).

### 2) 신규 스킬 후보
- **작업 이름**(가칭), **반복 패턴**(무엇이 몇 번 반복됐는지 근거), **예상 트리거**
  (언제 발동해야 하는지), **경계**(무엇을 하고 무엇을 안 하는지 한 줄).
- 이미 있는 스킬로 충분하면 신규를 만들지 말고 1)의 개선으로 돌린다.

### 3) 공통 원칙(Cross-cutting principles) 후보
- 여러 스킬에 공통으로 적용할 품질 기준 후보. **일반화된 원칙 문장**으로 쓰되
  고객·프로젝트 식별 정보는 넣지 않는다(공개 가능하게 일반화).
- 근거가 둘 이상의 스킬/작업에서 반복돼야 원칙 후보로 올린다.

## 승인 게이트 (필수)

1. 위 3종을 **제안으로만** 제시한다. 묶음별로 한 줄 요약 + 근거.
2. 사용자가 **어느 항목을 적용할지 명시적으로 고르기 전에는** 어떤 `SKILL.md`·규칙
   파일도 수정하지 않는다. "앞으로 X 해" 같은 행동 지시는 그 자체로 아티팩트 수정
   승인이 아니다 — 모호하면 한 줄로 묻는다("이걸 `<스킬>` SKILL.md 에 반영할까요?").
3. 승인받은 항목만, 승인받은 범위에서 수정한다. `SKILL.md` 를 고칠 때는
   `modular-build`(MODULE_MAP 갱신)·BOM 금지·LF 규약 등 저장소 규약을 지키고, 고친 뒤
   상태를 한 줄로 보고한다. 변경은 커밋 전 검토용으로 제시하고 원격 푸시는 사용자 지시
   전까지 하지 않는다.

## 주간(읽기 전용) 리뷰

주기 리뷰나 큰 발굴은 절차가 길다. 그때만 `references/weekly-review.md` 를 읽고 그대로
따른다(스캔 순서·중복 제거·순위·3종 포매팅·승인 게이트). 상시로는 읽지 않는다.

---

출처: **One Skill to Rule Them All** — Eoghan Henn and contributors (rebelytics.com),
https://github.com/rebelytics/one-skill-to-rule-them-all · 라이선스: **CC BY 4.0**
(전문은 같은 디렉터리 `LICENSE`). dotskills 가 경량 온디맨드로 재작성했다(변경 내역은
`SOURCE.md`).
