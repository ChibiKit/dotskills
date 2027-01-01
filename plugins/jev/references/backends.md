# 백엔드와 크레딧 부족

## 다섯 단계 폴백

위에서부터 쓸 수 있는 첫 단계가 답한다. 출력 모양은 모두 같고 `confidence_source` 가 신뢰도의 출처를 알린다.

| 순위 | 조건 | 답하는 쪽 | `confidence_source` |
|---|---|---|---|
| 1 | `TYPESAFE_API_KEY` | Jev `jev-latest` | `calibrated` |
| 2 | `OPENAI_API_KEY` | OpenAI Decisions `gpt-6-luna` | `calibrated` |
| 3 | `ANTHROPIC_API_KEY` → `GEMINI_API_KEY` → `XAI_API_KEY` → `JEV_COMPAT_API_KEY` | 그 공급자의 최경량 모델. JSON 스키마를 강제해 한 번만 부른다 | `llm-self` |
| 4 | 로그인된 CLI(지금 돌고 있는 호스트 먼저, 그다음 claude·codex·gemini·opencode·grok) | 그 CLI 의 최경량 모델. 도구·MCP·훅·세션 없이 한 번 | `cli-self` |
| 5 | 아무것도 없거나 3·4순위가 모두 실패 | 모델의 답이 없다. `tier` 만 규칙으로 critical 을 가린다 | `degraded` · `deterministic` |

- **1·2순위가 있으면 그 결과가 끝이다.** 실패해도 3·4순위로 내려가지 않는다. 대체는 아래의 크레딧 부족 하나뿐이다. 진짜 문제를 가리지 않기 위해서다.
- **3·4순위는 실패하면 다음 칸으로 간다.** 거친 칸과 이유는 `attempts` 에 남는다. 재시도는 하지 않는다(`--retries` 는 1·2순위에만 쓰인다).
- **5순위는 답을 지어내지 않는다.** exit 0 이지만 `ok:false`, `degraded:true`, `answers:{}` 이고 `fallback_reason`(`no-backend` · `all-backends-failed`), `questions`, `guidance`, `host_judgment_required` 를 준다. 부른 에이전트가 직접 판단한다.
- **`--strict`** 는 고른 백엔드 하나만 쓴다. 쓸 것이 없으면 exit 3, 실패하면 exit 1 이고, 크레딧 대체도 강등도 하지 않는다. 4순위면 첫 CLI 하나만 쓰고, `JEV_BACKEND=cli` 와 함께 줘도 같다. `JEV_BACKEND` 로 강제해도 강등하지 않는다(`cli` 를 `--strict` 없이 강제하면 CLI 안에서는 다음 것을 시도한다). `tier`·`review-tier` 는 둘 다 exit 1 이다.
- **state 가 가는 곳이 달라진다.** 키가 없어도 로그인된 CLI 가 있으면 그 공급자에게 간다. `JEV_NO_CLI_FALLBACK=1` 이면 4순위를 쓰지 않는다.

### 보정되지 않은 신뢰도

`llm-self`·`cli-self` 는 모델이 스스로 적은 숫자다. 판정을 올리거나 그대로 두는 데만 쓰고 낮추는 데는 쓰지 않는다.

- `tier`: 확신이 문턱(`JEV_TIER_MIN_CONF`, 기본 0.8)보다 낮으면 한 단계 올린다. 명세의 경로나 낱말이 위험 작업을 가리키면 critical 이다. critical 을 heavy 로 낮추는 규칙은 적용하지 않는다. 낮은 확신으로 다시 물었을 때도 첫 답의 등급 아래로는 내려가지 않는다. 올린 이유는 `raised`(`path-rule`·`keyword-rule`·`low-confidence`·`first-answer`)에 있다.
- `review-tier`: `noul` 이 0.3 을 넘거나 확신이 0.7 보다 낮으면 안전 경계로 올린다. 낮은 답이어도 일반 낱말에 걸린 애매함을 지우지 않는다.

### 모델과 환경변수

모델은 `JEV_LITE_MODEL_<이름>` → `jev-models.json` 의 `lite.<이름>` → 모델 캐시 → 기본값 순서로 정한다. 변수 이름은 대문자로 쓰고 `-` 는 `_` 로 바꾼다.

