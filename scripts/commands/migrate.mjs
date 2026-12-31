/** migrate — 옛 판의 설정과 상태를 지금 자리로 옮긴다. */
import { applyPlan, buildPlan, describePlan, pendingChanges, rollback } from "../migrate.mjs";
import { dotHome, env, home, parse, ROOT, UsageError } from "./context.mjs";

export async function migrate(args) {
  const at = args.indexOf("--rollback");
  if (at !== -1) {
    if (args.length !== 2 || at !== 0) throw new UsageError("--rollback 에는 이관 ID 하나만 적습니다");
    const { restored, kept } = rollback(args[1], { dotHome });
    console.log(`되돌림: 파일 ${restored.length}개`);
    for (const file of kept) console.log(`  이관 뒤 고친 파일이라 그대로 둠: ${file}`);
    console.log("결정 기록 DB 와 옛 이름 규칙(state/local.json)은 되돌리지 않습니다. 백업은 이관 기록 폴더에 있습니다.");
    return kept.length ? 1 : 0;
  }
  const { has } = parse(args, ["--dry-run", "--apply", "--json"]);
  if (has("--dry-run") && has("--apply")) throw new UsageError("--dry-run 과 --apply 는 함께 쓸 수 없습니다");
  const plan = buildPlan({ env, home, root: ROOT }), changes = pendingChanges(plan);
  if (has("--json")) console.log(JSON.stringify({ changes, markers: plan.markers, signatures: plan.signatures, covered: plan.covered, missing: plan.missing, excludes: plan.excludes.map(({ file, names }) => ({ file, names })), localState: plan.localSeed && { file: plan.localSeed.file, added: plan.localSeed.added }, config: plan.config.after, notes: plan.notes }, null, 2));
  else for (const line of describePlan(plan)) console.log(line);
  if (!has("--apply")) {
    if (!has("--json")) console.log(`\n바꿀 것 ${changes}건. 아무것도 쓰지 않았습니다. 적용하려면 dotskills migrate --apply 를 실행하십시오.`);
    return 0;
  }
  const result = await applyPlan(plan, { env });
  console.log(result.id ? `\n적용함: ${result.changes}건. 되돌리려면 dotskills migrate --rollback ${result.id}` : "\n바꿀 것이 없습니다.");
  return 0;
}
