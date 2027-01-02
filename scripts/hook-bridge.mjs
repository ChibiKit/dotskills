#!/usr/bin/env node
/**
 * hook-bridge — Claude 형식의 hooks/hooks.json 하나를 Antigravity·OpenCode·Grok 에서도 돌리고, Claude·Codex 의 세션 시작을 한 프로세스로 묶는다.
 *
 * Claude 와 Codex 는 이 형식을 그대로 읽는다. 나머지는 이벤트·도구 이름이나 입출력이 달라서 이 파일이 사이에서 바꿔 준다.
 * 설치기가 <DOTSKILLS_HOME>/hooks/ 에 놓는다. 저장소의 다른 파일에 기대지 않으므로 혼자 돌아간다.
 *
 * 훅 파일이 handle(input, { args, briefed }) 을 내보내면 새 프로세스를 띄우지 않고 직접 부른다. 돌려준 값이 훅의 출력이다.
 * handle 이 없는 남의 훅은 불러오지 않고 전처럼 따로 띄운다.
 *
 *   node hook-bridge.mjs claude SessionStart <스킬 폴더> [--briefed]   --briefed 는 결정 목록을 엔진(dotskills hook)이 낸다는 뜻이다
 *   node hook-bridge.mjs codex SessionStart <Codex 홈>
 *   node hook-bridge.mjs antigravity <SessionStart|PreInvocation|PreToolUse|Stop> <hooks.json>
 *   node hook-bridge.mjs grok <SessionStart|UserPromptSubmit|PreToolUse|PostToolUse|PostCompact|Stop> <hooks.json>
 *   node hook-bridge.mjs run <이벤트> <hooks.json>      OpenCode 플러그인이 부른다. { context, block } 을 낸다
 *   import { openCodePlugin } from ".../hook-bridge.mjs"
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const DEFAULT_TIMEOUT_SEC = 30;
const NODE_COMMAND = /^\s*node\s+"([^"]+)"((?:\s+(?:"[^"]*"|[^\s"&|<>^;]+))*)\s*$/;
// 엔진(dotskills 실행 파일)을 부르는 훅. PATH 가 아니라 설치된 자리에서 찾는다.
const ENGINE_COMMAND = /^\s*dotskills\s+([^"&|<>^;]+)$/;
const HANDLE = /^export (?:const|(?:async )?function) handle\b/m;
/** 훅을 처리할 쪽: rust 또는 js. 환경변수가 `dotskills hook-mode` 로 적은 값보다 앞선다. 정하지 않았으면 js 다. */
export function hookEngine(env = process.env) {
  let mode = env.DOTSKILLS_HOOK_ENGINE;
  if (!mode) try { mode = fs.readFileSync(path.join(dotHome(), "state", "hook-engine"), "utf8"); } catch { /* 정한 적이 없다. */ }
  return mode?.trim() === "rust" ? "rust" : "js";
}
const engineFile = () => process.env.DOTSKILLS_BIN || path.join(dotHome(), "bin", process.platform === "win32" ? "dotskills.exe" : "dotskills");
const dotHome = () => process.env.DOTSKILLS_HOME || path.join(os.homedir(), ".dotskills");
/** 답하지 못하거나 정해진 꼴(isLine)로 답하지 않으면 통과가 아니라 차단으로 보는 훅(hub-workflow-guard). 허브가 없는 폴더와 다시 온 Stop 에서는 다른 훅과 같다. */
const STRICT = /[\\/]on-hub-\w+\.mjs"/;
// 플러그인의 hub-fallback.mjs 에 있는 isLine·hasHub 와 같은 뜻이다. 그 파일이 없어도 막아야 해서 여기에도 둔다.
const LINE = /^\[hub-workflow-guard\/[A-Z_]+\] \S.* \| \S.* \| http:\/\/127\.0\.0\.1:([1-9]\d{0,4})\/#\/\S*$/, isLine = (text) => Number(LINE.exec(text)?.[1]) < 65_536;
const hasHub = (dir) => { try { fs.statSync(path.join(dir, ".dotskills", "hub.sqlite")); return true; } catch (error) { return error.code !== "ENOENT"; } };
const underHub = (dir) => { for (let at = path.resolve(dir || "."), up; ; at = up) { if (hasHub(at)) return at; if ((up = path.dirname(at)) === at) return null; } };
/** 그때의 안내. 글과 포트는 플러그인의 hub-fallback.mjs 가 정하고, 그것마저 못 읽을 때만 여기서 짧게 적는다. */
async function stuck(plugin, { cwd = ".", port, locale, tool_name: name, tool_input: input }) {
  const root = underHub(cwd), file = textOf(input?.file_path);
  let block;
  try {
    const { failureLine, linkOf } = await import(pathToFileURL(path.join(plugin, "scripts", "hub-fallback.mjs")).href);
    block = failureLine("unreadable", { ...(root && name ? linkOf([{ name, input }], cwd, { root, port }) : { root, port }), locale });
  } catch {
    const at = [file && underHub(path.dirname(path.resolve(cwd, file))) !== root ? undefined : port, Number(process.env.DOTSKILLS_HUB_PORT)].find((value) => Number.isInteger(value) && value > 0 && value < 65536) ?? 4317;
    block = `[hub-workflow-guard/UNREADABLE] hub-workflow-guard did not answer. | dotskills doctor | http://127.0.0.1:${at}/#/board`;
  }
  return { context: "", block };
}
const mustAnswer = ({ command }, { cwd, stop_hook_active: again }) => STRICT.test(command) && !again && process.env.GUARD_OFF !== "1" && underHub(cwd);
const words = (text) => [...text.matchAll(/"([^"]*)"|(\S+)/g)].map(([, quoted, bare]) => quoted ?? bare);

export const timeoutOf = ({ timeout }) => (Number.isFinite(timeout) && timeout > 0 ? timeout : DEFAULT_TIMEOUT_SEC);

/**
 * 한 이벤트의 묶음에서 명령을 돌리는 훅만 남긴다. prompt·http 훅과 형식이 다른 값은 Claude 밖에서 돌릴 수 없어 skipped 에 이유를 적는다.
 * @returns {{groups:{matcher?:string, hooks:object[]}[], skipped:string[]}}
 */
