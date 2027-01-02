/**
 * workflow-hooks — hub-workflow-guard 를 호스트마다 어디에 어떻게 등록하는지, 그리고 지금 그렇게 되어 있는지.
 *
 * Claude Code 와 OpenCode 는 verify-harness 의 hooks.json 을 그대로 읽는다. 여기서는 따로 적어야 하는 Codex·Antigravity·Grok 만 만든다.
 * 이벤트와 matcher 는 그 hooks.json 한 곳에서 읽어, 선언을 고치면 모든 호스트의 등록과 진단이 함께 바뀐다.
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { dotskillsHome } from "../dotskills-config.mjs";
import { codexHomes, hasCodexPlugin } from "./codex-homes.mjs";
import { discoverAgyConfigDirs, grokHooksFile, openCodePluginKey, readJsonOrEmpty } from "./hook-files.mjs";

const PLUGIN = "verify-harness", PRE = "on-hub-pretool.mjs", STOP = "on-hub-stop.mjs", TIMEOUT_SEC = 5;
/** 다리를 거치는 Stop 은 안쪽 훅보다 늦게 끊겨야 한다. */
const BRIDGE_TIMEOUT_SEC = 10;
export const HUB_HANDLERS = [PRE, STOP];
export const AGY_BLOCK = "dotskills-hub-workflow-guard";
const AGY_TOOLS = ["run_command", "write_file", "edit_file", "write_to_file", "replace_file_content", "multi_replace_file_content", "invoke_subagent"];
/** Grok 의 위임 도구. 다리는 Task 로 바꿔 넘긴다. */
export const GROK_DELEGATES = "Task|Agent|spawn_subagent";

const slash = (file) => file.replaceAll("\\", "/");
const handler = (skill, name) => `node "${slash(path.join(skill, "hooks-handlers", name))}"`;
const groupsOf = (hooks, event) => (Array.isArray(hooks?.[event]) ? hooks[event] : []);
const commandsIn = (group) => (Array.isArray(group?.hooks) ? group.hooks : [group]).map((hook) => slash(String(hook?.command ?? "")));
const withCommand = (hooks, event, mark) => groupsOf(hooks, event).flatMap((group, at) => commandsIn(group).flatMap((command, hook) => (command.includes(mark) ? [{ matcher: group.matcher ?? "", command, key: `${at}:${hook}` }] : [])));

/** 플러그인 폴더의 선언에서 사전 검사의 matcher. 선언이 없으면 null. */
const declaredMatcher = (plugin) => withCommand(readJsonOrEmpty(path.join(plugin, "hooks", "hooks.json"))?.hooks, "PreToolUse", PRE)[0]?.matcher ?? null;

/** Codex 의 hooks.json 에 직접 적는 등록. skill 은 그 홈에 놓은 사본, source 는 저장소의 플러그인이다. */
export function codexHubHooks(skill, source) {
  const matcher = declaredMatcher(source);
  if (matcher === null) return { PreToolUse: [], Stop: [] };
  const hooks = (name) => [{ type: "command", command: handler(skill, name), timeout: TIMEOUT_SEC }];
  return { PreToolUse: [{ matcher, hooks: hooks(PRE) }], Stop: [{ hooks: hooks(STOP) }] };
}

/** Antigravity 의 훅 묶음. 사용자가 꺼 둔(enabled: false) 것은 그대로 둔다. Stop 은 답의 꼴이 달라 다리를 거친다. */
export function agyHubBlock(skill, bridge, before) {
  return {
    ...(before?.enabled !== undefined && { enabled: before.enabled }),
    PreToolUse: [{ matcher: AGY_TOOLS.join("|"), hooks: [{ type: "command", command: handler(skill, PRE), timeout: TIMEOUT_SEC }] }],
    Stop: [{ type: "command", command: `node "${slash(bridge)}" antigravity Stop "${slash(path.join(skill, "hooks", "hooks.json"))}"`, timeout: BRIDGE_TIMEOUT_SEC }],
  };
}

// ── 진단 ────────────────────────────────────────────────────

