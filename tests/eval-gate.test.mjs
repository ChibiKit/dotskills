import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { missingHookTests } from "../scripts/eval-gate.mjs";

test("each Rust hook contract must pass at least one test", () => {
  const line = name => `test ${name}::case ... ok\n`;
  const all = ["hook_cli", "hook_differential", "hook_golden"];
  assert.deepEqual(missingHookTests(all.map(line).join("")), []);
  for (const name of all) {
    const rest = all.filter(item => item !== name).map(line).join("");
    for (const extra of ["", `test ${name}::case ... ignored\n`, `test ${name}::case ... FAILED\n`, `test ${name}_other::case ... ok\n`, `test kind::${name} ... ok\n`]) {
      assert.deepEqual(missingHookTests(rest + extra + "test result: ok. 9 passed; 0 failed"), [name]);
    }
  }
});

test("PR diff selects domains, skips unrelated changes and catches broken DX before repair", async t => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "eval-gate-"));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com",
    "-c", "commit.gpgsign=false", ...args], { cwd, stdio: "pipe" });
  const commit = (...files) => { git("add", ...files); git("commit", "-qm", "fixture"); };
  const gate = (status, ...args) => {
    const r = spawnSync(process.execPath, ["scripts/cli.mjs", "eval-gate", "--json", ...args], { cwd, encoding: "utf8" });
    assert.equal(r.status, status, r.stderr + r.stdout);
    return JSON.parse(r.stdout);
  };
  git("init", "-q");
  const copy = file => fs.cpSync(file, path.join(cwd, file), { recursive: true });
  for (const file of ["GUIDE.md", "docs/guide.md", "schemas", "scripts", "skills", "plugins", "tests"]) copy(file);
  const cli = "scripts/cli.mjs", usage = "scripts/lib/cli-i18n.mjs", skill = "skills/master-prompt/SKILL.md";
  const observer = "skills/task-observer/SKILL.md";
  commit(cli, skill, observer);
  fs.writeFileSync(path.join(cwd, "notes.md"), "typo");
  commit("notes.md");
  const skipped = gate(0);
  assert.equal(skipped.skipped, true);
  assert.deepEqual(skipped.cases, []);

  for (const file of ["scripts/hook-bridge.mjs", "scripts/commands/guide.mjs", "scripts/eval-gate.mjs"]) {
    commit(file);
    await t.test(file, () => assert.equal(gate(0, "--dry-run").triggered, true));
  }
  const handlers = [
    "plugins/jev/hooks-handlers/on-pre-dispatch.mjs",
    "plugins/blind-audit/hooks-handlers/on-pre-dispatch.mjs",
    "plugins/verify-harness/hooks-handlers/on-pre-write.mjs",
  ];
  for (const [file, content] of [
    [observer, null], [observer, "missing header"],
    ...handlers.map(file => [file, "throw Error()"]),
    ["tests/skill-size.test.mjs", ""],
    ["tests/skill-size.test.mjs", "import test from 'node:test'; test.skip('skipped', () => {});"],
  ]) {
    const target = path.join(cwd, file);
    if (content === null) fs.unlinkSync(target);
    else fs.writeFileSync(target, content);
    if (file.startsWith("tests/")) fs.appendFileSync(path.join(cwd, cli), "\n");
    commit(file, cli);
    await t.test(file + (content === null ? " deleted" : " broken"), () => {
      const result = gate(1);
      assert.ok(result.cases.some(item => !item.passed && item.name === (file.startsWith("plugins/") ? file.split("/")[1] : "skills")));
    });
    copy(file);
  }

  const journal = "plugins/project-journal/hooks-handlers/on-stop.mjs", sync = "plugins/context-mode/hooks-handlers/on-opencode-model-sync.mjs";
  const manifests = ["jev", "blind-audit", "verify-harness"].map(name => `plugins/${name}/hooks/hooks.json`);
  // 조용히 끝나는 파손이 가장 찾기 어렵다. 한 번의 실행으로 셋을 함께 본다.
  for (const file of [journal, sync]) fs.writeFileSync(path.join(cwd, file), "process.exit(0)");
  for (const file of manifests) {
    fs.writeFileSync(path.join(cwd, file), fs.readFileSync(file, "utf8").replace(/"matcher": "[^"]+"/, '"matcher": "Nope"'));
    const contract = spawnSync(process.execPath, ["--test-reporter=tap", "tests/hook-golden-contract.test.mjs"], { cwd, encoding: "utf8", env: { ...process.env, NODE_TEST_CONTEXT: undefined } });
    assert.match(contract.stdout, new RegExp("^not ok .*" + file.split("/")[1], "m"), file);
  }
  commit(journal, sync, ...manifests);
  const names = gate(1).cases.filter(item => !item.passed).map(item => item.name);
  for (const name of ["hooks", "project-journal", "context-mode"]) assert.ok(names.includes(name), name);
  for (const file of [journal, sync, ...manifests]) copy(file);
  commit(journal, sync, ...manifests);

  commit(...handlers, "tests/skill-size.test.mjs");
  assert.equal(gate(0).passed, 7);

  fs.writeFileSync(path.join(cwd, usage), fs.readFileSync(usage, "utf8").replaceAll("guide      init | check", "guide"));
  fs.writeFileSync(path.join(cwd, skill), "missing header\n" + "x".repeat(8193));
  fs.mkdirSync(path.join(cwd, "engine/src/hook"), { recursive: true });
  fs.writeFileSync(path.join(cwd, "engine/src/hook/example.rs"), "");
  commit(usage, skill, "engine/src/hook/example.rs");
  const dry = gate(0, "--base", "HEAD~2", "--head", "HEAD", "--dry-run");
  assert.deepEqual(dry.changedDomains, ["skills", "hooks", "cli"]);
  assert.deepEqual(dry.cases, []);
  const red = gate(1);
  assert.deepEqual(red.cases.filter(item => !item.passed).map(item => item.name), ["skills", "cli", "rust-hooks"]);
  copy(usage);
  copy(skill);
  commit(usage, skill);
  const green = gate(0);
  assert.equal(green.triggered, true);
  assert.equal(green.passed, 4);
  assert.equal(green.failed, 0);
});