export function commandGroups(value) {
  if (!Array.isArray(value)) return { groups: [], skipped: ["배열이 아님"] };
  const skipped = [];
  const groups = value.flatMap((group) => {
    if (!Array.isArray(group?.hooks) || (group.matcher != null && typeof group.matcher !== "string")) { skipped.push("묶음 형식이 다름"); return []; }
    const hooks = group.hooks.filter((hook) => {
      const ours = (hook?.type ?? "command") === "command" && typeof hook?.command === "string" && hook.command.trim() !== "";
      if (!ours) skipped.push(hook?.type && hook.type !== "command" ? `type: ${hook.type}` : "command 가 없음");
      return ours;
    });
    return hooks.length ? [{ ...(group.matcher && { matcher: group.matcher }), hooks }] : [];
  });
  return { groups, skipped };
}

/** hooks.json 과, 우리 플러그인이 세션 시작만 따로 둔 session-start.json 을 합친 { 이벤트: 묶음들 }. */
export function readHooks(hooksFile) {
  const read = (file) => JSON.parse(fs.readFileSync(file, "utf8")).hooks ?? {}, start = path.join(path.dirname(hooksFile), "session-start.json");
  if (!fs.existsSync(start)) return read(hooksFile);
  return { ...(hooksFile !== start && fs.existsSync(hooksFile) && read(hooksFile)), ...read(start) };
}

const modules = new Map();
/** handle 을 내보내는 훅 파일이면 그 모듈, 아니면 null. 남의 파일은 글만 읽고 불러오지 않는다. */
function moduleOf(file) {
  if (!modules.has(file)) modules.set(file, (async () => (HANDLE.test(fs.readFileSync(file, "utf8")) ? import(pathToFileURL(file).href) : null))().catch(() => null));
  return modules.get(file);
}

function runProcess(file, args, options, hook, payload) {
  return new Promise((resolve) => {
    const child = args ? spawn(file, args, options) : spawn(file, { ...options, shell: true });
    let stdout = "", stderr = "";
    const timer = setTimeout(() => { child.kill(); resolve({}); }, timeoutOf(hook) * 1000);
    const finish = (result) => { clearTimeout(timer); resolve(result); };
    child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    child.stdin.on("error", () => {});
    child.on("error", () => finish({}));
    child.on("close", (code) => finish({ code, stdout: stdout.trim(), stderr: stderr.trim() }));
    child.stdin.end(JSON.stringify(payload));
  });
}

/** 엔진을 떼어 내 띄우고 기다리지 않는다. */
function startEngine(args) {
  const env = process.env;
  if (env.DUALTRACK_CODEX === "1" || (args[0] === "tmp-clean" && env.DOTSKILLS_TMP_CLEAN === "0")) return;
  const bin = engineFile();
  if (!fs.statSync(bin).isFile()) return;
  const script = /\.[cm]?js$/i.test(bin);
  const child = spawn(script ? process.execPath : bin, [...(script ? [bin] : []), ...args], { detached: true, stdio: "ignore", windowsHide: true });
  child.on("error", () => {});
  child.unref();
}

async function runHook({ command, ...hook }, root, payload, briefed) {
  const line = command.replaceAll("${CLAUDE_PLUGIN_ROOT}", root), direct = NODE_COMMAND.exec(line), engine = ENGINE_COMMAND.exec(line);
  if (engine) { startEngine(words(engine[1])); return {}; }
  const args = direct ? words(direct[2]) : [], own = direct && await moduleOf(direct[1]);
  if (own) {
    // shortcut: 동기로 도는 처리기는 여기서 끊지 못하고 호스트의 시간 상한이 끊는다. 처리기가 오래 막는 일이 생기면 worker_threads 로 옮긴다.
    let timer;
    const late = new Promise((resolve) => { timer = setTimeout(resolve, timeoutOf(hook) * 1000); });
    try { return { output: await Promise.race([own.handle(payload, { args, briefed }), late]) }; } finally { clearTimeout(timer); }
  }
  const options = { stdio: "pipe", windowsHide: true, env: { ...process.env, CLAUDE_PLUGIN_ROOT: root, DOTSKILLS_HOOK_BRIDGE: "1" } };
  // 셸을 거치면 시간이 지나 끊을 때 셸만 죽고 훅은 남는다. node 한 줄이면 바로 띄운다.
  return direct ? runProcess(process.execPath, [direct[1], ...args], options, hook, payload) : runProcess(line, null, options, hook, payload);
}

/** 훅 하나의 출력을 { context, block } 으로 읽는다. 종료 코드 2 는 stderr 를 사유로 막는다는 뜻이다. */
function interpret({ code, stdout = "", stderr, output }) {
  if (output === undefined) {
    if (code === 2) return { block: stderr || "훅이 막았습니다." };
    if (code !== 0) return {};
    try { output = JSON.parse(stdout); } catch { return { context: stdout }; }
  }
  if (!output || typeof output !== "object") return {};
  const specific = output.hookSpecificOutput ?? {};
  if (output.decision === "block") return { block: output.reason || "훅이 막았습니다." };
  if (specific.permissionDecision === "deny") return { block: specific.permissionDecisionReason || "훅이 막았습니다." };
  return { context: specific.additionalContext };
}

const matches = (matcher, tool) => {
  if (!matcher || matcher === "*") return true;
  try { return new RegExp(`^(?:${matcher})$`).test(tool ?? ""); } catch { return false; }
};

const NOTHING = { context: "", block: "" };

// ── 다섯 호스트의 공통 계약 ─────────────────────────────────
// 엔진의 짝은 engine/src/hook/{normalize,render}.rs 이고, 둘은 tests/hook-golden-contract.json 하나로 맞춘다.

const TOOL_NAMES = {
  claude: {}, codex: {},
  antigravity: { write_file: "Write", edit_file: "Edit", run_command: "Bash", write_to_file: "Write", replace_file_content: "Edit", multi_replace_file_content: "MultiEdit" },
  opencode: { bash: "Bash", powershell: "PowerShell", edit: "Edit", multiedit: "MultiEdit", write: "Write", task: "Task" },
  grok: {
    run_terminal_command: "Bash", run_terminal_cmd: "Bash", Shell: "Bash", spawn_subagent: "Task",
    search_replace: "Edit", hashline_edit: "Edit", StrReplace: "Edit", write: "Write", EditNotebook: "NotebookEdit",
    read_file: "Read", hashline_read: "Read", grep: "Grep", hashline_grep: "Grep", list_dir: "LS", web_fetch: "WebFetch", web_search: "WebSearch",
  },
};
const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const textOf = (value) => (typeof value === "string" && value.trim() ? value : undefined);
const firstText = (...values) => values.map(textOf).find(Boolean);

