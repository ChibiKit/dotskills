import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { hubBrief } from "../plugins/project-journal/hooks-handlers/hub-brief.mjs";
import { projectId, repoRoot } from "../plugins/decision-memory/lib/project.mjs";
import { correctionRef } from "../plugins/decision-memory/lib/enforce.mjs";
import { findGitRoot } from "../plugins/project-journal/scripts/checklist.mjs";
import { planExcludes } from "../scripts/lib/git-exclude.mjs";
import { createTempDir, removeTempDir } from "../scripts/lib/tmp-cleanup.mjs";
import { fitSessionStart } from "../scripts/hook-bridge.mjs";

function fixture(t) {
  const root = createTempDir("brief-");
  t.after(() => removeTempDir(root));
  return root;
}

test("decimal ratios retain their source precision and invalid ratios stay out of CLI flags", t => {
  const root = fixture(t);
  fs.mkdirSync(path.join(root, ".dotskills"));
  fs.writeFileSync(path.join(root, ".dotskills/hub.sqlite"), "");
  for (const ratio of ["0.01999999999999999999", "1.00000000000000001", "1e-400"]) {
    let received, flagged;
    hubBrief(root, {}, { DOTSKILLS_HUB_BRIEF_RATIO: ratio }, (_, args, options) => {
      flagged = args.includes("--budget-ratio");
      received = flagged ? args[args.indexOf("--budget-ratio") + 1] : options.env?.DOTSKILLS_HUB_BRIEF_RATIO;
    });
    if (ratio.startsWith("1.")) assert.equal(flagged, false);
    assert.equal(received, ratio);
  }
});

const fit = (goal, active_owns = []) => {
  const doc = { issue: { id: "HUB-1", goal, owns: ["src/main"] }, active_owns };
  const text = fitSessionStart("", `[HUB-OVER-SUMMARY] task\nbrief_hash: ${"a".repeat(64)}\n${JSON.stringify(doc)}`);
  assert.ok(text.length <= 9800);
  return JSON.parse(text.split("\n").at(-1));
};

test("short active claims survive a long goal and omitted claims are counted", () => {
  const claim = { agent: "active", pattern: "src/protected.rs" };
  assert.deepEqual(fit("목표".repeat(15000), [claim]).active_owns, [claim]);
  const claims = Array(500).fill(claim);
  const kept = fit("goal", claims).active_owns;
  assert.deepEqual(kept.slice(0, -1), claims.slice(0, kept.length - 1));
  assert.equal(kept.at(-1), `…(${claims.length - kept.length + 1} more)`);
});

test("host clipping preserves both emoji boundaries", () => {
  for (let i = 0; i < 3; i++) {
    const goal = "글".repeat(i) + "글📌".repeat(8000) + "끝".repeat(i);
    const clipped = fit(goal).issue.goal;
    assert.ok(!clipped.includes("�") && clipped.isWellFormed());
    const [left, count, right] = clipped.split(/ …\((\d+) characters cut\)… /);
    assert.ok(goal.startsWith(left) && goal.endsWith(right));
    assert.equal(left.length + Number(count) + right.length, goal.length);
  }
});

test("empty Git markers do not create a project, checklist root or exclude plan", t => {
  const root = fixture(t), child = path.join(root, "child");
  fs.mkdirSync(child);
  fs.mkdirSync(path.join(root, ".git"));
  assert.equal(projectId(child), "default");
  assert.equal(repoRoot(child), child);
  assert.equal(findGitRoot(child), null);
  assert.deepEqual(planExcludes([path.join(child, "marker")]), { changes: [], problems: [] });
  assert.equal(spawnSync("git", ["init", "-q", root]).status, 0);
  assert.notEqual(projectId(child), "default");
  assert.equal(findGitRoot(child), root);
  assert.equal(repoRoot(child), root);
});

test("task enforcement and project identity ignore an empty nested Git marker", t => {
  const root = fixture(t), cwd = path.join(root, "nested");
  assert.equal(spawnSync("git", ["init", "-q", root]).status, 0);
  fs.mkdirSync(path.join(cwd, ".git"), { recursive: true });
  fs.mkdirSync(path.join(root, ".dualtrack"));
  fs.writeFileSync(path.join(root, ".dualtrack/tasks.json"), JSON.stringify({
    tasks: { guard: { state: "spec", check: "node --test guard.test.mjs" } },
  }));
  const file = path.join(root, "guard.test.mjs");
  fs.writeFileSync(file, "");
  assert.equal(projectId(cwd), projectId(root));
  const ref = correctionRef({ cwd, "enforce-task": "guard", "enforce-test": file });
  assert.equal(ref, `enforce-task:${root}#guard#${file}`.replaceAll("\\", "/"));
});

const cli = (...args) => spawnSync(process.execPath, [fileURLToPath(new URL("../scripts/cli.mjs", import.meta.url)), ...args], { encoding: "utf8" });
test("doctor and instructions offer standalone help", () => {
  for (const cmd of ["doctor", "instructions"]) for (const flag of ["--help", "-h"]) {
    const r = cli(cmd, flag);
    assert.equal(r.status, 0);
    assert.ok(r.stdout.includes(cmd));
    assert.equal(r.stderr, "");
  }
});
test("root help includes native commands and exclusive modes", () => {
  const help = cli("--help").stdout;
  for (const part of ["event", "import-linear", "context", "tmp-clean", "--discover | --instructions"]) assert.ok(help.includes(part), part);
  assert.equal(cli("doctor", "--discover", "--instructions").status, 2);
});
