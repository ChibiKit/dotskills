---
name: parallel-orchestration
description: 충돌하지 않는 모든 병행 가능 작업을 PC 자원(CPU·RAM·VRAM·디스크)과 다른 활성 세션을 점검하며 자동으로 병행 배치한다. Orca 환경에서는 orchestration 스킬을 활용하고, 그 외 환경에서는 서브에이전트·워크트리·백그라운드 병행으로 실행한다. 독립 검수 통과 후 자율 푸시와 에이전트 자율 진행 원칙, 워커 지시서 형식(목표·검증 기준·경계), 검수 2라운드 상한, 시각 작업 지시, 모델·추론 강도 선택, 작업 마감 즉시 잔여물 정리(Zero-Accumulation Post-Task Cleanup)를 포함한다.
---

# 병행 작업 오케스트레이션 (`parallel-orchestration`)

- 파일·브랜치·포트·DB·GPU 가 겹치지 않는 작업은 묻지 않고 병행한다. 겹치면 직렬로 한다.
- 착수 전에 `JOURNAL.md`와 `MODULE_MAP.md`를 먼저 읽는다.
- 중요한 변경은 독립 교차 검수를 최대 2라운드 거친다. 셀프 승인은 하지 않는다.
- 파괴적 삭제, 외부 배포·결제, 정책 변경은 사용자에게 묻는다.

그 단계에 들어가기 전에 해당 파일을 읽는다.

| 단계 | 파일 |
|---|---|
| 1 원칙, 유휴 자원 QA·타입 방어 감시, 코디네이터 점검 | [principles](references/principles.md) |
| 2 호스트별 실행, 3 배치 전 점검, 4 충돌 판정 | [placement](references/placement.md) |
| 5 지시서·검수, 6 시각 작업, 7 모델·추론 강도 | [briefs](references/briefs.md) |
| 8 잔여물 정리 | [cleanup](references/cleanup.md) |
