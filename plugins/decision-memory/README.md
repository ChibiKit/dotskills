# decision-memory

사용자가 정한 결정·정정·검증·실패·대기를 SQLite 로 기록하고 검색한다(`scripts/dm.mjs`). 외부 호출 0.

## DB 위치

1. `--db <파일>` 또는 `DM_DB` (절대 경로만, UNC·상대 경로 거부. `C:` 는 허용)
2. `${DOTSKILLS_HOME:-~/.dotskills}/decision-memory/<프로젝트>.db`

## 프로젝트 식별자 (모든 명령 공통, `lib/project.mjs`)

`--project <이름>` 을 주면 그대로 쓴다. 생략하면 **작업 폴더(`--cwd`, 없으면 프로세스의 현재 폴더)** 에서 정한다.
기록(add·supersede·close)·검색·점검(check)·요약(brief)·진단(dm-guide doctor)·안내문의 기록 명령·가져오기·결정 훅이 모두 같은 함수를 쓴다.

```
식별자 = <git 공통 디렉터리 이름을 [A-Za-z0-9._-] 로 정규화한 것> + "-" + sha256(git 공통 디렉터리 절대 경로)[0..8]
```

- git 공통 디렉터리는 `git rev-parse --git-common-dir` 와 같은 값이다(git 을 실행하지 않고 `.git`·`commondir` 파일을 읽는다). 해시 입력은 실제 경로를 `/` 구분자로 통일한 문자열이고, **대소문자를 무시하는 플랫폼(Windows·macOS)에서만** 소문자로 바꾼다. 구분하는 환경(Linux 등)에서는 `/srv/Repo` 와 `/srv/repo` 가 다른 저장소라 원래 경로 그대로 해시한다.
- 같은 저장소의 **워크트리는 공통 디렉터리가 같아 같은 프로젝트**로 묶인다. 이름은 워크트리 폴더가 아니라 본 저장소 폴더 이름이다.
- "project a" 와 "project+a" 처럼 이름 정규화가 같은 서로 다른 저장소는 해시가 달라 섞이지 않는다.
- git 저장소 밖이면 `default`.
- `dm.mjs project [--cwd <폴더>]` 가 식별자를 출력한다.

## 검색과 요약

`dm show <번호>...`는 번호로 기록을 찾아 상태와 함께 배열로 출력한다. `17`은 결정과 정정을 모두 보고, `decision:17`·`correction:10`은 그 종류만 본다. 없는 번호는 빠진다.

`dm search`·`dm show`·`dm list-pending`은 기존 DB를 읽기 전용으로 연다. DB가 없으면 파일이나 폴더를 만들지 않고 `[]`를 출력한다.

`dm brief`는 활성 결정 앞에 최근 정정을 최신순으로 싣는다. 활성 결정이 있으면 정정 절은 출력 상한(기본 2048바이트)의 절반까지 쓴다. 활성 결정이 없으면 정정에 전체 예산을 쓸 수 있다. 가장 최신 정정이 한 줄로 들어가지 않으면 바이트 상한에 맞춰 줄인다.

`dm search`는 관련도를 먼저 보고, 비슷하면 최신 기록을 앞에 둔다. 대체된 기록은 `--all` 을 줄 때만 나온다.

## 옛 결정 대체

```
dm add decision --text "<새 결정>" --replaces 171
dm add correction --text "<정정>" --enforce none "<사유>" --replaces 171
dm supersede --old 171 --by 172
```

`--replaces`는 새 기록을 남기면서 옛 기록을 같은 트랜잭션에서 비활성화한다. 대상은 결정 번호(`171`, `#171`) 또는 `correction:<번호>`다. 정정도 결정을 대체할 수 있다. 대체된 결정은 검색·요약·프롬프트·읽기 관문에 나오지 않는다. `supersede --by`는 이미 있는 두 기록을 잇고, `--by correction:<번호>`도 받는다.

`add`는 새 글과 낱말이 많이 겹치는 활성 결정을 최대 3건 `similar`로 보여 준다. 자동으로 대체하지는 않는다. 번호를 적지 않은 체크리스트 항목이 같은 일을 다루는 듯하면 `checklist`로 함께 보여 준다.

이 기능은 `decisions`와 `corrections`에 열을 더한다. 옛 DB는 첫 기록 때 한 번 바뀌며, 그 전에 같은 폴더에 `<이름>.db.before-replaces.bak` 사본을 만든다. 사본을 만들지 못하면 바꾸지 않고 멈춘다. 열을 더하기만 하므로 옛 판의 `dm.mjs`도 같은 DB를 읽고 쓴다. 다만 옛 판은 대체된 정정을 가려내지 못한다.

