#!/usr/bin/env node
/**
 * hook-bridge — Claude 형식의 hooks/hooks.json 하나를 Antigravity·OpenCode·Grok 에서도 돌린다.
 *
 * Claude 와 Codex 는 이 형식을 그대로 읽는다. 나머지는 이벤트·도구 이름이나 입출력이 달라서 이 파일이 사이에서 바꿔 준다.
 * 설치기가 <DOTSKILLS_HOME>/hooks/ 에 놓는다. 다른 파일을 불러오지 않으므로 혼자 돌아간다.
 *
 *   node hook-bridge.mjs antigravity <SessionStart|PreInvocation|PreToolUse|Stop> <hooks.json>
 *   node hook-bridge.mjs grok <SessionStart|UserPromptSubmit|PreToolUse|PostToolUse|PostCompact|Stop> <hooks.json>
 *   import { openCodePlugin } from ".../hook-bridge.mjs"
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";

const DEFAULT_TIMEOUT_SEC = 30;
const NODE_COMMAND = /^\s*node\s+"([^"]+)"((?:\s+(?:"[^"]*"|[^\s"&|<>^;]+))*)\s*$/;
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

function runCommand({ command, ...hook }, root, payload, node) {
  return new Promise((resolve) => {
    const line = command.replaceAll("${CLAUDE_PLUGIN_ROOT}", root), direct = NODE_COMMAND.exec(line);
    const options = { stdio: "pipe", windowsHide: true, env: { ...process.env, CLAUDE_PLUGIN_ROOT: root, DOTSKILLS_HOOK_BRIDGE: "1" } };
    // 셸을 거치면 시간이 지나 끊을 때 셸만 죽고 훅은 남는다. node 한 줄이면 바로 띄운다.
    const child = direct ? spawn(node, [direct[1], ...words(direct[2])], options) : spawn(line, { ...options, shell: true });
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

/** 훅 하나의 출력을 { context, block } 으로 읽는다. 종료 코드 2 는 stderr 를 사유로 막는다는 뜻이다. */
function interpret({ code, stdout = "", stderr }) {
  if (code === 2) return { block: stderr || "훅이 막았습니다." };
  if (code !== 0) return {};
  let output;
  try { output = JSON.parse(stdout); } catch { return { context: stdout }; }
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

/** 그 이벤트의 훅을 모두 돌려 { context, block } 하나로 합친다. 읽지 못하거나 실패하면 빈 글이다. */
export async function runHooks(hooksFile, event, input, { node = process.execPath } = {}) {
  let groups;
  try { ({ groups } = commandGroups(JSON.parse(fs.readFileSync(hooksFile, "utf8")).hooks?.[event] ?? [])); } catch { return { context: "", block: "" }; }
  const root = path.dirname(path.dirname(hooksFile)), payload = { ...input, hook_event_name: event };
  const hooks = groups.filter((group) => matches(group.matcher, input.tool_name)).flatMap((group) => group.hooks);
  const results = (await Promise.all(hooks.map((hook) => runCommand(hook, root, payload, node)))).map(interpret);
  const join = (key) => results.map((result) => result[key]).filter((text) => typeof text === "string" && text.trim()).join("\n\n");
  return { context: join("context"), block: join("block") };
}

// ── Antigravity ─────────────────────────────────────────────

const AGY_TOOLS = { write_file: "Write", edit_file: "Edit", run_command: "Bash", write_to_file: "Write", replace_file_content: "Edit", multi_replace_file_content: "MultiEdit" };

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
  const base = { session_id: input.conversationId, cwd: input.cwd || input.workspacePaths?.[0] };
  const inject = ({ context, block }) => {
    const text = [context, block].filter(Boolean).join("\n\n");
    return text ? { injectSteps: [{ systemMessage: { systemMessage: text } }] } : {};
  };
  if (event === "SessionStart") return inject(await runHooks(hooksFile, "SessionStart", { ...base, source: "startup" }));
  if (event === "PreInvocation") {
    // 모델을 부를 때마다 온다. 0(값이 0 이면 칸이 빠진다)이 사용자 발화 뒤의 첫 호출이다.
    if (input.invocationNum) return {};
    return inject(await runHooks(hooksFile, "UserPromptSubmit", { ...base, prompt: input.lastUserInput ?? "" }));
  }
  if (event === "PreToolUse") {
    const { name, args = {} } = input.toolCall ?? {};
    const { block } = await runHooks(hooksFile, "PreToolUse", {
      ...base, tool_name: AGY_TOOLS[name] ?? name,
      tool_input: { ...args, ...(args.CommandLine && { command: args.CommandLine }), ...((args.TargetFile ?? args.Path) && { file_path: args.TargetFile ?? args.Path }) },
    });
    // 통과할 때 allow 를 적으면 사용자 승인까지 건너뛰므로 아무것도 적지 않는다.
    return block ? { decision: "deny", reason: block } : {};
  }
  if (event === "Stop") {
    // 오류나 사용자 중단으로 끝난 것은 이어서 시키지 않는다.
    if (input.terminationReason && input.terminationReason !== "NO_TOOL_CALL") return {};
    const { block } = await runHooks(hooksFile, "Stop", { ...base, stop_hook_active: input.continuationActive === true, last_assistant_message: lastAnswer(input.transcriptPath) });
    return block ? { decision: "continue", reason: block } : {};
  }
  return {};
}

