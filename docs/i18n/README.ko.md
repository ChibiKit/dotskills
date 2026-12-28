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

![설치기가 Claude Code, Codex CLI, Antigravity, OpenCode, Grok CLI 를 설정합니다. 다섯 호스트는 같은 Node.js 훅 처리기를 부르고, 처리기는 SQLite FTS5 저장소가 있는 Rust 엔진을 쓰고 결정 기억을 읽습니다.](../diagrams/architecture.svg)

> 이 문서는 [영문 README](../../README.md)를 옮긴 것입니다. 내용이 다르면 영문판이 맞습니다. 위키는 영어로 되어 있습니다.

## 왜 dotskills인가

코딩 에이전트는 정한 것을 잊고, 컨텍스트를 로그로 채우고, 다 쓴 워크트리를 남겨 둡니다.
에이전트를 둘 이상 쓰면 설정도 하나씩 손으로 맞춰야 합니다. dotskills는 이 일을 내 PC에서
한 번에 처리하고, 설치된 모든 에이전트에 적용합니다.

| 하는 일 | 전 | 후 |
|---|---|---|
| 긴 테스트·빌드 로그 읽기 | 호스트의 한도까지 로그가 컨텍스트를 차지합니다 | 에이전트는 오류와 짧은 요약만 받습니다. 원문은 보관 기간(기본 48시간) 안에 검색할 수 있습니다 |
| 지난 결정 떠올리기 | 옛 대화나 메모를 뒤집니다 | 관련된 결정이 프롬프트에 붙습니다 |
| 결정 바꾸기 | 옛 결정이 자꾸 되살아납니다 | `--replaces`로 옛 결정을 내리고, `dm.mjs check`로 아직 옛 결정을 인용하는 미완료 체크리스트 항목을 찾습니다 |
| Claude Code 새 세션 시작 | 무엇을 해 봤는지 다시 설명합니다 | 프로젝트에 `JOURNAL.md`가 있으면 훅이 내용을 되살립니다 |
| 푸시 뒤 정리 | 병합된 워크트리를 직접 지웁니다 | 병합됐고 깨끗한 워크트리만 지웁니다. 확실하지 않으면 남깁니다 |
| 여러 에이전트 설정 | 호스트마다 훅 설정을 고칩니다 | `install` 한 번으로 찾은 호스트를 모두 설정하고, `uninstall`로 되돌립니다 |