## 낡은 번호 찾기

`dm check [--cwd <폴더>] [--json]`은 저장소 루트의 `CHECKLIST.md`에서 끝나지 않은 항목이 적은 `dm #N`, `dm: N+M` 을 DB와 맞춰 본다.

| 절 | 뜻 |
|---|---|
| 결정 충돌 | 대체된 결정을 가리키거나(지금 유효한 번호를 함께 알린다) 없는 번호를 가리킨다 |
| 없어진 장치 | 활성 정정에 연결한 파일이 없어졌다 |

문제가 없으면 아무것도 출력하지 않는다. 문제가 있어도 종료 코드는 0이다. 파일과 DB를 고치지 않는다. 번호만 보므로 번호 없이 적은 결정과 코드 안의 충돌은 찾지 못한다.

## 훅 (`hooks/hooks.json`)

설치기가 Claude Code, Codex, Antigravity, OpenCode, Grok CLI에 등록한다. 뒤의 세 호스트와 Claude Code·Codex의 SessionStart는 `scripts/hook-bridge.mjs`가 맡는다.

| 이벤트 | 하는 일 |
|---|---|
| SessionStart, PostCompact | 결정 요약(2KB)과 결정 충돌(400바이트)을 싣는다. 세션 시작은 `scripts/hook-bridge.mjs` 하나가 다른 플러그인의 글과 함께 싣고, 압축 뒤에는 같은 호스트의 project-journal이 요약을 넣으면 충돌만 싣는다 |
| UserPromptSubmit | 관련 결정·정정을 최대 3건(1KB) 싣는다. 관련 결정이 있으면 정정이 많아도 한 자리를 남긴다. 한 세션에 같은 기록은 한 번만 싣고, 압축 뒤에는 다시 싣는다 |
| PreToolUse | 아래 읽기 관문 |
| Stop | 결정·정정을 말한 턴에 DB에 새 기록이 없거나 그 턴에 새 충돌이 생기면 이어서 처리하게 한다. 한 발화에 최대 2번이다 |

- 결정·정정을 말했는지는 낱말로 어림한다. 묻는 말은 세지 않는다.
- 사람이 쓴 글만 본다. Orca가 넣은 에이전트 메일(`──── From: …`)·안내·자동화 실행은 결정을 인용해도 세지 않는다. 소유자가 항목에 쓴 답은 센다.
- 기록 여부는 대화가 아니라 DB의 새 번호로 확인한다. 그래서 같은 때 다른 세션이 같은 프로젝트에 남긴 기록도 센다. 다른 프로젝트 DB에 남긴 기록은 세지 않는다.
- 세션 상태는 `<DOTSKILLS_HOME|~/.dotskills>/state/decision-memory/sessions/`에 두고 7일(`DOTSKILLS_STATE_TTL_DAYS`) 동안 쓰지 않으면 지운다. 다른 플러그인에 최근 파일·잠금·`active/` 표시가 있는 세션의 것은 남긴다. 프롬프트 원문은 저장하지 않는다.
- 결정 충돌 검사의 답은 `state/decision-memory/checks/`에 적어 두고, 체크리스트의 시각·크기나 DB에 있는 결정·정정의 번호나 대체 관계가 바뀌면 다시 계산한다. `dm check`는 언제나 다시 계산한다.
- Antigravity에는 압축 이벤트가 없어 압축 뒤에 다시 싣지 못한다.
- Grok CLI는 SessionStart·UserPromptSubmit·PostCompact가 낸 글을 버린다. 다리가 `state/grok-context/`에 적어 두었다가 다음 도구 결과에 붙인다. 도구를 쓰지 않는 턴에는 전하지 못하고 그다음 도구 결과까지 남는다.
- Codex 회차 작업자(`DUALTRACK_CODEX=1`)와 백지 검수 작업자에게는 돌지 않는다.
- 훅이 실패하면 막지 않고 지나간다.

## 정정 기록과 장치 연결

`dm add correction --text "<정정>" --quote "<원문>"`에는 `--enforce <파일>` 또는 `--enforce-task <id>` 중 하나를 붙인다. 상대 경로는 `--cwd`를 기준으로 풀며, 이 옵션을 생략하면 현재 폴더를 쓴다.

문서·행동 규칙은 `--enforce doc "<문서 경로>"`로 존재하는 문서 한 개를 연결하거나 `--enforce none "<사유>"`으로 장치를 연결하지 않는 사유를 남긴다.

