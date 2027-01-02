<div align="center">

# dotskills

**코딩 에이전트를 위한 이식 가능한 스킬, 훅, 로컬 기억.**<br/>
한 번 설치하면 다섯 호스트에 적용됩니다. 필수 설정은 없습니다.

[![Release](https://img.shields.io/github/v/release/ChibiKit/dotskills?color=4f5d75)](https://github.com/ChibiKit/dotskills/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-4f5d75)](../../LICENSE)
[![Node.js 22.16+ or 24+](https://img.shields.io/badge/node-22.16%2B%20%7C%2024%2B-4f5d75)](https://nodejs.org)
[![Hosts: 5](https://img.shields.io/badge/hosts-5-ef8354)](#지원-호스트)
[![Docs: Wiki](https://img.shields.io/badge/docs-wiki-ef8354)](https://github.com/ChibiKit/dotskills/wiki)

[English](../../README.md) | 한국어 | [日本語](README.ja.md) | [简体中文](README.zh-CN.md) | [繁體中文](README.zh-TW.md) | [Español](README.es.md) | [Français](README.fr.md) | [Deutsch](README.de.md)

[빠른 시작](#빠른-시작) · [지원 호스트](#지원-호스트) · [주요 기능](#주요-기능) · [아키텍처](#아키텍처) · [위키](https://github.com/ChibiKit/dotskills/wiki)

</div>

![설치기가 Claude Code, Codex CLI, Antigravity, OpenCode, Grok CLI 를 설정합니다. 다섯 호스트는 같은 Node.js 훅 처리기를 부릅니다. 처리기는 context.db, 모듈 지도 색인, runtime.db 를 가진 Rust 엔진과 두 단계 결정 기억, 프로젝트의 GUIDE.md 와 JOURNAL.md 를 씁니다.](../diagrams/architecture.svg)

> 이 문서는 [영문 README](../../README.md)를 옮긴 것입니다. 내용이 다르면 영문판이 맞습니다. 위키는 영어로 되어 있습니다.

## 왜 dotskills인가

코딩 에이전트는 정한 것을 잊고, 컨텍스트를 로그로 채우고, 다 쓴 워크트리를 남겨 둡니다.
에이전트를 둘 이상 쓰면 설정도 하나씩 손으로 맞춰야 합니다. dotskills는 이 일을 내 PC에서
한 번에 처리하고, 설치된 모든 에이전트에 적용합니다.

| 하는 일 | dotskills 없이 | dotskills 사용 |
|---|---|---|
| 긴 테스트·빌드 로그 읽기 | 호스트의 한도까지 로그가 컨텍스트를 차지합니다 | `context-mode`가 오류와 짧은 요약만 전달합니다. 원문은 기본 48시간 동안 SQLite FTS5로 검색할 수 있습니다 |
| 지난 결정 지키기 | 옛 대화나 메모를 뒤집니다 | `decision-memory`가 두 단계로 알려 줍니다. 세션을 시작할 때는 한 줄 요약을, 도구를 쓸 때는 그 호출에 맞는 기록만 줍니다. 치명적인 기록은 세션마다 한 번 호출을 막습니다 |
| 결정 바꾸기 | 옛 결정이 자꾸 되살아납니다 | `--replaces`로 옛 결정을 내리고, `dm.mjs check`로 아직 옛 결정을 인용하는 미완료 체크리스트 항목을 찾습니다 |
| 열어 볼 파일 찾기 | 모듈 지도를 통째로 읽습니다 | `map query --with-guide`가 파일을 세 개까지만 보여 줍니다. 이 저장소에서는 읽을 양이 97.9% 줄었습니다 |
| 프로젝트 파악하기 | README와 코드를 읽으며 짐작합니다 | 3KB 이하의 카드 `GUIDE.md` 한 장에 목적, 시작할 파일, 검증 방법, 지킬 원칙, 흔한 실수가 있습니다 |
| 변경 뒤 시험 고르기 | 전부 돌리거나 짐작으로 고릅니다 | `test-affected`가 변경이 닿을 수 있는 시험을 보여 줍니다. 확신할 수 없으면 전체를 고릅니다 |
| dotskills 자체의 커밋 점검 | 훅, 스킬, 카드, CLI 시험을 매번 돌립니다 | `eval-gate`가 커밋이 그 부분을 건드렸을 때만 돌립니다 |
| AI 모델 고르기 | 에이전트의 기억에 기댑니다 | 선택 플러그인 `master-prompt`가 당일에 네 가지를 확인하게 합니다. 실제 제공 여부, 상업 라이선스, 하드웨어와 단가, 언어·분야 적합성입니다 |
| Claude Code 새 세션 시작 | 무엇을 해 봤는지 다시 설명합니다 | 프로젝트에 `JOURNAL.md`가 있으면 훅이 내용을 되살립니다 |
| 푸시 뒤 정리 | 병합된 워크트리를 직접 지웁니다 | 병합됐고 깨끗한 워크트리만 지웁니다. 확실하지 않으면 남깁니다 |
| 여러 에이전트 설정 | 호스트마다 훅 설정을 고칩니다 | `install` 한 번으로 찾은 호스트를 최대 다섯 개까지 모두 설정합니다. 설정 파일은 한 번에 통째로 바꾸고, `uninstall`로 되돌립니다 |

실측 비교는 [벤치마크](#dotskills-없이-vs-dotskills-사용)에 있습니다.

코어에는 텔레메트리가 없고, 코어 플러그인은 데이터를 밖으로 보내지 않습니다. 스킬은 어느 언어로 요청해도 동작하며,
[답변 언어](#답변-언어)는 따로 정할 수 있습니다. 명령 출력은 기본이 영어이고, `DOTSKILLS_LANG=ko`이거나 시스템 로케일이 한국어면
한국어로 나옵니다. 스킬 본문은 아직 대부분 한국어입니다.

## 지원 호스트

설치기가 PC에 있는 호스트를 찾아 설정하고, 없는 호스트는 건너뜁니다.

| 기능 | Claude Code | Codex CLI | Antigravity | OpenCode ¹ | Grok CLI |
|---|:---:|:---:|:---:|:---:|:---:|
| `context-mode` | 출력을 요약으로 교체 | 요약을 덧붙임 ² | 출력을 요약으로 교체 | 출력을 요약으로 교체 | 출력을 요약으로 교체 |
| `decision-memory` | ✅ | ✅ | ✅ | ✅ | ✅ ³ |
| `verify-harness` | ✅ | ✅ | ✅ | ✅ | ✅ ³ |
| `blind-audit` | ✅ | ✅ | ✅ | — | ✅ ³ |
| `maintenance`: 푸시 뒤 워크트리 정리 | ✅ | ✅ | ✅ | ✅ | ✅ ³ |
| `maintenance`: 오래된 임시 폴더 정리 | ✅ | ✅ ⁴ | — | — | — |
| `project-journal`, `modular-build` | ✅ | — | — | — | — |
| 선택: 요청할 때만 쓰는 스킬 ⁵ | ✅ | ✅ | ✅ | ✅ | ✅ |
| 선택: `parallel-orchestration` | ✅ | ✅ | — | — | — |
| 선택: `gortex` | ✅ | ✅ ⁴ | ✅ | — | — |
| 선택: `jev` | ✅ | — | ✅ | — | ✅ ³ |
| 직접 만든 플러그인 | ✅ | ✅ | ✅ | ✅ | ✅ |

¹ OpenCode의 훅은 `opencode.json`이 이미 있어야 등록됩니다. 없으면 `{}`만 적은 파일을 만드십시오.<br/>
² Codex는 원래 출력을 그대로 두므로 `context-mode`를 써도 컨텍스트가 줄지 않습니다.<br/>
³ 대화형 세션의 Grok CLI는 신뢰한 폴더에서만 훅을 실행합니다. 프로젝트마다 `/hooks-trust`를 한 번 실행하십시오.<br/>
⁴ Codex에서는 dotskills 플러그인 마켓플레이스가 이 훅을 제공합니다. `codex plugin marketplace add https://github.com/chibikit/dotskills.git`을 한 번 실행한 뒤 `install`을 다시 실행하십시오.<br/>
⁵ `daily-simplify`, `humanizer-ko`, `impeccable`, `master-prompt`, `task-observer`, `visual-briefing`.

| 플랫폼 | 상태 | 엔진 |
|---|---|---|
| Windows 11, x64 | 주 플랫폼. 테스트와 벤치마크를 여기서 돌립니다 | 미리 빌드한 파일 또는 Rust로 빌드 |
| Windows 10, x64 | Windows 11과 같은 코드. 따로 시험하지 않았습니다 | 미리 빌드한 파일 또는 Rust로 빌드 |
| macOS·Linux, x64·arm64 | 코드는 있지만 이번 릴리스에서 시험하지 않았습니다 | 미리 빌드한 파일 또는 Rust로 빌드 |

파일 위치와 호스트별 제약은 [Supported Hosts](https://github.com/ChibiKit/dotskills/wiki/Supported-Hosts)에 있습니다.

## 빠른 시작

Git과 Node.js가 필요합니다. Node.js는 22.x라면 22.16 이상, 아니면 24 이상을 쓰십시오. 23에는
`decision-memory`에 필요한 SQLite 전문 검색이 없습니다. 설치기는 Windows, macOS, Linux용으로 미리 빌드한 엔진을 내려받아
SHA-256을 확인합니다. PC에 맞는 파일이 없으면 [Rust](https://rustup.rs)로 직접 빌드합니다. 엔진은 `context-mode`, hub, 임시 폴더
정리에 필요합니다. 나머지 코어 플러그인은 Node.js만 있으면 됩니다.

```sh
# Clone somewhere permanent. The installed commands refer back to this folder.
git clone https://github.com/ChibiKit/dotskills.git
cd dotskills

node scripts/cli.mjs install --dry-run   # preview, changes nothing
node scripts/cli.mjs install
node scripts/cli.mjs doctor              # check the result
```

설치한 명령이 이 폴더를 계속 참조하므로 옮기거나 지우지 않을 곳에 클론하십시오. 에이전트를 다시 시작하고
Git 저장소를 열면 코어 플러그인을 바로 쓸 수 있습니다.

`~/.dotskills/bin`을 `PATH`에 더하면 어느 폴더에서든 명령을 `dotskills <command>`로 실행할 수 있습니다. 이 프로그램이
엔진입니다. 엔진을 설치하지 못했다면 대신 클론한 폴더에서 `npm link`를 실행하십시오.
`context`, `tmp-clean`, `hub`, `map index`, `map query`에는 네이티브 엔진이 필요합니다. `map check`는 엔진 없이도 쓸 수 있습니다. 제거해도 결정 기록, 저널, 설정은 남습니다.
제거 방법과 업그레이드, OS별 안내는
[Getting Started](https://github.com/ChibiKit/dotskills/wiki/Getting-Started)와 [문제 해결](../reference/troubleshooting.md)에 있습니다.

### 지시 파일 점검하기

```sh
dotskills doctor --instructions          # 읽기 전용 점검
dotskills instructions                   # 미리 보기, 아무것도 바꾸지 않습니다
dotskills instructions --only <IDs>      # ID가 바뀌면 다시 미리 보고 새 해시를 사용합니다.
dotskills instructions --apply --only <IDs> --plan <hash>
dotskills instructions --restore <ID>
```

`doctor --instructions`는 다섯 호스트의 최상위 지시 파일을 한 화면에서 점검합니다. 중복, 충돌, 남은 흔적, 손상된 마커를 알려 주고 아무것도 쓰지 않습니다. 전체 결과는 `--json`으로 볼 수 있습니다.

`instructions`는 기본이 미리 보기입니다. 적용하려면 미리 보기에 나온 ID와 계획 해시를 함께 넘기십시오. 쓰기 전에 파일을 백업하고, 고르지 않은 내용은 그대로 둡니다. 그사이 파일이 바뀌었거나 마커가 손상됐으면 아무것도 쓰지 않습니다. `--restore`에는 적용 ID를 넣으며, 적용 뒤에 직접 고친 파일은 덮지 않습니다. 메시지는 [CLI 출력 언어](#cli-출력-언어)를 따릅니다.

## 주요 기능

### v2.1.0의 새 기능

- **미리 빌드한 엔진.** 릴리스에 Windows, macOS, Linux용 엔진이 들어 있습니다. 직접 빌드할 때만 Rust가 필요합니다.
  [엔진 설치](../reference/troubleshooting.md#engine-installation)를 보십시오.
- **작업 흐름 가드.** hub를 쓰는 프로젝트에서 `hub-workflow-guard`가 에이전트의 작업 전에 네 가지를 확인합니다. 이슈, 승인된 명세,
  최신 브리프, 경로 소유권입니다. 다른 프로젝트에는 영향이 없습니다. [가드레일](../reference/guardrails.md#hub-workflow-guard)을 보십시오.
- **영어와 한국어 CLI.** 모든 명령에 `--help`가 있습니다. `dotskills`만 실행하면 도움말을 보여 주고 0으로 끝납니다. 인자가 빠졌거나 모르는 명령·옵션이면 2로 끝납니다.
  `hub` 명령과 직접 실행한 엔진에는 [예외](../reference/cli.md#exit-codes)가 있습니다. [CLI 참조](../reference/cli.md)를 보십시오.
- **실제 커밋으로 남기는 근거.** `R2Pass`와 `Done`에는 저장소에 실제로 있는 커밋과 현재 내용에 대한 검수가 필요합니다.
  Git 저장소 밖에서는 커밋 ID의 형식만 확인합니다. [근거](../reference/hub.md#evidence)를 보십시오.

### 스킬

코어 플러그인 7개는 기본으로 켜져 있습니다. 선택 플러그인 9개는 원할 때 켭니다.

```sh
dotskills enable visual-briefing
dotskills install
```

| 코어 플러그인 | 하는 일 |
|---|---|
| `context-mode` | 긴 명령 출력을 PC에 저장하고 에이전트에는 짧은 요약을 줍니다. 엔진이 필요합니다 |
| `decision-memory` | 프로젝트에서 정한 것을 기록하고, 지금 유효한 결정을 에이전트에 다시 알려 줍니다 |
| `project-journal` | 알아낸 것, 막힌 길, 다음 할 일을 세션이 바뀌어도 남깁니다 |
| `modular-build` | 모듈 지도를 관리하고 너무 커진 파일을 알려 줍니다. `guide check`와 `map query --with-guide`는 [프로젝트 카드와 PR 평가](../guide.md)를 보십시오 |
| `verify-harness` | 문서에 적힌 명령이 코드와 맞는지 확인하고, 하드코딩된 비밀 값을 막습니다 |
| `blind-audit` | 독립 검수를 조율합니다. 프로젝트에서 켜기 전에는 동작하지 않습니다 |
| `maintenance` | 오래된 임시 폴더와 병합된 워크트리를 지웁니다 |

| 선택 플러그인 | 하는 일 |
|---|---|
| `daily-simplify` | 로컬 근거를 보고 정리할 곳을 제안합니다. 파일은 고치지 않습니다 |
| `gortex` | 코드 그래프 도구. GitHub에서 제3자 바이너리를 내려받습니다 |
| `humanizer-ko` | 기계가 쓴 듯한 한국어 글을 다듬습니다 |
| `impeccable` | 화면을 설계하고 평가하고 다듬습니다. 처음 실행할 때 약 22MB인 제3자 엔진을 내려받아 SHA-256을 확인합니다 |
| `jev` | 판단을 맡긴 글을 외부 모델로 보냅니다. API 키가 없어도 됩니다. Jev, OpenAI Decisions, 소형 API 모델, 로그인한 구독형 CLI 순으로 자동 폴백하며, CLI는 소형 모델을 훅 없이 한 번만 실행합니다. 모두 쓸 수 없으면 `degraded` 결과를 돌려줍니다 |
| `master-prompt` | 호스트마다 전역 지시 파일에 공통 작업 원칙을 넣습니다. AI 모델을 고르기 전에 실제 제공 여부, 상업 라이선스, 비용, 언어 적합성을 그날 확인하라는 원칙도 들어 있습니다 |
| `parallel-orchestration` | 여러 에이전트에 일을 나누는 방법을 안내합니다 |
| `task-observer` | 되풀이되는 불편을 스킬 개선으로 연결합니다 |
| `visual-briefing` | 확인된 변경을 한 장으로 비교합니다 |

직접 만든 플러그인도 더할 수 있습니다. [Skills Catalog](https://github.com/ChibiKit/dotskills/wiki/Skills-Catalog)를 보십시오.

### 훅

훅은 세션의 정해진 시점에 실행됩니다. 그래서 에이전트가 규칙을 기억하지 못해도 똑같이 동작합니다.
프롬프트에 결정을 붙이거나, 도구 출력을 줄이거나, 호출을 거부합니다.

- `verify-harness`는 API 키, 토큰, 개인 홈 경로를 소스 파일에 적는 편집을 막습니다. **Rust 프로젝트 안에서는
  Python 파일 작성도 막습니다.** 이 동작은
  [바꿀 수 있습니다](https://github.com/ChibiKit/dotskills/wiki/Hooks-and-Guardrails#python-guard).
- `verify-harness`의 Python 훅인 `py-guard`는 작업 폴더가 아니라, 고치는 파일에서 위로 올라가며 처음 만나는 프로젝트 파일로 판단합니다. 그래서 Rust 저장소 안에 있어도 자체 프로젝트 파일을 둔 Python 앱은 막지 않습니다. `~/.dotskills/py-allow.json`의 `mode`를 `off`, `rust-only`, `auto`(기본값), `always` 중 하나로 정하거나, `dotskills hub serve` 화면의 **가드레일** 버튼에서 같은 파일을 고칠 수 있습니다. v2.1.0부터는 같은 폴더에 `Cargo.toml`과 `pyproject.toml`을 둔 maturin·PyO3 패키지도 막지 않습니다.
- `hub-workflow-guard`는 hub를 쓰는 프로젝트에서 이슈가 있고, 명세가 승인됐고, 브리프가 최신이고, 경로를 다른 이슈가 갖고 있지 않을 때까지 작업을 거부합니다. hub가 없는 프로젝트에는 영향이 없습니다. [가드레일](../reference/guardrails.md)을 보십시오.
- `decision-memory`는 환경변수 전체나 `OPENAI_API_KEY`처럼 이름이 비밀값을 뜻하는 변수의 값을 출력하는 셸 명령을 거부합니다. PowerShell, POSIX 셸, 한 줄로 적은 `node`·`bun`·`deno`·Python 코드에 적용합니다. 이름이나 설정 여부를 확인하는 명령은 그대로 쓸 수 있습니다. 실수를 막는 장치이며 샌드박스는 아닙니다.
- `maintenance`는 깨끗하고, 병합됐고, 아무도 쓰지 않는 워크트리만 지웁니다. 프로젝트 루트에 빈
  `.dotskills-protect` 파일을 두면 그 프로젝트는 정리하지 않습니다.
- `dotskills hook-mode rust`를 실행하면 결정 훅을 Rust 엔진이 처리합니다. `dotskills hook-mode js`로 바로 되돌릴 수 있습니다.
  기본값은 `js`입니다.

전체 훅과 한계는 [Hooks and Guardrails](https://github.com/ChibiKit/dotskills/wiki/Hooks-and-Guardrails)에 있습니다.

### 결정 기억

결정은 저장소마다 하나씩 있는 로컬 SQLite 데이터베이스에 담깁니다. 같은 저장소의 워크트리는 이 기록을 함께 씁니다.

```sh
dm="$HOME/.dotskills/decision-memory/scripts/dm.mjs"
# "add" prints the id of the new record. Use that id with --replaces.
node "$dm" add decision --text "Use SQLite for local state"
node "$dm" add decision --text "Use Postgres for shared state" --replaces <id>
node "$dm" search "state"
node "$dm" check
```

대체된 결정은 검색, 요약, 프롬프트에 더는 나오지 않습니다. 훅은 기록을 두 단계로 씁니다.

1. 세션을 시작할 때는 번호와 한 줄 요약만 적은 목록을 2KB 이내로 넣습니다.
2. 도구를 실행하기 전에는 스코프가 맞는 기록만 씁니다. 치명적이거나, 보안에 관련되거나, 파괴적인 작업에 관한 기록은 세션마다 한 번
   호출을 막고, 나머지는 문맥에 덧붙입니다.

등급과 스코프는 `--grade destructive --scope "git push"`처럼 적습니다. 프롬프트마다 관련된 결정을 넣는 동작은 그대로입니다.

### 컨텍스트 모드

명령이 약 8KB 이상을 출력하면 `context-mode`가 원문을 로컬 SQLite FTS5 색인에 저장합니다. 에이전트는 오류와
요약, `run_id`를 받고, 나머지는 필요할 때 검색합니다.

```sh
dotskills context search --run <run_id> "TypeError"
dotskills context stats
```

두 저장소의 사용법은
[Decision Memory and Context Mode](https://github.com/ChibiKit/dotskills/wiki/Decision-Memory-and-Context-Mode)에 있습니다.

### 프로젝트 지도와 시험 고르기

에이전트가 코드를 덜 읽고 시험을 덜 돌리게 돕는 명령입니다. 따로 켤 필요가 없고, 시키지 않은 일은 하지 않습니다.

```sh
dotskills map index
dotskills map query hook bridge --with-guide
dotskills guide check --root <project>
dotskills test-affected --root <project> --base main --explain
dotskills eval-gate --base main --dry-run
```

- `map`은 파일마다 무슨 일을 하는지 로컬 색인에 담습니다. 검색하면 지도 전체 대신 파일을 세 개까지만 보여 줍니다.
- `guide`는 프로젝트를 설명하는 3KB 이하의 카드 한 장, `GUIDE.md`를 점검합니다.
- `test-affected`는 변경이 닿을 수 있는 Rust, JavaScript, TypeScript, Python 시험을 보여 줍니다. 확신할 수 없으면 전체를 고릅니다.
- `eval-gate`는 dotskills 자체를 고칠 때 씁니다. 커밋이 훅, 스킬, 카드, CLI를 건드렸을 때만 해당 시험을 돌립니다.

## dotskills hub

API 키 없이도 동작하는 `jev` 폴백과 함께 v2.0.0에 추가됐습니다. v2.0.0은 v1.x의 훅, 스킬, CLI 작업 흐름과 호환됩니다.
다만 선택 플러그인 `jev`의 동작 두 가지를 의도적으로 바꿨습니다. 질문에 답할 백엔드가 없으면 종료 코드 3 대신 0으로 끝나고, `.env*` 같은
비밀 파일은 보내지 않고 종료 코드 2로 거부합니다. 자세한 내용은 [변경 기록](../../CHANGELOG.md)에 있습니다.

`dotskills hub`는 사람과 에이전트가 함께 쓰는 로컬 작업 공간으로, 명세와 이슈를 관리합니다.
명세와 이슈, 산출물 목록은 SQLite에, 원본은 `.dotskills/hub-artifacts/`에 저장합니다. 전체를 백업하려면 허브를 종료한 뒤 DB와 이 폴더를 함께 복사하십시오. 화면은 두 가지입니다.


- **사람용:** 명세 편집기, 보드, 산출물 갤러리가 있는 웹 페이지입니다.
- **에이전트용:** 지금 맡은 일을 토큰 예산에 맞춰 줄인 짧은 브리프입니다.

기준 데이터는 SQLite 하나뿐입니다. WAL 모드로 동작하며, 비슷한 명세를 찾을 때는 FTS5를 씁니다. hub는 Rust 엔진의 일부이고
Cargo 의존성을 추가하지 않습니다. 엔진 없이 설치하면 hub는 들어가지 않습니다.

### hub 시작하기

기능이 지켜야 할 규칙을 `nodes.json`에 적습니다.

```json
[
  { "kind": "Requirement", "title": "Search notes", "body": "Return matches while offline" },
  { "kind": "Invariant", "title": "Privacy", "body": "Never send note text to a server" }
]
```

명세와 이슈를 만들고, 파일을 점유한 다음 브리프를 읽습니다.

```sh
dotskills hub init
dotskills hub spec propose --title "Offline search" --north-star "Search works without a network" --nodes-json nodes.json
dotskills hub spec approve SPEC-1
dotskills hub issue create --spec SPEC-1 --title "Add the index" --goal "Index notes with FTS5" \
  --owns "src/search/**" --verify-cmd "npm test" --assignee builder
dotskills hub claim --issue HUB-1 --agent builder --owns "src/search/**"
dotskills hub issue move HUB-1 --to InProgress
dotskills hub brief --agent builder
```

검수자가 확인한 근거를 남기고 마무리합니다.

```sh
dotskills hub issue move HUB-1 --to R1Review
dotskills hub brief HUB-1                      # prints the current brief_hash
dotskills hub stamp --issue HUB-1 --stage R2Pass --sha <commit> --test-cmd "npm test" --test-summary "42 passed" \
  --reviewer <reviewer-model> --author <author-model> --brief-hash <brief_hash>
dotskills hub issue move HUB-1 --to R2Pass
dotskills hub issue move HUB-1 --to Done       # also releases the claims
```

웹 페이지는 `http://127.0.0.1:4317/`에서 엽니다.

```sh
dotskills hub serve --port 4317
```

데이터베이스는 현재 폴더의 `.dotskills/hub.sqlite`이고, 산출물은 `.dotskills/hub-artifacts`에 저장됩니다. `init`은 `.gitignore`를
고치지 않습니다. 커밋하고 싶지 않다면 `.dotskills/hub.sqlite*`와 `.dotskills/hub-artifacts/`를 직접 추가하세요.
`--root`나 `--db`를 지정하지 않으면 Git 워크트리마다 데이터베이스가 따로 생깁니다.

### 화면 언어, 검색, 업그레이드

웹 페이지는 English, 한국어, 日本語, 简体中文, 繁體中文, Español, Français, Deutsch를 지원합니다. 브라우저 언어를 따르며 상단에서 바꿀 수 있습니다. 비슷한 명세를 찾을 때는 FTS5 `trigram` 색인도 함께 써서, 한국어·일본어·중국어의 복합어와 띄어쓰지 않은 글도 찾습니다.

> **업그레이드는 되돌릴 수 없습니다.** v2.0.1 이상이 `hub.sqlite`를 처음 열면 데이터는 그대로 둔 채 스키마를 버전 1에서 2로 올립니다. 그 뒤로 v2.0.0은 이 파일 열기를 거부합니다. 이전 버전으로 돌아갈 수 있어야 한다면, hub를 쓰는 작업이 없을 때 `.dotskills/hub.sqlite*`를 먼저 복사해 두세요.

### 명령

| 명령 | 하는 일 |
|---|---|
| `init` | 데이터베이스를 만듭니다 |
| `spec create` | `--title`과 `--north-star`로 빈 명세를 만듭니다 |
| `spec propose` | 비슷한 명세와 충돌하는 규칙을 먼저 확인한 뒤, 노드를 포함한 명세를 만듭니다 |
| `spec revise <id>` | 새 버전을 저장합니다. `--note`가 필요합니다. `--title`, `--north-star`, `--add-node`, `--nodes-json`을 받습니다 |
| `spec conflicts` | 충돌 목록을 보여 줍니다. `--spec`, `--status open`, `--status resolved`로 거릅니다 |
| `spec resolve-conflict <id>` | 충돌을 닫습니다. `--action supersede`, `keep-existing`, `amend` 중 하나와 `--note`가 필요합니다. `amend`에는 `--amended-text`도 필요하며, 새 문구가 여전히 규칙과 어긋나면 거부합니다 |
| `spec approve <id>` | 명세를 승인합니다. 풀리지 않은 규칙 충돌이 있으면 거부합니다 |
| `spec add-node <id>` | `--kind`, `--title`, `--body`로 노드 하나를 더합니다. `--immutable`을 주면 잠깁니다 |
| `spec list`, `spec show <id>` | 명세를 보여 줍니다 |
| `issue create` | `--title`과 `--goal`이 필요합니다. `--spec`, `--parent`, `--priority`, `--assignee`, `--owns`, `--reads`, `--needs`, `--fails`, `--verify-cmd`도 받습니다 |
| `issue list`, `issue show <id>` | 이슈를 보여 줍니다. `list`는 `--status`와 `--spec`으로 거릅니다 |
| `issue move <id> --to <status>` | 허용된 단계이고 근거가 있을 때 이슈를 옮깁니다 |
| `issue add-constraint <id>` | `--title`과 `--body`로 영구 규칙을 더합니다 |
| `claim` | `--issue`, `--agent`, `--owns`, `--reads`로 경로를 점유합니다. `--release`로 돌려줍니다 |
| `event` | `--agent`, `--kind`, `--summary`로 기록 한 건을 남깁니다 |
| `checkpoint [<id>]` | 체크포인트를 남깁니다. `--auto`(Git `HEAD`와 커밋하지 않은 파일 이름)나 `--note` 중 하나는 필요하며 함께 써도 됩니다. ID를 생략하면 `--agent`로 지정한 에이전트의 이슈나 진행 중인 가장 급한 이슈에 남깁니다 |
| `stamp` | 이슈의 검수 근거를 기록합니다 |
| `brief [<id>]` | 지정한 이슈, `--agent`로 지정한 에이전트의 이슈, 또는 진행 중인 가장 급한 이슈의 브리프를 출력합니다. ID는 `checkpoint`에서처럼 `--issue`로 줄 수도 있지만 한 번만 적어야 합니다 |
| `artifact add`, `artifact list` | HTML, SVG, PNG, JPEG, WebP, JSON, Markdown, 일반 텍스트 파일을 저장하고 나열합니다. `add`에는 `--file`과 `--title`이 필요합니다 |
| `import-linear --file <export.json>` | Linear 내보내기 파일에서 프로젝트, 이슈, 댓글을 가져옵니다. 네트워크 요청은 하지 않습니다 |
| `serve` | 웹 페이지를 띄웁니다. `--port` 기본값은 4317입니다. 기본 포트를 이미 쓰고 있으면 빈 포트로 열고 주소를 출력합니다. `--port`로 직접 고른 포트는 비어 있어야 합니다 |

- `--owns`, `--reads`, `--needs`, `--fails`는 쉼표로 구분한 목록을 받습니다. `--owns`와 `--reads`에서 `src/{a,b}.rs`처럼 중괄호 안에 있는 쉼표는 경로의 일부로 봅니다.
- `--nodes-json`과 `--add-node`는 JSON이나 JSON 파일 경로를 받습니다.
- `--base-version`과 `--base-nodes`를 주면, 읽은 뒤에 다른 사람이 명세를 바꿨을 때 `spec revise`, `spec approve`, `spec add-node`가 `STALE_BRIEF`로 실패합니다. [동시 편집](../reference/hub.md#editing-a-spec-at-the-same-time)을 보십시오.
- `brief`와 `serve`를 뺀 결과는 JSON입니다. `--json`을 주면 한 줄로 출력합니다.
- `dotskills`만 실행하거나 `--help`를 주면 도움말을 보여 주고 0으로 끝납니다. 하위 명령이나 인자가 빠졌거나, 모르는 명령이나 옵션이 있으면 2로 끝납니다. hub 작업이 실패하면 `code`가 담긴 JSON을 stderr에 쓰고 1로 끝납니다. hub의 필수 옵션이 빠졌을 때(`missing_argument`)도 같습니다. 엔진 실행 파일을 직접 부르면 명령이 없을 때는 2로, hub 옵션이 잘못됐을 때는 1로 끝납니다. [종료 코드](../reference/cli.md#exit-codes)를 보십시오.
- 이슈 상태는 `Todo`, `InProgress`, `R1Review`, `R1Fix`, `R2Pass`, `Done`, `Canceled` 중 하나입니다.
- `import-linear`는 프로젝트를 Linear ID로, 이슈를 식별자로 찾습니다. 다시 가져오면 내보내기 파일에서 바뀐 항목만 갱신하고 나머지는 건너뜁니다. `--verify`를 주면 hub를 내보내기 파일과 비교하고, 다르면 아무것도 저장하지 않습니다. `updatedAt`은 hub에서 이슈를 고쳐도 바뀌므로 비교하지 않습니다.

### 서로 모순되지 않는 명세

`spec propose`는 모델을 부르지 않고 제안을 hub에 있는 내용과 비교합니다.

- **`SIMILAR_FOUND`:** 비슷한 명세를 다섯 개까지 보여 주고 아무것도 만들지 않습니다. 그중 하나를 고치거나, `--force-new`를 붙여 다시 실행하세요.
- **`CONFLICT_DETECTED`:** 제안이 기존 규칙과 어긋납니다. 초안으로 저장되지만 충돌을 풀기 전에는 승인할 수 없습니다.

이 검사는 핵심어와 "금지", "허용" 같은 단어를 비교합니다. 영어, 한국어, 일본어, 중국어 간체와 번체, 스페인어, 프랑스어, 독일어를
지원합니다. 다른 언어나 팀에서 쓰는 말은 `DOTSKILLS_HUB_FORBID_WORDS`와 `DOTSKILLS_HUB_ALLOW_WORDS`에 쉼표로 구분해 적거나
`hub.config.json`의 `forbidWords`와 `allowWords` 목록에 넣으세요. 두 곳의 단어는 모두 기본 어휘에 더해집니다. 모순을 놓치거나
문제없는 것을 알릴 수 있으니 결과를 직접 읽어 보세요.

### 압축 후에도 남는 브리프

에이전트가 컨텍스트를 압축하면 작업의 세부 내용이 요약에서 빠질 수 있습니다. 브리프는 요약이 아니라 데이터베이스에서 만들고,
첫 줄에 요약보다 우선한다고 적습니다.

```text
[HUB-OVER-SUMMARY] Hub structured task overrides compacted summary on any conflict
brief_hash: <64 hex digits>
```

- **예산.** 모델의 컨텍스트 크기에 비율을 곱해 정하며, 비율의 기본값은 2%입니다. `--context-window`와 `--budget-ratio`로 바꾸거나
  `--budget-tokens`로 토큰 수를 직접 정합니다. 토큰 수는 바이트 수를 4로 나눠 어림합니다. 최근 기록과 산출물부터 뺍니다.
  목표, 소유 경로, 제약, 불변 조건, 최근 체크포인트는 예산을 넘어도 빼거나 줄이지 않습니다. 빠진 내용은 `truncated`와
  `dropped_sections`에 나옵니다. `--strict-budget`을 주면 예산을 넘을 때 `budget_too_small`로 실패합니다. 컨텍스트 크기를 모르면
  최근 활동만 빼고 정상적으로 출력합니다.
- **형식.** 기본값은 `--format compact`입니다. `--format json`은 JSON을 그대로 출력합니다.
- 호스트의 글자 수 제한에 따라 CLI 브리프가 더 짧아질 수 있습니다.

- **낡은 작업.** 이슈, 참조하는 명세의 마지막 승인본 내용, 적용되는 규칙, 진행 상태, 점유 경로가 바뀌면 `brief_hash`도 바뀝니다. `issue move`나 `stamp`에 `--brief-hash`로 넘기면,
  그사이 작업이 바뀐 경우 `STALE_BRIEF`로 실패하고 새 해시를 돌려줍니다. 초안 편집 충돌은 `baseVersion`으로 확인합니다.
- **자동 주입.** Claude Code에서는 `project-journal` 훅이 세션 시작과 압축 직후에 브리프를 넣습니다. 누구의 작업을 쓸지는
  `DOTSKILLS_AGENT`로 정합니다. 에이전트 이름이 없으면 진행 중인 가장 급한 이슈를 고릅니다.
- **체크포인트.** 같은 훅이 압축 직전에 `dotskills hub checkpoint <issue-id> --auto`에 해당하는 스냅샷(HEAD, 커밋하지 않은 파일)을
  자동으로 남기고, 압축 직후 `[HUB-OVER-SUMMARY]` 브리프가 가장 최근 체크포인트를 되살립니다.
- **말로 정한 것.** hub를 쓰는 프로젝트의 브리프에는 대화에서 결정이나 규칙이 바뀌었으면 바로 기록하라는 한 줄이 붙습니다.
- **비용.** 훅은 Git 루트까지 `.dotskills/hub.sqlite`를 찾습니다. 파일이 없으면 브리프나 체크포인트용 엔진을 실행하지 않습니다.
  `DOTSKILLS_SKIP_HOOKS=1`을 설정하면 이 훅을 포함한 모든 dotskills 훅이 꺼집니다.

### 설정

설정은 환경변수, 데이터베이스 옆의 `hub.config.json`, 기본값 순으로 찾습니다. 잘못된 값은 무시합니다. 명령줄 옵션이 있으면 그 값이
가장 먼저입니다. 마지막 세 개는 훅에만 적용됩니다.

| 환경변수 | `hub.config.json` | 기본값 |
|---|---|---|
| `DOTSKILLS_CONTEXT_WINDOW` | `contextWindow` | - |
| `DOTSKILLS_HUB_BRIEF_RATIO` | `briefBudgetRatio` | 0.02 |
| `DOTSKILLS_HUB_PORT` | `port` | 4317 |
| `DOTSKILLS_HUB_SIMILAR_LIMIT` | `similarLimit` | 5 |
| `DOTSKILLS_HUB_MIN_OVERLAP` | `minOverlap` | 0.5 |
| `DOTSKILLS_HUB_FORBID_WORDS` | `forbidWords` | - |
| `DOTSKILLS_HUB_ALLOW_WORDS` | `allowWords` | - |
| `DOTSKILLS_HUB_BRIEF_STAMPS_LIMIT` | `briefStampsLimit` | 5 |
| `DOTSKILLS_HUB_BRIEF_EVENTS_LIMIT` | `briefEventsLimit` | 8 |
| `DOTSKILLS_HUB_BRIEF_ARTIFACTS_LIMIT` | `briefArtifactsLimit` | 5 |
| `DOTSKILLS_HUB_CHECKPOINT_MAX_FILES` | `checkpointMaxFiles` | 50 |
| `DOTSKILLS_HUB_BRIEF_TIMEOUT_MS` | - | 1800 |
| `DOTSKILLS_HUB_CHECKPOINT_TIMEOUT_MS` | - | 5000 |
| `DOTSKILLS_HUB_MAX_BUFFER` | - | 16777216 |

### hub가 강제하는 규칙

- **점유.** 요청한 경로를 전부 얻거나 하나도 얻지 못합니다. 다른 이슈가 가진 경로와 겹치는 소유 경로는 `claim_conflict`로 거부합니다.
  절대 경로와 `..`도 거부합니다. 점유는 hub를 쓰는 에이전트끼리 조율하는 장치이며, 디스크의 파일을 잠그지는 않습니다.
- **근거.** `R2Pass`에는 커밋, 테스트 명령, 작성자로 적힌 이가 아닌 검수자가 담긴 통과 `R2Pass` 스탬프가 필요합니다. `Done`에는 이
  스탬프나 통과한 `DoneProof` 스탬프가 필요합니다. 가장 최근 근거로 판단합니다. 커밋이 Git 저장소에 실제로 있어야 하고, 검수한 내용이
  그대로여야 하며(`briefScopeHash`), 그 뒤에 실패한 검사가 없어야 합니다. hub가 테스트를 실행하지는 않습니다.
- **영구 규칙.** `issue add-constraint`로 더한 규칙과 `--immutable`로 더한 노드는 고치거나 지울 수 없습니다. 충돌을 `supersede`로
  풀면 이전 규칙은 남고 대체됐다고 표시됩니다.
- **의존 관계.** 순환이 생기는 `--needs` 목록은 거부합니다.

### 웹 페이지 보안

- 서버는 `127.0.0.1`에서만 받습니다. `--host`는 다른 주소를 받지 않고, 다른 `Host` 헤더가 붙은 요청은 거부합니다.
- 로그인은 없습니다. 이 컴퓨터에서 해당 포트에 접속할 수 있는 프로그램은 모두 hub를 쓸 수 있습니다.
- 모든 변경에는 `X-Dotskills-Token` 헤더가 필요합니다. 토큰은 실행할 때마다 새로 만듭니다. 다른 `Origin`이나 `Referer`도 거부합니다.
- 요청 본문은 2 MiB까지, 산출물 업로드는 20 MiB까지입니다.
- HTML과 SVG 산출물은 샌드박스를 적용하는 Content Security Policy와 함께 제공합니다. 스크립트는 실행되지만 hub 페이지, 토큰,
  API에는 접근하지 못합니다.
- 산출물 파일 이름은 서버가 정하며, 저장 경로가 산출물 폴더 밖이면 거부합니다.

## 아키텍처

```mermaid
flowchart LR
    agent["에이전트<br/>(호스트 5종)"] -->|"세션·프롬프트·<br/>도구·종료 이벤트"| hooks["훅 처리기<br/>Node.js"]
    hooks -->|"긴 출력"| engine["엔진<br/>Rust"]
    engine --> context[("context.db<br/>SQLite FTS5")]
    hooks -->|"결정"| decisions[("decision-memory<br/>SQLite")]
    hooks -->|"알아낸 것"| journal["JOURNAL.md"]
    hooks -->|"요약, 관련 결정<br/>또는 거부"| agent
```

엔진, 두 데이터베이스, 설정, 설치 상태는 `~/.dotskills`에 있습니다. 저널은 각 저장소 안에 남습니다. 자세한 내용은
[Architecture](https://github.com/ChibiKit/dotskills/wiki/Architecture)에 있습니다.

## 추천 구성

1단계부터 시작하십시오. 검수 없이 넘어간 실수나 기다리는 시간이 에이전트를 더 돌리는 비용보다 커지면 다음 단계로 올라갑니다.

1. **에이전트 하나.** 코어 플러그인을 쓰는 에이전트 하나입니다. `install`만 하면 이 상태가 됩니다.
2. **구현자와 백지 검수자.** 새로 연 두 번째 세션이 첫 세션의 판단 과정을 모르는 상태에서 diff를 검수합니다.
   두 차례 검수하면 끝냅니다. `blind-audit`으로 이 절차를 강제할 수 있습니다.
3. **세 계층.** 사용자는 코디네이터 하나와 이야기합니다. 독립된 영역마다 오케스트레이터가 있고, 워커는 각자 다른 워크트리에서
   일하며, 검수할 때마다 새 검수자를 둡니다. dotskills는 방법을 안내할 뿐 에이전트를 대신 띄우지 않습니다.

![사용자가 코디네이터와 이야기합니다. 코디네이터는 영역별 오케스트레이터에 일을 맡기고, 오케스트레이터는 격리된 워크트리에서 워커를 돌린 뒤 diff 를 매번 새 백지 검수자에게 보냅니다.](../diagrams/orchestration-3layer.svg)

| 단계 | 실측 | 기대 효과(측정하지 않음) |
|---|---|---|
| 1. 에이전트 하나 | 생성한 표본 3개에서 바이트 93.5~96.1% 감소(Codex 제외). 보호한 폴더 100개 중 잘못 지운 것 0개 | 작업에 쓸 컨텍스트가 늘고 다시 설명할 일이 줄어듭니다 |
| 2. 백지 검수자 | 벤치마크 없음 | 병합 전에 문제를 잡습니다. 검수에 토큰과 시간이 더 듭니다 |
| 3. 세 계층 | 벤치마크 없음 | 독립된 작업을 기다리지 않고 동시에 진행합니다. 전체 토큰 사용량은 대개 늘어납니다 |

## 벤치마크

![dotskills 없이 쓸 때와 사용할 때의 비교. 테스트 로그는 93.5%, 빌드 로그는 94.2%, JSON 응답은 96.1%, 모듈 찾기는 97.9% 줄었습니다. eval-gate 는 문서만 바뀐 커밋에서 시험을 건너뜁니다. 실전 모노레포의 턴당 토큰은 53~60% 줄었습니다.](../diagrams/benchmark-savings.svg)

### dotskills 없이 vs dotskills 사용

| 하는 일 | dotskills 없이 | dotskills 사용 | 차이 |
|---|---|---|---:|
| 실패 2건이 든 테스트 로그 읽기 | 24,957 B | `context-mode` 요약: 1,618 B | −93.5% |
| 오류 1건이 든 빌드 로그 읽기 | 15,246 B | `context-mode` 요약: 887 B | −94.2% |
| 이상 항목 1건이 든 JSON 응답 읽기 | 27,332 B | `context-mode` 요약: 1,065 B | −96.1% |
| 이 저장소에서 모듈 찾기 | `MODULE_MAP.md` 전체 읽기: 16,668 B, 약 4,167토큰 | `map query --with-guide`: 358 B, 약 90토큰, 25.2 ms | −97.9% |
| 시험 10개짜리 생성 프로젝트에서 시험 고르기 | 10개 모두 실행 | `test-affected`가 문서만 바뀌면 0개, 모듈 하나면 1개, 함께 쓰는 모듈이면 3개를 고름 | 변경에 따라 다름 |
| 문서만 바뀐 dotskills 커밋 점검 | 커밋마다 시험 묶음 네 개(훅, 스킬, 카드, CLI)를 모두 실행: 5,196.5 ms (스킬을 바꾼 커밋에서 `eval-gate`로 잰 값) | 문서만 바뀌었으므로 `eval-gate`가 건너뜀: 162.8 ms | −96.9% |
| 호스트 다섯 개 설정 | 호스트마다 훅 설정을 고침 | `install` 한 번. 설정 파일마다 최대 한 번만 씁니다 | 재지 않음 |
| 실전 모노레포에서 96일 작업 | 턴당 446K–531K 토큰 | 12월 하순 턴당 210K 토큰 | −53%~−60%, [현장 관측](#현장-실측-96일-운영-로그) |

- **로그.** 표본은 반복이 많은 생성 데이터라 잘 줄어듭니다. 내용이 다양한 출력은 덜 줄어듭니다. Codex는 원래 출력을 그대로 두므로
  여기서 줄어드는 것이 없습니다.
- **지도.** 크기는 질의 다섯 개의 중앙값이며, 답의 크기는 115~505 B였습니다. 시간은 그 크기가 나온 질의를 잰 값입니다.
- **`eval-gate`.** 두 시간 모두 `eval-gate`를 실행한 값이며 커밋이 다릅니다. 5,196.5 ms는 스킬이 바뀌어 시험 묶음 네 개(시험 파일
  다섯 개)를 모두 돌린 시간으로, 커밋마다 전부 점검할 때 드는 비용입니다. 162.8 ms는 문서만 바뀌어 건너뛴 시간입니다.
- **측정 환경.** 1.46.0을 Windows 11 x64, RAM 64 GB, Node.js 26.15.1, Rust 1.101.0에서 쟀습니다. 시험 선택 수는 1.46.1에서 다시
  셌습니다. 시간은 중앙값이며 PC에 따라 달라집니다. 토큰은 마지막 행을 빼면 바이트를 4로 나눈 추정치입니다.

### `test-affected`가 건너뛰는 양

- **생성 프로젝트에서는** 시험 10개 중 7~10개를 건너뜁니다. 이름을 계산해서 모듈을 불러오는 JavaScript 파일이 하나라도 있으면,
  변경이 그 파일에 닿지 않아도 JavaScript 모듈을 고칠 때마다 10개를 모두 돌립니다. 그 이름이 어느 모듈이든 될 수 있기 때문입니다.
- **dotskills 저장소에서는 하나도 건너뛰지 않습니다.** 최근 커밋 20개에서 모두 전체 시험을 골랐습니다. 이름을 계산해서 모듈을
  불러오는 파일이 있기 때문입니다. 시험을 놓치느니 전부 돌리는 쪽을 택합니다.
- **실전 모노레포의** 스킵률은 아직 재지 않았습니다. 아래 현장 실측에도 들어 있지 않습니다.

직접 재 보려면 클론한 폴더에서 아래 명령을 실행하십시오. Rust가 필요하며, 내 설정과 기록은 건드리지 않습니다. 전체 결과는
[위키](https://github.com/ChibiKit/dotskills/wiki/Benchmarks)에 있습니다.

```sh
node benchmarks/run-bench.mjs
```

## 현장 실측 (96일 운영 로그)

2026년 9월 하순부터 12월 하순까지 대규모 실전 모노레포에서 쌓인 세션 로그입니다. 기간은 96일, 커밋은 10,000건 이상,
코드는 1M줄 이상입니다. 턴당 평균 토큰은 dotskills를 쓰기 전 446K–531K에서, 병렬 작업을 본격적으로 돌린 12월 하순 210K로
53~60% 줄었습니다.

| 기간 | 턴당 토큰 | 세션당 턴 | 커밋당 토큰 | 병렬 세션 | 커밋 | 총 토큰 |
|---|---:|---:|---:|---:|---:|---:|
| dotskills 사용 전 | 446K–531K | — | — | — | — | — |
| 12월 초순 | 301K | — | — | — | — | — |
| 12월 중순 | 242K | 142 | 10.30M | 167 | 556 | 5.72B |
| 12월 하순 | 210K | 55 | 7.48M | 479 | 734 | 5.49B |

K는 천, M은 백만, B는 십억입니다. 줄표는 공개한 값이 없다는 뜻입니다.

12월 중순에서 하순 사이에 세션당 턴은 61%, 커밋당 토큰은 27%, 총 토큰은 4% 줄었습니다. 병렬 세션은 2.9배로 늘었고 커밋은 32%
늘었습니다. `context-mode`는 명령·테스트 로그 87.3 MB가 컨텍스트에 들어가지 않게 했습니다.

- **통제된 실험이 아닙니다.** 실제 작업에서 관측한 값이라, 작업 내용의 변화와 여러 모델을 나눠 쓴 영향도 섞여 있습니다.
- **11월은 없습니다.** 옛 로그를 정리하면서 남은 세션이 너무 적었습니다.
- **프롬프트 캐시 적중률은** 12월 하순에 작업을 더 많은 병렬 세션으로 나누면서 98.4%에서 95.5%로 낮아졌습니다.

## 답변 언어

dotskills는 에이전트의 답변 언어를 정하지 않습니다. 다른 언어로 답이 오면 아래 방법 중 하나를 쓰십시오.

### 방법 1: 지시 파일에 한 줄 더하기

대부분은 이것으로 충분합니다. 쓰는 호스트의 전역 지시 파일에 한 줄을 더하십시오.

| 호스트 | 파일 |
|---|---|
| Claude Code | `~/.claude/CLAUDE.md` |
| Codex CLI | `~/.codex/AGENTS.md` |
| Antigravity | `~/.gemini/GEMINI.md` |
| OpenCode | `~/.config/opencode/AGENTS.md` |
| Grok CLI | `~/.grok/AGENTS.md` |

```text
저에게 보이는 답변은 모두 한국어 존댓말로 써 주세요. 코드·명령어·경로·식별자는 그대로 두세요.
```

### 방법 2: 규칙을 되풀이하는 개인 오버레이

긴 세션에서는 에이전트가 다시 다른 언어로 답할 수 있습니다. 로컬 플러그인을 만들면 메시지마다 규칙을 넣습니다.
플러그인은 이 저장소 밖의 데이터 폴더에 있으므로 업데이트해도 바뀌지 않습니다.

1. `~/.dotskills/local-plugins/reply-language/`를 만들고 아래 파일 네 개를 넣습니다.

   `SKILL.md`

   ```markdown
   ---
   name: reply-language
   description: Language rule for replies shown to the user.
   ---
   The hook in this folder adds the rule to every message.
   ```

   `.claude-plugin/plugin.json`

   ```json
   { "name": "reply-language", "version": "1.0.0", "description": "Language rule for replies" }
   ```

   `hooks/hooks.json`

   ```json
   {
     "hooks": {
       "UserPromptSubmit": [
         { "hooks": [{ "type": "command", "command": "node \"${CLAUDE_PLUGIN_ROOT}/hooks-handlers/on-prompt.mjs\"", "timeout": 5 }] }
       ]
     }
   }
   ```

   `hooks-handlers/on-prompt.mjs`. `RULE`에 원하는 규칙을 적습니다.

   ```js
   const RULE = "저에게 보이는 답변은 모두 한국어 존댓말로 써 주세요.";
   console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: RULE } }));
   ```

2. `~/.dotskills/config.json`에 등록합니다.

   ```json
   { "version": 1, "localPlugins": [{ "name": "local/reply-language", "source": "folder" }] }
   ```

3. `dotskills install`을 실행하고 새 세션을 시작합니다.

다른 언어로 쓴 답변을 아예 거부하려면 `last_assistant_message`를 읽고 `{"decision": "block", "reason": "..."}`를 출력하는 `Stop` 훅을
더하십시오. 세션이 끝없이 되풀이되지 않도록 막는 횟수에 상한을 두십시오.

### CLI 출력 언어

도움말, 오류, 보고는 기본이 영어입니다. `DOTSKILLS_LANG`이 `ko`이거나, 이 값이 없고 시스템 로케일이 한국어면 한국어로 나옵니다.
`DOTSKILLS_LANG=en`이면 언제나 영어입니다. 이 설정은 에이전트의 답변 언어를 바꾸지 않습니다.
[출력 언어](../reference/cli.md#output-language)를 보십시오.

### 아직 한국어에 묶인 부분

- 스킬 본문 대부분, 훅 메시지, 설치기와 엔진의 일부 출력.
- `decision-memory`가 에이전트에게 결정을 기록하라고 알리는 기능은 한국어 표현만 알아봅니다. 기록과 검색은 어느 언어로나 됩니다.
  일본어와 중국어는 낱말 사이에 공백이 없어 관련 결정을 자동으로 찾는 일이 드뭅니다. 그럴 때는 `dm.mjs search`를 쓰십시오.
- `humanizer-ko`는 한국어 글만 고칩니다.

## 문서

아래 문서는 저장소에 들어 있어 클론한 버전과 내용이 맞습니다(영문).

| 참조 문서 | 내용 |
|---|---|
| [CLI](../reference/cli.md) | 명령, 옵션, 종료 코드, 출력 언어 |
| [Hub](../reference/hub.md) | 이슈 상태, 근거, 동시 편집, 데이터베이스 업그레이드 |
| [Guardrails](../reference/guardrails.md) | `hub-workflow-guard`와 `py-guard` |
| [Troubleshooting](../reference/troubleshooting.md) | 엔진 설치, 여러 호스트, 자주 나는 오류 |
| [Project cards and PR evals](../guide.md) | `GUIDE.md`, `test-affected`, `eval-gate` |

더 자세한 배경은 위키에 있습니다.

| 위키 페이지 | 내용 |
|---|---|
| [Home](https://github.com/ChibiKit/dotskills/wiki) | 전체 안내와 읽는 순서 |
| [Getting Started](https://github.com/ChibiKit/dotskills/wiki/Getting-Started) | OS별 설치, 업그레이드, 제거 |
| [Supported Hosts](https://github.com/ChibiKit/dotskills/wiki/Supported-Hosts) | 호스트별 설치 위치와 제약 |
| [CLI Reference](https://github.com/ChibiKit/dotskills/wiki/CLI-Reference) | 명령, 옵션, 종료 코드, 설정 |
| [Skills Catalog](https://github.com/ChibiKit/dotskills/wiki/Skills-Catalog) | 플러그인 16개와 직접 만드는 법 |
| [Hooks and Guardrails](https://github.com/ChibiKit/dotskills/wiki/Hooks-and-Guardrails) | 훅 이벤트, 차단 규칙, 프로젝트 보호 |
| [Decision Memory and Context Mode](https://github.com/ChibiKit/dotskills/wiki/Decision-Memory-and-Context-Mode) | 결정 기록과 저장된 출력 검색 |
| [Architecture](https://github.com/ChibiKit/dotskills/wiki/Architecture) | 구성 요소, 데이터 흐름, 안전 규칙 |
| [Benchmarks](https://github.com/ChibiKit/dotskills/wiki/Benchmarks) | 실측 비교, 측정 조건, 명령 |
| [Troubleshooting and FAQ](https://github.com/ChibiKit/dotskills/wiki/Troubleshooting-and-FAQ) | 문제 진단과 알려진 한계 |
| [Contributing](https://github.com/ChibiKit/dotskills/wiki/Contributing) | 테스트, 관례, 번역 규칙 |

## 기여하기

큰 변경은 시작하기 전에 이슈를 열어 주십시오. 풀 리퀘스트에는 테스트가 필요합니다. 보내기 전에 아래 명령을 실행하고,
픽스처에는 지어낸 경로와 이름을 쓰십시오.

```sh
node scripts/test-all.mjs
cargo test --locked --manifest-path engine/Cargo.toml
```

번역을 고치는 방법은 [기여 가이드](https://github.com/ChibiKit/dotskills/wiki/Contributing#translations)에 있습니다.

## 라이선스

[MIT](../../LICENSE). 제3자 자료는 각자의 라이선스를 따르며 [NOTICE](../../NOTICE)에 적혀 있습니다. SVG 도식은
[diagram-design](https://github.com/cathrynlavery/diagram-design)(MIT)의 스타일 규칙을 따릅니다.
