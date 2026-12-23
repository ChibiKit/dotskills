// 결정 훅과 로컬 플러그인(예: korean-reply)의 훅이 네 호스트에서 한 번씩만 도는지, 임시 홈에 설치한 결과를 실제로 돌려 본다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { enabledCodexPlugins } from "../scripts/lib/codex-homes.mjs";
import { hostlessEnv } from "../scripts/lib/hostless-env.mjs";
import { createTempDir, removeTempDir } from "../scripts/lib/tmp-cleanup.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, typeof text === "string" ? text : JSON.stringify(text)); };
const json = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const node = (code) => `node "\${CLAUDE_PLUGIN_ROOT}/hooks-handlers/${code}.mjs"`;

async function sandbox(run) {
  const base = createTempDir("dotskills-test-hooks-"), home = path.join(base, "home"), work = path.join(base, "work"), dot = path.join(home, ".dotskills");
  fs.mkdirSync(path.join(work, ".git"), { recursive: true });
  const at = (...parts) => path.join(home, ...parts);
  const files = { settings: at(".claude", "settings.json"), codex: at(".codex", "hooks.json"), toml: at(".codex", "config.toml"), agy: at(".gemini", "config", "hooks.json"), openCode: at(".config", "opencode", "opencode.json") };
  write(files.settings, { hooks: { Stop: [{ hooks: [{ type: "command", command: "node /opt/other/stop.mjs" }] }] } });
  write(files.toml, '[marketplaces.dotskills]\nsource = "x"\n');
  write(files.agy, "{}");
  write(files.openCode, { plugins: ["file:///opt/other"] });
  const env = { ...hostlessEnv(), HOME: home, USERPROFILE: home, TEMP: base, TMP: base, TMPDIR: base, DOTSKILLS_CODEX_BIN: path.join(ROOT, "tests", "support", "fake-codex.mjs"), DOTSKILLS_CARGO: path.join(ROOT, "tests", "fake-cargo.cjs"), DOTSKILLS_PROTECT_SCAN_ROOTS: work };
  for (const name of ["DOTSKILLS_HOME", "DM_DB", "DM_CLI", "DUALTRACK_CODEX", "BLIND_AUDIT_WORKER", "APPDATA", "XDG_CONFIG_HOME"]) delete env[name];
  const spawn = (args, input) => spawnSync(process.execPath, args, { env, cwd: work, input, encoding: "utf8", windowsHide: true, timeout: 60000 });
  const cli = (...args) => { const r = spawn([path.join(ROOT, "scripts", "cli.mjs"), ...args]); assert.equal(r.status, 0, r.stdout + r.stderr); return r.stdout + r.stderr; };
  const dm = (...args) => { const r = spawn([path.join(dot, "decision-memory", "scripts", "dm.mjs"), ...args]); assert.equal(r.status, 0, r.stderr); return JSON.parse(r.stdout); };
  /** 등록된 명령을 호스트처럼 셸로 돌린다. */
  const shell = (command, payload) => {
    const r = spawnSync(command, { shell: true, env, cwd: work, input: JSON.stringify(payload), encoding: "utf8", windowsHide: true, timeout: 60000 });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim() ? JSON.parse(r.stdout) : {};
  };
  const useLocal = (...names) => write(path.join(dot, "config.json"), { version: 1, localPlugins: names.map((name) => ({ name: `local/${name}`, source: "folder" })) });
  try { await run({ base, home, work, dot, at, files, env, cli, dm, shell, useLocal }); } finally { removeTempDir(base); }
}

