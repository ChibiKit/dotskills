import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { dotskillsHome } from "../dotskills-config.mjs";
import { codexHomes, hasCodexPlugin } from "./codex-homes.mjs";
import { discoverAgyConfigDirs, grokHome, hookNameIn, placeGrokHooks, placeHooks, withOpenCodePlugin } from "./hook-files.mjs";
import { ALL_HOSTS } from "./machine.mjs";

const OPENCODE_PLUGIN_NAME = "context-mode";
const POST_TOOL_MATCHER = "Bash|PowerShell|shell|shell_command|exec_command|run_command|command_status|WebFetch|web_fetch|fetch|webfetch|read_url_content";
const CLAUDE_MATCHER = "Bash|PowerShell|WebFetch";
const POST_TOOL = "context-mode/hooks-handlers/on-post-tool.mjs";
const fileName = hookNameIn([POST_TOOL, "on-opencode-model-sync.mjs"]);
const ENGINE_HOOK = /(?:^|\/)dotskills(?:\.exe)?"? context hook --host \w+$/;
/** 엔진을 바로 부르는 지금 명령과 node 를 거치던 옛 명령은 같은 훅이다. 그래야 신뢰한 자리를 물려받는다. */
const nameOf = (command) => (ENGINE_HOOK.test(String(command ?? "").replaceAll("\\", "/")) ? POST_TOOL : fileName(command));

/** 엔진 실행 파일. 아직 없으면 null. */
export function contextEngine({ home, env }) {
  const file = path.join(dotskillsHome({ home, env }), "bin", process.platform === "win32" ? "dotskills.exe" : "dotskills");
  return fs.existsSync(file) ? file.replaceAll("\\", "/") : null;
}
/**
 * cmd·PowerShell·sh 가 모두 그대로 실행하는 글. PowerShell 은 따옴표로 시작하는 줄을 명령이 아니라 문자열로 읽으므로 첫 글자(드라이브나 /)는 따옴표 밖에 둔다.
 * shortcut: 경로에 $ 나 ` 가 있으면 PowerShell 과 sh 가 바꿔 읽는다. 그런 홈이 나오면 호스트마다 셸을 가려 적는다.
 */
const shellPath = (file) => (/^[\p{L}\p{N}_:./~-]+$/u.test(file) ? file : file.replace(/^([A-Za-z]:|\/)(.*)$/, '$1"$2"'));
const engineHook = (engine, host) => ({ type: "command", command: `${shellPath(engine)} context hook --host ${host}`, timeout: 5 });

function readJsonOrEmpty(file) {
  if (!fs.existsSync(file)) return {};
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function writeJsonIfChanged(file, obj, dry) {
  const next = JSON.stringify(obj, null, 2) + "\n";
  const prev = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  if (prev === next) return false;
  if (!dry) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, next, "utf8");
  }
  return true;
}

function syncDirRecursive(src, dst, dry) {
  if (!fs.existsSync(src)) return 0;
  let count = 0;
  const entries = fs.readdirSync(src, { withFileTypes: true });
  if (!dry) fs.mkdirSync(dst, { recursive: true });
  for (const e of entries) {
    const s = path.join(src, e.name);
    const d = path.join(dst, e.name);
    if (e.isDirectory()) {
      count += syncDirRecursive(s, d, dry);
    } else if (e.isFile()) {
      const sb = fs.readFileSync(s);
      const db = fs.existsSync(d) ? fs.readFileSync(d) : null;
      if (!db || !sb.equals(db)) {
        if (!dry) fs.writeFileSync(d, sb);
        count++;
      }
    }
  }
  return count;
}

function buildOpenCodePluginIndex(engine) {
  return `import { spawnSync } from "node:child_process";

const ENGINE = ${JSON.stringify(engine)};
// 엔진의 기본 상한과 같다. 이보다 작은 결과는 엔진도 그대로 두므로 띄우지 않는다(같으면 엔진이 처리한다).
const CAP_BYTES = Number(process.env.DOTSKILLS_CONTEXT_CAP_BYTES) || 8192;

export default {
  id: "dotskills.context-mode",
  async setup(ctx) {
    const reg = await ctx?.tool?.hook?.("execute.after", async (event) => {
      try {
        const out = event?.output;
        const text = typeof out === "string" ? out : (typeof out?.output === "string" ? out.output : null);
        if (typeof text !== "string" || Buffer.byteLength(text) < CAP_BYTES) return;
        const payload = JSON.stringify({
          tool: event?.tool || "",
          sessionID: event?.sessionID || "",
          args: event?.input || event?.args || {},
          output: text,
        });
        const res = spawnSync(ENGINE, ["context", "hook", "--host", "opencode"], {
          input: payload,
          encoding: "utf8",
          timeout: 4500,
          windowsHide: true,
          maxBuffer: 32 * 1024 * 1024,
        });
        if (res.status === 0 && res.stdout) {
          const parsed = JSON.parse(res.stdout);
          if (typeof parsed?.overwriteResult === "string" && parsed.overwriteResult.length > 0) {
            if (typeof out === "string") event.output = parsed.overwriteResult;
            else out.output = parsed.overwriteResult;
          }
        }
      } catch {
        /* fail-open */
      }
    });
    return async () => {
      await reg?.dispose?.();
    };
  },
};
`;
}

