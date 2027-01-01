/** instructions — 전역 지시 파일의 정리를 미리 보고, 고른 것만 적용하고, 되돌린다. 기본은 아무것도 쓰지 않는다. */
import { createInterface } from "node:readline";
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
    if (!value || value.startsWith("--")) throw new UsageError(`${name} 에 값을 적어 주십시오`);
    if (Object.hasOwn(values, name)) throw new UsageError(`${name} 은(는) 한 번만 적습니다`);
    values[name] = value;
  }
  const { has } = parse(rest, ["--dry-run", "--apply"]);
  const only = values["--only"]?.split(",").map((id) => id.trim().toUpperCase()).filter(Boolean);
  if (only && !only.length) throw new UsageError("--only 에 ID 를 적어 주십시오");
  if (values["--restore"] && args.length !== 2) throw new UsageError("--restore 에는 적용 ID 하나만 적습니다");
  if (has("--apply") && has("--dry-run")) throw new UsageError("--dry-run 과 --apply 는 함께 쓸 수 없습니다");
  if (has("--apply") && !(only && values["--plan"])) throw new UsageError("--apply 에는 --only 와 --plan 이 모두 필요합니다. 먼저 미리 보기를 실행하십시오");
  if (values["--plan"] && !has("--apply")) throw new UsageError("--plan 은 --apply 와 함께 씁니다");
  return { only, plan: values["--plan"], restore: values["--restore"], apply: has("--apply") };
}

function restore(id) {
  const label = { restored: "되돌림", unchanged: "이미 원본과 같음", "preserved-modified": "적용 뒤 고친 파일이라 그대로 둠", "preserved-relinked": "링크가 적용할 때와 다른 파일을 가리켜 그대로 둠", "preserved-unmanaged": "지금 관리하는 지시 파일이 아니라 그대로 둠" };
  const results = restorePlan(id, { dotHome, home, env });
  for (const { file, status } of results) console.log(`${status}  ${maskHome(file, home)}  ${label[status]}`);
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
    if (apply) throw new Error(`PLAN_STALE: ${error.message}. 아무것도 쓰지 않았습니다. 미리 보기를 다시 실행하십시오`);
    throw new UsageError(error.message);
  }
  if (!apply) {
    for (const line of describePlan(plan, state, { home })) console.log(line);
    console.log(plan.hash ? `아무것도 쓰지 않았습니다. 적용: dotskills instructions --apply --only ${plan.only.join(",")} --plan ${plan.hash}` : "자세히: dotskills doctor --instructions");
    return 0;
  }
  // 대화형이면 대상과 줄어드는 양을 보이고 한 번 더 묻는다. 비대화형은 계획 해시가 확인을 대신한다.
  if (plan.hash === expected && process.stdin.isTTY && process.stdout.isTTY) {
    for (const line of describePlan(plan, state, { home })) console.log(line);
    if (!await confirm("적용할까요? [y/N] ")) { console.log("취소했습니다. 아무것도 쓰지 않았습니다."); return 1; }
  }
  const result = applyPlan(plan, { expected, dotHome });
  console.log(`적용함: 파일 ${result.files.length}개. 되돌리려면 dotskills instructions --restore ${result.id}`);
  return 0;
}

export async function instructions(args) {
  const chosen = options(args);
  try { return await run(chosen); } catch (error) {
    error.message = maskHome(error.file ? `${error.file}: ${error.message}` : error.message, home);
    throw error;
  }
}
