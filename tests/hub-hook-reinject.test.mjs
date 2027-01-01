// Exercise the installed entry points without touching the user's agent settings.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { fitSessionStart } from "../scripts/hook-bridge.mjs";
import { findHubRoot, hubBrief, hubCheckpoint } from "../plugins/project-journal/hooks-handlers/hub-brief.mjs";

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

// ── v2.0.0 트랙 3 QA 의 B01–B05 ─────────────────────────────
const LIMIT = 9_800;
const handler = name => fileURLToPath(new URL("../plugins/project-journal/hooks-handlers/" + name + ".mjs", import.meta.url));
const briefOf = (issue, { nodes = [], files = 2, ...more } = {}) => header + "\nbrief_hash: " + "b".repeat(64) + "\n" + guard
  + "\nLatest Checkpoint:\n" + JSON.stringify({ dirtyFiles: Array.from({ length: files }, (_, i) => ` M src/file-${i}.rs`), headSha: "abc1234" })
  + "\n" + JSON.stringify({ budget_mode: "default", issue: { id: "HUB-1", status: "InProgress", ...issue }, nodes, ...more });
const rule = (i, body) => ({ id: "N-" + i, kind: "Constraint", title: "규칙 " + i, body, immutable: true });
/** 브리프 길이를 정확히 length 로 맞춘다. 목표의 끝에 표식이 있다. */
const sized = length => { const goal = "x".repeat(length - briefOf({ goal: "GOAL_END" }, { nodes: [rule(1, "RULE_ONE")] }).length) + "GOAL_END"; return briefOf({ goal }, { nodes: [rule(1, "RULE_ONE")] }); };
/** 줄인 브리프의 본문과 체크포인트. 둘 다 온전한 JSON 이어야 한다. */
const parsed = text => {
  const lines = text.slice(text.indexOf(header)).split("\n"), body = lines.findIndex(line => line.startsWith("{") && line.includes('"issue":'));
  return { ...JSON.parse(lines[body]), checkpoint: JSON.parse(lines[lines.indexOf("Latest Checkpoint:") + 1]) };
};

test("B01: a brief over the host limit keeps its goal, constraints and checkpoint", () => {
  assert.equal(fitSessionStart("", sized(LIMIT)), sized(LIMIT));
  const journal = "\n\n## 지금\n" + "- [ ] 일\n".repeat(3000);
  const many = Array.from({ length: 600 }, (_, i) => rule(i, "제약을 지킨다 守る 遵守 ".repeat(8)));
  const cases = { edge: sized(LIMIT + 1), goal: briefOf({ goal: "GOAL_START" + "목표😀".repeat(9000) + "GOAL_END" }, { nodes: [rule(1, "RULE_ONE")] }),
    rules: briefOf({ goal: "GOAL_END" }, { nodes: [rule("first", "RULE_ONE"), ...many] }), files: briefOf({ goal: "GOAL_END" }, { nodes: [rule(1, "RULE_ONE")], files: 501 }) };
  for (const [name, brief] of Object.entries(cases)) for (const [ours, used] of [["", 0], ["- 결정\n".repeat(400), 0], ["", 2400]]) for (const tail of ["", journal]) {
    const text = fitSessionStart(ours, brief + tail, used), label = `${name} ours=${ours.length} used=${used} tail=${tail.length}`;
    assert.ok(text.length + (used && used + 2) <= LIMIT, `${label}: ${text.length}`);
    const { issue, nodes, checkpoint } = parsed(text);
    assert.ok(issue.goal.endsWith("GOAL_END"), label);
    assert.equal(nodes[0].body, "RULE_ONE", label);
    assert.equal(checkpoint.headSha, "abc1234", label);
    assert.match(text, /read the whole brief: `dotskills hub brief HUB-1`/, label);
    assert.ok(text.includes("brief_hash: " + "b".repeat(64)));
    if (ours) assert.ok(text.startsWith("- 결정"), label);
  }
  const rules = fitSessionStart("", cases.rules);
  const kept = parsed(rules).nodes.length;
  assert.ok(kept > 10 && rules.includes(`${601 - kept} of 601 constraints are missing here`));
  // 상한을 넘긴 것이 브리프가 아니면 브리프는 글자 하나 바뀌지 않는다.
  assert.ok(fitSessionStart("", sized(9000) + journal).startsWith(sized(9000) + "\n\n## 지금"));
  assert.ok(fitSessionStart("", sized(LIMIT) + journal) === sized(LIMIT));
});

