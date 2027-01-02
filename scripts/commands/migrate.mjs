/** migrate — 옛 판의 설정과 상태를 지금 자리로 옮긴다. */
import { t } from "../lib/cli-i18n.mjs";
import { applyPlan, buildPlan, describePlan, pendingChanges, rollback } from "../migrate.mjs";
import { dotHome, env, home, parse, ROOT, UsageError } from "./context.mjs";

export async function migrate(args) {
  const at = args.indexOf("--rollback");
  if (at !== -1) {
    if (args.length !== 2 || at !== 0) throw new UsageError(t("migrate.rollbackAlone"));
    const { restored, kept } = rollback(args[1], { dotHome });
    console.log(t("migrate.restored", { count: restored.length }));
    for (const file of kept) console.log(t("migrate.kept", { file }));
    console.log(t("migrate.notRestored"));
    return kept.length ? 1 : 0;
  }
  const { has } = parse(args, ["--dry-run", "--apply", "--json"]);
  if (has("--dry-run") && has("--apply")) throw new UsageError(t("args.exclusive", { a: "--dry-run", b: "--apply" }));
  const plan = buildPlan({ env, home, root: ROOT }), changes = pendingChanges(plan);
  if (has("--json")) console.log(JSON.stringify({ changes, markers: plan.markers, signatures: plan.signatures, covered: plan.covered, missing: plan.missing, excludes: plan.excludes.map(({ file, names }) => ({ file, names })), localState: plan.localSeed && { file: plan.localSeed.file, added: plan.localSeed.added }, config: plan.config.after, notes: plan.notes }, null, 2));
  else for (const line of describePlan(plan)) console.log(line);
  if (!has("--apply")) {
    if (!has("--json")) console.log(`\n${t("migrate.pending", { count: changes })}`);
    return 0;
  }
  const result = await applyPlan(plan, { env });
  console.log(`\n${result.id ? t("migrate.applied", { count: result.changes, id: result.id }) : t("migrate.nothing")}`);
  return 0;
}
