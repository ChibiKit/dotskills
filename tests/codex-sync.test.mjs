// node --test tests/codex-sync.test.mjs   (Codex 를 실제로 띄우지 않는다 — run 을 주입한다)
import test from "node:test";
import assert from "node:assert/strict";
import { longPathEnv, installedPlugins, syncCodexPlugins } from "../scripts/lib/codex-sync.mjs";

const LIST = [
  "Marketplace `dotskills`",
  "C:\\Users\\x\\.codex\\.tmp\\marketplaces\\dotskills\\.claude-plugin\\marketplace.json",
  "jev@dotskills     installed, enabled  1.0.0    C:\\x\\jev",
  "codemap@dotskills          installed, enabled  0.6.0    C:\\x\\plugins\\codemap",
  "skill-reviewer@dotskills   not installed                C:\\x\\plugins\\skill-reviewer",
  "humanize-korean@im-not-ai  installed, enabled  2.3.2    C:\\x\\im-not-ai",
].join("\r\n");

test("longPathEnv appends core.longpaths without dropping existing GIT_CONFIG entries", () => {
  const a = longPathEnv({ PATH: "p" });
  assert.equal(a.GIT_CONFIG_COUNT, "1");
  assert.equal(a.GIT_CONFIG_KEY_0, "core.longpaths");
  assert.equal(a.GIT_CONFIG_VALUE_0, "true");
  assert.equal(a.PATH, "p");
  const b = longPathEnv({ GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "safe.directory", GIT_CONFIG_VALUE_0: "*" });
  assert.equal(b.GIT_CONFIG_COUNT, "2");
  assert.equal(b.GIT_CONFIG_KEY_0, "safe.directory");
  assert.equal(b.GIT_CONFIG_KEY_1, "core.longpaths");
});

test("installedPlugins keeps only installed plugins of the marketplace", () => {
  assert.deepEqual(installedPlugins(LIST), ["codemap", "jev"]);
  assert.deepEqual(installedPlugins(LIST, "im-not-ai"), ["humanize-korean"]);
  assert.deepEqual(installedPlugins(""), []);
});

function fake(results = {}) {
  const calls = [];
  const run = (argv, env) => {
    calls.push({ argv: argv.join(" "), longpaths: env.GIT_CONFIG_KEY_0 === "core.longpaths" });
    const key = argv.slice(0, 3).join(" ");
    if (key in results) return results[key];
    if (argv[1] === "list") return { status: 0, stdout: LIST, stderr: "" };
    return { status: 0, stdout: "", stderr: "" };
  };
  return { run, calls };
}

test("sync: upgrade first, then re-add installed dotskills plugins plus the enabled ones, all with long paths", () => {
  const f = fake();
  const r = syncCodexPlugins({ run: f.run, always: ["jev"], env: {} });
  assert.deepEqual(f.calls.map(c => c.argv), [
    "plugin marketplace upgrade dotskills",
    "plugin list",
    "plugin add codemap@dotskills",
    "plugin add jev@dotskills",
  ]);
  assert.ok(f.calls.every(c => c.longpaths));
  assert.deepEqual(r.added, ["codemap", "jev"]);
  assert.deepEqual(r.warnings, []);
});

test("sync: an enabled plugin is added even when Codex has none of the dotskills plugins", () => {
  const f = fake({ "plugin list": { status: 0, stdout: "Marketplace `dotskills`\n", stderr: "" } });
  const r = syncCodexPlugins({ run: f.run, always: ["jev"], env: {} });
  assert.deepEqual(r.added, ["jev"]);
});

test("sync: retired installations are never re-added or removed", () => {
  const retired = ["skill-finder", "swarm", "dsctx"];
  const stdout = [LIST, ...retired.map(name => `${name}@dotskills installed`)].join("\n");
  const f = fake({ "plugin list": { status: 0, stdout, stderr: "" } });
  const r = syncCodexPlugins({ run: f.run, always: ["jev"], exclude: new Set(retired), env: {} });
  assert.deepEqual(f.calls.map(c => c.argv), [
    "plugin marketplace upgrade dotskills",
    "plugin list",
    "plugin add codemap@dotskills",
    "plugin add jev@dotskills",
  ]);
  assert.deepEqual(r.added, ["codemap", "jev"]);
});

test("sync: an upgrade failure stops before reinstalling and is reported, never thrown", () => {
  const f = fake({ "plugin marketplace upgrade": { status: 1, stdout: "", stderr: "fatal: unable to checkout working tree\nError: 1 upgrade failure(s) occurred." } });
  const r = syncCodexPlugins({ run: f.run, always: ["jev"], env: {} });
  assert.deepEqual(f.calls.map(c => c.argv), ["plugin marketplace upgrade dotskills"]);
  assert.match(r.warnings[0], /갱신 실패: Error: 1 upgrade failure/);
  const thrower = syncCodexPlugins({ run: () => { throw new Error("spawn ENOENT"); }, env: {} });
  assert.match(thrower.warnings[0], /spawn ENOENT/);
});

test("sync: add failures are warnings; dry run only lists", () => {
  const f = fake({ "plugin add codemap@dotskills": { status: 1, stdout: "", stderr: "boom" } });
  const r = syncCodexPlugins({ run: f.run, always: ["jev"], env: {} });
  assert.deepEqual(r.added, ["jev"]);
  assert.match(r.warnings.join("\n"), /codemap@dotskills 실패: boom/);
  const d = fake();
  const dry = syncCodexPlugins({ run: d.run, env: {}, dry: true });
  assert.deepEqual(d.calls.map(c => c.argv), ["plugin list"]);
  assert.ok(dry.steps.includes("(예정) plugin add jev@dotskills"));
  assert.deepEqual(dry.added, []);
});
