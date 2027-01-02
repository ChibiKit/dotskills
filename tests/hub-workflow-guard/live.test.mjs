// DOTSKILLS_HUB_LIVE_ENGINE=<빌드한 dotskills> node --test tests/hub-workflow-guard/live.test.mjs
// 실제 엔진으로 등록된 훅 파일을 돌린다. 게이트마다 막힌 뒤 안내대로 고치면 통과하는지, py-guard 와 서로 덮지 않는지 본다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { BRIDGE, HOOKS, fixture, handler, lineOf, reasonOf, write } from "./support.mjs";

const ENGINE = process.env.DOTSKILLS_HUB_LIVE_ENGINE && path.resolve(process.env.DOTSKILLS_HUB_LIVE_ENGINE);
const live = (name, run) => test(name, { skip: !ENGINE && "DOTSKILLS_HUB_LIVE_ENGINE 이 필요하다", timeout: 180_000 }, run);

function project(t) {
  const f = fixture(t, { hub: false }), env = { ...f.env, DOTSKILLS_BIN: ENGINE }, run = (file, args) => execFileSync(file, args, { cwd: f.work, env, encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  const git = (...args) => run("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args]), hub = (...args) => JSON.parse(run(ENGINE, ["hub", ...args, "--json"]));
  fs.rmdirSync(path.join(f.work, ".git"));
  git("init", "-q", "-b", "main");
  write(path.join(f.work, "src", "a.js"), "1");
  git("add", "--", "src");
  git("commit", "-qm", "c");
  hub("init");
  const live = { DOTSKILLS_BIN: ENGINE, DOTSKILLS_HUB_AGENT: "me" }, file = (name) => path.join(f.work, name);
  const edit = (name = "src/a.js") => f.pre({ tool_name: "Edit", tool_input: { file_path: file(name) } }, live);
  const blocked = (answer, code) => assert.match(reasonOf(answer) ?? "통과했다", new RegExp(`^\\[hub-workflow-guard/${code}\\] .*dotskills hub `));
  /** 안내에 적힌 고치는 명령을 돌린다. 비워 둔 자리는 지시를 읽은 사람처럼 채운다. */
  const repair = (answer) => hub(.../\| dotskills hub ([^|]+?) \|/.exec(reasonOf(answer))[1].replace("<SPEC-ID>", "SPEC-1").replace("<HASH>", () => hub("brief", "HUB-1").brief_hash).split(" "));
  return { ...f, git, hub, edit, blocked, repair, file, live, save: () => hub("checkpoint", "--issue", "HUB-1", "--auto") };
}

live("네 게이트는 차례로 막고, 고치면 통과한다", async (t) => {
  const { hub, edit, blocked, repair, file, save, pre, stop, live: env } = project(t);
  blocked(await edit(), "ISSUE");
  hub("issue", "create", "--title", "T", "--goal", "G", "--owns", "src/**", "--assignee", "me");
  hub("issue", "move", "HUB-1", "--to", "InProgress");
  blocked(await edit(), "SPEC");
  hub("spec", "create", "--title", "S", "--north-star", "N");
  hub("spec", "approve", "SPEC-1");
  const unlinked = await edit();
  blocked(unlinked, "SPEC");
  repair(unlinked);
  const stale = await edit();
  blocked(stale, "FRESHNESS");
  repair(stale);
  assert.equal(await edit(), null);
  const same = { tool_name: "Edit", tool_input: { file_path: file("src/a.js") } };
  blocked(await pre(same, { ...env, DOTSKILLS_HUB_AGENT: "" }), "ISSUE");
  blocked(await pre({ ...same, issueId: "HUB-77" }, env), "ISSUE");
  assert.equal(await pre({ ...same, issueId: "HUB-1" }, { ...env, DOTSKILLS_HUB_AGENT: "" }), null);

  write(file("src/a.js"), "2");
  blocked(await edit(), "FRESHNESS");
  const work = { dotskills_turn_work: [{ name: "Edit", input: { file_path: file("src/a.js") } }] };
  const first = await stop({ ...work, stop_hook_active: false }, env);
  assert.equal(first.decision, "block");
  const again = await stop({ ...work, stop_hook_active: true }, env);
  assert.ok(again.systemMessage && !again.decision, "다시 온 Stop 은 알리기만 한다");
  save();
  assert.equal(await stop({ ...work, stop_hook_active: false }, env), null);

  hub("issue", "create", "--title", "T2", "--goal", "G", "--spec", "SPEC-1", "--owns", "docs/**");
  hub("issue", "move", "HUB-2", "--to", "InProgress");
  blocked(await pre({ tool_name: "Task", tool_input: { prompt: "HUB-1 과 HUB-2" } }, env), "AMBIGUOUS");
  const mine = { ...env, DOTSKILLS_HUB_ISSUE: "HUB-1" }, docs = { tool_name: "Write", tool_input: { file_path: file("docs/b.md") } };
  blocked(await pre(docs, mine), "OWNERSHIP");
  assert.equal(await pre({ tool_name: "Write", tool_input: { file_path: file("src/c.js") } }, mine), null);
});

live("py-guard 와 서로 덮지 않는다: 하나를 꺼도 다른 하나는 막는다", async (t) => {
  const { run, file, dot, live: env } = project(t);
  write(file("Cargo.toml"), "[package]\n");
  const python = { tool_name: "Write", tool_input: { file_path: file("a.py"), content: "print(1)" } };
  const both = async () => Promise.all([["on-pre-write", /py/i], ["on-hub-pretool", /^\[hub-workflow-guard\//]].map(async ([name, mark]) => mark.test(reasonOf(await run(handler(name), [], python, env)) ?? "")));
  const bridged = async () => reasonOf(await run(BRIDGE, ["grok", "PreToolUse", HOOKS], { toolName: "write", toolInput: { path: file("a.py"), contents: "print(1)" } }, env)) ?? "";
  const settings = (value) => write(path.join(dot, "py-allow.json"), value);
  assert.deepEqual(await both(), [true, true]);
  settings({ hubWorkflowGuard: { enabled: false } });
  assert.deepEqual(await both(), [true, false]);
  assert.ok(!/hub-workflow-guard/.test(await bridged()) && await bridged());
  settings({ mode: "off" });
  assert.deepEqual(await both(), [false, true]);
  assert.match(await bridged(), /^\[hub-workflow-guard\//);
});

live("훅이 받은 세션 포트가 링크에 그대로 나온다", async (t) => {
  const { pre, run, live: env, file } = project(t), input = { tool_name: "Edit", tool_input: { file_path: file("src/a.js") } }, set = { ...env, DOTSKILLS_HUB_PORT: "4555" };
  assert.deepEqual([lineOf(await pre(input, set)).port, lineOf(await pre({ ...input, port: 4999 }, set)).port], [4555, 4999]);
  assert.equal(lineOf(await run(BRIDGE, ["grok", "PreToolUse", HOOKS], { toolName: "write", toolInput: { path: "a" }, port: 4999 }, set)).port, 4999);
});
