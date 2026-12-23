---
name: blind-audit
description: 3모델 백지 보안·품질 교차 검수 파이프라인 및 7대 강제 훅(계약 회귀 스탬프·수렴 게이트·범위 동결·워크트리 위생·정책 배선 검증·지시서 사전 검토·높음 이상 단독 수정/세션 강제) + 백지 워커 자동 격리.
version: 1.3.8
---

# blind-audit — 3모델 백지 교차 검수 표준 절차

이 스킬은 대상 저장소에 `<repo>/.dotskills/audit-profile.json` (`"active": true`) 이 있을 때만 5대 강제 훅을 활성화합니다. 프로파일이 없거나 `active !== true` 인 저장소에서는 훅이 즉시 `exit 0` 으로 통과합니다.

## 5단계 표준 절차

1. **착수 전 게이트**
   - 이전 회차 워크트리 정리: `node <plugin>/scripts/blind-audit.mjs prune-worktrees --repo <repo> --before <N>` (이전 보고서 `.md` 아카이브 후 워크트리 제거)
   - 계약 스위트 스탬프 기록: `node <plugin>/scripts/blind-audit.mjs verify --repo <repo>` (`HEAD` 커밋 해시 + `requiredSuites` 전건 통과 기록)
   - 수렴 상태 점검: `node <plugin>/scripts/blind-audit.mjs status --repo <repo>`
2. **백지 스펙 생성**
   - 스펙 파일에 `audit-profile.json` 의 `requiredSpecSections` (예: `확정 불변 원칙`, `미활성/범위 외 기능`) 를 비어 있지 않게 포함합니다.
   - 검수 워커 워크트리에 `.blind-audit-worker` 마커 파일을 생성합니다(또는 `blindWorktreePattern` / `BLIND_AUDIT_WORKER=1` 사용). 이 상태에서는 `SessionStart`/`UserPromptSubmit` 의 이전 저널·결정 주입이 자동 차단되고, 조정자용 게이트 4종도 워커 내부 실행을 방해하지 않습니다.
   - 이전 회차 검수 보고서 열람 금지.
   - `치명·높음` 판정은 실제 실패 시험과 출력 증거를 필수로 첨부하며, 미실행 항목은 `추정`으로 표기합니다.
3. **최상위 3모델 병렬 실행**
   - `jev tier --security-audit` 로 최상위 모델을 직배정합니다(필요 시 `--codex-model <astra-model>` 또는 `JEV_SECURITY_AUDIT_CODEX_MODEL` 로 대체 `astra` 모델 지정).
   - 3모델(Codex · Claude · Antigravity)을 병렬 `orca orchestration worker-start` 로 띄웁니다.
