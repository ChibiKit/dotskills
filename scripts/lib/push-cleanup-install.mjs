/**
 * push-cleanup-install — push-worktree-cleanup 훅(PostToolUse 자동 정리 + Stop 종료 차단)을 다섯 호스트에 등록한다.
 * 훅 파일은 <CLAUDE_HOME|~/.claude>/hooks 한 곳에 두고 모든 호스트가 그것을 부른다.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { codexHomes } from "./codex-homes.mjs";
import { discoverAgyConfigDirs, hookNameIn, placeGrokHooks, readJsonOrEmpty, placeHooks, syncHookFiles, withOpenCodePlugin, writeJsonIfChanged } from "./hook-files.mjs";
import { ALL_HOSTS } from "./machine.mjs";

const HOOK_BASENAME = "push-worktree-cleanup.mjs";
const HOOK_FILES = ["worktree-safety.mjs", HOOK_BASENAME];
const OPENCODE_PLUGIN_NAME = "push-worktree-cleanup";
const SHELL_MATCHER = "Bash|PowerShell|shell|shell_command|exec_command|run_command";
// 빌드 산출물이 큰 워크트리는 삭제가 오래 걸린다. 도중에 끊기지 않게 넉넉히 준다(푸시가 아니면 즉시 끝난다).
const POST_TIMEOUT_SEC = 300;
const STOP_TIMEOUT_SEC = 60;
// OpenCode 에서 한 세션에 연속으로 이어서 시키는 상한.
const MAX_PROMPTS = 2;

const upsert = (list, entry) => placeHooks(list, [entry], hookNameIn([HOOK_BASENAME]));

function buildOpenCodePluginIndex(hookDest) {
  return `import { spawn } from "node:child_process";

const HOOK = ${JSON.stringify(hookDest.replace(/\\/g, "/"))};

// 큰 워크트리 삭제가 OpenCode 를 멈추지 않도록 비동기로 실행한다.
function runHook(event, payload, timeoutMs) {
  return new Promise((resolve) => {
    const child = spawn("node", [HOOK, event, "--host", "opencode"], {
      stdio: ["pipe", "pipe", "ignore"],
      windowsHide: true,
      timeout: timeoutMs,
    });
    let out = "";
    child.stdout.on("data", (c) => (out += c));
    child.stdin.on("error", () => {});
    child.on("error", () => resolve({}));
    child.on("close", () => {
      try { resolve(JSON.parse(out)); } catch { resolve({}); }
    });
    child.stdin.end(JSON.stringify(payload));
  });
}

export default {
  id: "dotskills.push-worktree-cleanup",
  async setup(ctx) {
    const controller = new AbortController();
    // sessionID -> { lastId, count }. idle 과 succeeded 가 함께 와도 같은 답은 한 번만 검사하고,
    // 이어서 시키는 것은 통과하기 전까지 세션당 연속 2회로 끝낸다(목록이 계속 바뀌어도 되풀이하지 않는다).
    const state = new Map();
    const directory = async (sessionID) => {
      const session = await ctx.session.get({ sessionID });
      return { session, cwd: session?.directory || ctx?.location?.directory || process.cwd() };
    };
    const reg = await ctx?.tool?.hook?.("execute.after", async (event) => {
      try {
        const args = event?.input || event?.args || {};
        const command = args.command ?? args.cmd;
        if (!command || !/push/i.test(String(command))) return;
        const { session, cwd } = await directory(event.sessionID);
        const out = event.output;
        // 하위 에이전트 세션은 종료 검사를 하지 않으므로 부모 세션에 기록한다.
        const owner = session?.parentID || event.sessionID;
        const { message, pushed } = await runHook("post", { sessionID: owner, cwd, args, output: out }, ${POST_TIMEOUT_SEC * 1000});
        if (pushed && state.has(owner)) state.get(owner).count = 0; // 새 푸시. 같은 목록이면 훅의 횟수 상한이 이어진다.
        if (!message) return;
        if (typeof out === "string") event.output = out + "\\n" + message;
        else if (typeof out?.output === "string") out.output += "\\n" + message;
      } catch { /* fail-open */ }
    });
    try {
      const stream = await ctx.event.subscribe({ types: ["session.idle", "session.execution.succeeded"], signal: controller.signal });
      (async () => {
        try {
          for await (const event of stream) {
            try {
              const sessionID = event?.data?.sessionID;
              if (!sessionID) continue;
              const { session, cwd } = await directory(sessionID);
              if (session?.parentID) continue;
              const messages = await ctx.session.context({ sessionID });
              const last = [...messages].reverse().find((m) => m?.type === "assistant");
              if (!last?.id || !Array.isArray(last.content) || !last.content.some((c) => c?.type === "text" && c.text?.trim())) continue;
              const st = state.get(sessionID) || { lastId: null, count: 0 };
              if (st.lastId === last.id) continue;
              state.set(sessionID, { ...st, lastId: last.id });
              if (st.count > ${MAX_PROMPTS}) continue;
              if (st.count === ${MAX_PROMPTS}) {
                // 상한에 닿았다. 더 시키지 않고, 남은 푸시 기록을 한 번 해제한다.
                state.set(sessionID, { lastId: last.id, count: st.count + 1 });
                await runHook("stop", { sessionID, cwd, release: true }, ${STOP_TIMEOUT_SEC * 1000});
                continue;
              }
              const { message } = await runHook("stop", { sessionID, cwd }, ${STOP_TIMEOUT_SEC * 1000});
              state.set(sessionID, { lastId: last.id, count: message ? st.count + 1 : 0 });
              if (message && !controller.signal.aborted) await ctx.session.prompt({ sessionID, text: "[push-worktree-cleanup 자동 — 사용자가 쓴 글이 아님]\\n" + message });
            } catch { /* 이벤트 하나의 실패가 구독을 멈추지 않는다. */ }
          }
        } catch { /* 구독 종료 */ }
      })();
    } catch { /* 이벤트 구독을 지원하지 않는 버전 */ }
    return async () => {
      controller.abort();
      await reg?.dispose?.();
    };
  },
};
`;
}

export function installPushCleanupHooks({ root, home = os.homedir(), env = process.env, dry = false, hosts = ALL_HOSTS } = {}) {
  const notes = [];
  let ok = true;
  const fail = (what, file, e) => { notes.push(`오류: ${what}(${file}): ${e?.message || e}`); ok = false; };

  const claudeDir = env.CLAUDE_HOME ? path.resolve(env.CLAUDE_HOME) : path.join(home, ".claude");
  const hooksDir = path.join(claudeDir, "hooks");
  const hookDest = path.join(hooksDir, HOOK_BASENAME);
  try {
    for (const file of syncHookFiles({ root, hooksDir, names: HOOK_FILES, dry })) notes.push(`push-worktree-cleanup 훅 파일 갱신: ${file}`);
  } catch (e) {
    fail("훅 파일 복사 실패", hooksDir, e);
    return { notes, ok };
  }

  const handler = (event, host) => ({
    type: "command",
    command: `node "${hookDest.replace(/\\/g, "/")}" ${event} --host ${host}`,
    timeout: event === "post" ? POST_TIMEOUT_SEC : STOP_TIMEOUT_SEC,
  });
  const update = (label, file, change) => {
    try {
      const obj = readJsonOrEmpty(file);
      if (!obj) throw new Error("JSON 파싱 실패");
      change(obj);
      if (writeJsonIfChanged(file, obj, dry)) notes.push(`${label} push-worktree-cleanup 등록: ${file}`);
    } catch (e) {
      fail(`${label} 등록 실패`, file, e);
    }
  };
  const registerNested = (host) => (obj) => {
    if (!obj.hooks || typeof obj.hooks !== "object") obj.hooks = {};
    obj.hooks.PostToolUse = upsert(obj.hooks.PostToolUse, { matcher: SHELL_MATCHER, hooks: [handler("post", host)] });
    obj.hooks.Stop = upsert(obj.hooks.Stop, { hooks: [handler("stop", host)] });
  };

  // 1) Claude Code
  if (hosts.includes("claude") && fs.existsSync(claudeDir)) update("Claude", path.join(claudeDir, "settings.json"), registerNested("claude"));

  // 2) Codex 홈 모두
  for (const dir of hosts.includes("codex") ? codexHomes({ home, env }) : []) {
    if (fs.existsSync(dir)) update("Codex", path.join(dir, "hooks.json"), registerNested("codex"));
  }

  // 3) Antigravity
  for (const dir of hosts.includes("antigravity") ? discoverAgyConfigDirs({ home, env }) : []) {
    if (!fs.existsSync(dir) && !fs.existsSync(path.dirname(dir))) continue;
    update("Antigravity", path.join(dir, "hooks.json"), (obj) => {
      const own = obj["dotskills-push-worktree-cleanup"] ?? {};
      obj["dotskills-push-worktree-cleanup"] = {
        ...own,
        PostToolUse: upsert(own.PostToolUse, { matcher: "run_command", hooks: [handler("post", "antigravity")] }),
        Stop: upsert(own.Stop, handler("stop", "antigravity")),
      };
    });
  }

  // 4) OpenCode
  const openCodeDir = env.OPENCODE_CONFIG_DIR ? path.resolve(env.OPENCODE_CONFIG_DIR) : path.join(home, ".config", "opencode");
  const openCodeCfg = path.join(openCodeDir, "opencode.json");
  if (hosts.includes("opencode") && fs.existsSync(openCodeCfg)) {
    const pluginDir = path.join(openCodeDir, "plugins", OPENCODE_PLUGIN_NAME);
    const files = {
      "index.js": buildOpenCodePluginIndex(hookDest),
      "package.json": JSON.stringify({ name: OPENCODE_PLUGIN_NAME, type: "module", private: true, main: "./index.js" }, null, 2) + "\n",
    };
    try {
      let changed = false;
      for (const [name, text] of Object.entries(files)) {
        const file = path.join(pluginDir, name);
        if (fs.existsSync(file) && fs.readFileSync(file, "utf8") === text) continue;
        changed = true;
        if (!dry) { fs.mkdirSync(pluginDir, { recursive: true }); fs.writeFileSync(file, text, "utf8"); }
      }
      if (changed) notes.push(`OpenCode push-worktree-cleanup 플러그인 갱신: ${pluginDir}`);
    } catch (e) {
      fail("OpenCode 플러그인 쓰기 실패", pluginDir, e);
    }
    update("OpenCode", openCodeCfg, (obj) => { obj.plugins = withOpenCodePlugin(obj.plugins, pluginDir); });
  }

  // 5) Grok
  if (hosts.includes("grok")) {
    try {
      const file = placeGrokHooks({ home, env, dry, nameOf: hookNameIn([HOOK_BASENAME]), events: { PostToolUse: [{ matcher: "Bash", hooks: [handler("post", "grok")] }], Stop: [{ hooks: [handler("stop", "grok")] }] } });
      if (file) notes.push(`Grok push-worktree-cleanup 등록: ${file}`);
    } catch (e) {
      fail("Grok 등록 실패", "hooks/dotskills.json", e);
    }
  }

  return { notes, ok, hookDest };
}
