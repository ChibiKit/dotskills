# 작업 등급과 모델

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
1·2순위의 첫 호출이 실패하거나 첫 등급 답의 형식이 틀리면 오류를 내고(CLI 는 exit 1) 등급을 지어내지 않는다.
이때는 다시 실행하거나 명세에 `tier: <등급>` 을 선언한다.

답할 백엔드가 없거나 3·4순위가 모두 실패하면 CLI 는 규칙만 쓴다. 경로나 낱말이 위험 작업을 가리키면 `critical`(`source: "deterministic"`)이고,
아니면 `tier: null`, `suggested_tier: "standard"`, `host_judgment_required: true` 로 exit 0 이다. 이때는 등급을 기록하지 않으므로 난이도 가드가 그대로 막는다.
직접 판단해 명세에 `tier: <등급>` 을 적고 다시 실행한다. `--strict` 는 전처럼 exit 1 이다. 라이브러리 `tier()` 는 `degrade: true` 를 줄 때만 이렇게 한다.
보정되지 않은 답(3·4순위)을 읽는 규칙은 [backends.md](backends.md) 에 있다.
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