4. **취합·수정 지시 (`freezeMode: "critical-high-only"`)**
   - `치명·높음` 항목만 최소 diff · 단순화 우선으로 수정 지시합니다.
   - **7번째 강제 훅 `single-high-issue-gate` (단독 수정 지시·단독 세션 강제)**:
     - 높음 이상(`치명`/`높음`/`Critical`/`High`) 수정 지시는 반드시 **1건만 단독 지시**해야 합니다(높음 이상 2건 이상 묶음 및 `중간`/`낮음` 혼재 시 `review-handoff` / `send` / `worker-start` 즉시 차단).
     - 배경 요약(`## 배경 요약`)·백로그 분리 고지(`## 백로그 분리`) 섹션은 오탐하지 않으며, 실제 수정 대상 섹션/목록(`## 원인 A [치명]` 또는 `- [높음] ...`)만 집계합니다.
     - 높음 이상 이슈 수정 지시는 장기 공용 세션(`audit-registry.json` 등록 세션)으로 보낼 수 없으며, 반드시 `orca orchestration worker-start --worktree new-child` 로 건별 전용 워크트리 단독 워커를 배정해야 합니다(`dispatch:*` 후속 소통·`status`/`question`·높음 미만 작업은 예외).
   - `중간·낮음` 항목·금지 패턴(`forbiddenNewPatterns`)·미활성 기능(`inactiveFeatures`) 수정 지시는 `scope-freeze-gate` 가 차단합니다.
   - 봇 홈 폴더 등 저장소 밖에서 조정하는 경우 먼저 `blind-audit register --repo <repo> --session <id> --item <n> --tmp-prefix <dir>` 로 전역 레지스트리(`~/.dotskills/audit-registry.json`)에 등록합니다.
   - 수정 지시서 전송 전 반드시 `blind-audit review-handoff --repo <repo> --file <handoff.md>` (최신 최상위 Codex `high` 방향성 검토)를 실행해 `APPROVE` 스탬프를 받아야 `handoff-review-gate` 를 통과합니다.
   - **사전 상태 전이표 · 엣지케이스 전수 점검 규율 (2026-12-14 확정)**:
     - 보안·상태 기계·과금·복구 계열 수정 시 증상 1건만 좁게 패치하지 말고, 전체 **상태 × 이벤트 전이표**(클라이언트 상태 × 서버 상태 × 입력 변화, 예: `none/attempt/open/closed × 동일/증가/축소/유실/재시도`)를 먼저 작성하고 기존 회귀 테스트·불변 계약과의 모순을 전수 대조하십시오.
     - `single-high-issue-gate` 와의 정합성: 인접 빈 칸들은 분석 문서/전이표에 한 번에 식별하되, 실제 수정 지시서는 파일 비충돌 단위(높음 이상은 건별 단독 세션)로 쪼개 배정합니다.
     - 지시서에는 `상태 전이 · 엣지케이스 점검` 섹션을 비어 있지 않게 포함하며, `audit-profile.json` 의 `handoffReview.requiredHandoffSections` 로 강제할 수 있습니다.
   - **사전 검토 판정 경계 (`blockers` vs `warnings`)**: `review-handoff` 는 완성 PR 리뷰가 아니라 구현 워커 투입 전 방향성·정책 정합 사전 검토입니다. `blockers`(`REVISE`)는 (a) 확정 정책 위반·임의 상한 추가, (b) 미활성 기능(`inactiveFeatures`) 과수정, (c) 취약한 구조적 우회(캐시 JSON 메타 혼합·한도 부풀리기·비bounded 상태) 또는 핵심 아키텍처 충돌, (d-hard) 핵심 보안/과금 계약 직접 훼손, (e) 상태 기계·보안·과금 변경의 상태 전이/엣지케이스 누락(핵심 빈 칸) 또는 기존 회귀 시험 모순에만 제기하며, 간결한 지시서의 세부 호출 지점·줄 번호·테스트 픽스처 보완 등은 `warnings`(`APPROVE` + 워커 참고 메모)로 반환합니다.
   - **무한 `REVISE` 회로 차단기 (기본 3회, `maxConsecutiveHandoffRevises` / `BLIND_AUDIT_MAX_REVISE`)**: 동일 지시서가 마지막 `APPROVE` 이후 연속 3회 `REVISE` 되면 4회차 호출부터 `codex exec` 가 자동 차단됩니다. 연속 3회 `REVISE` 는 지엽적 문구 수정으로 수렴할 수 없는 구조적·근본 원인 문제이므로, 직전 3회 블로커의 공통 근본 원인을 진단하고 세부 구현 과잉 명세를 제거해 처음부터 재설계(또는 사용자께 구조 결정 보고)한 뒤 `--reset-revise-streak --reason "<근본원인 요약>"` (또는 `--owner-override <dm-id> --reason "..."`) 로 재개하십시오.
   - 회차 결과는 `blind-audit record-round --repo <repo> --round <N> --commit <sha> --critical <c> --high <h> --files <f1,f2,...>` 로 기록합니다.
5. **선제 diff 게이트 → 통합 착지 정리 → 다음 차수 또는 종료**
   - `3모델 치명 0 · 높음 0` 이면 종료, 아니면 `verify` 재실행 후 다음 차수를 진행합니다.
   - 병렬 단독 수정 워커의 통합 착지 후에는 `node <plugin>/scripts/blind-audit.mjs prune-worktrees --repo <repo> --include-merged-fixes` (또는 `--before <N+1>`) 로 메인에 병합 완료·깨끗한·비활성 임시 수정 워크트리(`r<N>*-fix`, `r<N>-integrate`)를 정리하고 `gortex untrack` 까지 자동 반영합니다.

## 사용자 결정 기반 우회 (`--dm`)

모든 차단은 사용자 결정(`dm` 번호)을 연결한 경우에만 안전밸브로 통과시킬 수 있습니다.

```bash
node <plugin>/scripts/blind-audit.mjs override --repo <repo> --gate <gate-name> --dm <dm-id> --reason "사유"
```

## 저장소 설정 (`<repo>/.dotskills/audit-profile.json`)

스키마는 `schemas/audit-profile.schema.json`, 범용 예시는 `examples/audit-profile.example.json` 을 참고하십시오.
