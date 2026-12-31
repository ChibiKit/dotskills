import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
/** SKILL.md 색인과 거기서 가리키는 references/ 를 이은 글. */
const skillText = (name) => {
  const dir = path.join(ROOT, "plugins", name), index = fs.readFileSync(path.join(dir, "SKILL.md"), "utf8");
  return [index, ...[...index.matchAll(/\]\((references\/[^)]+\.md)\)/g)].map(([, file]) => fs.readFileSync(path.join(dir, file), "utf8"))].join("\n");
};
const SKILL = skillText("parallel-orchestration");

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

for (const name of ["project-journal", "parallel-orchestration", "modular-build"]) {
  const skill = skillText(name);
  test(name + " keeps attributed project rules in one journal and checks both files", () => {
    assert.match(skill, /규칙과 결정.*\[role\/agent\].*루트.*JOURNAL\.md.*에만 기록/);
    assert.match(skill, /MEMORY\.md.*저장하지 않는다/);
    assert.match(skill, /코디네이터와 워커.*착수 전.*JOURNAL\.md.*MODULE_MAP\.md.*먼저 읽/);
    assert.match(skill, /마감 전.*두 파일.*최신.*확인/);
  });

  test(name + " specifies coordinator checks and lossless archival", () => {
    assert.match(skill, /코디네이터.*0토큰 사전 점검.*4~6시간마다/);
    assert.match(skill, /다른 에이전트.*MEMORY\.md.*즉시 차단.*JOURNAL\.md.*이관.*확인.*사본.*제거.*지시/);
    assert.match(skill, /JOURNAL\.md.*중복.*충돌.*최신 정본/);
    assert.match(skill, /완료 항목과 오래된 기록.*docs\/archive\/.*원문.*검증/);
  });

  test(name + " checks map coverage and design intent separately", () => {
    assert.match(skill, /module-map\.mjs check.*워커.*MODULE_MAP\.md.*작성.*갱신/);
    assert.match(skill, /실제 코드.*설계 의도.*교차 검증.*형식.*수정/);
  });
}