| 이름 | 기본 모델 | 공식 가격(입력/출력, 100만 토큰) |
|---|---|---|
| `anthropic` | `claude-haiku-5-5` | $0.10 / $0.50 (프롬프트 10만 토큰까지) |
| `gemini` | `gemini-3.5-flash-lite` | $0.30 / $2.50 |
| `xai` | `grok-4.20-0309-non-reasoning` | $1.25 / $2.50 |
| `openai-compatible` | 없음. `JEV_COMPAT_BASE_URL` 과 모델을 함께 정해야 쓴다 | 서버마다 다름 |
| `cli-claude` | `haiku` | 구독 |
| `cli-codex` | `gpt-6-luna` | 구독 |
| `cli-gemini` | `flash-lite` | 구독 |
| `cli-grok` | `grok-4.7` | 구독 |
| `cli-opencode` | 로그인한 공급자의 위 모델 | 로그인한 공급자 |

2027-01-01 에 각 공급자의 모델·가격 문서로 확인했다. Gemini 가격은 요약본으로만 확인했다. xAI 문서는 어느 모델이 구조화 출력을 지원하는지 적지 않는다.

| 변수 | 뜻 | 기본 |
|---|---|---|
| `ANTHROPIC_BASE_URL` · `GEMINI_BASE_URL` · `XAI_BASE_URL` · `JEV_COMPAT_BASE_URL` | 3순위 주소 | 공식 주소(마지막 것은 없음) |
| `JEV_LLM_TIMEOUT_MS` | 3순위 한 번의 상한 | 30000 |
| `JEV_CLI_TIMEOUT_MS` | 4순위 전체의 상한. CLI 여럿을 시도해도 합쳐서 이 안에 끝난다 | 60000 |
| `JEV_CLI` | 4순위에서 쓸 CLI 하나 | 호스트 먼저 |
| `JEV_CLI_BIN_<CLI>` | CLI 실행 파일의 경로 | PATH 에서 찾음. opencode 는 윈도우 데스크톱 앱의 `%LOCALAPPDATA%\Programs\ai.opencode.desktop\opencode-cli.exe` 도 본다 |
| `JEV_NO_CLI_FALLBACK=1` | 4순위를 쓰지 않음 | — |
| `JEV_ASK_CACHE_TTL_MS` · `JEV_ASK_CACHE_MAX` | 3·4순위 캐시의 수명과 개수 | 하루 · 200 |

`--timeout-ms` 는 두 상한보다 먼저다. 시간이 지나면 CLI 와 그 자식 프로세스를 끊고, 끝나기를 최대 3초 기다린 뒤 다음으로 간다.
윈도우의 `taskkill` 은 프로세스가 많은 PC 에서 몇 초씩 걸린다. 그래서 CLI 는 `cli-guard.mjs` 라는 작은 프로세스가 띄워 지켜본다. jev 는 답을 내고 바로 나가고, 남은 정리는 그 프로세스가 마친 뒤(최대 30초 남짓) 스스로 끝난다. jev 가 신호나 강제 종료로 사라져도 마찬가지다.
세션을 지워야 하는 gemini·grok 은 상한의 20%(최대 10초)를 정리 몫으로 남기고 답을 기다린다. 정리와 멈춘 정리를 끊는 시간(최대 1초)까지 합쳐 상한 안에 끝내며,
정리가 실패하거나 시간이 모자라면 답은 그대로 주고 `cleanupWarning` 에 적는다. 답이 실패했거나 형식이 틀렸으면 그 칸의 `attempts[].error` 에 덧붙이고 `attempts[].cleanupWarning` 에도 적는다. 답을 기다리다 시간이 다 되면 그 CLI 를 끊는 시간(보통 0.2~0.3초, 위처럼 늦으면 최대 3초)이 더 들어, 정리 몫이 없거나 그보다 작을 때는 상한을 그만큼 넘을 수 있다.

**캐시.** 3·4순위의 답만 `${DOTSKILLS_HOME:-~/.dotskills}/state/jev-ask-cache` 에 둔다. 키는 백엔드·모델·주소·질문·state 의 해시이고 state 원문은 저장하지 않는다. 답도 정해진 칸(`choice`·`score`·`noul`·`confidence`)만 저장하고 모델이 덧붙인 글은 버린다. `--no-cache` 나 `JEV_CACHE=0` 으로 끈다. 1·2순위의 `ask` 는 전처럼 캐시하지 않는다.