장치 파일은 기존 일반 파일이어야 한다. 확장자가 `.mjs`, `.cjs`, `.js`, `.ts`, `.rs`, `.ps1`, `.sh`, `.cmd`, `.exe`인 파일, `hooks.json`, 또는 `hooks`나 `.githooks` 바로 아래의 확장자 없는 파일을 받는다.

과제를 연결할 때는 `--enforce-test <파일>`도 필요하다. `--enforce-repo <폴더>`를 생략하면 작업 폴더가 속한 Git 저장소의 루트를 쓴다. 시험 파일은 그 저장소 안의 `*.test.{mjs,js,ts,cjs}` 또는 `tests/*.rs`여야 한다. 원장 `.dualtrack/tasks.json`에 과제가 `spec`, `built`, `failed`, `stale` 상태로 남아 있고, `check`나 `gate`가 시험을 경로 토큰으로 가리켜야 한다. 연결은 `ref`에 남기며 `--ref`로 준 값은 앞에 둔다.

## 읽기 관문

`scripts/read-gate.mjs`는 세션 작업 폴더의 DB에서 정정 전체와 최근 활성 결정 최대 20건을 읽는다. 편집·위임·깨우기와 일부 구현·착지 명령을 호출하면 미전달 기록을 차단 사유로 한 쪽씩 보낸다. 이전 결정은 `dm search "<검색어>" --kind decision`으로 찾는다. 모든 쪽을 전달하면 호출을 허용하고 `<DOTSKILLS_HOME|~/.dotskills>/state/decision-read/<프로젝트>/`에 세션별 영수증을 남긴다. 부모 세션의 영수증도 인정하며 대상 기록이 추가되거나 본문이 바뀌면 다시 보낸다. DB가 없으면 조용히 통과하고 읽기나 실행이 실패하면 표준 오류에 경고를 쓰고 통과한다.

장치 연결 검사는 시험의 실패 여부와 장치의 효과를 확인하지 않는다. 기록을 전달했다고 해서 세션이 내용을 이해했다는 뜻은 아니다. 병렬 호출은 마지막 쪽을 받기 전에 통과할 수 있고 기록이 늘면 첫 전달도 늦어진다.

관문은 세션 작업 폴더가 속한 저장소의 기록만 본다. 셸로 파일에 직접 쓰거나 명령을 감추면 관문을 지나간다. `agent_id`가 없는 하위 에이전트는 부모 영수증을 쓴다.

## 가져오기 (`scripts/dm-import.mjs`)

`--file <md> [--project <id>] [--route <scope>=<id|@저장소경로>]... [--dry-run]`. 항목의 scope 가 `--route` 에 있으면 그 프로젝트, 아니면 `--project`(기본: 작업 폴더의 식별자)로 간다. `--route` 는 `--db` 와도 `DM_DB` 와도 함께 쓸 수 없다(둘 다 모든 프로젝트를 한 파일로 보내 분리를 무력화하므로 오류로 거절한다).
`@경로` 는 그 저장소의 식별자로 바뀐다. dry-run 은 대상 프로젝트·DB 파일·건수만 보여 주고 아무 것도 만들지 않는다.

## 자동 백업 (`scripts/dm-maintain.mjs backup`)

SessionStart 가 하루 한 번 분리 실행한다. `DM_DB` 가 없으면 decision-memory 폴더의 **모든 `*.db`** 를 백업하고, 하루 한 번 상태는 DB별(`state/decision-memory/last-backup/<백업 이름>.json`)로 둔다. 백업 이름은 `<DB 파일 이름>-<DB 절대 경로 해시 8자>`(예: `alpha-11111111-1a2b3c4d`)라 사본은 `<백업 이름>-YYYYMMDD.db` 가 된다 — 이름이 같은 다른 폴더의 DB 나 다른 PC 의 같은 프로젝트 DB 가 서로 사본을 덮거나 "오늘 사본 있음"으로 건너뛰지 않는다. 경로 해시는 대소문자를 무시하는 플랫폼에서만 소문자로 본다. `dm-backup list --name` 에도 이 백업 이름을 쓴다(이전 버전의 `<DB 파일 이름>-YYYYMMDD.db` 사본은 자동 정리 대상이 아니므로 필요 없으면 손으로 지운다).
백업은 `--dest` > `DM_NAS_DIR` > `state/local.json` 의 `backupDir` > `<DOTSKILLS_HOME>/backups/dm` 순으로 정한 곳에 둔다. `state/local.json` 의 `backupDenyRoots` 아래는 거부한다(같은 디스크인지는 검사하지 않는다). 복원 대상(주 DB)은 위 DB 위치 규칙을 따른다.
