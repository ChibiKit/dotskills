---
name: jev
description: TypeSafe 의 판단 전용 모델 Jev(키가 없거나 크레딧이 떨어지면 OpenAI Decisions API)에 반복되는 원자적 판단을 묻는다. 글을 생성하지 않고 choice(선택지)·score(루브릭)·noul(참일 확률)과 confidence 를 돌려준다. 같은 모양의 판단을 여러 번 되풀이할 때, 분류·라우팅·"이게 X 인가" 같은 예/아니오 판단을 코드가 바로 쓸 형태로 받아야 할 때, dual-track 의 gate 실패 원인을 가를 때, 검수 요청의 검수 모델(Gemini 4 Neon high/xhigh)과 승인 뒤 확인 판정을 정할 때 실행한다. Claude Code 와 Codex 가 같은 CLI 를 쓴다.
---

# Jev — 판단 전용 모델

Jev는 문자열 `state`와 타입이 정해진 질문을 받아 판단 결과를 반환한다. 질문 여러 개를 한 번에 보내면
각 질문을 따로 평가한다.

```bash
J=~/.claude/skills/jev/scripts/jev.mjs        # Codex 는 이 플러그인 폴더의 scripts/jev.mjs
node $J check                                  # 키가 있는지만 본다. 호출하지 않는다
node $J noul   "변경이 테스트를 약하게 만들어 통과시켰다" --state-file packet.txt
node $J choice "실패 원인" --option impl="구현 버그" --option spec="명세 모호" --state-file s.txt
node $J score  "명세의 구체성" --level "기준 없음" --level "기준 일부" --level "기준 명확" < spec.md
node $J ask    --questions q.json --state-file s.txt   # 여러 질문을 한 번에
```

출력은 JSON이다. `answers.<키>`에는 질문 타입에 맞는 답이 들어간다. `usage`에는 토큰 수,
`backend`에는 답한 쪽(`jev` | `decisions`)이 들어간다. exit 0 은 답을 받음, 1 은 API 오류,
2 는 사용법 오류, 3 은 키가 없음(`TYPESAFE_API_KEY`·`OPENAI_API_KEY` 둘 다 없음)이다.

## 백엔드 — Jev 또는 OpenAI Decisions

같은 CLI·같은 출력 모양으로 두 서비스 중 하나를 쓴다. 소비자(dual-track·project-journal)는
고칠 것이 없다.

