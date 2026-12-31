# 백엔드와 크레딧 부족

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