/** 도구 입력에서 경로·명령·내용의 칸 이름을 Claude 의 것으로 맞춘다. */
function toolInput(host, args) {
  if (!isObject(args) || !(host in TOOL_NAMES)) return args;
  const added = {
    antigravity: () => ({ command: args.CommandLine, file_path: args.TargetFile ?? args.Path }),
    opencode: () => ({ file_path: args.filePath }),
    grok: () => ({ file_path: args.file_path ?? args.filePath ?? args.path ?? args.target_notebook, content: args.content ?? args.contents }),
  }[host]?.() ?? {};
  const { filePath, ...rest } = args;
  return { ...(host === "opencode" ? rest : args), ...Object.fromEntries(Object.entries(added).filter(([, value]) => value != null && value !== "")) };
}

/**
 * 호스트마다 다른 훅 입력을 NormalizedHookEvent 하나로 바꾼다. 입력의 글만 보고 정하며 환경변수와 디스크는 보지 않는다. 없는 칸은 뺀다.
 * @returns {{host:string, event:string, session_id?:string, agent_id?:string, parent_session_ids?:string[], cwd?:string, source?:string, tool_name?:string, tool_input?:any, invocation?:number}|null} 객체가 아니면 null
 */
export function normalizeHookEvent(host, event, input) {
  if (!isObject(input)) return null;
  const parents = [input.parent_session_ids ?? []].flat().filter(textOf), said = textOf(input.source);
  const source = event !== "SessionStart" ? said : host === "grok" ? (said === "load" ? "resume" : "startup") : ["antigravity", "opencode"].includes(host) ? said ?? "startup" : said;
  const call = isObject(input.toolCall) ? { name: input.toolCall.name, args: input.toolCall.args } : { name: input.tool_name ?? input.toolName ?? input.tool, args: input.tool_input ?? input.toolInput ?? input.input ?? input.args };
  const isTool = ["PreToolUse", "PostToolUse"].includes(event) && typeof call.name === "string", names = TOOL_NAMES[host] ?? {};
  const fields = {
    host, event,
    session_id: firstText(input.session_id, input.sessionId, input.sessionID, input.conversationId),
    agent_id: firstText(input.agent_id, input.agentId),
    parent_session_ids: parents.length ? parents : undefined,
    cwd: firstText(input.cwd, input.workspaceRoot, input.workspacePaths?.[0]),
    source,
    ...(isTool && { tool_name: Object.hasOwn(names, call.name) ? names[call.name] : call.name, tool_input: toolInput(host, call.args ?? {}) }),
    invocation: event === "PreInvocation" && input.invocationNum > 0 ? input.invocationNum : undefined,
  };
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
}

/** 훅 파일에 주는 입력. 훅은 Claude 의 칸 이름만 안다. */
const payloadOf = ({ host, event, invocation, ...payload }) => payload;
/** 공통 계약에는 없지만 허브 훅이 호스트에게서 그대로 받는 칸. */
const hubFields = (input) => ({ port: input?.port, issueId: input?.issueId ?? input?.issue_id });

/** 답을 그 호스트의 출력 꼴로 적는다. 모르는 칸을 넣으면 출력 전체를 버리는 호스트가 있고, allow 를 적으면 사용자 승인을 건너뛴다. */
export function renderHookAnswer(host, event, { context = "", block = "" }) {
  if (host === "opencode") return { context, block };
  const text = [context, block].filter(Boolean).join("\n\n");
  if (host === "antigravity") {
    if (event === "PreToolUse") return block ? { decision: "deny", reason: block } : {};
    return text && event !== "PostToolUse" ? { injectSteps: [{ systemMessage: { systemMessage: text } }] } : {};
  }
  // Grok 은 세션 시작에 낸 글을 버린다.
  if (!text || (host === "grok" && event === "SessionStart")) return {};
  return { hookSpecificOutput: { hookEventName: event, ...(event === "PreToolUse" && block ? { permissionDecision: "deny", permissionDecisionReason: block } : { additionalContext: text }) } };
}
const hooksFor = (groups, tool) => groups.filter((group) => matches(group.matcher, tool)).flatMap((group) => group.hooks);

/** 그 이벤트의 훅을 모두 돌려 { context, block } 하나로 합친다. 읽지 못하거나 실패하면 빈 글이다. input 이 null 이면 깨진 것이라 STRICT 훅에만 그대로 넘긴다. */
export async function runHooks(hooksFile, event, input, { briefed = false } = {}) {
  let groups;
  try { ({ groups } = commandGroups(readHooks(hooksFile)[event] ?? [])); } catch { return NOTHING; }
  const root = path.dirname(path.dirname(hooksFile)), payload = input && { ...input, hook_event_name: event };
  const hooks = input ? hooksFor(groups, input.tool_name) : groups.flatMap((group) => group.hooks).filter(({ command }) => STRICT.test(command));
  // 하나가 던져도 나머지 결과는 살린다.
  const results = await Promise.all(hooks.map(async (hook) => {
    const result = await runHook(hook, root, payload, briefed).catch(() => ({}));
    if (result.output === undefined && result.code !== 0 && result.code !== 2 && mustAnswer(hook, payload ?? {})) return stuck(root, payload ?? {});
    const said = interpret(result);
    return said.block && STRICT.test(hook.command) && !isLine(said.block) ? stuck(root, payload ?? {}) : said;
  }));
  const join = (key) => results.map((result) => result[key]).filter((text) => typeof text === "string" && text.trim()).join("\n\n");
  return { context: join("context"), block: join("block") };
}

// ── Claude·Codex 의 세션 시작 ───────────────────────────────