/** @returns {{ok:boolean, notes:string[], codexCommands:string[]}} codexCommands 는 codex-trust 가 신뢰할 명령 */
export function installContextModeHooks({ root, home = os.homedir(), env = process.env, dry = false, hosts = ALL_HOSTS } = {}) {
  const notes = [], codexCommands = [];
  let ok = true;
  const src = path.join(root, "plugins", "context-mode");
  if (!fs.existsSync(src)) {
    return { notes: [`오류: context-mode 플러그인 원본이 없습니다(${src})`], ok: false, codexCommands };
  }
  const engine = contextEngine({ home, env });
  if (!engine) notes.push("알림: 엔진이 아직 없어 context-mode 의 결과 요약 훅은 등록하지 않습니다. 엔진을 설치한 뒤 install 을 다시 실행하십시오.");

  // 0) Claude Code — 스킬 폴더의 hooks.json 에는 홈마다 다른 엔진 자리를 적을 수 없어 settings.json 에 적는다.
  if (hosts.includes("claude")) {
    const settings = path.join(env.CLAUDE_HOME ? path.resolve(env.CLAUDE_HOME) : path.join(home, ".claude"), "settings.json");
    const value = readJsonOrEmpty(settings);
    if (!value) { notes.push(`오류: Claude settings.json 파싱 실패(${settings})`); ok = false; }
    else {
      const wanted = engine ? [{ matcher: CLAUDE_MATCHER, hooks: [engineHook(engine, "claude")] }] : [], hooks = value.hooks && typeof value.hooks === "object" ? value.hooks : {};
      const next = placeHooks(hooks.PostToolUse, wanted, nameOf);
      if (next.length || hooks.PostToolUse) value.hooks = { ...hooks, PostToolUse: next };
      if (writeJsonIfChanged(settings, value, dry)) notes.push(`Claude context-mode 훅 등록: ${settings}`);
    }
  }

  // 1) Antigravity (~/.gemini/config/hooks.json + skills/context-mode)
  for (const dir of hosts.includes("antigravity") ? discoverAgyConfigDirs({ home, env }) : []) {
    const dest = path.join(dir, "skills", "context-mode");
    const hooksPath = path.join(dir, "hooks.json");
    try {
      const updated = syncDirRecursive(src, dest, dry);
      if (updated) notes.push(`Antigravity context-mode 스킬 갱신(${dir}): ${updated}개 파일`);
      const hooksObj = readJsonOrEmpty(hooksPath);
      if (!hooksObj) {
        notes.push(`오류: Antigravity hooks.json 파싱 실패(${hooksPath})`);
        ok = false;
        continue;
      }
      const syncCmd = `node "${path.join(dest, "hooks-handlers", "on-opencode-model-sync.mjs").replace(/\\/g, "/")}"`;
      hooksObj["dotskills-context-mode"] = {
        PreToolUse: [
          {
            matcher: "run_command",
            hooks: [{ type: "command", command: syncCmd, timeout: 5 }],
          },
        ],
        PostToolUse: [
          ...(engine ? [{ matcher: "run_command|command_status|read_url_content", hooks: [engineHook(engine, "antigravity")] }] : []),
          {
            matcher: "write_to_file|replace_file_content|multi_replace_file_content",
            hooks: [{ type: "command", command: syncCmd, timeout: 5 }],
          },
        ],
      };
      if (writeJsonIfChanged(hooksPath, hooksObj, dry)) {
        notes.push(`Antigravity context-mode 훅 등록: ${hooksPath}`);
      }
    } catch (e) {
      notes.push(`오류: Antigravity context-mode 등록 실패(${hooksPath}): ${e?.message || e}`);
      ok = false;
    }
  }

  // 2) Codex 홈 모두 — 그 홈에서 플러그인으로 돌지 않는 경우에만 직접 등록
  const codexDirs = hosts.includes("codex") ? codexHomes({ home, env }).filter((dir) => fs.existsSync(dir)) : [];
  for (const codexDir of codexDirs) {
    const codexHooksPath = path.join(codexDir, "hooks.json");
    try {
      const codexObj = readJsonOrEmpty(codexHooksPath);
      if (!codexObj) {
        notes.push(`오류: Codex hooks.json 파싱 실패(${codexHooksPath})`);
        ok = false;
        continue;
      }
      const codexDest = path.join(codexDir, "skills", "context-mode");
      syncDirRecursive(src, codexDest, dry);
      const hasPluginCache = hasCodexPlugin(codexDir, "context-mode");
      codexObj.hooks = codexObj.hooks && typeof codexObj.hooks === "object" ? codexObj.hooks : {};
      const syncCmd = `node "${path.join(codexDest, "hooks-handlers", "on-opencode-model-sync.mjs").replace(/\\/g, "/")}"`;
      const sync = (matcher) => (hasPluginCache ? [] : [{ matcher, hooks: [{ type: "command", command: syncCmd, timeout: 5 }] }]);
      const place = (event, wanted) => {
        codexObj.hooks[event] = placeHooks(codexObj.hooks[event], wanted, nameOf);
        codexCommands.push(...wanted.flatMap((entry) => entry.hooks).map((hook) => hook.command));
      };
      place("PreToolUse", sync("Bash|PowerShell|shell"));
      // 옛 판 플러그인 사본이 제 훅으로 같은 엔진을 불러도 등록한다. 겹친 호출은 엔진이 하나만 받고, 사본이 새 판으로 바뀌면 이 등록만 남는다.
      place("PostToolUse", [...(engine ? [{ matcher: POST_TOOL_MATCHER, hooks: [engineHook(engine, "codex")] }] : []), ...sync("Write|Edit|MultiEdit|apply_patch")]);
      if (writeJsonIfChanged(codexHooksPath, codexObj, dry)) {
        notes.push(`Codex context-mode 훅 등록: ${codexHooksPath}`);
      }
    } catch (e) {
      notes.push(`오류: Codex context-mode 등록 실패(${codexHooksPath}): ${e?.message || e}`);
      ok = false;
    }
  }

  // 3) OpenCode (~/.config/opencode/plugins/context-mode + opencode.json)
  const openCodeDir = env.OPENCODE_CONFIG_DIR
    ? path.resolve(env.OPENCODE_CONFIG_DIR)
    : path.join(home, ".config", "opencode");
  const openCodeCfgPath = path.join(openCodeDir, "opencode.json");
  if (engine && hosts.includes("opencode") && fs.existsSync(openCodeDir) && fs.existsSync(openCodeCfgPath)) {
    try {
      const pluginDir = path.join(openCodeDir, "plugins", OPENCODE_PLUGIN_NAME);
      const indexPath = path.join(pluginDir, "index.js");
      const pkgPath = path.join(pluginDir, "package.json");
      const nextIndex = buildOpenCodePluginIndex(engine);
      const nextPkg = JSON.stringify({ name: OPENCODE_PLUGIN_NAME, type: "module", private: true, main: "./index.js" }, null, 2) + "\n";
      const prevIndex = fs.existsSync(indexPath) ? fs.readFileSync(indexPath, "utf8") : "";
      const prevPkg = fs.existsSync(pkgPath) ? fs.readFileSync(pkgPath, "utf8") : "";
      if (prevIndex !== nextIndex || prevPkg !== nextPkg) {
        if (!dry) {
          fs.mkdirSync(pluginDir, { recursive: true });
          fs.writeFileSync(indexPath, nextIndex, "utf8");
          fs.writeFileSync(pkgPath, nextPkg, "utf8");
        }
        notes.push(`OpenCode context-mode 플러그인 갱신: ${pluginDir}`);
      }
      const ocObj = readJsonOrEmpty(openCodeCfgPath);
      if (!ocObj) {
        notes.push(`오류: OpenCode opencode.json 파싱 실패(${openCodeCfgPath})`);
        ok = false;
      } else {
        ocObj.plugins = withOpenCodePlugin(ocObj.plugins, pluginDir);
        if (Array.isArray(ocObj.plugin)) {
          const rest = ocObj.plugin.filter((x) => x !== OPENCODE_PLUGIN_NAME);
          if (rest.length === 0) delete ocObj.plugin;
          else ocObj.plugin = rest;
        }
        if (writeJsonIfChanged(openCodeCfgPath, ocObj, dry)) {
          notes.push(`OpenCode context-mode 플러그인 등록: ${openCodeCfgPath}`);
        }
      }
    } catch (e) {
      notes.push(`오류: OpenCode context-mode 등록 실패(${openCodeCfgPath}): ${e?.message || e}`);
      ok = false;
    }
  }

  // 4) Grok — 결과를 문자열로 돌려주면 도구와 상관없이 모델이 보는 글이 바뀐다.
  if (hosts.includes("grok")) {
    try {
      const dest = path.join(grokHome({ home, env }), "skills", "context-mode"), updated = syncDirRecursive(src, dest, dry);
      if (updated) notes.push(`Grok context-mode 스킬 갱신: ${updated}개 파일`);
      const file = placeGrokHooks({ home, env, dry, nameOf, events: { PostToolUse: engine ? [{ matcher: "Bash|WebFetch|web_fetch", hooks: [engineHook(engine, "grok")] }] : [] } });
      if (file) notes.push(`Grok context-mode 훅 등록: ${file}`);
    } catch (e) {
      notes.push(`오류: Grok context-mode 등록 실패: ${e?.message || e}`);
      ok = false;
    }
  }

  return { notes, ok, codexCommands: [...new Set(codexCommands)] };
}
