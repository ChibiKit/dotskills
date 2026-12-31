---
name: context-mode
description: 대형 명령 출력·테스트 로그·웹 페치를 로컬 SQLite FTS5/BM25에 저장합니다. Claude Code·OpenCode·Antigravity·Grok CLI에서는 출력을 요약으로 바꾸고, Codex에서는 원문 옆에 요약을 덧붙입니다. 원문 확인이 필요할 때 `dotskills context search`로 조회하세요.
---

# context-mode

`PostToolUse` 훅(`dotskills context hook`)이 `Bash`, `PowerShell`, `shell`, `run_command`, `WebFetch` 등의 출력이 임계값(기본 `8192` bytes, `DOTSKILLS_CONTEXT_CAP_BYTES`)에 이르면 원문을 로컬 SQLite FTS5(`DOTSKILLS_CONTEXT_DIR` 또는 `~/.dotskills/state/context/context.db`)에 저장하고 압축 요약과 `run_id`를 돌려줍니다. Claude Code에서는 임계값과 같은 크기까지 원문을 두고, 넘을 때만 처리합니다. 컨텍스트에 남는 내용은 호스트마다 다릅니다.

| 호스트 | 동작 | 절감 통계 |
| --- | --- | --- |
| Claude Code | `updatedToolOutput`으로 가장 큰 텍스트 필드(`stdout`·`stderr`, WebFetch는 `result`)만 요약으로 교체 | 실제 줄어든 바이트 |
| OpenCode·Antigravity | `overwriteResult`로 출력 전체를 요약으로 교체 | 실제 줄어든 바이트 |
| Grok CLI | `updatedToolOutput` 문자열로 셸·웹 페치 결과 전체를 종료 코드와 요약으로 교체 | 실제 줄어든 바이트 |
| Codex | 원문은 그대로 두고 `additionalContext`로 요약을 덧붙임 | 0 |

이전 버전(1.39.3 이하)이 남긴 기록은 교체 여부를 알 수 없어 절감 통계에서 뺍니다. 원문 검색은 그대로 됩니다.

Claude Code에서는 `Bash`·`PowerShell`·`WebFetch`만 다루며, 다음 경우 원문을 그대로 두고 저장하지 않습니다.

- 요약이 원문보다 작지 않은 출력, 이미지 출력, 필수 필드나 자료형이 확인된 형식과 다른 출력
- 파일 읽기(`cat`·`sed`·`head`·`tail`·`nl`·`awk`·`bat`·`Get-Content`·`gc`·`type`)와 `git diff`·`git show`·`git blame` 명령: 원문 보존을 위해 제외됩니다. `cargo test | tail`처럼 다른 명령의 출력을 거르는 경우는 요약합니다.
- `persistedOutputPath` 키가 있는 출력(값이 `null`이어도 제외): Claude Code가 이미 전체를 파일로 저장하고 약 2KB 미리보기만 보냅니다. 전체 내용은 그 파일에서 읽으세요.
- 하위 에이전트의 WebFetch: 셸이 없는 에이전트는 `run_id`로 원문을 찾을 수 없습니다.

Grok CLI에서도 셸과 웹 페치만 다루고, 파일 읽기·diff 명령, 형식을 알 수 없는 출력, 하위 에이전트의 웹 페치는 원문을 그대로 둡니다.

## 콘텐츠 자동 판별 + 전용 압축기

출력 종류를 자동으로 판별해 전용 압축기로 보냅니다(Rust 네이티브, 외부 의존성 최소화):