const exists = (file) => fs.existsSync(file);
const namesIn = (matcher) => matcher.split("|").filter(Boolean);
const missingFrom = (matcher, names) => (!matcher || matcher === "*" ? [] : names.filter((name) => !namesIn(matcher).includes(name)));
/** 등록이 부르는 파일 가운데 없는 것. */
const goneFiles = (command) => [...command.matchAll(/"([^"]+\.(?:mjs|json))"/g)].map((match) => match[1]).filter((file) => !exists(file));

/**
 * 한 호스트의 등록을 판정한다.
 * @param pre,stop 등록 [{ matcher, command }]
 * @param names 사전 검사가 받아야 하는 도구 이름
 */
function judge({ pre, stop, names, note }) {
  const count = (list, event) => (list.length ? list.length > 1 && `${event} 등록이 ${list.length}개라 겹쳐 돕니다` : `${event} 등록이 없습니다`);
  const missing = pre.length ? missingFrom(pre.map(({ matcher }) => matcher).join("|"), names) : [];
  const gone = [...pre, ...stop].flatMap(({ command }) => goneFiles(command));
  const problems = [count(pre, "PreToolUse"), count(stop, "Stop"), missing.length && `matcher 에 빠진 도구: ${missing.join(", ")}`, gone.length && `훅이 부르는 파일이 없습니다: ${gone[0]}`].filter(Boolean);
  return problems.length ? ["warn", `${problems.join("; ")}. dotskills install 로 다시 놓으십시오`] : ["ok", `PreToolUse·Stop 등록 1개씩. ${note}`];
}

/** hooks.json 을 그대로 읽는 플러그인 사본의 등록. */
const fromPlugin = (dir) => {
  const hooks = readJsonOrEmpty(path.join(dir, "hooks", "hooks.json"))?.hooks, real = (item) => ({ ...item, command: item.command.replaceAll("${CLAUDE_PLUGIN_ROOT}", slash(dir)) });
  return { pre: withCommand(hooks, "PreToolUse", PRE).map(real), stop: withCommand(hooks, "Stop", STOP).map(real) };
};
const both = (...list) => ({ pre: list.flatMap(({ pre }) => pre), stop: list.flatMap(({ stop }) => stop) });
const direct = (hooks) => ({ pre: withCommand(hooks, "PreToolUse", PRE), stop: withCommand(hooks, "Stop", STOP) });
const NONE = { pre: [], stop: [] };

function newestVersion(dir) {
  const versions = exists(dir) ? fs.readdirSync(dir).sort((a, b) => a.localeCompare(b, "en", { numeric: true })) : [];
  return versions.length ? path.join(dir, versions.at(-1)) : null;
}