| 조건 | 백엔드 |
|---|---|
| `TYPESAFE_API_KEY` 있음 | Jev (TypeSafe) — 지금까지와 같음 |
| 없고 `OPENAI_API_KEY` 있음 | [OpenAI Decisions API](https://developers.openai.com/api/docs/guides/decisions) `POST /v1/decisions` |
| 둘 다 없음 | exit 3 (`tier` 는 `tier:` 선언·보안검수가 아니면 오류를 내고 exit 1) |
| `JEV_BACKEND=jev\|decisions` | 그쪽으로 강제. 그 키가 없으면 exit 3, 값이 틀리면 exit 2 |

`node $J check` 가 `{key, backend, model, endpoint}` 를 보여 준다. Decisions 환경변수:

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

## 무엇을 맡기나

**맡긴다.** 같은 모양으로 되풀이되는 판단 가운데 하나씩 떼어 물을 수 있는 것.
분류, 라우팅, 규칙 위반 여부, 루브릭 점수가 여기에 든다. 선택지를 `criteria` 로 명시할 수 있어야 한다.

**맡기지 않는다.** 기계로 판정할 수 있는 것은 Jev 에게도 묻지 않는다. `git diff --name-only`,
테스트 exit code, 정규식으로 답이 나오면 그게 기준이다. 되돌리기 어려운 결정(머지, 삭제, 배포)과
수용 기준·명세를 바꾸는 결정도 맡기지 않는다. Jev 의 답은 **다음 행동의 제안**일 뿐 판정이 아니다.

## confidence 로 가른다

선택형 답의 `confidence`는 `(p−1/N)/(1−1/N)`이다. `p`는 선택한 답의 확률이고 `N`은 선택지 수다.
일반 판단에는 결과의 무게에 따라 문턱을 다르게 둔다. 작업 등급에는 아래 규칙을 적용한다.

| confidence | 행동 |
|---|---|
| ≥ 0.9 | 제안을 따른다 (되돌릴 수 있는 행동만) |
| 0.5 – 0.9 | 참고만 하고 직접 판단한다 |
| < 0.5 | 무시한다. Jev 도 모르는 것이다 |

문턱은 자기 데이터로 조정한다. 판단을 맡기기 전에 먼저 **shadow 로 돌려** Jev 와 내 판단이
얼마나 일치하는지 센다. dual-track 은 이걸 `triage`·`jev` 명령으로 한다.

## 작업 등급

```bash
node $J tier --state-file spec.md
```

명세를 `light / standard / heavy / critical` 로 가르고 호스트별 모델과 추론 강도(effort)를 함께 돌려준다.
둘은 따로 정한다. 등급은 호스트와 무관하므로 Codex 한도가 떨어져 Claude 로 옮겨도 이어진다. 표의 원본은
`jev.mjs` 의 `TIER_MAP`·`SECURITY_AUDIT_MAP` 이고, 선택지 설명은 `TIER_CRITERIA` 에 있다.

| 등급 | Codex | Claude | 맞는 일 |
|---|---|---|---|
| light | luna medium | Haiku | 기계적인 작은 수정 |
| light-high | luna high | Haiku | light 재시도 |
| standard | astra low | Sonnet 5.6 medium | 일반 구현 |
| heavy | astra medium | Opus 5.6 medium | 여러 모듈에 걸친 구현 |
| critical | astra medium | Opus 5.6 medium | 위험한 구현 |
| astra-medium | astra medium | Opus 5.6 medium | critical 재시도 |
| sol-high · sol-xhigh · astra-high | astra high | Opus 5.6 high | 이어지는 재시도 |
| astra-xhigh | astra xhigh | Opus 5.6 xhigh | 마지막 단계 |
| `--security-audit` | astra high | Fable 5.2 high | 보안검수 |

Jev 가 고르는 첫 등급은 light·standard·heavy·critical 넷뿐이다. 실패하면 표 순서대로 한 단계씩 올라가 끝에서
멈춘다(`nextTier`, `TIER_LADDER`). 등급 이름은 식별자일 뿐 모델이나 effort 를 뜻하지 않는다.
**Opus 5.6 은 medium 이 기본이고** 재시도에서만 high 이상으로 올린다. 표에는 계열만 정해 두고 버전은 모델 캐시에서
읽으므로, 위 버전은 2026-12-25 기준이다. `jev-models.json` 으로 등급을 덮어쓸 때는 `{"model":"opus","effort":"medium"}`
처럼 effort 도 적는다. 빠뜨리면 그 등급의 Claude effort 는 정하지 않은 것으로 본다.

### Claude 모델 가용성

- **Fable 5.2**: 2026-12-25 에 Claude Code CLI 로 `claude-fable-5-2` 를 한 번 호출해 정상 응답을 확인했다. 한 계정에서 확인한
  결과이며 다른 요금제·지역에서도 된다는 뜻은 아니다. Orca 워커로 띄우는 것은 확인하지 않았다.
- **jev 는 모델을 호출해 보지 않는다.** 보안검수에는 캐시에 있는 Claude 계열 가운데 가장 높은 것을 고른다. 목록에 있어도
  실제 호출은 거부될 수 있고, 그때 다른 모델로 자동으로 바꾸지 않는다.
- **쓸 수 없을 때**: `JEV_CLAUDE_TOP_MODEL=claude-opus-5-6` 으로 보안검수 모델을 바꾸고 등급을 다시 산정한다. 이때는
  Fable 이 아니라 Opus 로 검수했다고 보고에 적는다.
- Orca `worker-start --retry-of` 는 적지 않은 effort 를 이전 세션에서 물려받는다. 난이도 가드는 산정한 effort 를 `--effort` 로 적지 않은
  재시도를 막는다. Antigravity 는 모델 이름에 강도가 있으므로 `--model` 로 적는다.
- Claude Code 의 `opus[1m]` 같은 컨텍스트 표시는 난이도 가드가 모델 비교에서 뺀다.

`tier(state, options)`는 `files`가 배열이거나 `size`가 `true`이거나 `extra`가 문자열일 때 옵션 모드로 동작한다.
코드 펜스 밖의 독립된 `tier:` 선언(예: `tier: critical`)을 먼저 적용한다. 선언이 없고 변경 경로의 낱말이 `criticalByPath()` 규칙에
해당하면 `critical`을 반환한다. 두 경우 모두 모델 호출과 API 키가 필요 없다. 경로 배열을 넘겼는데 규칙에
해당하는 경로가 없으면 모델이 답한 `critical`은 `heavy`로 제한한다. 경로 배열을 생략하면 확신 0.8
미만의 `critical`을 `heavy`로 제한한다.

`extra`를 넘겼고 첫 확신이 0.5 미만이면 `state` 뒤에 `extra`를 붙여 한 번 되묻는다.
둘째 확신이 0.5 이상이면 그 답에 같은 등급 규칙을 적용한다. 둘째 확신이 0.5 미만이거나 호출이 실패하면
오류를 낸다. `size: true`일 때는 같은 요청에서 작업 크기를 0~3 단계로 묻는다. 유효한 정수
답이 없으면 `size`는 `null`이며 크기는 등급에 영향을 주지 않는다.

기존 호출 방식에서는 `JEV_TIER_MIN_CONF`가 `lowConfidence` 표시와 `critical` 제한에 쓰인다. 옵션 모드에서는
확신 표시에만 쓰인다. 값은 앞뒤 공백을 제외한 0~1의 십진 표기이며 기본값은 0.8이다. 모델 판단이 필요한 경우
키가 없거나 첫 호출이 실패하거나 첫 등급 답의 형식이 틀리면 오류를 내고(CLI 는 exit 1) 등급을 지어내지 않는다.
이때는 다시 실행하거나 명세에 `tier: <등급>` 을 선언한다.
`tierRecord(result, { inputChars })`는 첫 답과 되물은 답, 최종 등급, 확률 분포, 제한 사유 등을 로컬 시각과 함께
객체로 반환한다. 호출자가 기록 파일에 쓸 때 이 객체를 사용할 수 있다.

dual-track의 `start`가 이 명령을 쓴다. 등급 판정용 요약(`buildTierBrief`)은 Python 게이트(`allowed_paths.py`·pytest)와 Rust 게이트(`<접두>-allowed-paths`·`cargo test`·`.rs` 시험 경로)에서 바꿀 파일과 시험을 읽는다.

새 배정 때 같은 작업과 역할을 맡길 계정·공급자가 둘 이상이면 Claude·ChatGPT/Codex·Antigravity 등에서 주간 초기화 시각(`resetsAt`)이 가장 가까운 후보부터 쓴다. 5시간 창에 여유가 있고 잔량이 작업 도중 끊길 수준(예: 5% 미만)이 아닌 후보만 고른다. 교차 검수는 다른 계열을 우선하고, 같은 계열 안에서는 주간 초기화가 가까운 순서로 고른다.

**호스트별 예외 (2026-12-06 사용자 결정).** 설정 파일(`tier-guard.json`의 `exemptHosts`, 기본값 `["opencode"]`)에 포함된 호스트(OpenCode)는 `jev`(`tier`, `review-tier`, 모델 자동 선택) 및 난이도 산정 강제 훅의 예외로 취급하며, 같은 모델끼리 신규 세션을 띄워 구현·검수를 진행하는 것을 허용한다(다른 계열 교차 검수를 강제하지 않는다). 반면 Claude Code·Codex·Antigravity(`~/.gemini/config/hooks.json`, `PreToolUse` `run_command`)는 모두 `PreToolUse` 가드로 강제되며 기존 `jev` 난이도 산정·강제 훅·dual-track의 다른 계열 교차 검수 규칙을 그대로 따른다. 호스트 판정은 `DOTSKILLS_HOST` 환경변수를 읽지 않고 stdin 입력 모양(`snake_case` vs `camelCase` `toolCall`, `transcript_path`/`transcriptPath`)과 실행 환경으로 한다.
진행 중인 세션은 이어 간다. 지휘자 계정의 대체 후보가 둘 이상일 때, 주간 잔량이 `max(3%, 20% × 남은 시간 / 168h)` 또는 5시간 잔량이 `max(5%, 15% × 남은 분 / 300m)` 아래면 지휘 외 새 세션은 다른 계정의 동급 모델에 맡긴다. 검수 모델의 등급은 유지한다.

**여유 한도 2단계 활용(결정 27).** 연결된 계정·풀에 여유가 있을 때만 쓴다. 여유는 `주간 잔여% - (남은 초기화 시간 / 전체 주기 × 100) >= 25%p` 이면서 5시간 창에 여유가 있는 경우이고, 초기화 시각이 가까운 쪽부터 쓴다.
1. **1단계 — 진행 중 작업 강화.** 지금 돌고 있는 구현·검수 작업의 추론 강도와 모델 등급을 한 단계 올려(`high`/`xhigh`) 정확도를 높인다. 교차 검수는 다른 계열 우선 원칙을 그대로 지킨다.
2. **2단계 — 사후 읽기 전용 점검.** 마일스톤이 끝난 직후 유휴 상태이고 직전 점검 뒤 새 커밋이 있을 때만, 설계 구멍·보안 취약점을 찾는 읽기 전용 교차 점검을 한 번 한다. 승인받지 않은 코드 수정을 자동으로 만들지 않는다.

### 최신 모델 자동 갱신

등급표는 계열(`astra`·`opus` 등)만 정하고, 실제 모델 ID 는 캐시(`~/.dotskills/jev-model-cache.json`)에서 읽는다.
`tier` 는 캐시의 `updatedAt` 이 12시간을 넘었거나 빠진 계열이 있으면 판정과 나란히 세 공급자의 모델 목록을 조회한다(최대 3초).
실패하면 기존 캐시로 이어 가고 30분 동안 다시 시도하지 않는다.

```bash
node $J refresh-models            # 지금 바로 조회하고 캐시를 출력한다 (TTL·재시도 간격 무시)
node $J check --refresh-models    # 같은 갱신 뒤 check 결과에 models 를 붙인다
```

| 공급자 | 조회 | 키 |
|---|---|---|
| Claude | Anthropic `/v1/models` + 로컬 사용 기록 | `ANTHROPIC_API_KEY` → `ANTHROPIC_API_KEY_1` |
| Codex | OpenAI `/v1/models` | `OPENAI_API_KEY` |
| AGY | Gemini `/v1beta/models`(Neon 이름에 `-high`·`-xhigh` 를 붙임), `agy models` | `GEMINI_API_KEY` |

- 키가 프로세스에 없으면 Windows 사용자 환경변수에서 읽는다. 빈 문자열로 두면 그 키를 쓰지 않는다.
- `agy models` 는 3초를 넘길 때가 많아 자동 갱신에서는 Gemini API 로 못 얻었을 때만 쓴다. 강제 갱신은 둘 다 조회하고
  `agy` 가 실제로 아는 모델을 고른다.
- 조정: `JEV_MODEL_TTL_HOURS`(또는 `jev-models.json` 의 `ttlHours`), `JEV_MODEL_REFRESH_TIMEOUT_MS`(상한 10000),
  `JEV_MODEL_AUTO_REFRESH=0`(자동 갱신 끔).

## 검수 모델

```bash
node $J review-tier 검수요청.txt                  # 첫 검수 모델
node $J review-tier 검수요청.txt --after-approve  # high 가 APPROVE 한 뒤: 확인 판정이 필요한가
node $J review-tier 검수요청.txt --root <프로젝트> # 프로젝트 설정(.dotskills/review-tier.json)을 읽는다
```

검수자는 Gemini 4 Neon(Antigravity CLI `agy`, 구독)이고 모델 표는 `jev.mjs` 의 `REVIEW_MAP` 한 곳이다(Codex 등급표 `TIER_MAP` 과 같은 방식). 입력은 검수 요청 파일(머리말·제목·본문, 과제 id 는 제목의 첫 "글자+숫자" 낱말, `--task` 로 덮어씀)이고 출력은 JSON 이다. 키가 없어도 답하고 항상 exit 0 이다. Jev 크레딧 부족으로 Decisions 가 대신 답하면 `notice` 를 stderr 와 출력에 남긴다. 판정 이유(`reason`·`note`)와 실제 실행 계획(`plan: {first, confirm}`·`confirmOnApprove`·`confirmModel`)은 한 곳에서 같은 판정으로 만들어 서로 어긋나지 않는다. 같은 요청(전문·SHA·백엔드·모델·엔드포인트가 같음)을 다시 판정하면 Jev 에 또 묻지 않고 24시간 캐시의 답을 쓴다(`jevCached: true`; `--no-cache`·`JEV_CACHE=0` 으로 끔; 유효한 직접 답만 저장). **첫 판정의 xhigh 확인 의무는 별도 계획 기록(`review-plan`, 30일)으로 승인 단계에 넘어가** 키가 없거나 `--no-jev`·Jev 실패여도 사라지지 않는다(`--no-plan`·`JEV_PLAN=0` 으로 끔). `--retries`(0~10)·`--timeout-ms`(1~2147483647)는 `tier`·`review-tier` 도 지킨다(`--retries 0` 이면 일반 429 에서 요청 한 번. 크레딧 부족 전환의 Decisions 호출은 재시도가 아니라 백엔드 전환이라 따로 한 번 더 나간다).

| 경우 | 모델 | 이유 |
|---|---|---|
| 기본 | `gemini-4-neon-high` | 품질 대비 구독 한도 소모가 1순위 |
| 안전 경계 과제([A] 부류 네 가지: 원본 손상(게임 폴더 쓰기·적용·복원·장부·삭제)·경로 탈출·권한 우회·민감정보 노출)이고 high 가 APPROVE | `gemini-4-neon-xhigh` | 착지 전 한 번 더(확인 판정). `confirmOnApprove: true` 가 미리 알린다 |

**판정 근거의 순서(요약).** 본문 낱말만으로 판정하면 안전과 무관한 과제도 xhigh 확인으로 가므로, 실제 [A] 줄·제목·변경 경로(요청서의 커밋 범위가 있으면 `git diff --name-only` 의 실제 변경 파일)·프로젝트 `safetyTasks` 를 근거로 삼는다. 일반 낱말(복원·장부·삭제)만 걸린 요청은 **애매**라서 high 검수만 받는다(설정 `"ambiguous": "confirm"` 이면 보수적으로 xhigh 확인). 판정 순서·경로 토큰 규칙·프로젝트 설정(`.dotskills/review-tier.json`)·표본 수치는 [references/review-tier.md](references/review-tier.md) — 검수 모델 판정을 고치거나 설정을 정할 때 읽는다.

규칙·경로·과제군에 안 걸린 요청과 모호한 요청만 Jev 에 `noul`(안전 경계인가)을 한 번 묻는다. 정형 요청이면 본문 전체가 아니라 [A] 줄과 경로 요약만 보낸다. 0.7 이상일 때만 올린다(0.3 이하는 명확히 아님. 0.3~0.7 애매 구간·실패·형식 오류는, 일반 낱말만 걸린 요청이면 위의 애매 정책(설정 `confirm` 이면 승급)을 따르고 규칙에 아무것도 안 걸린 요청이면 올리지 않으며, `note` 에 적는다. `--no-jev` 로 끈다). **서버 응답은 믿지 않는 입력이다:** 확률·confidence 가 0 이상 1 이하의 유한수가 아니거나 probabilities 가 배열이 아니면(범위 밖·문자열·null·객체) 예외 없이 답 형식 오류로 보고 `source: "fallback"` 으로 규칙 표만 쓴다(`normalizeDecisionAnswer` 가 Decisions 의 모든 호출에서 같은 검사를 한다). 거짓 양성의 비용은 승인 뒤 xhigh 한 번이다.

출력의 `cli` 는 실행할 명령이다. `-p` 가 프롬프트를 값으로 받으므로 `args` 뒤에 프롬프트를 마지막 인자로 붙이고, 자식 환경에서 `childEnvRemove` 의 키를 **대소문자를 가리지 않고** 지운다(`reviewerEnv`) — 구독만 쓴다.

**Carbon 은 쓰지 않는다.** 근거(Neon 발표의 보안 지표): AutoBaxBench 모든 난이도에서 Carbon 이상(hard 76%), SEC-bench Pro 90.5%, CWE-bench 에서 Carbon +3.4%, high 에서 작업당 비용이 Carbon 보다 32% 낮다. 이 수치는 발표 자료 기준이며 우리 과제로 재 보지는 않았다.

## 알아둘 것

**state 는 외부 서비스로 나간다.** 보내기 전에 `mask()` 가 키=값 대입, `sk-`·`ghp_`·`AKIA`
같은 토큰, PEM 개인키를 가리지만 안전망일 뿐이다. `.env`·키 파일·자격증명이 든 설정은 state 에
넣지 마라.

**Jev 는 state 에 넣어준 것만 본다.** 저장소를 읽지 못한다. 판단에 필요한 것을 요약해 넣어라.
너무 많이 넣으면 토큰만 늘고, 너무 줄이면 빗나간다.

**키는 환경변수다.** Jev 는 `TYPESAFE_API_KEY`, Decisions 는 `OPENAI_API_KEY`(위 백엔드 표). Windows 에서는
`setx TYPESAFE_API_KEY <키>` 로 사용자 환경변수에 두면 새로 뜨는 Claude Code 와 Codex 가 둘 다 받는다. Jev 모델은
`TYPESAFE_MODEL` 로 바꿀 수 있고 기본은 `jev-latest` 다. 시험은 두 키를 모두 지우고 127.0.0.1 가짜 서버만 쓴다
(`tests/decisions.test.mjs`).

**Codex 샌드박스는 네트워크를 막을 수 있다.** Codex 대화형 세션에서 호출이 네트워크 오류로
끝나면 샌드박스 설정을 의심하라. dual-track 이 띄우는 `codex exec --yolo` 는 샌드박스가 꺼져 있다.

**429·529 는 알아서 재시도한다.** 지수 백오프로 세 번까지(Decisions 는 429·5xx). 다른 오류는 요청이 틀린 것이라
재시도하지 않는다. 단, 크레딧 부족으로 판정된 실패는 대체가 가능하면 재시도 없이 바로 Decisions 로 넘긴다.

## 자주 틀리는 것

- 하위 에이전트의 모델을 비우면 메인 모델로 돈다. 과제마다 등급을 받아 모델과 effort 를 지정하고, 보고에 실제로 쓴 값을 적는다.
- 한도는 동시 실행 수가 아니라 과제마다 맞는 모델과 effort 로 아낀다.
- 모델을 상속해 돌린 실행은 Jev 배치로 보고하지 않는다. 확신이 낮은 판단은 확정처럼 쓰지 말고 어떻게 처리했는지 적는다.
- 정확한 글자 확인에는 쓰지 않는다. text·transcribe·extract 질문은 400 으로 막힌다.