test("B01: owns paths fill the remaining room and only a real overflow is summarized", () => {
  const paths = count => Array.from({ length: count }, (_, i) => `src/module-${i}/**`), goal = "x".repeat(12_000) + "GOAL_END";
  for (const used of [0, 2400]) for (const count of [10, 11, 60]) {
    const text = fitSessionStart("", briefOf({ goal, owns: paths(count) }, { nodes: [rule(1, "RULE_ONE")] }), used), { issue } = parsed(text);
    assert.deepEqual(issue.owns, paths(count), `${count} paths, used=${used}`);
    assert.ok(issue.goal.endsWith("GOAL_END"));
  }
  const all = paths(3000), text = fitSessionStart("", briefOf({ goal, owns: all }, { nodes: [rule(1, "RULE_ONE")] })), { issue, nodes } = parsed(text);
  const shown = issue.owns.length - 1;
  assert.ok(text.length <= LIMIT && text.length + JSON.stringify(all[shown]).length + 1 > LIMIT, `${text.length}: one more path would have fitted`);
  assert.deepEqual(issue.owns, [...all.slice(0, shown), `…(${all.length - shown} more)`]);
  assert.ok(issue.goal.endsWith("GOAL_END") && nodes[0].body === "RULE_ONE");
});

test("B01: the Claude and Codex bridge entry points deliver the goal of a 9,801 character brief", t => {
  const root = fixture(t), skills = path.join(root, "skills"), codex = path.join(root, "codex");
  fs.writeFileSync(path.join(root, ".dotskills/hub.sqlite"), "");
  for (const dir of [path.join(skills, "project-journal"), path.join(codex, "plugins/cache/dotskills/project-journal/1.0.0")])
    fs.cpSync(fileURLToPath(new URL("../plugins/project-journal", import.meta.url)), dir, { recursive: true });
  fs.writeFileSync(path.join(codex, "config.toml"), '[plugins."project-journal@dotskills"]\nenabled = true\n');
  const preload = path.join(root, "stub.cjs");
  fs.writeFileSync(preload, `require("node:child_process").spawnSync = (bin, args) => args[1] === "brief" ? { status: 0, stdout: ${JSON.stringify(sized(LIMIT + 1))} } : { status: 1, stdout: "" };
    require("node:module").syncBuiltinESMExports();`);
  const bridge = fileURLToPath(new URL("../scripts/hook-bridge.mjs", import.meta.url));
  for (const [host, where] of [["claude", skills], ["codex", codex]]) {
    const r = spawnSync(process.execPath, ["--require", preload, bridge, host, "SessionStart", where], {
      cwd: root, encoding: "utf8", input: JSON.stringify({ cwd: root, hook_event_name: "SessionStart", source: "startup" }),
      env: { ...process.env, HOME: root, USERPROFILE: root, DUALTRACK_CODEX: "1", BLIND_AUDIT_WORKER: "", GROK_HOOK_EVENT: "", DM_CLI: path.join(root, "missing"), DOTSKILLS_HOME: root, DOTSKILLS_SKIP_HOOKS: "" },
    });
    assert.equal(r.status, 0, r.stderr);
    const text = JSON.parse(r.stdout).hookSpecificOutput.additionalContext;
    assert.ok(text.length <= LIMIT, host);
    assert.ok(parsed(text).issue.goal.endsWith("GOAL_END"), host);
  }
});

test("B02: a Korean cwd split between two input chunks still reaches the hub", async t => {
  const base = fixture(t), root = path.join(base, "한국 저장소");
  fs.mkdirSync(path.join(root, ".dotskills"), { recursive: true });
  fs.mkdirSync(path.join(root, ".git"));
  fs.writeFileSync(path.join(root, ".dotskills/hub.sqlite"), "");
  const preload = path.join(base, "stub.cjs");
  fs.writeFileSync(preload, `require("node:child_process").spawnSync = (bin, args) => {
      if (args[1] === "checkpoint") require("node:fs").writeFileSync(process.env.TEST_LOG, args[args.indexOf("--root") + 1]);
      return args[1] === "brief" ? { status: 0, stdout: ${JSON.stringify(compact)} } : { status: 0, stdout: "{}" };
    };
    require("node:module").syncBuiltinESMExports();`);
  await Promise.all(["PreCompact", "PostCompact"].flatMap(event => [0, 1, 2].map(async offset => {
    const log = path.join(base, event + offset), input = Buffer.from(JSON.stringify({ cwd: root, hook_event_name: event })), cut = input.indexOf(Buffer.from("한")) + offset;
    const child = spawn(process.execPath, ["--require", preload, handler("on-compact")], {
      cwd: base, windowsHide: true, env: { ...process.env, HOME: base, USERPROFILE: base, DUALTRACK_CODEX: "1", BLIND_AUDIT_WORKER: "", DM_CLI: path.join(base, "missing"), DOTSKILLS_HOME: base, DOTSKILLS_SKIP_HOOKS: "", TEST_LOG: log },
    });
    let out = "";
    child.stdout.setEncoding("utf8").on("data", chunk => { out += chunk; });
    child.stdin.write(input.subarray(0, cut));
    await new Promise(resolve => setTimeout(resolve, 500));
    child.stdin.end(input.subarray(cut));
    await new Promise(resolve => child.on("close", resolve));
    if (event === "PreCompact") assert.equal(fs.existsSync(log) && fs.readFileSync(log, "utf8"), root, `${event} ${offset}`);
    else assert.ok(JSON.parse(out).hookSpecificOutput?.additionalContext.startsWith(compact), `${event} ${offset}`);
  })));
});

