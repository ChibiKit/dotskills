# decision-memory

사용자가 정한 결정·정정·검증·실패·대기를 SQLite 로 기록하고 검색한다(`scripts/dm.mjs`). 외부 호출 0.

## DB 위치

1. `--db <파일>` 또는 `DM_DB` (절대 경로만, UNC·상대 경로 거부. `C:` 는 허용)
2. `${DOTSKILLS_HOME:-~/.dotskills}/decision-memory/<프로젝트>.db`

## 프로젝트 식별자 (모든 명령 공통, `lib/project.mjs`)

`--project <이름>` 을 주면 그대로 쓴다. 생략하면 **작업 폴더(`--cwd`, 없으면 프로세스의 현재 폴더)** 에서 정한다.
기록(add·supersede·close)·검색·요약(brief: SessionStart·PostCompact)·진단(dm-guide doctor)·안내문의 기록 명령·가져오기·session-workflow 자동 검색이 모두 같은 함수를 쓴다.

```
식별자 = <git 공통 디렉터리 이름을 [A-Za-z0-9._-] 로 정규화한 것> + "-" + sha256(git 공통 디렉터리 절대 경로)[0..8]
```

- git 공통 디렉터리는 `git rev-parse --git-common-dir` 와 같은 값이다(git 을 실행하지 않고 `.git`·`commondir` 파일을 읽는다). 해시 입력은 실제 경로를 `/` 구분자로 통일한 문자열이고, **대소문자를 무시하는 플랫폼(Windows·macOS)에서만** 소문자로 바꾼다. 구분하는 환경(Linux 등)에서는 `/srv/Repo` 와 `/srv/repo` 가 다른 저장소라 원래 경로 그대로 해시한다.
- 같은 저장소의 **워크트리는 공통 디렉터리가 같아 같은 프로젝트**로 묶인다. 이름은 워크트리 폴더가 아니라 본 저장소 폴더 이름이다.
- "project a" 와 "project+a" 처럼 이름 정규화가 같은 서로 다른 저장소는 해시가 달라 섞이지 않는다.
- git 저장소 밖이면 `default`.
- `dm.mjs project [--cwd <폴더>]` 가 식별자를 출력한다.

## 검색과 요약

`dm search`와 `dm list-pending`은 기존 DB를 읽기 전용으로 연다. DB가 없으면 파일이나 폴더를 만들지 않고 `[]`를 출력한다.

`dm brief`는 활성 결정 앞에 최근 정정을 최신순으로 싣는다. 활성 결정이 있으면 정정 절은 출력 상한(기본 2048바이트)의 절반까지 쓴다. 활성 결정이 없으면 정정에 전체 예산을 쓸 수 있다. 가장 최신 정정이 한 줄로 들어가지 않으면 바이트 상한에 맞춰 줄인다.

## 정정 기록과 장치 연결

`dm add correction --text "<정정>" --quote "<원문>"`에는 `--enforce <파일>` 또는 `--enforce-task <id>` 중 하나를 붙인다. 상대 경로는 `--cwd`를 기준으로 풀며, 이 옵션을 생략하면 현재 폴더를 쓴다.

문서·행동 규칙은 `--enforce doc "<문서 경로>"`로 존재하는 문서 한 개를 연결하거나 `--enforce none "<사유>"`으로 장치를 연결하지 않는 사유를 남긴다.

장치 파일은 기존 일반 파일이어야 한다. 확장자가 `.mjs`, `.cjs`, `.js`, `.ts`, `.rs`, `.ps1`, `.sh`, `.cmd`, `.exe`인 파일, `hooks.json`, 또는 `hooks`나 `.githooks` 바로 아래의 확장자 없는 파일을 받는다.

과제를 연결할 때는 `--enforce-test <파일>`도 필요하다. `--enforce-repo <폴더>`를 생략하면 작업 폴더가 속한 Git 저장소의 루트를 쓴다. 시험 파일은 그 저장소 안의 `*.test.{mjs,js,ts,cjs}` 또는 `tests/*.rs`여야 한다. 원장 `.dualtrack/tasks.json`에 과제가 `spec`, `built`, `failed`, `stale` 상태로 남아 있고, `check`나 `gate`가 시험을 경로 토큰으로 가리켜야 한다. 연결은 `ref`에 남기며 `--ref`로 준 값은 앞에 둔다.

