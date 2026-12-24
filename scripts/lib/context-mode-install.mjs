import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { codexHomes, hasCodexPlugin } from "./codex-homes.mjs";
import { discoverAgyConfigDirs, grokHome, hookNameIn, placeGrokHooks, placeHooks, withOpenCodePlugin } from "./hook-files.mjs";
import { ALL_HOSTS } from "./machine.mjs";

const OPENCODE_PLUGIN_NAME = "context-mode";
const POST_TOOL_MATCHER = "Bash|PowerShell|shell|shell_command|exec_command|run_command|command_status|WebFetch|web_fetch|fetch|webfetch|read_url_content";
const nameOf = hookNameIn(["context-mode/hooks-handlers/on-post-tool.mjs", "on-opencode-model-sync.mjs"]);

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

function buildOpenCodePluginIndex(handlerPath) {
  const escaped = handlerPath.replace(/\\/g, "/");
  return `import { spawnSync } from "node:child_process";

const HANDLER = ${JSON.stringify(escaped)};

export default {
  id: "dotskills.context-mode",
  async setup(ctx) {
    const reg = await ctx?.tool?.hook?.("execute.after", async (event) => {
      try {
        const out = event?.output;
        const text = typeof out === "string" ? out : (typeof out?.output === "string" ? out.output : null);
        if (typeof text !== "string" || !text.length) return;
        const payload = JSON.stringify({
          tool: event?.tool || "",
          sessionID: event?.sessionID || "",
          args: event?.input || event?.args || {},
          output: text,
        });
        const res = spawnSync(process.execPath, [HANDLER, "--host", "opencode"], {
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

export function installContextModeHooks({ root, home = os.homedir(), env = process.env, dry = false, hosts = ALL_HOSTS } = {}) {
  const notes = [];
  let ok = true;
  const src = path.join(root, "plugins", "context-mode");
  if (!fs.existsSync(src)) {
    return { notes: [`오류: context-mode 플러그인 원본이 없습니다(${src})`], ok: false };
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
      const cmd = `node "${path.join(dest, "hooks-handlers", "on-post-tool.mjs").replace(/\\/g, "/")}" --host antigravity`;
      const syncCmd = `node "${path.join(dest, "hooks-handlers", "on-opencode-model-sync.mjs").replace(/\\/g, "/")}"`;
      hooksObj["dotskills-context-mode"] = {
        PreToolUse: [
          {
            matcher: "run_command",
            hooks: [{ type: "command", command: syncCmd, timeout: 5 }],
          },
        ],
        PostToolUse: [
          {
            matcher: "run_command|command_status|read_url_content",
            hooks: [{ type: "command", command: cmd, timeout: 5 }],
          },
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
      const cmd = `node "${path.join(codexDest, "hooks-handlers", "on-post-tool.mjs").replace(/\\/g, "/")}" --host codex`;
      const syncCmd = `node "${path.join(codexDest, "hooks-handlers", "on-opencode-model-sync.mjs").replace(/\\/g, "/")}"`;
      const entry = (matcher, command) => ({ matcher, hooks: [{ type: "command", command, timeout: 5 }] });
      const place = (event, wanted) => { codexObj.hooks[event] = placeHooks(codexObj.hooks[event], hasPluginCache ? [] : wanted, nameOf); };
      place("PreToolUse", [entry("Bash|PowerShell|shell", syncCmd)]);
      place("PostToolUse", [entry(POST_TOOL_MATCHER, cmd), entry("Write|Edit|MultiEdit|apply_patch", syncCmd)]);
      if (writeJsonIfChanged(codexHooksPath, codexObj, dry)) {
        notes.push(`Codex context-mode 훅 ${hasPluginCache ? "중복 정리" : "등록"}: ${codexHooksPath}`);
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
  if (hosts.includes("opencode") && fs.existsSync(openCodeDir) && fs.existsSync(openCodeCfgPath)) {
    try {
      const handlerDest = path.join(home, ".dotskills", "hooks", "context-mode-post-tool.mjs");
      const handlerSrc = path.join(src, "hooks-handlers", "on-post-tool.mjs");
      if (!dry) {
        fs.mkdirSync(path.dirname(handlerDest), { recursive: true });
        fs.copyFileSync(handlerSrc, handlerDest);
      }
      const pluginDir = path.join(openCodeDir, "plugins", OPENCODE_PLUGIN_NAME);
      const indexPath = path.join(pluginDir, "index.js");
      const pkgPath = path.join(pluginDir, "package.json");
      const nextIndex = buildOpenCodePluginIndex(handlerDest);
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
      const command = `node "${path.join(dest, "hooks-handlers", "on-post-tool.mjs").replace(/\\/g, "/")}" --host grok`;
      const file = placeGrokHooks({ home, env, dry, nameOf, events: { PostToolUse: [{ matcher: "Bash|WebFetch|web_fetch", hooks: [{ type: "command", command, timeout: 5 }] }] } });
      if (file) notes.push(`Grok context-mode 훅 등록: ${file}`);
    } catch (e) {
      notes.push(`오류: Grok context-mode 등록 실패: ${e?.message || e}`);
      ok = false;
    }
  }

  return { notes, ok };
}