### 밖으로 나가는 파일

`--state-file`, `--questions`, `review-tier` 의 요청 파일은 어느 백엔드든 보내기 전에 본다.

- 이름이 `.env*`(`.envrc`·`.envbackup` 도)·`*.env`·`*.pem`·`*.key`·`*.p12`·`*.pfx`·`credentials*`·`id_rsa` 류면 막고 exit 2 로 끝낸다. 다른 이름의 링크로 가리켜도 막는다.
- 본문에 키나 토큰으로 보이는 값이 있으면 가리고 보내며 stderr 로 알린다. 형식을 모르는 비밀은 가리지 못한다.
- `--state` 와 표준 입력은 파일 이름이 없어 막지 못한다. 본문을 가리는 것은 같다.

### 4순위의 격리

자식 CLI 에는 `DOTSKILLS_SKIP_HOOKS=1` 과 `JEV_NO_CLI_FALLBACK=1` 을 준다. 앞의 것이 있으면 dotskills 의 JS 훅과 Rust 엔진 훅이 모두 아무 일도 하지 않고, 뒤의 것이 있으면 그 안에서 부른 jev 가 CLI 를 다시 띄우지 않는다. API 키는 물려주지 않고, 빈 임시 폴더에서 돌리며, 질문은 표준 입력으로만 준다.

| CLI | 확인 | 도구·MCP·훅을 끄는 법 | 세션 |
|---|---|---|---|
| claude 2.1.358 | 실제 호출 | `--safe-mode --tools "" --strict-mcp-config --setting-sources ""` | `--no-session-persistence` |
| codex 0.180.0 | 실제 호출 | `--ignore-user-config --ignore-rules -s read-only --disable <기능>` | `--ephemeral` |
| grok 1.0.116 | 실제 호출 | 도구 하나만 허용한 뒤 그것도 뺀다. 빈 `--tools` 는 무시된다 | 끝나면 `sessions delete` |
| gemini 0.74.1 | 소스만 | `-e none`, 빈 `tools.core`, `--admin-policy` 로 모두 거부 | 끝나면 `--delete-session` |
| opencode 1.19.6 | 소스만 | `OPENCODE_PERMISSION`, `OPENCODE_PURE`, 빈 설정 폴더 | 메모리 DB |

codex 는 셸을 꺼도 모델에 `exec` 도구가 남는다. 읽기 전용 샌드박스와 빈 폴더로 막는다.

## 1·2순위 — Jev 와 OpenAI Decisions