test("B03: a nested package uses the hub of its worktree, never one outside it", t => {
  const root = fixture(t), nested = path.join(root, "packages", "app"), inner = path.join(root, "vendor", "lib");
  for (const dir of [nested, inner]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(nested, "package.json"), "{}");
  assert.equal(findHubRoot(nested, nested), nested, "허브가 없으면 저널의 루트");
  fs.writeFileSync(path.join(root, ".dotskills/hub.sqlite"), "");
  assert.equal(findHubRoot(nested, nested), root);
  fs.writeFileSync(path.join(inner, ".git"), "gitdir: elsewhere\n");
  assert.equal(findHubRoot(inner, inner), inner, "서브모듈과 중첩 저장소의 경계를 넘지 않는다");
  fs.mkdirSync(path.join(nested, ".dotskills"));
  fs.writeFileSync(path.join(nested, ".dotskills/hub.sqlite"), "");
  assert.equal(findHubRoot(nested, root), nested, "가까운 허브가 먼저다");
});

test("B03: the real hooks in a nested package call the hub of the repository root", t => {
  const root = fixture(t), nested = path.join(root, "packages", "app");
  fs.mkdirSync(nested, { recursive: true });
  fs.writeFileSync(path.join(nested, "package.json"), "{}");
  fs.writeFileSync(path.join(root, ".dotskills/hub.sqlite"), "");
  const log = path.join(root, "roots.log"), preload = path.join(root, "stub.cjs");
  fs.writeFileSync(preload, `require("node:child_process").spawnSync = (bin, args) => {
      if (args[0] === "hub") require("node:fs").appendFileSync(${JSON.stringify(log)}, args[1] + " " + args[3] + "\\n");
      return { status: 1, stdout: "" };
    };
    require("node:module").syncBuiltinESMExports();`);
  for (const [event, script] of [["SessionStart", "on-session-start"], ["PreCompact", "on-compact"], ["PostCompact", "on-compact"]]) {
    const r = spawnSync(process.execPath, ["--require", preload, handler(script)], {
      cwd: nested, encoding: "utf8", input: JSON.stringify({ cwd: nested, hook_event_name: event }),
      env: { ...process.env, HOME: root, USERPROFILE: root, DUALTRACK_CODEX: "1", BLIND_AUDIT_WORKER: "", DM_CLI: path.join(root, "missing"), DOTSKILLS_HOME: path.join(root, "dot"), DOTSKILLS_SKIP_HOOKS: "" },
    });
    assert.equal(r.status, 0, r.stderr);
  }
  const db = path.join(root, ".dotskills", "hub.sqlite");
  assert.deepEqual(fs.readFileSync(log, "utf8").trim().split("\n"), ["brief", "checkpoint", "brief"].map(name => `${name} ${db}`));
});

test("B04: a brief with CRLF line ends is accepted, a wrong hash is not", t => {
  const root = fixture(t);
  fs.writeFileSync(path.join(root, ".dotskills/hub.sqlite"), "");
  const read = stdout => hubBrief(root, {}, {}, () => ({ status: 0, stdout }));
  for (const text of [compact.replaceAll("\n", "\r\n"), compact.replace("\n", "\r\n"), compact.replace(/(brief_hash: a+)\n/, "$1\r\n")]) assert.equal(read(text), compact);
  assert.equal(read(compact.replace("a".repeat(64), "a".repeat(63)).replaceAll("\n", "\r\n")), null);
  assert.equal(read("x" + compact), null);
});

test("B05: an overflowed buffer is a failure whatever the exit status", t => {
  const root = fixture(t);
  fs.writeFileSync(path.join(root, ".dotskills/hub.sqlite"), "");
  for (const status of [0, null]) {
    const run = () => ({ status, stdout: compact, error: Object.assign(Error("spawnSync ENOBUFS"), { code: "ENOBUFS" }) });
    assert.equal(hubBrief(root, {}, {}, run), null);
    assert.equal(hubCheckpoint(root, {}, {}, run), false);
  }
});