// ── Grok CLI ────────────────────────────────────────────────

const GROK_TOOLS = {
  run_terminal_command: "Bash", run_terminal_cmd: "Bash", Shell: "Bash", spawn_subagent: "Task",
  search_replace: "Edit", hashline_edit: "Edit", StrReplace: "Edit", write: "Write", EditNotebook: "NotebookEdit",
  read_file: "Read", hashline_read: "Read", grep: "Grep", hashline_grep: "Grep", list_dir: "LS", web_fetch: "WebFetch", web_search: "WebSearch",
};
// Grok 은 additionalContext 를 10,000자에서 자른다.
const GROK_CONTEXT_CHARS = 9_800;
const GROK_KEEP_MS = 14 * 24 * 60 * 60 * 1000;

/** 아직 모델에게 전하지 못한 글들. 세션·하위 에이전트·플러그인마다 파일 하나다. */
function grokPending({ session_id: session, agent_id: agent = "" }, hooksFile) {
  const dir = path.join(process.env.DOTSKILLS_HOME || path.join(os.homedir(), ".dotskills"), "state", "grok-context");
  const file = path.join(dir, `${createHash("sha256").update(JSON.stringify([session, agent, hooksFile])).digest("hex").slice(0, 24)}.json`);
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
    take() {
      const taken = `${file}.${process.pid}.taken`;
      try { fs.renameSync(file, taken); } catch { return []; }
      try { return read(taken); } finally { fs.rmSync(taken, { force: true }); }
    },
    removeOld(now = Date.now()) {
      for (const name of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
        try { if (now - fs.statSync(path.join(dir, name)).mtimeMs > GROK_KEEP_MS) fs.rmSync(path.join(dir, name)); } catch { /* 다른 세션이 먼저 지웠다. */ }
      }
    },
  };
}

/**
 * Grok 의 입력을 받아 그 이벤트의 출력을 돌려준다.
 * Grok 은 SessionStart·UserPromptSubmit·PostCompact 가 낸 글을 버린다. 적어 두었다가 바로 다음 도구 결과(PostToolUse)에 붙인다.
 */
export async function grok(event, hooksFile, input) {
  const agent = input.agent_id ?? input.agentId;
  const base = { session_id: input.session_id ?? input.sessionId, cwd: input.cwd ?? input.workspaceRoot, ...(agent && { agent_id: agent }) };
  const pending = grokPending(base, hooksFile), specific = (value) => ({ hookSpecificOutput: { hookEventName: event, ...value } });
  if (event === "SessionStart" || event === "PostCompact") {
    if (event === "SessionStart") pending.removeOld();
    const { context, block } = await runHooks(hooksFile, event, { ...base, ...(event === "SessionStart" && { source: input.source === "load" ? "resume" : "startup" }) });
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
    const name = input.tool_name ?? input.toolName, args = input.tool_input ?? input.toolInput ?? {};
    const file = args.file_path ?? args.filePath ?? args.path ?? args.target_notebook, content = args.content ?? args.contents;
    const { context, block } = await runHooks(hooksFile, event, {
      ...base, tool_name: GROK_TOOLS[name] ?? name,
      tool_input: { ...args, ...(file !== undefined && { file_path: file }), ...(content !== undefined && { content }) },
    });
    if (block) return specific({ permissionDecision: "deny", permissionDecisionReason: block });
    return context ? specific({ additionalContext: context }) : {};
  }
  if (event === "PostToolUse") {
    const all = pending.take().join("\n\n");
    // 한 번에 다 못 전하면 줄 끝에서 자르고, 나머지는 그다음 도구 결과에 붙인다.
    const cut = all.length <= GROK_CONTEXT_CHARS ? all.length : all.lastIndexOf("\n", GROK_CONTEXT_CHARS) + 1 || GROK_CONTEXT_CHARS;
    const text = all.slice(0, cut).trim();
    pending.add([all.slice(cut).trim()]);
    return text ? specific({ additionalContext: text }) : {};
  }
  if (event === "Stop") {
    // 세션이 끝날 때도 한 번 더 온다. 그때는 이어서 시킬 수 없다.
    if (input.reason && input.reason !== "end_turn") return {};
    const { block } = await runHooks(hooksFile, event, { ...base, stop_hook_active: (input.stop_hook_active ?? input.stopHookActive) === true, last_assistant_message: input.last_assistant_message ?? input.lastAssistantMessage ?? "" });
    return block ? { decision: "block", reason: block } : {};
  }
  return {};
}

