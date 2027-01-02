// 설치: 다섯 호스트에 한 번씩 등록하고, 다시 깔아도 늘지 않으며, 제거하면 우리 것만 사라진다. doctor 는 그 상태를 그대로 알린다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { inspectWorkflowHooks } from "../../scripts/lib/workflow-hooks.mjs";
import { commandsOf, json, only, sandbox, write } from "../support/hook-sandbox.mjs";
import { ROOT } from "./support.mjs";

const HOSTS = ["claude", "codex", "antigravity", "opencode", "grok"];
const MINE = { type: "command", command: "node /opt/mine/stop.mjs" };
const AGY = "dotskills-hub-workflow-guard";

test("다섯 호스트에 사전 검사와 Stop 이 한 번씩 등록되고, 다시 깔아도 그대로이며, 제거하면 남의 훅만 남는다", () => sandbox(async ({ dot, files, at, cli, tryCli, work }) => {
  const grokFile = at(".grok", "hooks", "dotskills.json"), openCode = at(".config", "opencode", "plugins", "dotskills-verify-harness", "index.js");
  write(files.codex, { hooks: { Stop: [{ hooks: [MINE] }] } });
  write(files.agy, { mine: { Stop: [MINE] } });
  write(grokFile, { hooks: { Stop: [{ hooks: [MINE] }] } });
  cli("install", "--host", HOSTS.join(","));
  const configs = [files.settings, files.codex, files.agy, files.openCode, grokFile], read = (list = [...configs, openCode]) => list.map((file) => fs.readFileSync(file, "utf8")), first = read();
  cli("install", "--host", HOSTS.join(","));
  assert.deepEqual(read(), first, "다시 깔아도 늘지 않는다");

  const codex = json(files.codex).hooks, agy = json(files.agy), grok = json(grokFile).hooks;
  for (const hooks of [codex]) { only(hooks, "PreToolUse", "on-hub-pretool.mjs"); only(hooks, "Stop", "on-hub-stop.mjs"); }
  only(agy[AGY], "PreToolUse", "on-hub-pretool.mjs");
  assert.match(only(agy[AGY], "Stop", "verify-harness/hooks/hooks.json"), /hook-bridge\.mjs" antigravity Stop /);
  for (const event of ["PreToolUse", "Stop"]) only(grok, event, "verify-harness/hooks/hooks.json");
  assert.match(grok.PreToolUse.find((group) => group.hooks[0].command.includes("verify-harness")).matcher, /\|spawn_subagent$/);
  assert.ok(!fs.readFileSync(files.settings, "utf8").includes("on-hub-"), "Claude 는 플러그인 선언만 쓴다");
  assert.ok(fs.readFileSync(at(".claude", "skills", "verify-harness", "hooks", "hooks.json"), "utf8").includes("on-hub-stop.mjs"));
  assert.ok(fs.readFileSync(openCode, "utf8").includes("verify-harness/hooks/hooks.json"));
  for (const hooks of [codex, grok, agy.mine]) assert.equal(commandsOf(hooks, "Stop").filter((command) => command === MINE.command).length, 1);
  only(codex, "Stop", "decision-memory");

  // 시험용 엔진은 실행되지 않는다. 등록만 본다.
  const checks = () => Object.fromEntries(JSON.parse(tryCli("doctor", "--json").stdout).checks.filter(({ name }) => name.startsWith("hub guard ")).map(({ name, status, detail }) => [name.slice("hub guard ".length), { status, detail }]));
  const healthy = checks();
  assert.deepEqual(Object.keys(healthy), ["engine", "policy", ...HOSTS]);
  assert.equal(healthy.engine.status, "warn");
  for (const name of ["policy", "claude", "antigravity", "opencode", "grok"]) assert.equal(healthy[name].status, "ok", `${name}: ${healthy[name].detail}`);

  cli("disable", "verify-harness");
  for (const text of read(configs)) assert.ok(!/on-hub-|verify-harness|hub-workflow-guard/.test(text), text);
  assert.deepEqual(Object.keys(checks()), [], "끈 플러그인은 점검하지 않는다");
  cli("enable", "verify-harness");
  cli("install", "--host", HOSTS.join(","));
  only(json(files.codex).hooks, "Stop", "on-hub-stop.mjs");

  cli("uninstall");
  assert.deepEqual(json(files.codex), { hooks: { Stop: [{ hooks: [MINE] }] } });
  assert.deepEqual(json(files.agy), { mine: { Stop: [MINE] } });
  assert.deepEqual(json(grokFile), { hooks: { Stop: [{ hooks: [MINE] }] } });
  assert.equal(fs.existsSync(openCode), false);
  assert.equal(fs.existsSync(path.join(dot, "hooks", "hook-bridge.mjs")), false);
  assert.ok(fs.existsSync(work));
}));

test("Codex 가 플러그인으로 돌리면 직접 등록을 빼고, 사용자가 끈 Antigravity 묶음은 켜지 않는다", () => sandbox(async ({ files, at, cli, env, home }) => {
  cli("install", "--host", "codex,antigravity");
  only(json(files.codex).hooks, "Stop", "on-hub-stop.mjs");
  const agy = json(files.agy);
  write(files.agy, { ...agy, [AGY]: { ...agy[AGY], enabled: false } });
  fs.cpSync(path.join(ROOT, "plugins", "verify-harness"), at(".codex", "plugins", "cache", "dotskills", "verify-harness", "1.0.0"), { recursive: true });
  fs.appendFileSync(files.toml, '\n[plugins."verify-harness@dotskills"]\nenabled = true\n');
  cli("install", "--host", "codex,antigravity");
  assert.ok(!/on-hub-/.test(fs.readFileSync(files.codex, "utf8")));
  assert.equal(json(files.agy)[AGY].enabled, false);
  const found = inspectWorkflowHooks({ root: ROOT, home, env, hosts: ["codex", "antigravity"] });
  assert.deepEqual(found.slice(2).map(({ status }) => status), ["ok", "off"], JSON.stringify(found));
}));

test("doctor 는 빠진 등록·겹친 등록·좁은 matcher·없는 파일·신뢰 전·깨진 JSON·끈 정책을 알아본다", () => sandbox(async ({ dot, files, at, cli, env, home }) => {
  cli("install", "--host", HOSTS.join(","));
  const grokFile = at(".grok", "hooks", "dotskills.json");
  const check = (name, file, change) => {
    const before = fs.existsSync(file) ? fs.readFileSync(file) : null;
    if (typeof change === "string") write(file, change); else { const value = json(file); change(value); write(file, value); }
    const { status, detail } = inspectWorkflowHooks({ root: ROOT, home, env, hosts: HOSTS }).find((item) => item.name === `hub guard ${name}`);
    if (before) fs.writeFileSync(file, before); else fs.rmSync(file);
    return `${status} ${detail}`;
  };
  const hub = (groups, mark = "on-hub-") => groups.filter((group) => JSON.stringify(group).includes(mark));
  assert.match(check("codex", files.codex, ({ hooks }) => { hooks.Stop = hooks.Stop.filter((group) => !hub([group]).length); }), /^warn Stop 등록이 없습니다/);
  assert.match(check("codex", files.codex, ({ hooks }) => { hooks.PreToolUse.push(...hub(hooks.PreToolUse)); }), /^warn PreToolUse 등록이 2개/);
  assert.match(check("codex", files.toml, "[marketplaces.dotskills]\n"), /^warn 신뢰 기록이 없어/);
  assert.match(check("grok", grokFile, ({ hooks }) => { hub(hooks.PreToolUse, "verify-harness")[0].matcher = "Edit|Write|Bash|run_terminal_command|search_replace|Task|Agent"; }), /^warn matcher 에 빠진 도구: spawn_subagent/);
  assert.match(check("antigravity", files.agy, (value) => { value[AGY].PreToolUse[0].hooks[0].command = 'node "/없는/on-hub-pretool.mjs"'; }), /^warn 훅이 부르는 파일이 없습니다/);
  assert.match(check("claude", files.settings, (value) => { value.hooks.Stop.push({ hooks: [{ type: "command", command: 'node "/x/on-hub-stop.mjs"' }] }); }), /^warn Stop 등록이 2개/);
  assert.match(check("opencode", files.openCode, (value) => { value.plugins = []; }), /^warn PreToolUse 등록이 없습니다/);
  assert.match(check("grok", grokFile, "{"), /^fail /);
  const policy = path.join(dot, "py-allow.json");
  assert.match(check("policy", policy, '{"hubWorkflowGuard":{"gates":{"spec":false}}}'), /^ok 켜짐\. 끈 게이트: spec/);
  assert.match(check("policy", policy, '{"hubWorkflowGuard":{"enabled":false}}'), /^off /);
  assert.match(check("policy", policy, "{"), /^fail /);
  // 설치기는 켠 훅을 신뢰해 두었다. 시험용 Codex 가 적는 이름은 실제와 달라 실제 꼴로 적어 본다.
  const { hooks } = json(files.codex), place = (event, name) => `${hooks[event].findIndex((group) => hub([group]).length)}:0`;
  const toml = [["PreToolUse", "pre_tool_use"], ["Stop", "stop"]].map(([event, name]) => `[hooks.state.'${files.codex}:${name}:${place(event)}']\ntrusted_hash = "x"\n`).join("");
  assert.match(check("codex", files.toml, toml), /^ok /);
}));

const ENGINE = process.env.DOTSKILLS_HUB_LIVE_ENGINE;
test("doctor 는 엔진이 guard-check 를 아는지 직접 물어본다", { skip: !ENGINE && "DOTSKILLS_HUB_LIVE_ENGINE 이 필요하다" }, () => sandbox(async ({ env, home }) => {
  const check = (engine) => inspectWorkflowHooks({ root: ROOT, home, env, hosts: [], engine, version: "v" })[0].status;
  assert.deepEqual([check(ENGINE), check(process.execPath)], ["ok", "fail"]);
}));
