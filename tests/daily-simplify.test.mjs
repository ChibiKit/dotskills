import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { createTempDir, removeTempDir } from "../scripts/lib/tmp-cleanup.mjs";

const filter = path.resolve(import.meta.dirname, "../skills/daily-simplify/filter.mjs");

test("일일 필터는 후보가 없으면 침묵하고 코드와 로그 원문을 내보내지 않는다", t => {
  const cwd = createTempDir("dotskills-test-daily-");
  t.after(() => removeTempDir(cwd));
  const run = (bin, ...args) => execFileSync(bin, args, { cwd, windowsHide: true, encoding: "utf8" });
  const git = (...args) => run("git", "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args);
  const write = (name, text) => fs.writeFileSync(path.join(cwd, name), text);
  const commit = () => { git("add", "."); git("commit", "-qm", "fixture"); };
  git("init", "-q");
  write("AGENTS.md", "a\n");
  write("MODULE_MAP.md", "- old module\n");
  write("large.js", "start();\n");
  write("main.js", "import x from 'sample';\n");
  commit();
  write("pending.js", "experiment();\n");
  assert.equal(run(process.execPath, filter), "");
  write("AGENTS.md", "a\nb\n");
  write("main.js", "featureFlag('hidden');\n");
  commit();
  write("ci.log", "ok\nFAIL hidden\npanic hidden\n");
  write("bench.log", "CI time slower\nbundle larger\n");
  const before = git("status", "--porcelain");
  const out = run(process.execPath, filter, "--ci", "ci.log", "--bench", "bench.log");
  assert.doesNotMatch(out, /hidden|pending/);
  const rows = JSON.parse(out);
  assert.deepEqual(rows.map(row => row.kind).sort(), ["CI", "bundle", "crash", "flag", "flaky", "rules", "unused?"]);
  assert.equal(rows.find(row => row.kind === "flaky").first, "ci:2");
  assert.equal(git("status", "--porcelain"), before);
  write("ci.log", [
    "test foo ... FAILED", "test result: FAILED. 1 failed", "--- FAIL: TestFoo (0.01s)",
    "2026-12-26T12:00:00.0123456Z FAIL suite", "[12:34:56] not ok 2",
    "2026-12-26 12:34:56 --- FAIL: TestBar", "test result: ok. 0 failed", "0 FAILED",
  ].join("\n"));
  const ci = JSON.parse(run(process.execPath, filter, "--ci", "ci.log"));
  assert.equal(ci.find(row => row.kind === "flaky")?.count, 6);
  write("MODULE_MAP.md", "- new module\n");
  write("large.js", "//" + "x".repeat(1024 * 1024) + "\n");
  commit();
  const changed = JSON.parse(run(process.execPath, filter));
  assert.equal(changed.find(row => row.kind === "unused?").count, 2);
});