1. **JSON / JSONL SmartCrusher** — 최상위 배열이나 대형 배열 필드(API 응답, `gh`/`orca`/`wrangler` JSON, `jsonl` 로그)를 감지하면 스키마 요약(키·길이) + 앞/뒤 대표 샘플 + **이상치 항목 byte-for-byte 보존**(오류 키·`status >= 400`·`ok:false`·희귀 키·외톨이 `null`)을 남기고, 나머지 반복 정상 항목은 `... (N similar items omitted — use \`dotskills context search ...\`)`로 접습니다.
2. **로그·테스트·스택트레이스** — `ERROR`/`FATAL`/`PANIC`/`FAILED`/`Traceback`/`panicked`/`error[E`/`TSNNNN:`/`exit code N` 등 핵심 오류 줄과 인접 문맥(스택트레이스 블록 포함)을 **바이트 단위 원문 그대로** 보존하고, 반복 진행/성공 줄(`test ... ok`, `Compiling ...`, 타임스탬프만 다른 INFO)은 `× N similar lines omitted`로 접습니다.
3. **일반 텍스트/문서 폴백** — 앞/뒤 스니펫 + 핵심 오류 줄 + FTS5 `run_id` 안내(하위 호환).

파싱 실패(잘린 JSON 등)·빈 입력·비UTF8 경계는 패닉 없이 로그/텍스트 폴백으로 안전 강등합니다.

- **소스 코드 도구 제외**: `Read`, `Write`, `Edit`, `Grep`, `Glob` 등 코드 탐색/편집 도구는 `gortex` 영역이므로 건드리지 않습니다.
- **세션 메모리 주입 없음**: `SessionStart`/`PreCompact`는 `project-journal`과 `decision-memory`가 담당하므로 중복 주입하지 않습니다.

## 임계값 환경변수 (하드코딩 없음)

전부 선택이며, 미지정 시 합리적 기본값을 씁니다.

| 변수 | 기본값 | 의미 |
| --- | --- | --- |
| `DOTSKILLS_CONTEXT_CAP_BYTES` | `8192` | 압축을 트리거하는 출력 바이트 임계(Claude Code는 초과, 다른 호스트는 이상) |
| `DOTSKILLS_CONTEXT_MAX_DB_BYTES` | `20971520` | `context.db` 상한. 넘으면 오래 쓰지 않은 실행부터 상한의 80%까지 지웁니다. 혼자 상한을 넘는 결과는 저장하지 않고 원문을 그대로 둡니다 |
| `DOTSKILLS_CONTEXT_JSON_SAMPLE` | `2` | JSON 배열 앞/뒤 대표 샘플 개수(각 방향) |
| `DOTSKILLS_CONTEXT_MAX_ANOMALIES` | `50` | 보존할 최대 이상치 항목 수 |
| `DOTSKILLS_CONTEXT_MIN_ARRAY` | `8` | JSON SmartCrusher를 켜는 최소 배열 길이 |
| `DOTSKILLS_CONTEXT_ERR_BEFORE` / `_ERR_AFTER` | `2` / `5` | 오류 앵커 앞/뒤 보존 문맥 줄 수 |
| `DOTSKILLS_CONTEXT_MAX_ERROR_BLOCKS` | `20` | 원문 보존할 최대 오류 블록 수 |
| `DOTSKILLS_CONTEXT_MAX_STACK_LINES` | `40` | 스택트레이스 블록당 추가 보존 프레임 줄 수 |
| `DOTSKILLS_CONTEXT_MIN_FOLD_RUN` | `3` | 반복 줄 접기 최소 연속 횟수 |
| `DOTSKILLS_CONTEXT_HEAD_LINES` / `_TAIL_LINES` | `5` / `8` | 텍스트/로그 흐름 앞/뒤 보존 줄 수 |
| `DOTSKILLS_CONTEXT_LINE_MAX_BYTES` | `200` | 오류가 아닌 샘플 줄의 최대 바이트 |

## 원문 조회·관리 명령

압축된 출력에서 특정 키워드, 스택 트레이스, 테스트 실패 상세를 확인할 때 아래 명령을 실행하세요:

```powershell
# 특정 실행(run_id) 내부에서 BM25 키워드 검색
dotskills context search --run <run_id> "<키워드>"

# 최근 저장된 모든 실행에서 검색 (상위 10건)
dotskills context search "<키워드>" --limit 10

# 절감 바이트·추정 절감 토큰·DB/WAL 용량 확인
dotskills context stats

# 48시간 경과 항목 정리 및 WAL 체크포인트(TRUNCATE)
dotskills context prune --max-age-hours 48
```