/** 세션 시작 훅을 hooks/session-start.json 에 둔 플러그인. 글은 이 순서로 싣는다. */
export const SESSION_PLUGINS = ["project-journal", "verify-harness", "gortex", "maintenance"];
// Claude 는 훅이 낸 글을, Grok 은 additionalContext 를 10,000자에서 자른다.
const CONTEXT_CHARS = 9_800;
/** 상한을 넘으면 마지막 줄 끝까지의 길이. */
const cutAt = (text) => (text.length <= CONTEXT_CHARS ? text.length : text.lastIndexOf("\n", CONTEXT_CHARS - 1) + 1 || CONTEXT_CHARS);

// project-journal 이 맨 앞에 싣는 허브 브리프(engine/src/hub/brief.rs 의 compact). 체크포인트와 본문이 각각 JSON 한 줄이라 줄 끝에서 자르면 목표까지 사라진다.
const BRIEF = /^(\[HUB-OVER-SUMMARY\][^\n]*\nbrief_hash: [a-f0-9]{64}\n(?:[^\n{][^\n]*\n)*?)(?:Latest Checkpoint:\n(\{[^\n]*\})\n)?(\{[^\n]*\})(?=\n|$)/;
const ISSUE_CORE = ["id", "title", "goal", "status", "priority", "owns", "verifyCmd"], RULE_CORE = ["id", "kind", "title", "body"];
const pick = (from, keys) => Object.fromEntries(keys.filter((key) => from?.[key] !== undefined).map((key) => [key, from[key]]));

/** 긴 글은 처음과 끝을 남겨 가운데를, 긴 목록은 뒤를 줄이고 줄인 자리를 적는다. */
function clip(value, chars, items) {
  if (typeof value === "string" && value.length > chars) {
    const half = Math.floor(chars / 2);
    const split = (i) => value.charCodeAt(i) >= 0xdc00 && value.charCodeAt(i) <= 0xdfff;
    const left = half - Number(split(half)), right = value.length - half + Number(split(value.length - half));
    return `${value.slice(0, left)} …(${right - left} characters cut)… ${value.slice(right)}`;
  }
  if (Array.isArray(value)) return [...value.slice(0, items).map((item) => clip(item, chars, items)), ...(value.length > items ? [`…(${value.length - items} more)`] : [])];
  return isObject(value) ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, clip(item, chars, items)])) : value;
}

/**
 * 브리프를 room 글자 안에 다시 적는다. 덜 중요한 것부터 덜어 내고 목표·제약·체크포인트는 끝까지 남긴다.
 * 줄였다는 사실과 원문을 읽는 명령을 함께 적고, 남은 두 줄은 여전히 온전한 JSON 이다.
 */
function shrinkBrief([, head, checkpointLine, body], room) {
  const doc = JSON.parse(body), checkpoint = checkpointLine && JSON.parse(checkpointLine);
  const isRule = (node) => node?.kind === "Constraint" || node?.kind === "Invariant", rules = (doc.nodes ?? []).filter(isRule).map((node) => pick(node, RULE_CORE));
  const id = /^[\w-]{1,64}$/.test(doc.issue?.id) ? ` ${doc.issue.id}` : "";
  let saved = checkpoint;
  const render = () => {
    const missing = rules.length - (doc.nodes ?? []).filter(isRule).length;
    const note = `Shortened to fit the host limit${missing ? `; ${missing} of ${rules.length} constraints are missing here` : ""}. Before acting, read the whole brief: \`dotskills hub brief${id}\`.`;
    return `${head}${note}\n${saved ? `Latest Checkpoint:\n${JSON.stringify(saved)}\n` : ""}${JSON.stringify(doc)}`;
  };
  const active = doc.active_owns;
  let core, paths = null; // 줄이기 전의 issue 와, 글자 수만 맞춘 issue.owns
  const shortenIssue = (chars, items) => () => {
    core ??= doc.issue;
    if (JSON.stringify(core ?? null).length <= room / 2) return;
    if (Array.isArray(core.owns)) paths = clip(core.owns, chars, Infinity);
    doc.issue = clip(core, chars, items);
  };
  /** 나머지를 정한 뒤 남은 자리에 들어가는 만큼 owns 를 되살린다. 다 들어가지 않을 때만 남은 수를 적는다. */
  const restore = (target, key, list) => {
    const fits = (count) => { target[key] = clip(list, Infinity, count); return render().length <= room; };
    let low = 0, high = list.length;
    if (fits(high)) return;
    while (low + 1 < high) { const middle = (low + high) >> 1; if (fits(middle)) low = middle; else high = middle; }
    fits(low);
  };
  const fill = () => {
    if (Array.isArray(active) && doc.active_owns !== active) restore(doc, "active_owns", active);
    if (paths) restore(doc.issue, "owns", paths);
    return render();
  };
  const steps = [
    () => { for (const key of Object.keys(doc)) if (!["issue", "nodes", "spec", "active_owns"].includes(key)) delete doc[key]; },
    () => { saved = clip(checkpoint, 1000, 20); },
    () => { delete doc.spec; if (Array.isArray(active)) doc.active_owns = clip(active, Infinity, 0); doc.nodes = rules; },
    () => { doc.issue = pick(doc.issue, ISSUE_CORE); },
    ...[1200, 500, 200].map((chars) => () => { doc.nodes = clip(rules, chars, Infinity); saved = clip(checkpoint, chars, 10); }),
    // 목표를 더 줄여 경로가 모두 들어가면 그렇게 하고, 그래도 넘칠 때만 경로를 줄인다.
    ...[1.25, 2, 4].map((part) => shortenIssue(Math.floor(room / part), Infinity)),
    ...[1.25, 2, 4, 16].map((part) => shortenIssue(Math.floor(room / part), 10)),
  ];
  for (const step of steps) {
    step();
    if (render().length <= room) return fill();
  }
  while (doc.nodes.length && render().length > room) doc.nodes.pop();
  if (render().length > room) saved = pick(saved, ["headSha", "createdAt"]);
  return fill();
}

/**
 * 결정 목록(ours)과 플러그인들의 글(theirs)을 상한 안에서 잇는다. used 는 엔진이 앞에 붙일 결정 목록의 길이다.
 * 브리프가 없으면 전처럼 마지막 줄 끝에서 자른다.
 */