// ── OpenCode ────────────────────────────────────────────────

const NOTE = "[dotskills 훅 — 사용자가 쓴 글이 아님]";
const NOTED = /\n\n\[dotskills [^\]\n]*사용자가 쓴 글이 아님\]\n/;
const AUTOMATIC = /^\s*\[[^\]\n]*사용자가 쓴 글이 아님\]/;
const OPENCODE_TOOLS = { bash: "Bash", powershell: "PowerShell", edit: "Edit", multiedit: "MultiEdit", write: "Write", task: "Task" };
// 사용자가 다시 말하기 전까지 한 세션을 이어서 시키는 상한.
const MAX_CONTINUES = 2;
const MAX_SESSIONS = 500;

/** OpenCode 플러그인. 서버 안에서 돌기 때문에 훅은 모두 비동기로 띄우고, 어떤 실패도 서버를 막지 않는다. */
export function openCodePlugin({ id, hooksFile }) {
  const run = (event, input) => runHooks(hooksFile, event, input, { node: "node" });
  return {
    id,
    async setup(ctx) {
      const controller = new AbortController(), registered = [], sessions = new Map();
      const here = ctx.location?.directory;
      const stateOf = (sessionID) => {
        if (!sessions.has(sessionID)) {
          if (sessions.size >= MAX_SESSIONS) sessions.delete(sessions.keys().next().value);
          sessions.set(sessionID, { started: false, pinned: "", continues: 0, lastId: null });
        }
        return sessions.get(sessionID);
      };
      const lookup = async (sessionID) => {
        const session = await ctx.session.get({ sessionID }).catch(() => null);
        return { session, base: { session_id: sessionID, cwd: session?.location?.directory ?? here } };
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
          const { session, base } = await lookup(event.sessionID);
          const { filePath, ...input } = event.input ?? event.args ?? {};
          ({ block } = await run("PreToolUse", {
            ...base, ...(session?.parentID && { parent_session_ids: [session.parentID] }),
            tool_name: OPENCODE_TOOLS[event.tool] ?? event.tool, tool_input: { ...input, ...(filePath && { file_path: filePath }) },
          }));
        } catch { /* 훅을 못 돌리면 통과시킨다. */ }
        if (block) throw new Error(block);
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
              const answer = (await ctx.session.context({ sessionID })).findLast((message) => message?.type === "assistant");
              const text = (Array.isArray(answer?.content) ? answer.content : []).filter((part) => part?.type === "text").map((part) => part.text).join("\n");
              const state = stateOf(sessionID);
              if (!answer?.id || !text.trim() || state.lastId === answer.id) continue;
              state.lastId = answer.id;
              if (state.continues >= MAX_CONTINUES) continue;
              const { block } = await run("Stop", { ...base, stop_hook_active: state.continues > 0, last_assistant_message: text });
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
  try {
    const [host, event, hooksFile] = process.argv.slice(2);
    const handle = { antigravity, grok }[host];
    if (handle) output = await handle(event, hooksFile, JSON.parse(fs.readFileSync(0, "utf8")));
  } catch { output = {}; }
  // 시간이 지난 훅이 살아 있어도 기다리지 않는다. 출력이 끝난 뒤에 나간다.
  process.stdout.write(JSON.stringify(output), () => process.exit(0));
}
