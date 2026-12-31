import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import { parseArgs } from "node:util";
import { UsageError } from "./commands/context.mjs";
import { hostlessEnv } from "./lib/hostless-env.mjs";

// Rust 훅 계약은 workflow 크레이트 하나로 컴파일된다. 함께 쓰는 common 과 도우미만 바뀌어도 돌린다.
const rustHooks = /^engine\/(?:src\/hook|tests\/(?:workflow|common))\//;
const domains = {
  skills: /^(?:skills\/|plugins\/[^/]+\/(?:skills\/|SKILL\.md$))/,
  hooks: new RegExp(`${rustHooks.source}|^(?:plugins/|scripts/hook-bridge\\.mjs$)`),
  cli: /^scripts\/(?:(?:cli|eval-gate)\.mjs$|(?:commands|lib)\/)/,
};

const suites = {
  hooks: ["hook-golden-contract", "decision-two-tier-hosts"],
  skills: ["skill-size"],
  guide: ["guide"],
  cli: ["cli-guidance"],
};

const hookTests = ["hook_cli", "hook_differential", "hook_golden"];
/** 통과한 시험이 하나도 없는 Rust 훅 계약. 이름이 바뀌거나 모두 건너뛰면 여기에 남는다. */
export const missingHookTests = output => hookTests.filter(name => !new RegExp(`^test ${name}::\\S+ \\.\\.\\. ok\\r?$`, "m").test(output));

function runCases(changes) {
  const env = hostlessEnv();
  delete env.NODE_TEST_CONTEXT;
  const options = { env, windowsHide: true, encoding: "utf8" };
  const cases = [];
  function run(name, tests, root = "tests") {
    const files = tests.map(test => root + "/" + test + ".test.mjs");
    const passed = files.length > 0 && files.every(file => {
      // Running each module directly avoids Node's synthetic pass for an empty test file.
      const result = spawnSync(process.execPath, ["--test-reporter=tap", file], options);
      return result.status === 0 && /^# pass [1-9]\d*$/m.test(result.stdout);
    });
    cases.push({ name, passed, files });
  }
  for (const [name, tests] of Object.entries(suites)) run(name, tests);
  const removed = changes.filter(file => /^(?:skills|plugins)\/.*\/(?:SKILL\.md|hooks\/[^/]+\.json)$/.test(file) && !fs.existsSync(file));
  if (removed.length) cases.push({ name: "removed-contracts", passed: false, files: removed });

  const plugins = new Set(changes.filter(file => file.startsWith("plugins/")).map(file => file.split("/")[1]));
  const core = new Map([
    ["jev", ["tier-guard", "tier-guard-worker"]],
    ["blind-audit", ["blind-audit"]],
    ["verify-harness", ["verify-harness"]],
    ["decision-memory", ["hooks"]],
  ]);
  // 훅이 오류를 삼켜 다른 시험으로는 파손을 알 수 없다. 이 시험은 파일이 없어도 실패로 센다.
  const required = new Map([["project-journal", "hooks"], ["context-mode", "hooks"]]);
  for (const plugin of plugins) {
    const root = "plugins/" + plugin + "/tests";
    if (plugin === "session-workflow") run(plugin, ["plugin-hooks-install"]);
    else if (core.has(plugin)) run(plugin, core.get(plugin), root);
    else if (required.has(plugin) || fs.existsSync(root)) {
      const local = fs.existsSync(root) ? fs.readdirSync(root).filter(file => file.endsWith(".test.mjs")).map(file => file.slice(0, -".test.mjs".length)) : [];
      run(plugin, [...new Set([...(required.has(plugin) ? [required.get(plugin)] : []), ...local])], root);
    }
    else if (changes.some(file => file.startsWith("plugins/" + plugin + "/hook"))) run(plugin, ["hook-inprocess"]);
  }
  if (changes.includes("scripts/hook-bridge.mjs")) run("bridge", ["hook-inprocess"]);
  if (changes.some(file => rustHooks.test(file))) {
    const args = ["test", "--locked", "--test", "workflow", "--", ...hookTests.map(name => name + "::")];
    const result = spawnSync("cargo", args, { ...options, cwd: "engine" });
    const passed = result.status === 0 && !missingHookTests(result.stdout).length;
    cases.push({ name: "rust-hooks", passed, files: ["engine/tests/workflow"], retry: "cd engine && cargo " + args.join(" ") });
  }
  return cases;
}

export function evalGate(args) {
  let options;
  try {
    options = parseArgs({ args, options: {
      base: { type: "string" }, head: { type: "string", default: "HEAD" },
      "dry-run": { type: "boolean" }, json: { type: "boolean" },
    } }).values;
  } catch (error) { throw new UsageError(error.message); }
  const { head, base = head + "^", json, "dry-run": dryRun = false } = options;
  if ([base, head].some(ref => !ref || ref.startsWith("-") || ref.includes(".."))) {
    throw new UsageError("Provide one git revision per --base and --head.");
  }
  let files;
  try {
    files = execFileSync("git", ["diff", "--name-only", "--no-renames", "-z", "--end-of-options",
      `${base}..${head}`, "--"], { encoding: "utf8", stdio: "pipe", windowsHide: true }).split("\0");
  } catch {
    throw new Error("Cannot diff revisions. Fetch both commits and specify --base and --head.");
  }
  const changedDomains = Object.keys(domains).filter(name => files.some(file => domains[name].test(file)));
  const triggered = changedDomains.length > 0;
  const cases = triggered && !dryRun ? runCases(files) : [];
  if (triggered && !dryRun && !cases.length) cases.push({ name: "empty", passed: false, files: [] });
  const passed = cases.filter(item => item.passed).length;
  const failed = cases.length - passed;
  const report = { triggered, skipped: !triggered, dryRun, changedDomains, passed, failed, cases };
  if (json) console.log(JSON.stringify(report));
  else {
    console.log(`eval-gate: ${!triggered ? "skipped" : dryRun ? "dry-run" : "ran"} ${changedDomains.join(", ")} (${passed} passed, ${failed} failed)`);
    for (const item of cases) if (!item.passed) console.error(item.retry ?? "Check: " + item.files.join(" "));
  }
  return failed ? 1 : 0;
}