export function fitSessionStart(ours, theirs, used = 0) {
  const all = [ours, theirs].filter(Boolean).join("\n\n"), brief = BRIEF.exec(theirs), taken = used || ours.length;
  if (!brief || (used ? used + 2 : 0) + all.length <= CONTEXT_CHARS) return all.slice(0, cutAt(all)).trim();
  const lines = (text, limit) => (text.length <= limit ? text : text.slice(0, Math.max(0, text.lastIndexOf("\n", limit)))).trim();
  // 결정 목록이 아무리 길어도 절반은 브리프의 몫이다.
  const room = Math.max(CONTEXT_CHARS - (taken && taken + 2), CONTEXT_CHARS / 2);
  let fitted = theirs;
  if (brief[0].length > room) try { fitted = shrinkBrief(brief, room) + theirs.slice(brief[0].length); } catch { /* 본문이 JSON 이 아니면 줄 끝에서 자른다. */ }
  fitted = lines(fitted, room);
  return [lines(ours, CONTEXT_CHARS - fitted.length - 2), fitted].filter(Boolean).join("\n\n");
}

const HOST_PLUGINS = {
  /** 스킬 폴더의 사본 가운데 사용자가 Claude 에서 끄지 않은 것. */
  claude(skills) {
    let enabled = {};
    try { enabled = JSON.parse(fs.readFileSync(path.join(path.dirname(skills), "settings.json"), "utf8")).enabledPlugins ?? {}; } catch { /* 설정이 없으면 모두 켠 것이다. */ }
    return SESSION_PLUGINS.filter((name) => enabled[`${name}@skills-dir`] !== false).map((name) => path.join(skills, name));
  },
  /** 그 홈에 켜 둔 플러그인의 가장 새 판. */
  codex(home) {
    const cache = path.join(home, "plugins", "cache", "dotskills");
    let config = "";
    try { config = fs.readFileSync(path.join(home, "config.toml"), "utf8"); } catch { /* 설정이 없으면 켠 것이 없다. */ }
    // enabled 줄이 없으면 켠 것이다. 설치기(codex-homes.mjs)도 이렇게 읽는다.
    const enabled = (name) => {
      const section = new RegExp(`^[ \\t]*\\[plugins\\.["']${name}@dotskills["']\\][^\\n]*(?:\\n(?![ \\t]*\\[)[^\\n]*)*`, "m").exec(config)?.[0];
      return section !== undefined && !/^[ \t]*enabled[ \t]*=[ \t]*false/m.test(section);
    };
    return SESSION_PLUGINS.filter(enabled).flatMap((name) => {
      const dir = path.join(cache, name), versions = fs.existsSync(dir) ? fs.readdirSync(dir).sort((a, b) => a.localeCompare(b, "en", { numeric: true })) : [];
      return versions.length ? [path.join(dir, versions.at(-1))] : [];
    });
  },
};

/** 깨진 입력에 낼 답. 막을 훅이 없으면 호스트마다 할 말이 없을 때와 같다. */
function unread(host, event, answer) {
  if (host === "run") return answer;
  if (!answer.block) return {};
  return event === "Stop" ? { decision: host === "antigravity" ? "continue" : "block", reason: answer.block } : renderHookAnswer(host, event, answer);
}

/** 결정 요약과 여러 플러그인의 세션 시작 훅을 이 프로세스 하나에서 돌려 한 글로 낸다. */
async function sessionStart(host, where, { dotskills_context_used: used, ...input }, { byEngine = false } = {}) {
  // Grok 은 ~/.claude/settings.json 의 훅도 돌린다. 거기서 낸 글은 버려지고, 같은 일은 grok 쪽 등록이 한다.
  const call = normalizeHookEvent(host, "SessionStart", input);
  if (process.env.GROK_HOOK_EVENT || !call) return {};
  const decisions = path.join(dotHome(), "decision-memory", "hooks", "hooks.json"), briefed = byEngine || fs.existsSync(decisions);
  const files = HOST_PLUGINS[host](where).map((dir) => path.join(dir, "hooks", "session-start.json")).filter((file) => fs.existsSync(file));
  const results = await Promise.all([...(briefed && !byEngine ? [decisions] : []), ...files].map((file) => runHooks(file, "SessionStart", { ...input, ...payloadOf(call) }, { briefed })));
  const texts = results.map(({ context }) => context), ours = briefed && !byEngine ? texts.shift() : "";
  return renderHookAnswer(host, "SessionStart", { context: fitSessionStart(ours, texts.filter(Boolean).join("\n\n"), byEngine && used > 0 ? used : 0) });
}

// ── Antigravity ─────────────────────────────────────────────

/** transcript 의 마지막 모델 답. 없으면 빈 글. */
function lastAnswer(file) {
  try {
    const lines = fs.readFileSync(file, "utf8").split("\n");
    for (let i = lines.length - 1; i >= 0; i--) {
      let entry;
      try { entry = JSON.parse(lines[i]); } catch { continue; }
      if (entry?.type === "USER_INPUT") break;
      if (entry?.type === "PLANNER_RESPONSE" && typeof entry.content === "string" && entry.content.trim()) return entry.content;
    }
  } catch { /* 없으면 빈 글 */ }
  return "";
}

/** Antigravity 의 입력을 받아 그 이벤트의 출력을 돌려준다. 할 말이 없으면 {} 다. 모르는 칸을 넣으면 출력 전체가 버려진다. */
export async function antigravity(event, hooksFile, input) {
  const base = { ...payloadOf(normalizeHookEvent("antigravity", event, input) ?? {}), ...hubFields(input) }, pending = pendingContext(base, hooksFile);
  const answer = (value) => renderHookAnswer("antigravity", event, value);
  if (event === "SessionStart") return answer(await runHooks(hooksFile, "SessionStart", base));
  if (event === "PreInvocation") {
    // 모델을 부를 때마다 온다. 0(값이 0 이면 칸이 빠진다)이 사용자 발화 뒤의 첫 호출이다.
    const saved = await pending.take();
    if (input.invocationNum) return answer({ context: saved.join("\n\n") });
    const { context, block } = await runHooks(hooksFile, "UserPromptSubmit", { ...base, prompt: input.lastUserInput ?? "" });
    return answer({ context: [...saved, context].filter(Boolean).join("\n\n"), block });
  }
  if (event === "PreToolUse") {
    const { context, block } = await runHooks(hooksFile, "PreToolUse", base);
    // 이 자리에는 글을 실을 칸이 없다. 적어 두었다가 도구 결과를 받아 모델을 다시 부를 때(PreInvocation) 싣는다.
    if (!block) pending.add([context]);
    return answer({ context, block });
  }
  if (event === "Stop") {
    // 오류나 사용자 중단으로 끝난 것은 이어서 시키지 않는다.
    if (input.terminationReason && input.terminationReason !== "NO_TOOL_CALL") return {};
    const { block } = await runHooks(hooksFile, "Stop", { ...base, stop_hook_active: input.continuationActive === true, transcript_path: input.transcriptPath, last_assistant_message: lastAnswer(input.transcriptPath) });
    return block ? { decision: "continue", reason: block } : {};
  }
  return {};
}

