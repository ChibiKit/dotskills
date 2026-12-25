---
name: blind-audit
description: 3모델 백지 보안·품질 교차 검수 파이프라인 및 7대 강제 훅(계약 회귀 스탬프·수렴 게이트·범위 동결·워크트리 위생·정책 배선 검증·지시서 사전 검토·높음 이상 단독 수정/세션 강제) + 백지 워커 자동 격리.
version: 1.4.0
---

# blind-audit — 3모델 백지 교차 검수 표준 절차

대상 저장소에 `<repo>/.dotskills/audit-profile.json` (`"active": true`) 이 있을 때만 7대 강제 훅이 켜집니다. 그 밖의 저장소에서는 훅이 바로 통과합니다.

## 언제, 몇 번 검수하나

- **단순 수정**(오타·문구·한 곳 고침)은 백지 검수를 돌리지 않습니다. 바뀐 범위를 한 번 확인하면 끝입니다.
- **중요한 변경**(보안·과금·데이터 손상·상태 기계)만 백지 교차 검수를 하고 **최대 2라운드**로 끝냅니다. 1라운드에서 찾은 치명·높음을 고치고 2라운드에서 그 수정을 확인합니다.
- 2라운드 뒤 남은 중간·낮음(비차단)은 후속 메모로 옮기고 검수를 닫습니다.
- 2라운드 뒤에도 치명·높음이 남으면 통과로 처리하지 않습니다. 같은 방식으로 더 돌리지 말고 사용자에게 구조 결정을 요청합니다. `audit-convergence-gate` 가 다음 보안검수 배정을 막으며(`convergence.maxRounds`, 기본 2, 검수라는 말이 `--spec-file` 본문에만 있어도 적용하며 `--spec-file -` 처럼 본문을 읽을 수 없으면 검수로 봄), 결정 번호를 연결한 `override` 로만 이어 갑니다. 치명·높음이 0 인 회차가 기록되면 횟수는 처음부터 다시 셉니다.

## 5단계 표준 절차

1. **착수 전 게이트**
   - 이전 회차 워크트리 정리: `node <plugin>/scripts/blind-audit.mjs prune-worktrees --repo <repo> --before <N>` (이전 보고서 `.md` 아카이브 후 워크트리 제거)
   - 계약 스위트 스탬프 기록: `node <plugin>/scripts/blind-audit.mjs verify --repo <repo>` (`HEAD` 커밋 해시 + `requiredSuites` 전건 통과 기록)
   - 수렴 상태 점검: `node <plugin>/scripts/blind-audit.mjs status --repo <repo>`
2. **백지 스펙 생성**
   - 스펙 파일에 `audit-profile.json` 의 `requiredSpecSections` (예: `확정 불변 원칙`, `미활성/범위 외 기능`) 를 비어 있지 않게 포함합니다.
   - 검수 워커 워크트리에 `.blind-audit-worker` 마커 파일을 생성합니다(또는 `blindWorktreePattern` / `BLIND_AUDIT_WORKER=1` 사용). 이 상태에서는 `SessionStart`/`UserPromptSubmit` 의 이전 저널·결정 주입이 자동 차단되고, 조정자용 게이트도 워커 내부 실행을 방해하지 않습니다.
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
   - **상태 전이표**: 보안·상태 기계·과금·복구 수정은 증상 하나만 고치지 말고, 먼저 상태 × 이벤트 표로 빈 칸과 기존 회귀 시험·불변 계약과의 모순을 찾습니다. 표는 한 번에 채우되 수정 지시는 파일이 겹치지 않게 나누고 높음 이상은 건별로 배정합니다. 지시서의 `상태 전이 · 엣지케이스 점검` 섹션은 `handoffReview.requiredHandoffSections` 로 강제할 수 있습니다.
   - **사전 검토 판정 경계**: `review-handoff` 는 완성 PR 리뷰가 아니라 방향성 사전 검토입니다. `blockers`(`REVISE`)는 (a) 확정 정책 위반·임의 상한 추가, (b) 미활성 기능 과수정, (c) 취약한 구조적 우회·핵심 아키텍처 충돌, (d) 핵심 보안/과금 계약 훼손, (e) 상태 전이 핵심 누락·기존 회귀 시험 모순에만 냅니다. 호출 지점·줄 번호·픽스처 보완 같은 세부는 `warnings`(`APPROVE` + 참고 메모)입니다.
   - **`REVISE` 회로 차단기 (기본 3회, `handoffReview.maxConsecutiveRevises` / `BLIND_AUDIT_MAX_REVISE`)**: 같은 지시서가 연속 3회 `REVISE` 되면 다음 호출부터 자동 차단됩니다. 문구를 더 다듬지 말고 세 번의 공통 원인을 찾아 다시 설계하거나 사용자에게 구조 결정을 보고한 뒤 `--reset-revise-streak --reason "<근본원인 요약>"` (또는 `--owner-override <dm-id> --reason "..."`) 로 재개합니다.
   - 회차 결과는 `blind-audit record-round --repo <repo> --round <N> --commit <sha> --critical <c> --high <h> --files <f1,f2,...>` 로 기록합니다.
5. **선제 diff 게이트 → 통합 착지 정리 → 다음 차수 또는 종료**
   - `3모델 치명 0 · 높음 0` 이면 종료합니다. 1라운드에서 남았으면 수정하고 `verify` 를 다시 실행한 뒤 2라운드를 돌리고, 2라운드에도 남았으면 위 상한 절차를 따릅니다.
   - 병렬 단독 수정 워커의 통합 착지 후에는 `node <plugin>/scripts/blind-audit.mjs prune-worktrees --repo <repo> --include-merged-fixes` (또는 `--before <N+1>`) 로 메인에 병합 완료·깨끗한·비활성 임시 수정 워크트리(`r<N>*-fix`, `r<N>-integrate`)를 정리하고 `gortex untrack` 까지 자동 반영합니다.

## 사용자 결정 기반 우회 (`--dm`)

모든 차단은 사용자 결정(`dm` 번호)을 연결한 경우에만 안전밸브로 통과시킬 수 있습니다. 번호는 저장소나 공용(`default`) 결정 기억에 실제로 있는 활성 결정·정정이어야 합니다(`17`, `dm-17`, `correction:10`). 없는 번호이거나 결정 기억을 읽지 못하면 통과하지 않습니다.

```bash
node <plugin>/scripts/blind-audit.mjs override --repo <repo> --gate <gate-name> --dm <dm-id> --reason "사유"
```

## 저장소 설정 (`<repo>/.dotskills/audit-profile.json`)

스키마는 `schemas/audit-profile.schema.json`, 범용 예시는 `examples/audit-profile.example.json` 을 참고하십시오.
