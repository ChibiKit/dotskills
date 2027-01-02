// `dotskills hook-mode`: 등록을 엔진으로 바꾸고 한 줄로 되돌린다. 설치기를 임시 홈에 실제로 돌리고, 엔진은 hook 의 계약만 답하는 가짜다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { t } from "../scripts/lib/cli-i18n.mjs";
import { HostConfigPatch } from "../scripts/lib/host-config-patch.mjs";
import { engineCodec, setHookEngine } from "../scripts/lib/hooks/mode.mjs";
import { openCodePlugin } from "../scripts/hook-bridge.mjs";
import { commandsOf, json, only, sandbox, write } from "./support/hook-sandbox.mjs";

const EXE = process.platform === "win32" ? "dotskills.exe" : "dotskills";
const yes = { probe: () => true };
const snapshot = (files) => files.map((file) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null));

test("rust 로 바꾸면 결정 기억만 엔진을 부르고, js 는 바이트까지 되돌린다", () => sandbox(async ({ at, dot, env, home, files, cli }) => {
  write(at(".grok", "config.toml"), "");
  cli("install");
  const grok = at(".grok", "hooks", "dotskills.json"), all = [files.settings, files.agy, files.codex, grok], before = snapshot(all);
  assert.equal(cli("hook-mode").trim(), "js");
  const { changed, problems } = setHookEngine("rust", { env, home, ...yes });
  assert.deepEqual(problems, []);
  assert.ok(changed.some(({ file }) => file === files.settings) && changed.some(({ file }) => file === files.agy), JSON.stringify(changed));
  assert.equal(cli("hook-mode").trim(), "rust");
  const slash = dot.replaceAll("\\", "/"), engine = `${slash}/bin/${EXE}`;
  const mine = only(json(files.settings).hooks, "PreToolUse", " hook PreToolUse --host claude ");
  assert.ok(mine.replaceAll('"', "").startsWith(`${engine} hook PreToolUse --host claude --target ${slash}/decision-memory/hooks/hooks.json`), mine);
  assert.equal(commandsOf(json(files.settings).hooks, "PreToolUse").length, commandsOf(JSON.parse(before[0]).hooks, "PreToolUse").length);
  assert.deepEqual(json(files.settings).hooks.SessionStart, JSON.parse(before[0]).hooks.SessionStart);
  assert.deepEqual(json(files.settings).hooks.Stop, JSON.parse(before[0]).hooks.Stop, "맡지 않는 이벤트와 남의 훅은 그대로다");
  assert.equal(fs.readFileSync(files.codex, "utf8"), before[2], "Codex 의 명령이 바뀌면 훅 신뢰가 풀린다");
  const once = snapshot(all);
  setHookEngine("rust", { env, home, ...yes });
  assert.deepEqual(snapshot(all), once, "두 번 바꿔도 같다");

  const out = cli("hook-mode", "js");
  assert.match(out, /결정 훅: js/);
  assert.deepEqual(snapshot(all), before);
  assert.equal(fs.readFileSync(path.join(dot, "state", "hook-engine"), "utf8"), "js\n");
}));