// ── Grok CLI ────────────────────────────────────────────────

/** 엔진 훅이 runtime.db 에 적어 둔 글을 꺼내면서 지운다. DB 가 없으면 열지 않고, 읽지 못하면 없는 것으로 본다. */
async function takeFromEngine(name) {
  const file = path.join(dotHome(), "state", "runtime.db");
  if (!fs.existsSync(file)) return [];
  const { emitWarning } = process;
  let db;
  try {
    process.emitWarning = (warning, ...rest) => String(warning).includes("SQLite is an experimental feature") || emitWarning.call(process, warning, ...rest);
    const { DatabaseSync } = await import("node:sqlite");
    db = new DatabaseSync(file);
    db.exec("PRAGMA busy_timeout=3000");
    const where = "namespace='hook-pending' AND key=? AND (expires_at IS NULL OR expires_at>unixepoch())";
    // 전할 것이 없을 때는 쓰기 잠금을 잡지 않는다.
    if (!db.prepare(`SELECT 1 FROM kv_state WHERE ${where}`).get(name)) return [];
    const row = db.prepare(`DELETE FROM kv_state WHERE ${where} RETURNING value`).get(name), value = JSON.parse(row?.value ?? "[]");
    return Array.isArray(value) ? value : [];
  } catch { return []; } finally { db?.close(); process.emitWarning = emitWarning; }
}

/**
 * 아직 모델에게 전하지 못한 글들(Grok, Antigravity). 폴더 이름은 엔진이 청소하는 이름 그대로 함께 쓴다. 세션·하위 에이전트·플러그인마다 파일 하나다.
 * 엔진 훅은 같은 이름으로 state/runtime.db 에 적는다. 엔진에서 JS 로 되돌려도 글을 잃지 않도록 꺼낼 때 둘을 함께 본다.
 * 이름이 세션의 해시로 시작해, 오래된 것을 치우는 쪽(엔진과 decision-memory 의 state-cleanup.mjs)이 아직 쓰는 세션의 것을 알아본다.
 */
function pendingContext({ session_id: session, agent_id: agent = "" }, hooksFile) {
  const dir = path.join(dotHome(), "state", "grok-context");
  const hash = (text, length) => createHash("sha256").update(text).digest("hex").slice(0, length);
  const name = `${hash(String(session), 16)}.${hash(JSON.stringify([session, agent, hooksFile]), 24)}`, file = path.join(dir, `${name}.json`);
  const read = (from) => { try { const value = JSON.parse(fs.readFileSync(from, "utf8")); return Array.isArray(value) ? value : []; } catch { return []; } };
  return {
    add(blocks) {
      const next = [...new Set([...read(file), ...blocks.filter(Boolean)])], temp = `${file}.${process.pid}.tmp`;
      if (!session || !next.length) return;
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(temp, JSON.stringify(next));
      fs.renameSync(temp, file);
    },
    /** 꺼내면서 지운다. 도구 여러 개가 함께 끝나도 이름을 먼저 바꾼 하나만 가져간다. */
    async take() {
      const taken = `${file}.${process.pid}.taken`, saved = await takeFromEngine(name);
      try { fs.renameSync(file, taken); } catch { return saved; }
      try { return [...new Set([...read(taken), ...saved])]; } finally { fs.rmSync(taken, { force: true }); }
    },
  };
}

/**
 * Grok 의 입력을 받아 그 이벤트의 출력을 돌려준다.
 * Grok 은 SessionStart·UserPromptSubmit·PostCompact 가 낸 글을 버린다. 적어 두었다가 바로 다음 도구 결과(PostToolUse)에 붙인다.
 */
export async function grok(event, hooksFile, input) {
  const base = { ...payloadOf(normalizeHookEvent("grok", event, input) ?? {}), ...hubFields(input) }, pending = pendingContext(base, hooksFile), answer = (value) => renderHookAnswer("grok", event, value);
  if (event === "SessionStart" || event === "PostCompact") {
    const { context, block } = await runHooks(hooksFile, event, base);
    pending.add([context, block]);
    return {};
  }
  if (event === "UserPromptSubmit") {
    const { context, block } = await runHooks(hooksFile, event, { ...base, prompt: input.prompt ?? "" });
    if (block) return { decision: "block", reason: block };
    pending.add([context]);
    return {};
  }
  if (event === "PreToolUse") {
    return answer(await runHooks(hooksFile, event, base));
  }
  if (event === "PostToolUse") {
    const all = (await pending.take()).join("\n\n");
    // 한 번에 다 못 전하면 줄 끝에서 자르고, 나머지는 그다음 도구 결과에 붙인다.
    const cut = cutAt(all);
    const text = all.slice(0, cut).trim();
    pending.add([all.slice(cut).trim()]);
    return answer({ context: text });
  }
  if (event === "Stop") {
    // 세션이 끝날 때도 한 번 더 온다. 그때는 이어서 시킬 수 없다.
    if (input.reason && input.reason !== "end_turn") return {};
    const { block } = await runHooks(hooksFile, event, { ...base, stop_hook_active: (input.stop_hook_active ?? input.stopHookActive) === true, transcript_path: firstText(input.transcript_path, input.transcriptPath), last_assistant_message: input.last_assistant_message ?? input.lastAssistantMessage ?? "" });
    return block ? { decision: "block", reason: block } : {};
  }
  return {};
}

// ── OpenCode ────────────────────────────────────────────────

