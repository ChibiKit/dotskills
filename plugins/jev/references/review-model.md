# 검수 모델 고르기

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

**판정 근거의 순서(요약).** 본문 낱말만으로 판정하면 안전과 무관한 과제도 xhigh 확인으로 가므로, 실제 [A] 줄·제목·변경 경로(요청서의 커밋 범위가 있으면 `git diff --name-only` 의 실제 변경 파일)·프로젝트 `safetyTasks` 를 근거로 삼는다. 일반 낱말(복원·장부·삭제)만 걸린 요청은 **애매**라서 high 검수만 받는다(설정 `"ambiguous": "confirm"` 이면 보수적으로 xhigh 확인). 판정 순서·경로 토큰 규칙·프로젝트 설정(`.dotskills/review-tier.json`)·표본 수치는 [references/review-tier.md](review-tier.md) — 검수 모델 판정을 고치거나 설정을 정할 때 읽는다.

규칙·경로·과제군에 안 걸린 요청과 모호한 요청만 Jev 에 `noul`(안전 경계인가)을 한 번 묻는다. 정형 요청이면 본문 전체가 아니라 [A] 줄과 경로 요약만 보낸다. 0.7 이상일 때만 올린다(0.3 이하는 명확히 아님. 0.3~0.7 애매 구간·실패·형식 오류는, 일반 낱말만 걸린 요청이면 위의 애매 정책(설정 `confirm` 이면 승급)을 따르고 규칙에 아무것도 안 걸린 요청이면 올리지 않으며, `note` 에 적는다. `--no-jev` 로 끈다). **서버 응답은 믿지 않는 입력이다:** 확률·confidence 가 0 이상 1 이하의 유한수가 아니거나 probabilities 가 배열이 아니면(범위 밖·문자열·null·객체) 예외 없이 답 형식 오류로 보고 `source: "fallback"` 으로 규칙 표만 쓴다(`normalizeDecisionAnswer` 가 Decisions 의 모든 호출에서 같은 검사를 한다). 거짓 양성의 비용은 승인 뒤 xhigh 한 번이다.

출력의 `cli` 는 실행할 명령이다. `-p` 가 프롬프트를 값으로 받으므로 `args` 뒤에 프롬프트를 마지막 인자로 붙이고, 자식 환경에서 `childEnvRemove` 의 키를 **대소문자를 가리지 않고** 지운다(`reviewerEnv`) — 구독만 쓴다.

**Carbon 은 쓰지 않는다.** 근거(Neon 발표의 보안 지표): AutoBaxBench 모든 난이도에서 Carbon 이상(hard 76%), SEC-bench Pro 90.5%, CWE-bench 에서 Carbon +3.4%, high 에서 작업당 비용이 Carbon 보다 32% 낮다. 이 수치는 발표 자료 기준이며 우리 과제로 재 보지는 않았다.
