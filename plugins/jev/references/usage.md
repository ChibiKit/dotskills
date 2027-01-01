# Jev 부르기와 답 읽기

# Jev — 판단 전용 모델

Jev는 문자열 `state`와 타입이 정해진 질문을 받아 판단 결과를 반환한다. 질문 여러 개를 한 번에 보내면
각 질문을 따로 평가한다.

```bash
J=~/.claude/skills/jev/scripts/jev.mjs        # Codex 는 이 플러그인 폴더의 scripts/jev.mjs
node $J check                                  # 어느 백엔드를 쓸지만 본다. 호출하지 않는다
node $J noul   "변경이 테스트를 약하게 만들어 통과시켰다" --state-file packet.txt
node $J choice "실패 원인" --option impl="구현 버그" --option spec="명세 모호" --state-file s.txt
node $J score  "명세의 구체성" --level "기준 없음" --level "기준 일부" --level "기준 명확" < spec.md
node $J ask    --questions q.json --state-file s.txt   # 여러 질문을 한 번에
```

출력은 JSON이다. `answers.<키>`에는 질문 타입에 맞는 답이 들어간다. `usage`에는 토큰 수,
`backend`에는 답한 쪽이, `confidence_source`에는 신뢰도의 출처가 들어간다([backends.md](backends.md)). exit 0 은 답을 받았거나
강등 응답(`ok:false`, `degraded:true`), 1 은 호출 실패, 2 는 사용법 오류, 3 은 `--strict`·`JEV_BACKEND` 인데 쓸 백엔드가 없음이다.
`ok` 를 보지 않고 exit code 만 보면 강등을 답으로 오해한다.

## 무엇을 맡기나

**맡긴다.** 같은 모양으로 되풀이되는 판단 가운데 하나씩 떼어 물을 수 있는 것.
분류, 라우팅, 규칙 위반 여부, 루브릭 점수가 여기에 든다. 선택지를 `criteria` 로 명시할 수 있어야 한다.

**맡기지 않는다.** 기계로 판정할 수 있는 것은 Jev 에게도 묻지 않는다. `git diff --name-only`,
테스트 exit code, 정규식으로 답이 나오면 그게 기준이다. 되돌리기 어려운 결정(머지, 삭제, 배포)과
수용 기준·명세를 바꾸는 결정도 맡기지 않는다. Jev 의 답은 **다음 행동의 제안**일 뿐 판정이 아니다.

## confidence 로 가른다

선택형 답의 `confidence`는 `(p−1/N)/(1−1/N)`이다. `p`는 선택한 답의 확률이고 `N`은 선택지 수다.
일반 판단에는 결과의 무게에 따라 문턱을 다르게 둔다. 작업 등급에는 [tiers.md](tiers.md) 의 규칙을 적용한다.

| confidence | 행동 |
|---|---|
| ≥ 0.9 | 제안을 따른다 (되돌릴 수 있는 행동만) |
| 0.5 – 0.9 | 참고만 하고 직접 판단한다 |
| < 0.5 | 무시한다. Jev 도 모르는 것이다 |

문턱은 자기 데이터로 조정한다. 판단을 맡기기 전에 먼저 **shadow 로 돌려** Jev 와 내 판단이
얼마나 일치하는지 센다. dual-track 은 이걸 `triage`·`jev` 명령으로 한다.

## 알아둘 것

**state 는 외부 서비스로 나간다.** 보내기 전에 `mask()` 가 키=값 대입, `sk-`·`ghp_`·`AKIA`
같은 토큰, PEM 개인키를 가리지만 안전망일 뿐이다. `.env`·키 파일·자격증명이 든 설정은 state 에
넣지 마라. 파일로 주면 이름을 보고 막는다([backends.md](backends.md#밖으로-나가는-파일)).

**Jev 는 state 에 넣어준 것만 본다.** 저장소를 읽지 못한다. 판단에 필요한 것을 요약해 넣어라.
너무 많이 넣으면 토큰만 늘고, 너무 줄이면 빗나간다.

**키는 환경변수다.** Jev 는 `TYPESAFE_API_KEY`, Decisions 는 `OPENAI_API_KEY`([backends.md](backends.md) 의 표). Windows 에서는
`setx TYPESAFE_API_KEY <키>` 로 사용자 환경변수에 두면 새로 뜨는 Claude Code 와 Codex 가 둘 다 받는다. Jev 모델은
`TYPESAFE_MODEL` 로 바꿀 수 있고 기본은 `jev-latest` 다. 시험은 모든 키를 지우고 127.0.0.1 가짜 서버와 가짜 CLI 만 쓴다
(`tests/support/isolate.mjs`).

**Codex 샌드박스는 네트워크를 막을 수 있다.** Codex 대화형 세션에서 호출이 네트워크 오류로
끝나면 샌드박스 설정을 의심하라. dual-track 이 띄우는 `codex exec --yolo` 는 샌드박스가 꺼져 있다.

**429·529 는 알아서 재시도한다.** 지수 백오프로 세 번까지(Decisions 는 429·5xx). 다른 오류는 요청이 틀린 것이라
재시도하지 않는다. 단, 크레딧 부족으로 판정된 실패는 대체가 가능하면 재시도 없이 바로 Decisions 로 넘긴다.

## 자주 틀리는 것

- 하위 에이전트의 모델을 비우면 메인 모델로 돈다. 과제마다 등급을 받아 모델과 effort 를 지정하고, 보고에 실제로 쓴 값을 적는다.
- 한도는 동시 실행 수가 아니라 과제마다 맞는 모델과 effort 로 아낀다.
- 모델을 상속해 돌린 실행은 Jev 배치로 보고하지 않는다. 확신이 낮은 판단은 확정처럼 쓰지 말고 어떻게 처리했는지 적는다.
- 정확한 글자 확인에는 쓰지 않는다. text·transcribe·extract 질문은 400 으로 막힌다.