const NOTE = "[dotskills 훅 — 사용자가 쓴 글이 아님]";
const NOTED = /\n\n\[dotskills [^\]\n]*사용자가 쓴 글이 아님\]\n/;
/** 4순위 판단(jev)이 띄운 CLI 안이다. 여기서 자문 훅이 일하면 판단이 다시 판단을 부른다. 도구를 막는 필수 가드(PreToolUse)만 돈다. 훅 파일들도 같은 변수를 스스로 본다. */
const hooksSkipped = (event) => event !== "PreToolUse" && (process.env.DOTSKILLS_SKIP_HOOKS === "1" ||
  (event === "SessionStart" && ["minimal","isolated"].includes(process.env.DOTSKILLS_PROFILE)));
const AUTOMATIC = /^\s*\[[^\]\n]*사용자가 쓴 글이 아님\]/;
/** 엔진이 대신 처리할 줄 아는 것. 결정 기억의 두 이벤트뿐이고, 다른 플러그인의 가드는 언제나 JS 로 돈다. */
const byEngine = (event, hooksFile) => ["SessionStart", "PreToolUse"].includes(event) && path.basename(path.dirname(path.dirname(hooksFile))) === "decision-memory" && hookEngine() === "rust";
// 사용자가 다시 말하기 전까지 한 세션을 이어서 시키는 상한.
const MAX_CONTINUES = 2;
const MAX_SESSIONS = 500;

/** 사용자가 마지막으로 말한 뒤에 부른 도구들. 이 다리가 이어서 시킨 글은 사용자의 말이 아니다. */
function turnWork(messages) {
  const parts = (message) => (Array.isArray(message?.content) ? message.content : Array.isArray(message?.parts) ? message.parts : []);
  const said = (message) => textOf(message?.text) ?? textOf(message?.content) ?? parts(message).map((part) => part?.text ?? "").join("\n");
  const start = messages.findLastIndex((message) => message?.type === "user" && !AUTOMATIC.test(said(message)));
  return messages.slice(start + 1).flatMap(parts).filter((part) => part?.type === "tool").map((part) => {
    const { tool_name, tool_input } = normalizeHookEvent("opencode", "PreToolUse", { tool: part.name ?? part.tool, input: part.state?.input ?? part.input }) ?? {};
    return { name: tool_name, input: tool_input };
  });
}

/**
 * OpenCode 플러그인. 서버(Bun) 안에서 돌기 때문에 훅은 node 한 프로세스에 모아 비동기로 돌리고, 어떤 실패도 서버를 막지 않는다.
 * 볼 필요가 없는 호출은 디스크도 프로세스도 쓰지 않고 넘긴다. 훅 파일이 wants(input) 를 내보내면 그 답까지 본다.
 */