| 조건 | 백엔드 |
|---|---|
| `TYPESAFE_API_KEY` 있음 | Jev (TypeSafe) — 지금까지와 같음 |
| 없고 `OPENAI_API_KEY` 있음 | [OpenAI Decisions API](https://developers.openai.com/api/docs/guides/decisions) `POST /v1/decisions` |
| 둘 다 없음 | 3순위로 내려간다 |
| `JEV_BACKEND=jev\|decisions\|anthropic\|gemini\|xai\|openai-compatible\|cli` | 그쪽으로 강제. 쓸 수 없으면 exit 3, 값이 틀리면 exit 2 |

`node $J check` 가 `{key, backend, model, endpoint}` 를 보여 준다(3·4순위면 `confidence_source` 와 `cli` 도). 쓸 것이 하나도 없으면 exit 3 이다. CLI 의 로그인 여부는 불러 봐야 안다. Decisions 환경변수:

| 변수 | 뜻 | 기본 |
|---|---|---|
| `OPENAI_API_KEY` | `Authorization: Bearer` | — |
| `DECISIONS_BASE_URL` → `OPENAI_BASE_URL` | 주소 앞부분(끝 `/` 는 뗀다). 뒤에 `/decisions` 를 붙인다 | `https://api.openai.com/v1` |
| `DECISIONS_MODEL` | 모델 | `gpt-6-luna`(현재 유일한 지원 모델) |
| `OPENAI_ORG_ID`·`OPENAI_PROJECT_ID` | 있으면 `OpenAI-Organization`·`OpenAI-Project` 헤더 | — |

질문 대응표 ([create 참조](https://developers.openai.com/api/reference/resources/decisions/methods/create)). state 는
`input`(문자열)으로, 각 질문의 `instructions` 는 그대로, 질문 키는 `name` 으로 간다. 답은 `name` 으로 맞춘다.

| Jev | Decisions 요청 | 정규화한 답 |
|---|---|---|
| `choice` + `criteria {키: 설명}` | `{type:"choice", choices:[{value:키, description:설명}]}` (2–255개) | `{choice, confidence, probabilities:{키: p}}` |
| `score` + `criteria [단계…]` | `{type:"score", levels:[{label:단계}]}` (2–10개, 아니면 exit 2) | `{score, confidence, probabilities:{"0": p, "1": p, …}}` (단계 번호, 0부터) |
| `noul` | `{type:"predicate"}` | `{noul: p, confidence: max(p, 1-p), confidence_source:"derived"}` |
| `ask --questions` | 한 요청에 모두(최대 400개, 넘으면 exit 2) | 키별로 위와 같음 |

- Decisions의 `noul`에 해당하는 원본 `predicate` 답에는 `confidence`가 없다. 참일 확률 `p`에서
  `max(p, 1-p)`를 계산하고 `confidence_source: "derived"`로 표시한다. 참·거짓 판단에는 `noul` 확률을 쓴다.
- **refusal 은 오류다.** 어느 질문이든 `type:"refusal"` 이 오면 답을 지어내지 않고 `ok:false`·exit 1 로 돌려준다
  (`refused` 에 질문 이름).
- `usage` 는 Jev 와 같은 `input_tokens`·`output_tokens` 에 `cached_tokens`·`cache_write_tokens`·`total_tokens` 를 더하고
  원본을 `usage.raw` 에 둔다.
- HTTP 오류·시간 초과는 Jev 와 같이 exit 1, `{ok:false, status, error}`. 오류에는 API 메시지를 넣되 키는 가린다.
  Decisions 는 429·5xx 를 지수 백오프로 세 번까지 재시도한다(`--retries`, `--timeout-ms` 로 조정).
- **비용.** `gpt-6-luna` 의 Decisions 입력은 캐시 안 된 토큰 100만 개당 $0.10, 출력 토큰은 받지 않는다(캐시 읽기·쓰기는
  표준 요율). 출처: https://developers.openai.com/api/docs/guides/decisions (Pricing and availability, 2026-11-06 확인).

## Jev 크레딧 부족 → Decisions 대체

Jev 백엔드가 **크레딧 부족**으로 실패하고 `OPENAI_API_KEY` 가 있으면, 같은 요청을 Decisions 에 **한 번만** 다시 보낸다.

- 크레딧 부족 판정(`isCreditFailure`): HTTP 402, 또는 400·403·429 이면서 오류 본문의 code·type·message 에
  insufficient_credits·insufficient_quota·credit·balance·quota·billing·payment required 가 있을 때(대소문자 무시).
  TypeSafe 의 크레딧 오류 형식은 이 저장소에 기록이 없어 낱말 표로 가른다.
- 다른 실패(네트워크·시간 초과·5xx·401·형식 오류·낱말 없는 429)는 대체하지 않는다. 지금처럼 exit 1 로 드러난다.
- 대체하면 출력에 `backend:"decisions"`, `fallback:{from:"jev", reason:"jev-credits", status, message}`,
  `notice`(충전 안내 한 줄)가 붙고 CLI 는 `notice` 를 stderr 에도 쓴다. Decisions 도 실패하면 두 오류를 함께 적어 exit 1.
- 사용자에게 알린다: `${DOTSKILLS_HOME:-~/.dotskills}/state/jev-credit.json`(`{since, lastAt, count, lastReason}`, 키·본문 없음)을
  원자적으로 남기고, session-workflow 가 이 파일을 보면 매 프롬프트에 "## Jev 크레딧 부족" 블록을 넣어 답변 첫머리에
  알리게 한다. Jev 가 다시 정상으로 답하면 파일을 지운다. dual-track과 checklist triage는 콘솔에 알림을 낸다.
- `JEV_CREDIT_FALLBACK=0` 이나 `JEV_BACKEND=jev` 면 대체하지 않는다.
