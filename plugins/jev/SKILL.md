---
name: jev
description: TypeSafe 의 판단 전용 모델 Jev(없으면 OpenAI Decisions·다른 API 키·로그인된 CLI)에 반복되는 원자적 판단을 묻는다. 글을 생성하지 않고 choice(선택지)·score(루브릭)·noul(참일 확률)과 confidence 를 돌려준다. 같은 모양의 판단을 여러 번 되풀이할 때, 분류·라우팅·"이게 X 인가" 같은 예/아니오 판단을 코드가 바로 쓸 형태로 받아야 할 때, dual-track 의 gate 실패 원인을 가를 때, 검수 요청의 검수 모델(Gemini 4 Neon high/xhigh)과 승인 뒤 확인 판정을 정할 때 실행한다. Claude Code 와 Codex 가 같은 CLI 를 쓴다.
---

# Jev — 판단 전용 모델

`node ~/.claude/skills/jev/scripts/jev.mjs <check|noul|choice|score|ask|tier|review-tier>` (Codex 는 이 플러그인 폴더의 같은 파일)

- 되돌리기 어려운 결정과 기계로 판정되는 것은 묻지 않는다. 답은 판정이 아니라 제안이다.
- state 는 외부 서비스로 나간다. `.env`·키·자격증명을 넣지 않는다. `.env*`·`*.pem`·`*.key`·`credentials*` 파일을 주면 보내지 않고 exit 2 로 끝난다. 본문의 토큰은 가리고 stderr 로 알린다.
- 일반 판단에서 confidence 가 0.5 보다 낮은 답은 쓰지 않는다.
- `confidence_source` 가 `calibrated` 가 아니면 등급·안전 판정을 낮추는 근거로 쓰지 않는다.
- `degraded: true` 면 답이 없다. 직접 판단하고 보고에 적는다.

할 일에 맞는 파일을 먼저 읽는다.

| 할 일 | 파일 |
|---|---|
| 묻는 법, 맡길 일, confidence, 자주 틀리는 것 | [usage](references/usage.md) |
| 5단 폴백, 키, 모델, `--strict`, 크레딧 부족 | [backends](references/backends.md) |
| 작업 등급과 모델·effort, Claude 모델 가용성, 모델 갱신 | [tiers](references/tiers.md) |
| 검수 모델과 승인 뒤 확인 | [review-model](references/review-model.md) |
| 검수 모델 규칙·설정 고치기 | [review-tier](references/review-tier.md) |