export function openCodePlugin({ id, hooksFile }) {
  const root = path.dirname(path.dirname(hooksFile)), groupsOf = new Map();
  let hooks = {};
  try { hooks = readHooks(hooksFile); } catch { /* 읽지 못하면 돌릴 훅이 없다. */ }
  const wanted = async ({ command }, payload) => {
    const direct = NODE_COMMAND.exec(command.replaceAll("${CLAUDE_PLUGIN_ROOT}", root)), own = direct && await moduleOf(direct[1]);
    return !own?.wants || own.wants(payload);
  };
  const run = async (event, input) => {
    if (hooksSkipped(event)) return NOTHING;
    if (!groupsOf.has(event)) groupsOf.set(event, commandGroups(hooks[event] ?? []).groups);
    const matching = hooksFor(groupsOf.get(event), input.tool_name), payload = { ...input, hook_event_name: event };
    if (!(await Promise.all(matching.map((hook) => wanted(hook, payload)))).some(Boolean)) return NOTHING;
    const options = { stdio: "pipe", windowsHide: true, env: process.env }, limit = { timeout: 5 + Math.max(...matching.map(timeoutOf)) };
    if (byEngine(event, hooksFile)) {
      // 엔진이 없거나 죽거나 못 읽을 답을 내면 아래의 JS 로 다시 돌린다.
      const { code, stdout } = await runProcess(engineFile(), ["hook", event, "--host", "opencode", "--target", hooksFile], options, limit, input);
      if (code === 0) try { return { ...NOTHING, ...JSON.parse(stdout) }; } catch { /* JS 로 */ }
    }
    const { stdout } = await runProcess("node", [fileURLToPath(import.meta.url), "run", event, hooksFile], options, limit, input);
    try { return { ...NOTHING, ...JSON.parse(stdout) }; } catch { return matching.some((hook) => mustAnswer(hook, payload)) ? stuck(path.dirname(path.dirname(hooksFile)), payload) : NOTHING; }
  };
  return {
    id,
    async setup(ctx) {
      if (hooksSkipped() && !["decision-memory","verify-harness","privkey-guard","hub-workflow-guard","worktree-safety"].includes(path.basename(path.dirname(path.dirname(hooksFile))))) return undefined;
      const controller = new AbortController(), registered = [], sessions = new Map();
      const here = ctx.location?.directory;
      const stateOf = (sessionID) => {
        if (!sessions.has(sessionID)) {
          if (sessions.size >= MAX_SESSIONS) sessions.delete(sessions.keys().next().value);
          sessions.set(sessionID, { started: false, pinned: "", continues: 0, lastId: null, advice: new Map() });
        }
        return sessions.get(sessionID);
      };
      /** 호출의 식별자. 옛 판은 callID 로 준다. 없으면 어느 결과에 붙일지 알 수 없어 알림을 싣지 않는다. */
      const callOf = (event) => event?.id ?? event?.callID;
      const lookup = async (sessionID) => {
        const session = await ctx.session.get({ sessionID }).catch(() => null);
        return { session, base: { session_id: sessionID, cwd: session?.location?.directory ?? here, ...hubFields(session) } };
      };
      const hook = async (target, name, handle) => {
        try { registered.push(await target.hook(name, handle)); } catch { /* 이 이벤트가 없는 판이면 나머지만 쓴다. */ }
      };

      await hook(ctx.session, "prompt", async (event) => {
        try {
          const text = event?.prompt?.text, sessionID = event?.sessionID;
          if (typeof text !== "string" || !sessionID || AUTOMATIC.test(text)) return;
          const state = stateOf(sessionID), { session, base } = await lookup(sessionID);
          state.continues = 0;
          state.advice.clear(); // 끝나지 못한 호출의 알림이 남지 않게 한다.
          // 다른 플러그인이 뒤에 붙인 글은 사용자의 말이 아니다.
          const prompt = text.split(NOTED)[0], blocks = [];
          if (!state.started) {
            state.started = true;
            blocks.push((await run("SessionStart", { ...base, source: "startup" })).context);
          }
          const answer = await run("UserPromptSubmit", { ...base, prompt, ...(session?.parentID && { agent_id: sessionID }) });
          blocks.push(answer.context, answer.block);
          const added = blocks.filter(Boolean).join("\n\n");
          if (added && event.prompt.text === text) event.prompt.text = `${text}\n\n${NOTE}\n${added}`;
        } catch { /* 원문을 그대로 보낸다. */ }
      });

      await hook(ctx.tool ?? {}, "execute.before", async (event) => {
        let block = "";
        try {
          let context;
          const { session, base } = await lookup(event.sessionID);
          ({ context, block } = await run("PreToolUse", { ...hubFields({ ...session, ...event }), ...payloadOf(normalizeHookEvent("opencode", "PreToolUse", {
            ...base, ...(session?.parentID && { parent_session_ids: [session.parentID] }), tool: event.tool, input: event.input ?? event.args,
          })) }));
          if (context && !block && callOf(event)) stateOf(event.sessionID).advice.set(callOf(event), context);
        } catch { /* 훅을 못 돌리면 통과시킨다. */ }
        if (block) throw new Error(block);
      });

      // 도구를 막지 않고 글만 실을 자리가 실행 전에는 없다. 그 호출의 결과 끝에만 붙인다. 함께 돈 다른 호출에는 붙이지 않는다.
      await hook(ctx.tool ?? {}, "execute.after", (event) => {
        const advice = sessions.get(event?.sessionID)?.advice, text = advice?.get(callOf(event)), out = event?.output;
        if (!text) return;
        advice.delete(callOf(event));
        const target = typeof out === "string" ? event : typeof out?.output === "string" ? out : null;
        if (target) target.output += `\n\n${NOTE}\n${text}`;
      });

      // 압축하면 프롬프트에 붙여 둔 글이 사라진다. 다시 받은 글을 그 뒤의 모든 호출에 싣는다(기록에는 남지 않는다).
      const append = (event, text) => {
        if (!text) return;
        if (typeof event.system === "string") event.system += `\n\n${text}`;
        else if (Array.isArray(event.system)) {
          const last = event.system.at(-1);
          event.system = [...event.system, last && typeof last === "object" ? { type: "text", text } : text];
        }
      };
      await hook(ctx.session, "compaction", async (event) => {
        try {
          const { base } = await lookup(event.sessionID);
          const state = stateOf(event.sessionID);
          state.pinned = (await run("PostCompact", base)).context || (await run("SessionStart", { ...base, source: "compact" })).context;
          state.started = true;
          append(event, state.pinned);
        } catch { /* 압축은 그대로 진행한다. */ }
      });
      await hook(ctx.session, "context", (event) => {
        try { append(event, sessions.get(event?.sessionID)?.pinned); } catch { /* 원래 문맥을 그대로 쓴다. */ }
      });

      try {
        const stream = await ctx.event.subscribe({ types: ["session.idle", "session.execution.succeeded"], signal: controller.signal });
        (async () => {
          for await (const event of stream) {
            try {
              const sessionID = event?.data?.sessionID;
              if (!sessionID) continue;
              const { session, base } = await lookup(sessionID);
              // 폴더마다 플러그인이 하나씩 떠 있다. 이 폴더의 주 세션만 맡는다.
              if (session?.parentID || (here && base.cwd && path.relative(here, base.cwd) !== "")) continue;
              const messages = await ctx.session.context({ sessionID }), answer = messages.findLast((message) => message?.type === "assistant");
              const text = (Array.isArray(answer?.content) ? answer.content : []).filter((part) => part?.type === "text").map((part) => part.text).join("\n");
              const state = stateOf(sessionID);
              if (!answer?.id || !text.trim() || state.lastId === answer.id) continue;
              state.lastId = answer.id;
              if (state.continues >= MAX_CONTINUES) continue;
              const { block } = await run("Stop", { ...base, stop_hook_active: state.continues > 0, last_assistant_message: text, dotskills_turn_work: turnWork(messages) });
              if (!block || controller.signal.aborted) continue;
              state.continues++;
              await ctx.session.prompt({ sessionID, text: `${NOTE}\n${block}` });
            } catch { /* 이벤트 하나의 실패가 구독을 멈추지 않는다. */ }
          }
        })().catch(() => {});
      } catch { /* 이벤트 구독이 없는 판이면 종료 검사만 빠진다. */ }

      return async () => {
        controller.abort();
        for (const item of registered) await item?.dispose?.();
      };
    },
  };
}

// 링크를 거쳐 실행돼도 알아보도록 실제 경로로 견준다.
const isMain = () => { try { return import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href; } catch { return false; } };
if (isMain()) {
  let output = {};
  process.env.DOTSKILLS_HOOK_BRIDGE = "1";
  if (!hooksSkipped(process.argv[3])) try {
    const [host, event, target, briefed] = process.argv.slice(2);
    let input;
    try { input = JSON.parse(fs.readFileSync(0, "utf8")); } catch { /* 아래에서 깨진 입력으로 다룬다. */ }
    if (!isObject(input)) output = host in HOST_PLUGINS ? {} : unread(host, event, await runHooks(target, event, null));
    else if (host === "run") output = await runHooks(target, event, { ...input, ...payloadOf(normalizeHookEvent("opencode", event, input) ?? {}) });
    else if (host in HOST_PLUGINS) output = event === "SessionStart" ? await sessionStart(host, target, input, { byEngine: briefed === "--briefed" }) : {};
    else output = await { antigravity, grok }[host](event, target, input);
  } catch { output = {}; }
  // 시간이 지난 훅이 살아 있어도 기다리지 않는다. 출력이 끝난 뒤에 나간다.
  process.stdout.write(JSON.stringify(output), () => process.exit(0));
}