for (const platform of ["win32", "linux"]) test(`사용자의 엔진 명령은 왕복해도 그대로고 관리 훅 7개만 바뀐다: ${platform}`, () => sandbox(async ({ at, dot, env, home, files, cli }) => {
  write(at(".grok", "config.toml"), "");
  cli("install");
  const grok = at(".grok", "hooks", "dotskills.json"), all = [files.settings, files.agy, grok], slash = dot.replaceAll("\\", "/");
  const engine = `${slash}/bin/${EXE}`, managed = `${slash}/decision-memory/hooks/hooks.json`, custom = `${at("custom").replaceAll("\\", "/")}/hooks.json`;
  const call = (host, target, event = "PreToolUse") => `${engine} hook ${event} --host ${host} --target "${target}"`;
  const theirs = (host) => [
    call(host, custom), `${call(host, custom)} || node "${slash}/decision-memory/hooks-handlers/on-pretool.mjs"`,
    `${call(host, managed)} --verbose`, `${call(host, managed)} || echo mine`, `${call(host, managed)} && echo mine`,
    call(host, managed, "Stop"), call("codex", managed), call(host, `${slash}/decision-memory-mine/hooks/hooks.json`),
    `${engine}-mine hook PreToolUse --host ${host} --target "${managed}"`, `node "${slash}/decision-memory/hooks-handlers/on-pretool.mjs" --mine`,
    `node "${slash}/hooks/hook-bridge.mjs" ${host} PreToolUse "${custom}"`,
  ];
  const group = (host) => ({ matcher: "Mine", hooks: theirs(host).map((command) => ({ type: "command", command })) });
  // 사용자가 고친 들여쓰기도 그대로 남아야 한다.
  const put = (file, change) => { const value = json(file); change(value); fs.writeFileSync(file, JSON.stringify(value, null, 4)); };
  // 훅 목록이 아닌 곳이나 다른 이벤트에 같은 글이 있어도 우리 등록이 아니다.
  put(files.settings, (value) => {
    value.hooks.PreToolUse.unshift(group("claude"));
    value.hooks.PostToolUse = [{ hooks: [{ type: "command", command: call("claude", managed) }] }];
    value.statusLine = { type: "command", command: call("claude", managed) };
  });
  put(grok, (value) => { value.hooks.PreToolUse.push(group("grok")); });
  put(files.agy, (value) => { value.mine = { PreToolUse: [group("antigravity"), { hooks: [{ type: "command", command: call("antigravity", managed) }] }] }; });
  const before = snapshot(all), count = ({ changed }) => changed.reduce((sum, item) => sum + item.count, 0);
  const commands = (texts) => texts.map((text) => [...text.matchAll(/"command": ("(?:[^"\\]|\\.)*")/g)].map(([, literal]) => JSON.parse(literal)));
  const old = commands(before);
  for (let round = 0; round < 2; round++) {
    assert.equal(count(setHookEngine("rust", { env, home, platform, ...yes })), 7);
    const moved = commands(snapshot(all)).flatMap((list, file) => list.filter((command, i) => command !== old[file][i]));
    assert.equal(moved.length, 7, "관리 훅 말고는 바뀌지 않는다");
    assert.ok(moved.every((command) => command.includes(managed)), moved.join("\n"));
    assert.equal(count(setHookEngine("js", { env, home, platform })), 7);
    assert.deepEqual(snapshot(all), before, "되돌리면 파일이 바이트까지 같다");
  }
}));

test("숫자로 된 칸 이름이 섞여 있어도 사용자의 표기는 그대로 둔다", () => sandbox(async ({ env, home, files, cli }) => {
  cli("install");
  const value = json(files.settings), theirs = '"zeta": {"b": "\\u0061\\/x", "10": "ten",   "2": ["\\u0032"]}, "7": "seven"';
  fs.writeFileSync(files.settings, `{ ${theirs},\n${JSON.stringify(value, null, 4).slice(1)}`);
  const before = fs.readFileSync(files.settings, "utf8");
  setHookEngine("rust", { env, home, ...yes });
  const moved = fs.readFileSync(files.settings, "utf8");
  assert.notEqual(moved, before);
  assert.ok(moved.startsWith(before.slice(0, before.indexOf("hooks"))), moved.slice(0, 200));
  setHookEngine("js", { env, home });
  assert.equal(fs.readFileSync(files.settings, "utf8"), before);
}));

test("엔진으로 돌리는 중에 설치해도 사용자가 적은 엔진 명령은 바꾸지 않는다", () => sandbox(async ({ env, home, files, cli, dot }) => {
  cli("install");
  setHookEngine("rust", { env, home, ...yes });
  const slash = dot.replaceAll("\\", "/"), managed = `${slash}/decision-memory/hooks/hooks.json`;
  const mine = [`${slash}/bin/${EXE} hook PreToolUse --host claude --target "${managed}" --verbose`, `${slash}/bin/${EXE} hook Stop --host claude --target "${managed}"`];
  const value = json(files.settings);
  value.hooks.PreToolUse.push({ matcher: "Mine", hooks: mine.map((command) => ({ type: "command", command })) });
  value.statusLine = { type: "command", command: commandsOf(value.hooks, "PreToolUse")[0] };
  write(files.settings, value);
  for (const probe of [() => true, () => false]) {
    const configs = new HostConfigPatch({ codec: engineCodec({ env, home, probe }) });
    configs.editJson(files.settings, (item) => { item.touched = String(probe()); });
    assert.deepEqual(configs.commit().written.includes(files.settings), true);
    const after = json(files.settings);
    assert.deepEqual(after.hooks.PreToolUse.at(-1), value.hooks.PreToolUse.at(-1));
    assert.deepEqual(after.statusLine, value.statusLine);
  }
}));

test("훅을 모르는 엔진이나 읽지 못하는 설정이면 rust 로 바꾸지 않는다", () => sandbox(async ({ env, home, files, cli, tryCli, dot }) => {
  cli("install");
  const before = snapshot([files.settings, files.agy]);
  const refused = tryCli("hook-mode", "rust");
  assert.equal(refused.status, 1, refused.stdout + refused.stderr);
  assert.match(refused.stderr, /바꾸지 않았습니다/);
  assert.deepEqual(snapshot([files.settings, files.agy]), before);
  write(files.agy, "{ 깨진 글");
  // 이 프로세스에서 바로 부르므로 글의 언어는 시험을 돌리는 환경을 따른다.
  assert.throws(() => setHookEngine("rust", { env, home, ...yes }), (error) => error.message.split("\n")[0] === t("doctor.badJson", { file: files.agy }));
  assert.equal(fs.readFileSync(files.settings, "utf8"), before[0]);
  assert.equal(fs.existsSync(path.join(dot, "state", "hook-engine")), false);
  // 되돌리기는 읽지 못하는 파일이 있어도 나머지를 되돌린다.
  assert.equal(setHookEngine("js", { env, home }).problems.length, 1);
  assert.equal(tryCli("hook-mode", "go").status, 2);
}));

test("Windows 의 Git Bash 나 POSIX 에서는 엔진이 없으면 원래 명령이 돈다", () => sandbox(async ({ env, home, files, cli, dm, shell, work, dot }) => {
  cli("install");
  dm("add", "decision", "--text", "결제는 서버에서만", "--scope", "pay/", "--grade", "critical");
  const js = commandsOf(json(files.settings).hooks, "PreToolUse").find((command) => command.includes("decision-memory"));
  setHookEngine("rust", { env, home, platform: "linux", ...yes });
  const chained = only(json(files.settings).hooks, "PreToolUse", " --host claude ");
  assert.ok(chained.endsWith(` || ${js}`), chained);
  fs.rmSync(path.join(dot, "bin", EXE), { force: true });
  const out = shell(chained, { session_id: "s", cwd: work, tool_name: "Edit", tool_input: { file_path: path.join(work, "pay", "a.ts") } });
  assert.equal(out.hookSpecificOutput?.permissionDecision, "deny", JSON.stringify(out));
  setHookEngine("js", { env, home });
  assert.equal(commandsOf(json(files.settings).hooks, "PreToolUse").find((command) => command.includes("decision-memory")), js);
}));

test("엔진으로 돌리는 중에 다시 설치하거나 제거해도 등록이 겹치거나 남지 않는다", () => sandbox(async ({ env, home, files, cli, dot }) => {
  cli("install");
  setHookEngine("rust", { env, home, ...yes });
  cli("install");
  const mine = () => commandsOf(json(files.settings).hooks, "PreToolUse").filter((command) => command.includes("decision-memory"));
  // 가짜 엔진은 hook 을 모르므로 다시 바꾸지 않고 JS 로 둔다.
  assert.equal(mine().length, 1);
  assert.match(mine()[0], /^node "/);
  assert.equal(cli("hook-mode").trim(), "js");
  setHookEngine("rust", { env, home, ...yes });
  cli("uninstall");
  assert.ok(!fs.readFileSync(files.settings, "utf8").includes("decision-memory"));
  assert.ok(!fs.existsSync(dot) || !fs.readFileSync(files.agy, "utf8").includes("decision-memory"));
}));

test("OpenCode: 엔진이 없거나 못 읽을 답을 내면 JS 로 다시 돌린다", () => sandbox(async ({ cli, dm, work, dot, base }) => {
  cli("install");
  dm("add", "decision", "--text", "결제는 서버에서만", "--scope", "pay/", "--grade", "critical");
  const saved = { ...process.env };
  Object.assign(process.env, { DOTSKILLS_HOME: dot, DOTSKILLS_HOOK_ENGINE: "rust", DOTSKILLS_BIN: path.join(base, "missing.exe") });
  for (const name of ["DM_DB", "DUALTRACK_CODEX", "BLIND_AUDIT_WORKER"]) delete process.env[name];
  try {
    for (const [session, bin] of [["a", path.join(base, "missing.exe")], ["b", process.execPath]]) {
      process.env.DOTSKILLS_BIN = bin;
      const hooks = {}, target = { hook: async (name, handle) => { hooks[name] = handle; } };
      await openCodePlugin({ id: "t", hooksFile: path.join(dot, "decision-memory", "hooks", "hooks.json") }).setup({ location: { directory: work }, tool: target, session: { ...target, get: async () => null } });
      const edit = () => hooks["execute.before"]({ sessionID: session, id: "c", tool: "edit", input: { filePath: "pay/a.ts" } });
      await assert.rejects(edit, /결제/);
      await edit();
    }
  } finally {
    for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name];
    Object.assign(process.env, saved);
  }
}));
