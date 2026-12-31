import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SKILL = fs.readFileSync(path.join(ROOT, "plugins", "parallel-orchestration", "SKILL.md"), "utf8");

test("parallel orchestration watches compile-time defense and assigns bounded optimization work", () => {
  assert.match(SKILL, /Compile-Time Defense Watch & Periodic Optimization Orchestrator/);
  assert.match(SKILL, /주기 체크포인트와 워커 완료 시 새 커밋 및 사용 가능한 PR diff/);
  for (const term of ["Newtype", "Typestate", "Exhaustive `match`", "`#[must_use]`", "`proptest`", "Branded Type", "Discriminated Union", "`never` exhaustiveness"]) {
    assert.ok(SKILL.includes(term), `compile-time defense guidance missing: ${term}`);
  }
  assert.match(SKILL, /위반을 찾으면 전담 리팩토링 워커에게 좁은 정리 PR을 배정한다/);
  assert.match(SKILL, /한 PR은 한 축만 다루며 장기 거대 브랜치는 만들지 않는다/);
  assert.match(SKILL, /금전·결제, 단위·수량, 상태 전이, 외부·모듈 경계에 타입 방어를 엄격히 적용하되 단순 로컬 계산과 일회성 UI 표시값은 과잉 타입화하지 않는다/);
  assert.match(SKILL, /긴급 기능·핫픽스 PR 병합을 막지 않으며, 유휴 용량과 RAM 여유가 있을 때만 비동기로 배정한다/);
  assert.match(SKILL, /감시와 병행하는 주기 최적화에서는 저장소 전체의 빌드·런타임·타입 방어 측정 근거를 확인한 뒤, 병목 하나를 정해 기준선과 개선 결과를 검증한다/);
});

test("parallel orchestration detects pre-integration starvation and starts conflict-free work", () => {
  const rule = SKILL.split("**선통합 대기 병목(Pre-Integration Starvation)**")[1]?.split(/\r?\n- /)[0];
  assert.ok(rule, "missing pre-integration starvation rule");
  assert.match(rule, /RAM·GPU 부족이나 외부 응답 대기.*독립 검수를 통과한 완료 브랜치가 쌓/);
  assert.match(rule, /자원 충돌 없이.*경량 작업을 시작하지 않았다면.*병목/);
  assert.match(rule, /Git 머지·충돌 해소·정적 점검 중 자원이 겹치지 않는 작업부터 즉시 착수/);
  assert.match(rule, /감시·최적화 오케스트레이터도.*점검/);
});
