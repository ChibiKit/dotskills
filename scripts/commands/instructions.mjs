/** instructions — 전역 지시 파일의 정리를 미리 보고, 고른 것만 적용하고, 되돌린다. 기본은 아무것도 쓰지 않는다. */
import { createInterface } from "node:readline";
import { t } from "../lib/cli-i18n.mjs";
import { inspectInstructions } from "../lib/instruction-findings.mjs";
import { applyPlan, buildPlan, restorePlan } from "../lib/instruction-plan.mjs";
import { describePlan, maskHome } from "../lib/instruction-report.mjs";
import { dotHome, env, home, parse, UsageError } from "./context.mjs";

/** 값을 받는 옵션을 떼어 내고 나머지는 parse 에 맡긴다. */
function options(args) {
  const values = {}, rest = [];
  for (let at = 0; at < args.length; at++) {
    const name = args[at];
    if (!["--only", "--plan", "--restore"].includes(name)) { rest.push(name); continue; }
    const value = args[++at];
    if (!value || value.startsWith("--")) throw new UsageError(t("args.needsValue", { option: name }));
    if (Object.hasOwn(values, name)) throw new UsageError(t("args.once", { option: name }));
    values[name] = value;
  }
  const { has } = parse(rest, ["--dry-run", "--apply"]);
  const only = values["--only"]?.split(",").map((id) => id.trim().toUpperCase()).filter(Boolean);
  if (only && !only.length) throw new UsageError(t("instructions.onlyEmpty"));
  if (values["--restore"] && args.length !== 2) throw new UsageError(t("instructions.restoreAlone"));
  if (has("--apply") && has("--dry-run")) throw new UsageError(t("args.exclusive", { a: "--dry-run", b: "--apply" }));
  if (has("--apply") && !(only && values["--plan"])) throw new UsageError(t("instructions.applyNeeds"));
  if (values["--plan"] && !has("--apply")) throw new UsageError(t("instructions.planNeeds"));
  return { only, plan: values["--plan"], restore: values["--restore"], apply: has("--apply") };
}

function restore(id) {
  const results = restorePlan(id, { dotHome, home, env });
  for (const { file, status } of results) console.log(`${status}  ${maskHome(file, home)}  ${t(`instructions.${status}`)}`);
  return results.some(({ status }) => status.startsWith("preserved")) ? 1 : 0;
}

/** 답을 받지 못하고 입력이 끝나면 아니오로 본다. */
function confirm(question) {
  return new Promise((resolve) => {
    const lines = createInterface({ input: process.stdin, output: process.stdout });
    lines.once("close", () => resolve(false));
    lines.question(question, (answer) => { resolve(/^y(?:es)?$/i.test(answer.trim())); lines.close(); });
  });
}

async function run({ only, plan: expected, restore: id, apply }) {
  if (id) return restore(id);
  const state = inspectInstructions({ home, env });
  let plan;
  try { plan = buildPlan(state, only); } catch (error) {
    if (error.code !== "BAD_SELECTION") throw error;
    // 적용할 때 고를 수 없는 ID 는, 미리 본 뒤 파일이 바뀌어 번호가 달라진 것이다.
    if (apply) throw new Error(t("plan.stale", { why: error.message }));
    throw new UsageError(error.message);
  }
  if (!apply) {
    for (const line of describePlan(plan, state, { home })) console.log(line);
    console.log(plan.hash ? t("instructions.howToApply", { only: plan.only.join(","), hash: plan.hash }) : t("instructions.details"));
    return 0;
  }
  // 대화형이면 대상과 줄어드는 양을 보이고 한 번 더 묻는다. 비대화형은 계획 해시가 확인을 대신한다.
  if (plan.hash === expected && process.stdin.isTTY && process.stdout.isTTY) {
    for (const line of describePlan(plan, state, { home })) console.log(line);
    if (!await confirm(t("instructions.confirm"))) { console.log(t("instructions.cancelled")); return 1; }
  }
  const result = applyPlan(plan, { expected, dotHome });
  console.log(t("instructions.applied", { count: result.files.length, id: result.id }));
  return 0;
}

export async function instructions(args) {
  const chosen = options(args);
  try { return await run(chosen); } catch (error) {
    error.message = maskHome(error.file ? `${error.file}: ${error.message}` : error.message, home);
    throw error;
  }
}
