---
name: korean-reply
description: 사용자에게 보이는 모든 답은 한국어 존댓말로 쓴다. 켜면 Stop 훅이 영어 답을 막고(연속 2회까지) 다시 쓰게 한다. 언어 규칙만 다루는 선택 플러그인이며 기본은 꺼져 있다(`dotskills enable korean-reply`).
---

상시 규칙은 [RULE.md](RULE.md)를 따른다. 프롬프트 훅(`hooks-handlers/on-prompt.mjs`)이 매번 이 규칙을 넣는다.

Stop 훅(Claude Code, `hooks-handlers/on-stop.mjs`)은 마지막 사용자 프롬프트 이후 사용자에게 보인 답을 검사해 영어 답이면
"한국어 존댓말로 다시 써서 보내라"며 종료를 막는다. 같은 세션에서 연속 2회까지만 막고(`${DOTSKILLS_HOME:-~/.dotskills}/state/korean-reply/<세션>.json`),
그 뒤에는 통과시킨다. 코드·명령어·경로·식별자와 코드블록 안 영어는 막지 않는다.
