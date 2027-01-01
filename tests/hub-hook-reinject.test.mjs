// Exercise the installed entry points without touching the user's agent settings.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { hubBrief, hubCheckpoint } from "../plugins/project-journal/hooks-handlers/hub-brief.mjs";

const header = "[HUB-OVER-SUMMARY] Hub structured task overrides compacted summary on any conflict";
const guard = "If a decision or rule changed in chat, record it now: `dotskills hub spec revise`, `dotskills hub issue add-constraint` or `dotskills hub checkpoint --note`.";
const compact = header + "\nbrief_hash: " + "a".repeat(64) + "\n" + guard + '\nLatest Checkpoint:\n{"dirtyFiles":[" M src/a.rs"],"headSha":"abc1234"}\n{"issue":{"id":"HUB-1"}}';
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hub-hook-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, ".dotskills"));
  fs.mkdirSync(path.join(root, ".git"));
  fs.writeFileSync(path.join(root, "JOURNAL.md"), "# Journal\n\n## 지금\n- [ ] existing context\n\n## 확정\n\n## 폐기\n");
  return root;
}
test("missing hub and skip switch spawn nothing", t => {
  const root = fixture(t);
  const run = t.mock.fn();
  const exists = t.mock.method(fs, "existsSync");
  assert.equal(hubBrief(root, {}, {}, run), null);
  assert.equal(exists.mock.callCount(), 1);
  assert.equal(hubBrief(root, {}, { DOTSKILLS_SKIP_HOOKS: "1" }, run), null);
  assert.equal(exists.mock.callCount(), 1);
  assert.equal(hubCheckpoint(root, {}, {}, run), false);
  assert.equal(exists.mock.callCount(), 2);
  assert.equal(hubCheckpoint(root, {}, { DOTSKILLS_SKIP_HOOKS: "1" }, run), false);
  assert.equal(exists.mock.callCount(), 2);
  assert.equal(run.mock.callCount(), 0);
});
test("checkpoint names the worktree and survives an engine failure", t => {
  const root = fixture(t);
  const db = path.join(root, ".dotskills", "hub.sqlite");
  fs.writeFileSync(db, "");
  const run = t.mock.fn(() => ({ status: 0, stdout: "{}" }));
  assert.equal(hubCheckpoint(root, { agent_name: "agent" }, {}, run), true);
  assert.deepEqual(run.mock.calls[0].arguments[1], ["hub", "checkpoint", "--db", db, "--root", root, "--auto", "--json", "--agent", "agent"]);
  for (const broken of [() => { throw Error(); }, () => ({ status: 1, stdout: "" }), () => ({ status: null, error: Error("timeout") })])
    assert.equal(hubCheckpoint(root, {}, {}, broken), false);
});
test("PreCompact saves one checkpoint, and nothing runs without a hub", t => {
  const root = fixture(t);
  const log = path.join(root, "calls.log"), preload = path.join(root, "stub.cjs");
  fs.writeFileSync(preload, `
    require("node:child_process").spawnSync = (bin, args) => {
      if (args[0] === "hub") require("node:fs").appendFileSync(${JSON.stringify(log)}, args[1] + "\\n");
      return { status: 1, stdout: "" };
    };
    require("node:module").syncBuiltinESMExports();
  `);
  const file = fileURLToPath(new URL("../plugins/project-journal/hooks-handlers/on-compact.mjs", import.meta.url));
  const compacting = () => {
    const r = spawnSync(process.execPath, ["--require", preload, file], {
      cwd: root, encoding: "utf8", input: JSON.stringify({ cwd: root, hook_event_name: "PreCompact" }),
      env: { ...process.env, HOME: root, USERPROFILE: root, DUALTRACK_CODEX: "1", DOTSKILLS_HOME: root, DOTSKILLS_SKIP_HOOKS: "" },
    });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(JSON.parse(r.stdout).suppressOutput, true);
    return fs.existsSync(log) ? fs.readFileSync(log, "utf8") : "";
  };
  assert.equal(compacting(), "");
  fs.writeFileSync(path.join(root, ".dotskills/hub.sqlite"), "");
  assert.equal(compacting(), "checkpoint\n");
});
test("only successful, hashed engine output is injected", t => {
  const root = fixture(t);
  fs.writeFileSync(path.join(root, ".dotskills/hub.sqlite"), "");
  for (const run of [() => { throw Error(); }, () => ({ status: 1, stdout: compact }), () => ({ status: 0, stdout: header })])
    assert.equal(hubBrief(root, {}, {}, run), null);
  const run = t.mock.fn(() => ({ status: 0, stdout: compact }));
  assert.equal(hubBrief(root, { agent_name: "agent" }, {}, run), compact);
  assert.deepEqual(run.mock.calls[0].arguments[1].slice(-2), ["--agent", "agent"]);
});
test("the context window and ratio reach the engine, and an unknown window adds no flag", t => {
  const root = fixture(t);
  fs.writeFileSync(path.join(root, ".dotskills/hub.sqlite"), "");
  const flags = (input, env = {}) => {
    const run = t.mock.fn(() => ({ status: 0, stdout: compact }));
    assert.equal(hubBrief(root, input, env, run), compact);
    return run.mock.calls[0].arguments[1].slice(6);
  };
  assert.deepEqual(flags({}), []);
  assert.deepEqual(flags({ model: "some-model" }), []);
  assert.deepEqual(flags({ context_window: 200000 }), ["--context-window", "200000"]);
  assert.deepEqual(flags({ contextWindow: 300000 }), ["--context-window", "300000"]);
  assert.deepEqual(flags({ context_window: { context_window_size: 400000 } }), ["--context-window", "400000"]);
  assert.deepEqual(flags({ model: { id: "some-model", context_window: 500000 } }), ["--context-window", "500000"]);
  assert.deepEqual(flags({ model: "some-model[1m]" }), ["--context-window", "1000000"]);
  const env = { DOTSKILLS_CONTEXT_WINDOW: "64000", DOTSKILLS_HUB_BRIEF_RATIO: "0.1" };
  assert.deepEqual(flags({ context_window: 200000 }, env), ["--context-window", "64000", "--budget-ratio", "0.1"]);
  assert.deepEqual(flags({}, { DOTSKILLS_CONTEXT_WINDOW: "many", DOTSKILLS_HUB_BRIEF_RATIO: "2" }), []);
});
test("a Korean brief far over 64 KiB arrives whole unless the buffer is set smaller", t => {
  const root = fixture(t);
  fs.writeFileSync(path.join(root, ".dotskills/hub.sqlite"), "");
  const long = compact + "\n" + "제약을 그대로 지킨다. ".repeat(8000);
  assert.ok(Buffer.byteLength(long) > 200_000);
  const source = path.join(root, "brief.txt");
  fs.writeFileSync(source, long);
  // 엔진 대신 같은 글을 내는 진짜 프로세스를 띄워 파이프와 버퍼를 그대로 지난다.
  const run = (bin, args, options) => spawnSync(process.execPath, ["-e", "process.stdout.write(require('fs').readFileSync(process.argv[1]))", source], { ...options, timeout: 20_000 });
  assert.equal(hubBrief(root, {}, {}, run), long.trimEnd());
  assert.equal(hubBrief(root, {}, { DOTSKILLS_HUB_MAX_BUFFER: "65536" }, run), null);
});
test("timeouts and the buffer have defaults that the environment overrides", t => {
  const root = fixture(t);
  fs.writeFileSync(path.join(root, ".dotskills/hub.sqlite"), "");
  const limits = (call, env) => {
    const run = t.mock.fn(() => ({ status: 0, stdout: compact }));
    call(root, {}, env, run);
    const { timeout, maxBuffer } = run.mock.calls[0].arguments[2];
    return [timeout, maxBuffer];
  };
  const buffer = 16 * 1024 * 1024;
  const set = { DOTSKILLS_HUB_BRIEF_TIMEOUT_MS: "2500", DOTSKILLS_HUB_CHECKPOINT_TIMEOUT_MS: "9000", DOTSKILLS_HUB_MAX_BUFFER: "1000" };
  const wrong = { DOTSKILLS_HUB_BRIEF_TIMEOUT_MS: "-1", DOTSKILLS_HUB_CHECKPOINT_TIMEOUT_MS: "soon", DOTSKILLS_HUB_MAX_BUFFER: "0" };
  assert.deepEqual([limits(hubBrief, {}), limits(hubCheckpoint, {})], [[1800, buffer], [5000, buffer]]);
  assert.deepEqual([limits(hubBrief, set), limits(hubCheckpoint, set)], [[2500, 1000], [9000, 1000]]);
  assert.deepEqual([limits(hubBrief, wrong), limits(hubCheckpoint, wrong)], [[1800, buffer], [5000, buffer]]);
});
for (const [event, script] of [["SessionStart", "on-session-start"], ["PostCompact", "on-compact"]]) {
  test(event + " prepends hub, preserves journal on failure and honors skip", t => {
    const root = fixture(t);
    fs.writeFileSync(path.join(root, ".dotskills/hub.sqlite"), "");
    const preload = path.join(root, "stub.cjs");
    fs.writeFileSync(preload, `
      require("node:child_process").spawnSync = (bin, args) => {
        if (args.join(" ").startsWith("hub brief --db ") && process.env.TEST_MODE === "active")
          return {status: 0, stdout: ${JSON.stringify(compact)}};
        throw Error("engine unavailable");
      };
      require("node:module").syncBuiltinESMExports();
    `);
    const invoke = mode => {
      const file = fileURLToPath(new URL("../plugins/project-journal/hooks-handlers/" + script + ".mjs", import.meta.url));
      const r = spawnSync(process.execPath, ["--require", preload, file], {
        cwd: root, encoding: "utf8", input: JSON.stringify({ cwd: root, hook_event_name: event }),
        env: { ...process.env, HOME: root, USERPROFILE: root, DUALTRACK_CODEX: "1", BLIND_AUDIT_WORKER: "",
          DM_CLI: path.join(root, "missing"), DOTSKILLS_HOME: root, TEST_MODE: mode,
          DOTSKILLS_SKIP_HOOKS: mode === "skip" ? "1" : "" },
      });
      assert.equal(r.status, 0, r.stderr);
      if (mode === "skip" && !r.stdout) return undefined; // 건너뛰면 아무것도 내지 않는 훅도 있다
      return JSON.parse(r.stdout).hookSpecificOutput?.additionalContext;
    };
    const baseline = invoke("failure");
    assert.match(baseline, /existing context/);
    assert.equal(invoke("active"), compact + "\n\n" + baseline);
    assert.equal(invoke("skip"), undefined);
  });
}
