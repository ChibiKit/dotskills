/** test-affected — 두 시점의 차이로 실행할 시험을 골라 보여 준다. 시험을 실행하지는 않는다. */
import { parseArgs } from "node:util";
import { isRevision } from "../lib/affected/git.mjs";
import { planAffected } from "../lib/affected/plan.mjs";
import { UsageError } from "./context.mjs";

export function testAffected(args) {
  let options;
  try {
    options = parseArgs({ args, options: {
      base: { type: "string" }, head: { type: "string" }, root: { type: "string", default: "." },
      explain: { type: "boolean", default: false }, json: { type: "boolean", default: false },
    } }).values;
  } catch (error) { throw new UsageError(error.message); }
  const { base, head, root, explain, json } = options;
  if (!root || [base, head].some((ref) => ref !== undefined && !isRevision(ref))) throw new UsageError("Provide one git revision per --base and --head, and a directory for --root.");
  const plan = planAffected({ root, base, head, explain });
  if (json) { console.log(JSON.stringify(plan)); return 0; }
  const ratio = plan.totalUnits === null ? "total unknown" : `${plan.skippedUnits}/${plan.totalUnits} skipped`;
  console.log(`test-affected: ${plan.mode} (${plan.reason}), ${plan.changedFiles.length} changed files, ${ratio}`);
  for (const { code, file, why } of plan.details) console.log(`  ${code}: ${file ? `${file}: ` : ""}${why}`);
  for (const [language, targets] of Object.entries(plan.affected)) for (const { target, trail } of targets) {
    console.log(`  ${language}  ${target}`);
    if (trail?.length) console.log(`      ${trail.map(({ node, via }, i) => (i ? ` <- [${via}] ${node}` : node)).join("")}`);
  }
  if (plan.mode === "full" && !plan.commands.length) console.log("Run every test in the repository.");
  for (const { cwd, argv } of plan.commands) console.log(`run in ${cwd}: ${argv.map((arg) => (/^[\w@./:=+-]+$/.test(arg) ? arg : JSON.stringify(arg))).join(" ")}`);
  return 0;
}