/** 개인 오버레이의 본보기: 매 프롬프트에 규칙을 넣고, 영어만 있는 답이면 막는다. */
function overlay(dot, name = "korean-reply") {
  const dir = path.join(dot, "local-plugins", name);
  write(path.join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: 답변 언어 규칙\n---\n`);
  write(path.join(dir, ".claude-plugin", "plugin.json"), { name, version: "9.9.9" });
  write(path.join(dir, "hooks", "hooks.json"), { hooks: { UserPromptSubmit: [{ hooks: [{ type: "command", command: node("on-prompt"), timeout: 5 }] }], Stop: [{ hooks: [{ type: "command", command: node("on-stop"), timeout: 10 }] }] } });
  write(path.join(dir, "hooks-handlers", "on-prompt.mjs"), 'console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: "규칙: 한국어로 답한다" } }));\n');
  write(path.join(dir, "hooks-handlers", "on-stop.mjs"), 'import fs from "node:fs";\nconst { last_assistant_message: text = "" } = JSON.parse(fs.readFileSync(0, "utf8"));\nif (text && !/[가-힣]/.test(text)) console.log(JSON.stringify({ decision: "block", reason: "한국어로 다시 쓰십시오" }));\n');
  return dir;
}

const commandsOf = (hooks, event) => (hooks[event] ?? []).flatMap((entry) => entry.hooks ?? [entry]).map((hook) => hook.command);
const only = (hooks, event, mark) => {
  const found = commandsOf(hooks, event).filter((command) => command.includes(mark));
  assert.equal(found.length, 1, `${event} ${mark}: ${found.join("\n")}`);
  return found[0];
};

/** OpenCode 서버를 흉내 낸다. 플러그인은 설치된 index.js 를 그대로 불러온다. */
async function openCode(folder, directory, { sessions = {} } = {}) {
  const { default: plugin } = await import(`${pathToFileURL(path.join(folder, "index.js")).href}?${Math.random()}`);
  const hooks = {}, prompts = [], messages = [];
  let push, ended = false;
  const queue = [];
  const target = { hook: async (name, handle) => { hooks[name] = handle; return { dispose: async () => { delete hooks[name]; } }; } };
  const ctx = {
    location: { directory },
    tool: target,
    session: { ...target, get: async ({ sessionID }) => ({ id: sessionID, location: { directory }, ...sessions[sessionID] }), context: async () => messages, prompt: async (input) => { prompts.push(input.text); } },
    event: { subscribe: async () => ({ async *[Symbol.asyncIterator]() { while (!ended) { if (queue.length) yield queue.shift(); else await new Promise((resolve) => { push = resolve; }); } } }) },
  };
  const dispose = await plugin.setup(ctx);
  return {
    hooks, prompts,
    say: async (text, sessionID = "s1") => { const event = { sessionID, prompt: { text } }; await hooks.prompt(event); return event.prompt.text; },
    /** 답 하나를 끝내고, 이어서 시킨 글이 늘었는지 기다려 돌려준다. */
    answer: async (id, text, wait) => {
      messages.push({ type: "assistant", id, content: [{ type: "text", text }] });
      const before = prompts.length;
      queue.push({ type: "session.idle", data: { sessionID: "s1" } });
      push?.();
      for (let i = 0; i < 100 && prompts.length === before && (wait || i < 20); i++) await new Promise((resolve) => { setTimeout(resolve, 100); });
      return prompts.slice(before);
    },
    close: async () => { ended = true; push?.(); await dispose(); },
  };
}

test("결정 훅이 네 호스트에 한 번씩 등록되고, 다시 설치해도 그대로이며, 끄면 모두 빠진다", () => sandbox(async ({ dot, files, at, cli, dm, shell, work }) => {
  cli("install");
  const read = () => ["settings", "codex", "toml", "agy", "openCode"].map((name) => fs.readFileSync(files[name], "utf8"));
  const first = read();
  cli("install");
  assert.deepEqual(read(), first);
  dm("add", "decision", "--text", "배포서버는 알파다");

  for (const file of [files.settings, files.codex]) {
    const { hooks } = json(file);
    for (const [event, name] of [["SessionStart", "on-session"], ["PostCompact", "on-session"], ["UserPromptSubmit", "on-prompt"], ["PreToolUse", "on-pretool"], ["Stop", "on-stop"]]) assert.ok(only(hooks, event, "decision-memory/hooks-handlers/").includes(name));
    const payload = { session_id: path.basename(file), cwd: work };
    assert.match(shell(only(hooks, "UserPromptSubmit", "decision-memory"), { ...payload, prompt: "앞으로 배포서버 하나로 하자" }).hookSpecificOutput.additionalContext, /알파/);
    assert.equal(shell(only(hooks, "Stop", "decision-memory"), payload).decision, "block");
    assert.equal(shell(only(hooks, "PreToolUse", "decision-memory"), { ...payload, tool_name: "Edit", tool_input: {} }).hookSpecificOutput.permissionDecision, "deny");
  }
  // 같은 홈의 project-journal 이 요약을 넣으므로 Claude 에서는 겹쳐 넣지 않고, Codex 에는 없으므로 직접 넣는다.
  const start = (file) => shell(only(json(file).hooks, "SessionStart", "decision-memory"), { session_id: "n", cwd: work, hook_event_name: "SessionStart" });
  assert.deepEqual(start(files.settings), {});
  assert.match(start(files.codex).hookSpecificOutput.additionalContext, /알파/);
  assert.match(fs.readFileSync(files.toml, "utf8"), /UserPromptSubmit:0:0"\]\ntrusted_hash/, "Codex 에서 새 훅을 신뢰해 두었다");

  const agy = json(files.agy)["dotskills-decision-memory"], base = { conversationId: "c1", cwd: work, lastUserInput: "앞으로 배포서버 하나로 하자" };
  const agyRun = (event, input = {}) => shell(only(agy, event, "hook-bridge.mjs"), { ...base, ...input });
  assert.match(agyRun("SessionStart").injectSteps[0].systemMessage.systemMessage, /알파/);
  assert.deepEqual(Object.keys(agyRun("PreInvocation")), ["injectSteps"], "모르는 칸이 있으면 출력 전체가 버려진다");
  assert.deepEqual(agyRun("PreInvocation", { invocationNum: 1 }), {}, "도구를 부른 뒤의 호출에는 넣지 않는다");
  const edit = { toolCall: { name: "write_to_file", args: { TargetFile: "a.txt" } } };
  assert.equal(agyRun("PreToolUse", edit).decision, "deny");
  assert.deepEqual(agyRun("PreToolUse", edit), {}, "통과할 때 allow 를 적지 않는다");
  assert.equal(agyRun("Stop", { terminationReason: "NO_TOOL_CALL" }).decision, "continue");
  assert.deepEqual(agyRun("Stop", { terminationReason: "USER_CANCELED" }), {});

  cli("disable", "decision-memory");
  for (const text of read().filter((_, index) => index !== 2)) assert.ok(!text.includes("decision-memory"), text);
  assert.ok(fs.existsSync(path.join(dot, "hooks", "hook-bridge.mjs")), "함께 쓰는 다리는 남긴다");
  assert.equal(fs.existsSync(at(".config", "opencode", "plugins", "dotskills-decision-memory")), false);
  assert.equal(dmFiles(dot).length, 1, "결정 기록은 지우지 않는다");
  cli("uninstall");
  assert.equal(fs.existsSync(path.join(dot, "hooks", "hook-bridge.mjs")), false);
}));
const dmFiles = (dot) => fs.readdirSync(path.join(dot, "decision-memory")).filter((name) => name.endsWith(".db"));

test("OpenCode: 프롬프트·도구·압축·종료에서 결정 훅이 돈다", () => sandbox(async ({ at, dot, work, env, cli, dm }) => {
  cli("install", "--host", "opencode");
  dm("add", "decision", "--text", "배포서버는 알파다");
  // 서버 안에서 도는 플러그인은 이 프로세스의 환경변수를 물려준다.
  const saved = Object.assign({}, process.env);
  Object.assign(process.env, env, { DOTSKILLS_HOME: dot });
  for (const name of ["DM_DB", "DUALTRACK_CODEX", "BLIND_AUDIT_WORKER"]) delete process.env[name];
  const host = await openCode(at(".config", "opencode", "plugins", "dotskills-decision-memory"), work, { sessions: { child: { parentID: "s1" } } });
  try {
    const asked = "앞으로 배포서버 하나로 하자", sent = await host.say(asked);
    assert.ok(sent.startsWith(`${asked}\n\n[dotskills 훅 — 사용자가 쓴 글이 아님]\n`) && sent.includes("알파"), sent);
    assert.equal(await host.say("[dotskills 훅 — 사용자가 쓴 글이 아님]\n기록하십시오"), "[dotskills 훅 — 사용자가 쓴 글이 아님]\n기록하십시오");
    await assert.rejects(() => host.hooks["execute.before"]({ sessionID: "s1", tool: "edit", input: { filePath: "a" } }), /알파/);
    await host.hooks["execute.before"]({ sessionID: "s1", tool: "edit", input: { filePath: "a" } });
    await host.hooks["execute.before"]({ sessionID: "child", tool: "edit", input: { filePath: "a" } });

    const compacting = { sessionID: "s1", system: [{ type: "text", text: "기본" }] }, after = { sessionID: "s1", system: "기본" }, other = { sessionID: "s2", system: "기본" };
    await host.hooks.compaction(compacting);
    assert.match(compacting.system[1].text, /알파/);
    await host.hooks.context(after);
    await host.hooks.context(other);
    assert.match(after.system, /^기본\n\n[\s\S]*알파/);
    assert.equal(other.system, "기본");
    assert.match(await host.say("배포서버 다시 알려줘"), /알파/, "압축 뒤에는 관련 결정이 다시 붙는다");

    await host.say(asked);
    assert.match((await host.answer("a1", "알겠습니다", true))[0], /^\[dotskills 훅 — 사용자가 쓴 글이 아님\]\n사용자의 결정이/);
    assert.equal((await host.answer("a1", "알겠습니다")).length, 0, "같은 답은 한 번만 본다");
    assert.equal((await host.answer("a2", "알겠습니다", true)).length, 1);
    assert.equal((await host.answer("a3", "알겠습니다")).length, 0, "두 번까지만 이어서 시킨다");
  } finally {
    await host.close();
    for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name];
    Object.assign(process.env, saved);
  }
}));

test("로컬 플러그인: korean-reply 오버레이가 네 호스트에서 돌고, 설정에서 빼면 원본만 남는다", () => sandbox(async ({ dot, files, at, cli, shell, useLocal, work }) => {
  const source = overlay(dot);
  useLocal("korean-reply");
  // 공개판에 들어 있던 때의 흔적: 마켓플레이스 등록과 옛 OpenCode 묶음.
  write(files.settings, { enabledPlugins: { "korean-reply@dotskills": true, "korean-reply@other": true } });
  fs.appendFileSync(files.toml, '\n[plugins."korean-reply@dotskills"]\nenabled = true\n');
  const old = path.join(dot, "opencode", "korean-reply"), mine = at(".config", "opencode", "plugins", "korean-reply");
  write(path.join(old, "package.json"), '{"name":"dotskills-korean-reply"}');
  write(files.openCode, { plugins: [pathToFileURL(old).href, pathToFileURL(mine).href] });
  cli("install");
  cli("install");

  for (const skill of [[".claude"], [".codex"], [".gemini", "config"], [".config", "opencode"]]) assert.equal(json(at(...skill, "skills", "korean-reply", ".claude-plugin", "plugin.json")).version, "9.9.9");
  // Claude 는 스킬 폴더의 hooks/hooks.json 을 스스로 읽으므로 settings.json 에 또 적지 않는다.
  const settings = json(files.settings);
  assert.ok(!JSON.stringify(settings.hooks).includes("korean-reply"));
  assert.deepEqual(settings.enabledPlugins, { "korean-reply@dotskills": false, "korean-reply@other": true });

  assert.equal(enabledCodexPlugins(at(".codex")).includes("korean-reply"), false);
  const codex = json(files.codex).hooks;
  assert.match(shell(only(codex, "UserPromptSubmit", "skills/korean-reply/"), {}).hookSpecificOutput.additionalContext, /한국어로 답한다/);
  assert.equal(shell(only(codex, "Stop", "skills/korean-reply/"), { last_assistant_message: "Done." }).decision, "block");

  const agy = json(files.agy)["dotskills-korean-reply"], transcript = path.join(work, "t.jsonl");
  const answered = (text) => write(transcript, [{ type: "USER_INPUT", content: "hi" }, { type: "PLANNER_RESPONSE", source: "MODEL", content: text }].map((line) => JSON.stringify(line)).join("\n"));
  assert.match(shell(only(agy, "PreInvocation", "hook-bridge.mjs"), { cwd: work }).injectSteps[0].systemMessage.systemMessage, /한국어로 답한다/);
  answered("All done.");
  assert.deepEqual(shell(only(agy, "Stop", "hook-bridge.mjs"), { cwd: work, transcriptPath: transcript }), { decision: "continue", reason: "한국어로 다시 쓰십시오" });
  answered("끝났습니다.");
  assert.deepEqual(shell(only(agy, "Stop", "hook-bridge.mjs"), { cwd: work, transcriptPath: transcript }), {});

  const folder = at(".config", "opencode", "plugins", "dotskills-korean-reply"), listed = json(files.openCode).plugins;
  assert.ok(listed.includes(pathToFileURL(folder).href) && listed.includes(pathToFileURL(mine).href) && !listed.includes(pathToFileURL(old).href), listed.join("\n"));
  const host = await openCode(folder, work);
  try {
    assert.match(await host.say("hello"), /한국어로 답한다/);
    assert.match((await host.answer("m1", "All done.", true))[0], /한국어로 다시/);
  } finally { await host.close(); }

  useLocal();
  const out = cli("install");
  assert.match(out, /설정에서 뺀 로컬 플러그인 정리\(korean-reply\)/);
  assert.ok(fs.existsSync(path.join(source, "SKILL.md")), "원본은 사용자의 것이다");
  for (const skill of [[".claude"], [".codex"], [".gemini", "config"], [".config", "opencode"]]) assert.equal(fs.existsSync(at(...skill, "skills", "korean-reply")), false, skill.join("/"));
  assert.ok(!["codex", "agy"].some((name) => fs.readFileSync(files[name], "utf8").includes("korean-reply")));
  assert.deepEqual(json(files.openCode).plugins.filter((item) => item.includes("korean-reply")), [pathToFileURL(mine).href]);
}));

test("로컬 플러그인을 읽지 못하면 이미 놓은 사본을 지우지 않고, 공개판에서 빠진 옛 설치본은 남겨 두고 알린다", () => sandbox(async ({ dot, files, at, env, work, cli, useLocal }) => {
  const source = overlay(dot);
  useLocal("korean-reply");
  cli("install");
  fs.rmSync(path.join(source, "SKILL.md"));
  const broken = spawnSync(process.execPath, [path.join(ROOT, "scripts", "cli.mjs"), "install"], { env, cwd: work, encoding: "utf8", windowsHide: true });
  assert.equal(broken.status, 1);
  assert.ok(fs.existsSync(at(".claude", "skills", "korean-reply", "SKILL.md")));
  assert.match(fs.readFileSync(files.codex, "utf8"), /skills\/korean-reply/);

  const manifest = path.join(dot, "state", "install-manifest.json"), value = json(manifest);
  for (const item of value.files) delete item.local; // 공개판이 직접 놓던 때의 목록
  write(manifest, value);
  useLocal();
  assert.match(cli("install"), /알림: korean-reply 은\(는\) 이제 이 저장소에 없습니다/);
  assert.ok(fs.existsSync(at(".claude", "skills", "korean-reply", "SKILL.md")));
}));

test("남아 있는 옛 session-workflow 의 결정 훅은 멈추고 나머지 기능은 그대로다", () => sandbox(async ({ dot, at, cli }) => {
  const places = [at(".claude", "skills", "session-workflow"), at(".codex", "plugins", "cache", "dotskills", "session-workflow", "1.0.0"), path.join(dot, "opencode", "korean-reply")];
  const stamp = new Date(2020, 0, 1);
  for (const dir of places) {
    write(path.join(dir, "lib", "decisions.mjs"), 'export function decisionsBlock() { return "옛 결정 블록"; }\nexport async function searchDecisions() { return "옛"; }\n');
    write(path.join(dir, "lib", "decision-stop.mjs"), 'import "./missing.mjs";\nexport const hasDecisionSignal = () => true;\n');
    write(path.join(dir, "lib", "read-gate-hook.mjs"), "export const needsReadGate = () => true;\nexport function* shellCommands() {}\n");
    write(path.join(dir, "lib", "checklist.mjs"), 'export const checklistBlock = () => "체크리스트";\n');
    fs.utimesSync(path.join(dir, "lib", "decisions.mjs"), stamp, stamp);
  }
  const preview = cli("install", "--dry-run");
  assert.match(preview, /\[예정\] 옛 결정 훅 멈춤/);
  assert.match(fs.readFileSync(path.join(places[0], "lib", "decisions.mjs"), "utf8"), /옛 결정 블록/);
  cli("install");
  for (const dir of places) {
    const load = (name) => import(pathToFileURL(path.join(dir, "lib", name)).href);
    const [decisions, stop, gate, checklist] = await Promise.all(["decisions.mjs", "decision-stop.mjs", "read-gate-hook.mjs", "checklist.mjs"].map(load));
    assert.deepEqual([decisions.decisionsBlock(), await decisions.searchDecisions(), stop.hasDecisionSignal(), gate.needsReadGate(), [...gate.shellCommands()]], ["", "", "", "", []], dir);
    assert.equal(checklist.checklistBlock(), "체크리스트");
    assert.equal(fs.statSync(path.join(dir, "lib", "decisions.mjs")).mtimeMs, stamp.getTime());
  }
  const kept = fs.readdirSync(path.join(dot, "state", "disabled"), { recursive: true }).filter((name) => name.endsWith("decisions.mjs"));
  assert.equal(kept.length, places.length);
  assert.ok(!cli("install").includes("옛 결정 훅 멈춤"), "한 번만 한다");
}));

test("README 의 답변 언어 본보기를 그대로 따라 하면 규칙이 실제로 들어간다", () => sandbox(async ({ dot, files, cli, shell, work }) => {
  const guide = /### Option 2[\s\S]*?\n### /.exec(fs.readFileSync(path.join(ROOT, "README.md"), "utf8").replaceAll("\r\n", "\n"))[0];
  const blocks = [...guide.matchAll(/^   ```\w+\n([\s\S]*?)^   ```$/gm)].map(([, text]) => text.replace(/^ {3}/gm, ""));
  const names = ["SKILL.md", ".claude-plugin/plugin.json", "hooks/hooks.json", "hooks-handlers/on-prompt.mjs"];
  assert.equal(blocks.length, names.length + 1);
  names.forEach((name, index) => write(path.join(dot, "local-plugins", "reply-language", ...name.split("/")), blocks[index]));
  write(path.join(dot, "config.json"), blocks.at(-1));
  cli("install");
  assert.match(shell(only(json(files.codex).hooks, "UserPromptSubmit", "skills/reply-language/"), {}).hookSpecificOutput.additionalContext, /日本語/);
  assert.match(shell(only(json(files.agy)["dotskills-reply-language"], "PreInvocation", "hook-bridge.mjs"), { cwd: work }).injectSteps[0].systemMessage.systemMessage, /日本語/);
}));