## 읽기 관문

`scripts/read-gate.mjs`는 세션 작업 폴더의 DB에서 정정 전체와 최근 활성 결정 최대 20건을 읽는다. 편집·위임·깨우기와 일부 구현·착지 명령을 호출하면 미전달 기록을 차단 사유로 한 쪽씩 보낸다. 이전 결정은 `dm search "<검색어>" --kind decision`으로 찾는다. 모든 쪽을 전달하면 호출을 허용하고 `<DOTSKILLS_HOME|~/.dotskills>/state/decision-read/<프로젝트>/`에 세션별 영수증을 남긴다. 부모 세션의 영수증도 인정하며 대상 기록이 추가되거나 본문이 바뀌면 다시 보낸다. DB가 없으면 조용히 통과하고 읽기나 실행이 실패하면 표준 오류에 경고를 쓰고 통과한다.

장치 연결 검사는 시험의 실패 여부와 장치의 효과를 확인하지 않는다. 기록을 전달했다고 해서 세션이 내용을 이해했다는 뜻은 아니다. 병렬 호출은 마지막 쪽을 받기 전에 통과할 수 있고 기록이 늘면 첫 전달도 늦어진다.

관문은 세션 작업 폴더가 속한 저장소의 기록만 본다. 셸로 파일에 직접 쓰거나 명령을 감추면 관문을 지나간다. `agent_id`가 없는 하위 에이전트는 부모 영수증을 쓴다. Codex 대화형 세션은 Stop 결정 검사 범위 밖이다.

## 가져오기 (`scripts/dm-import.mjs`)

`--file <md> [--project <id>] [--route <scope>=<id|@저장소경로>]... [--dry-run]`. 항목의 scope 가 `--route` 에 있으면 그 프로젝트, 아니면 `--project`(기본: 작업 폴더의 식별자)로 간다. `--route` 는 `--db` 와도 `DM_DB` 와도 함께 쓸 수 없다(둘 다 모든 프로젝트를 한 파일로 보내 분리를 무력화하므로 오류로 거절한다).
`@경로` 는 그 저장소의 식별자로 바뀐다. dry-run 은 대상 프로젝트·DB 파일·건수만 보여 주고 아무 것도 만들지 않는다.

## 자동 백업 (`scripts/dm-maintain.mjs backup`)

SessionStart 가 하루 한 번 분리 실행한다. `DM_DB` 가 없으면 decision-memory 폴더의 **모든 `*.db`** 를 백업하고, 하루 한 번 상태는 DB별(`state/decision-memory/last-backup/<백업 이름>.json`)로 둔다. 백업 이름은 `<DB 파일 이름>-<DB 절대 경로 해시 8자>`(예: `alpha-11111111-1a2b3c4d`)라 사본은 `<백업 이름>-YYYYMMDD.db` 가 된다 — 이름이 같은 다른 폴더의 DB 나 다른 PC 의 같은 프로젝트 DB 가 서로 사본을 덮거나 "오늘 사본 있음"으로 건너뛰지 않는다. 경로 해시는 대소문자를 무시하는 플랫폼에서만 소문자로 본다. `dm-backup list --name` 에도 이 백업 이름을 쓴다(이전 버전의 `<DB 파일 이름>-YYYYMMDD.db` 사본은 자동 정리 대상이 아니므로 필요 없으면 손으로 지운다).
백업은 `--dest` > `DM_NAS_DIR` > `state/local.json` 의 `backupDir` > `<DOTSKILLS_HOME>/backups/dm` 순으로 정한 곳에 둔다. `state/local.json` 의 `backupDenyRoots` 아래는 거부한다(같은 디스크인지는 검사하지 않는다). 복원 대상(주 DB)은 위 DB 위치 규칙을 따른다.