/** Codex 가 신뢰를 적어 둔 등록의 이름들. 내용이 그 뒤 바뀌었는지는 Codex 만 안다. */
function trustedKeys(dir) {
  let toml;
  try { toml = fs.readFileSync(path.join(dir, "config.toml"), "utf8"); } catch { return new Set(); }
  const fold = (key) => slash(process.platform === "win32" ? key.toLowerCase() : key);
  return new Set([...toml.matchAll(/^[ \t]*\[hooks\.state\.(?:'([^'\r\n]+)'|"((?:[^"\\\r\n]|\\.)+)")\]/gm)].map(([, literal, basic]) => fold(literal ?? basic.replaceAll("\\\\", "\\"))));
}

const HOSTS = {
  claude({ home, env, names }) {
    const dir = env.CLAUDE_HOME ? path.resolve(env.CLAUDE_HOME) : path.join(home, ".claude"), settings = readJsonOrEmpty(path.join(dir, "settings.json"));
    if (!settings) return [["claude", "fail", `JSON 을 읽지 못했습니다: ${path.join(dir, "settings.json")}`]];
    const skill = path.join(dir, "skills", PLUGIN), cached = settings.enabledPlugins?.[`${PLUGIN}@dotskills`] === true ? newestVersion(path.join(dir, "plugins", "cache", "dotskills", PLUGIN)) : null;
    const found = both(direct(settings.hooks), exists(path.join(skill, ".claude-plugin", "plugin.json")) ? fromPlugin(skill) : NONE, cached ? fromPlugin(cached) : NONE);
    return [["claude", ...judge({ ...found, names, note: "Stop 은 대화 기록으로 이번 턴의 작업을 봅니다" })]];
  },
  codex({ home, env, names }) {
    const dirs = codexHomes({ home, env }).filter(exists);
    return dirs.map((dir) => {
      const label = dirs.length > 1 ? `codex ${dir}` : "codex", file = path.join(dir, "hooks.json"), value = readJsonOrEmpty(file);
      if (!value) return [label, "fail", `JSON 을 읽지 못했습니다: ${file}`];
      const own = direct(value.hooks), cache = hasCodexPlugin(dir, PLUGIN) ? newestVersion(path.join(dir, "plugins", "cache", "dotskills", PLUGIN)) : null;
      const [status, detail] = judge({ ...both(own, cache ? fromPlugin(cache) : NONE), names, note: "신뢰 기록은 있으나 지금 내용과 같은지는 Codex 의 /hooks 에서 확인합니다" });
      if (status !== "ok") return [label, status, detail];
      const trusted = trustedKeys(dir), prefix = slash(process.platform === "win32" ? file.toLowerCase() : file);
      const keys = [...own.pre.map(({ key }) => `${prefix}:pre_tool_use:${key}`), ...own.stop.map(({ key }) => `${prefix}:stop:${key}`)];
      if (!keys.length) return [label, "ok", "플러그인으로 돕니다. 신뢰는 확인 전입니다(Codex 의 /hooks)"];
      return keys.every((key) => trusted.has(key)) ? [label, status, detail] : [label, "warn", "신뢰 기록이 없어 Codex 가 훅을 돌리지 않습니다. dotskills install 을 다시 실행하거나 Codex 의 /hooks 에서 신뢰하십시오"];
    });
  },
  antigravity({ home, env }) {
    const dirs = discoverAgyConfigDirs({ home, env }).filter(exists);
    return dirs.map((dir) => {
      const label = dirs.length > 1 ? `antigravity ${dir}` : "antigravity", file = path.join(dir, "hooks.json"), value = readJsonOrEmpty(file);
      if (!value) return [label, "fail", `JSON 을 읽지 못했습니다: ${file}`];
      if (value[AGY_BLOCK]?.enabled === false) return [label, "off", `사용자가 ${AGY_BLOCK} 을 꺼 두었습니다`];
      const blocks = Object.values(value).filter((block) => block && typeof block === "object" && block.enabled !== false);
      const found = both(...blocks.map((block) => ({ pre: withCommand(block, "PreToolUse", PRE), stop: withCommand(block, "Stop", `${PLUGIN}/hooks/hooks.json`) })));
      return [label, ...judge({ ...found, names: AGY_TOOLS, note: "Stop 은 transcriptPath 를 주는 판에서만 검사합니다" })];
    });
  },
  opencode({ home, env }) {
    const dir = env.OPENCODE_CONFIG_DIR ? path.resolve(env.OPENCODE_CONFIG_DIR) : path.join(home, ".config", "opencode"), file = path.join(dir, "opencode.json");
    if (!exists(file)) return [["opencode", "warn", `설정 파일이 없어 플러그인을 등록하지 못했습니다: ${file}`]];
    const value = readJsonOrEmpty(file), folder = path.join(dir, "plugins", `dotskills-${PLUGIN}`);
    if (!value) return [["opencode", "fail", `JSON 을 읽지 못했습니다: ${file}`]];
    // 설치기는 plugin 에 적는다. 옛 판은 plugins 에 적었다.
    const listed = [value.plugin, value.plugins].flatMap((list) => (Array.isArray(list) ? list : [])).filter((item) => openCodePluginKey(item) === openCodePluginKey(folder)).length;
    let hooksFile;
    try { hooksFile = JSON.parse(/"hooksFile":("(?:[^"\\]|\\.)*")/.exec(fs.readFileSync(path.join(folder, "index.js"), "utf8"))[1]); } catch { /* 아래에서 등록이 없다고 알린다. */ }
    const one = hooksFile ? fromPlugin(path.dirname(path.dirname(hooksFile))) : NONE, found = both(...Array(listed).fill(one));
    return [["opencode", ...judge({ ...found, names: ["Write", "Edit", "MultiEdit", "Bash", "PowerShell", "Task"], note: "Stop 은 session.idle 이벤트가 오는 판에서만 검사합니다" })]];
  },
  grok({ home, env }) {
    const file = grokHooksFile({ home, env }), value = readJsonOrEmpty(file), mark = `${PLUGIN}/hooks/hooks.json`;
    if (!value) return [["grok", "fail", `JSON 을 읽지 못했습니다: ${file}`]];
    const names = ["Edit", "Write", "Bash", "run_terminal_command", "search_replace", ...GROK_DELEGATES.split("|")];
    return [["grok", ...judge({ pre: withCommand(value.hooks, "PreToolUse", mark), stop: withCommand(value.hooks, "Stop", mark), names, note: "폴더 신뢰(/hooks-trust)는 확인 전이고, Stop 은 대화 기록을 주는 판에서만 검사합니다" })]];
  },
};

/** 엔진이 guard-check 를 아는가. 허브가 없는 폴더를 물으면 새 엔진은 조용히 0 으로 끝나고, 옛 엔진은 모르는 명령이라고 답한다. */
function engineCheck({ engine, version, cwd }) {
  const ask = JSON.stringify({ event: "PreToolUse", projectRoot: cwd, cwd, toolName: "Edit", toolInput: {} });
  const answer = spawnSync(engine, ["hub", "guard-check", "--json", "--root", cwd], { input: ask, encoding: "utf8", timeout: 10_000, windowsHide: true });
  return answer.status === 0 && !answer.stdout.trim() ? ["ok", `${version} 이 guard-check 를 지원합니다`]
    : ["fail", `${version} 은 guard-check 를 모릅니다. 허브 프로젝트의 수정·커밋·위임이 모두 막히므로 dotskills install 로 엔진을 갱신하십시오`];
}

/** 켜고 끈 상태. 뜻은 engine/src/hub/workflow/config.rs 와 같다. */
function policyCheck(dotHome) {
  const file = path.join(dotHome, "py-allow.json"), value = readJsonOrEmpty(file);
  if (!value) return ["fail", `JSON 을 읽지 못했습니다. 허브 프로젝트에서는 모두 막힙니다: ${file}`];
  const guard = value.hubWorkflowGuard ?? {}, off = ["issue", "spec", "freshness", "conflict"].filter((gate) => guard.gates?.[gate] === false);
  if (guard.enabled === false) return ["off", "사용자가 껐습니다"];
  return ["ok", off.length ? `켜짐. 끈 게이트: ${off.join(", ")}` : "켜짐. 네 게이트 모두 검사합니다"];
}

/**
 * doctor 가 적을 점검들. 디스크의 등록만 본다. 호스트가 실제로 훅을 돌리는지는 알 수 없어 그렇게 적는다.
 * @param engine 실행되는 엔진의 경로. 없거나 실행되지 않으면 null
 * @returns {{ status: "ok"|"warn"|"off"|"fail", name: string, detail: string }[]}
 */
export function inspectWorkflowHooks({ root, home, env, hosts, engine = null, version = "" }) {
  const dotHome = dotskillsHome({ home, env }), names = namesIn(declaredMatcher(path.join(root, "plugins", PLUGIN)) ?? "");
  const entry = (name, [status, detail]) => ({ status, name: `hub guard ${name}`, detail });
  return [
    entry("engine", engine ? engineCheck({ engine, version, cwd: path.dirname(engine) }) : ["warn", "엔진을 실행하지 못해 확인 전입니다. 허브 프로젝트에서는 통과가 아니라 차단됩니다"]),
    entry("policy", policyCheck(dotHome)),
    ...hosts.filter((host) => Object.hasOwn(HOSTS, host)).flatMap((host) => HOSTS[host]({ home, env, names })).map(([label, ...rest]) => entry(label, rest)),
  ];
}