코어에는 텔레메트리가 없고, 코어 플러그인은 데이터를 밖으로 보내지 않습니다. 스킬 본문과 명령 출력은
대부분 한국어입니다. 스킬은 어느 언어로 요청해도 동작하며, [답변 언어](#답변-언어)는 따로 정할 수 있습니다.

## 지원 호스트

설치기가 PC에 있는 호스트를 찾아 설정하고, 없는 호스트는 건너뜁니다.

| 기능 | Claude Code | Codex CLI | Antigravity | OpenCode ¹ | Grok CLI |
|---|:---:|:---:|:---:|:---:|:---:|
| `context-mode` | 출력을 요약으로 교체 | 요약을 덧붙임 ² | 출력을 요약으로 교체 | 출력을 요약으로 교체 | 출력을 요약으로 교체 |
| `decision-memory` | ✅ | ✅ | ✅ | ✅ | ✅ ³ |
| `verify-harness` | ✅ | ✅ | ✅ | 스킬만 | ✅ ³ |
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
| Windows 11, x64 | 주 플랫폼. 테스트와 벤치마크를 여기서 돌립니다 | Rust로 빌드 |
| Windows 10, x64 | Windows 11과 같은 코드. 따로 시험하지 않았습니다 | Rust로 빌드 |
| macOS·Linux, x64·arm64 | 코드는 있지만 이번 릴리스에서 시험하지 않았습니다 | Rust로 빌드 |

파일 위치와 호스트별 제약은 [Supported Hosts](https://github.com/ChibiKit/dotskills/wiki/Supported-Hosts)에 있습니다.

## 빠른 시작

Git과 Node.js가 필요합니다. Node.js는 22.x라면 22.16 이상, 아니면 24 이상을 쓰십시오. 23에는
`decision-memory`에 필요한 SQLite 전문 검색이 없습니다. `context-mode`와 임시 폴더 정리까지 쓰려면
[Rust](https://rustup.rs)도 설치하십시오. 미리 빌드한 엔진을 아직 배포하지 않아 설치기가 PC에서
직접 빌드합니다. 나머지 코어 플러그인은 Node.js만 있으면 됩니다.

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

`node scripts/cli.mjs` 대신 `dotskills`로 짧게 쓰려면 `~/.dotskills/bin`을 `PATH`에 더하십시오. 이 프로그램이
엔진이라서 설치할 때 Rust가 있었던 경우에만 생깁니다. `dotskills uninstall`은 설치를 되돌리되 결정 기록,
저널, 설정은 남깁니다. 업그레이드와 OS별 안내는
[Getting Started](https://github.com/ChibiKit/dotskills/wiki/Getting-Started)에 있습니다.

## 주요 기능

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
| `modular-build` | 모듈 지도를 관리하고 너무 커진 파일을 알려 줍니다 |
| `verify-harness` | 문서에 적힌 명령이 코드와 맞는지 확인하고, 하드코딩된 비밀 값을 막습니다 |
| `blind-audit` | 독립 검수를 조율합니다. 프로젝트에서 켜기 전에는 동작하지 않습니다 |
| `maintenance` | 오래된 임시 폴더와 병합된 워크트리를 지웁니다 |

| 선택 플러그인 | 하는 일 |
|---|---|
| `daily-simplify` | 로컬 근거를 보고 정리할 곳을 제안합니다. 파일은 고치지 않습니다 |
| `gortex` | 코드 그래프 도구. GitHub에서 제3자 바이너리를 내려받습니다 |
| `humanizer-ko` | 기계가 쓴 듯한 한국어 글을 다듬습니다 |
| `impeccable` | 화면을 설계하고 평가하고 다듬습니다. 처음 실행할 때 약 22MB인 제3자 엔진을 내려받아 SHA-256을 확인합니다 |
| `jev` | 판단을 맡긴 글을 외부 API로 보냅니다. 본인 키가 필요합니다 |
| `master-prompt` | 호스트마다 전역 지시 파일에 공통 작업 원칙을 넣습니다 |
| `parallel-orchestration` | 여러 에이전트에 일을 나누는 방법을 안내합니다 |
| `task-observer` | 되풀이되는 불편을 스킬 개선으로 연결합니다 |
| `visual-briefing` | 확인된 변경을 한 장으로 비교합니다 |

직접 만든 플러그인도 더할 수 있습니다. [Skills Catalog](https://github.com/ChibiKit/dotskills/wiki/Skills-Catalog)를 보십시오.

### 훅

훅은 세션의 정해진 시점에 실행됩니다. 그래서 에이전트가 규칙을 기억하지 못해도 똑같이 동작합니다.
프롬프트에 결정을 붙이거나, 도구 출력을 줄이거나, 호출을 거부합니다.

- `verify-harness`는 API 키, 토큰, 개인 홈 경로를 소스 파일에 적는 편집을 막습니다. **Python 프로젝트가 아닌 곳에서는
  Python 파일 작성도 막습니다.** 이 동작은
  [바꿀 수 있습니다](https://github.com/ChibiKit/dotskills/wiki/Hooks-and-Guardrails#python-guard).
- `maintenance`는 깨끗하고, 병합됐고, 아무도 쓰지 않는 워크트리만 지웁니다. 프로젝트 루트에 빈
  `.dotskills-protect` 파일을 두면 그 프로젝트는 정리하지 않습니다.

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

대체된 결정은 검색, 요약, 프롬프트에 더는 나오지 않습니다. 훅은 세션을 시작할 때 요약을, 프롬프트마다
관련된 결정을 넣어 줍니다.

### 컨텍스트 모드

명령이 약 8KB 이상을 출력하면 `context-mode`가 원문을 로컬 SQLite FTS5 색인에 저장합니다. 에이전트는 오류와
요약, `run_id`를 받고, 나머지는 필요할 때 검색합니다.

```sh
dotskills context search --run <run_id> "TypeError"
dotskills context stats
```

두 저장소의 사용법은
[Decision Memory and Context Mode](https://github.com/ChibiKit/dotskills/wiki/Decision-Memory-and-Context-Mode)에 있습니다.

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

![context-mode 가 테스트 로그를 93.5%, 빌드 로그를 94.2%, JSON 응답을 96.1% 줄였습니다. 보호한 폴더를 잘못 지운 일은 없습니다.](../diagrams/benchmark-savings.svg)

| `context-mode` 표본 | 원문 | 요약 | 감소 |
|---|---:|---:|---:|
| 테스트 로그, 실패 2건 | 24,957 B | 1,618 B | 93.5% |
| 빌드 로그, 오류 1건 | 15,246 B | 887 B | 94.2% |
| JSON 응답, 이상 항목 1건 | 27,332 B | 1,065 B | 96.1% |

표본은 반복이 많은 생성 로그라 잘 줄어듭니다. 내용이 다양한 출력은 덜 줄어듭니다. 직접 재 보려면 클론한 폴더에서
아래 명령을 실행하십시오. Rust가 필요하며, 내 설정과 기록은 건드리지 않습니다.

```sh
node benchmarks/run-bench.mjs
```

검색 시간과 정리 결과는 [전체 출력](https://github.com/ChibiKit/dotskills/wiki/Decision-Memory-and-Context-Mode#benchmarks)에 있습니다.

## 답변 언어

dotskills는 에이전트의 답변 언어를 정하지 않습니다. 다른 언어로 답이 오면 쓰는 호스트의 전역 지시 파일에 한 줄을 더하십시오.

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

긴 세션에서 언어가 다시 바뀐다면 메시지마다 규칙을 넣는
[로컬 플러그인](../../README.md#option-2-a-personal-overlay-that-repeats-the-rule)을 만들 수 있습니다(영문 안내).

## 문서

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
