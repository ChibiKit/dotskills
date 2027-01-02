import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { dotskillsHome } from "../dotskills-config.mjs";
import { codexHomes, hasCodexPlugin } from "./codex-homes.mjs";
import { discoverAgyConfigDirs, grokHome, hookNameIn, placeGrokHooks, placeHooks, syncFile } from "./hook-files.mjs";
import { patching } from "./host-config-patch.mjs";
import { ALL_HOSTS, findCommand } from "./machine.mjs";
import { AGY_BLOCK, agyHubBlock, codexHubHooks, GROK_DELEGATES, HUB_HANDLERS } from "./workflow-hooks.mjs";

export { discoverAgyConfigDirs };

// 같은 파일 이름을 쓰는 jev 와 blind-audit 을 폴더로 가린다. 폴더를 모르는 옛 등록은 뒤의 파일 이름에 걸려 빠진다.
const guardName = hookNameIn(["jev/hooks-handlers/on-pre-dispatch.mjs", "blind-audit/hooks-handlers/on-pre-dispatch.mjs", "on-pre-dispatch.mjs", "on-pre-write.mjs", "on-pre-shell-py.mjs", ...HUB_HANDLERS]);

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

/**
 * jev 난이도 가드·verify-harness·blind-audit 의 훅을 Antigravity·Codex·Grok 에 비파괴 병합 등록한다.
 * plugins 에 든 것만 등록하고, 하나가 빠져도 나머지는 등록한다.
 * 설치된 호스트의 훅 등록에 실패하거나 위치를 못 찾으면 ok: false 를 반환한다.
 */
export const installTierGuardHooks = patching(function registerTierGuard({ root, home = os.homedir(), env = process.env, dry = false, hosts = ALL_HOSTS, plugins = ["jev", "verify-harness", "blind-audit"], configs }) {
  const notes = [], slash = (file) => file.replace(/\\/g, "/"), bridge = path.join(dotskillsHome({ home, env }), "hooks", "hook-bridge.mjs");
  let ok = true;
  const [jevSrc, vhSrc, baSrc] = ["jev", "verify-harness", "blind-audit"].map((name) => {
    const dir = path.join(root, "plugins", name);
    return plugins.includes(name) && fs.existsSync(dir) ? dir : null;
  });
  if (!jevSrc && !vhSrc && !baSrc) return { notes, agyDirs: [], ok };

  // 1) Antigravity 설정 위치 탐색 및 등록
  const agyInstalled = hosts.includes("antigravity") && (findCommand("agy", { env }) || fs.existsSync(path.join(home, ".gemini")));
  const agyDirs = hosts.includes("antigravity") ? discoverAgyConfigDirs({ home, env }) : [];
  let agySuccess = 0;
  if (agyInstalled && agyDirs.length === 0) {
    notes.push("오류: Antigravity가 설치되어 있으나 훅 등록 위치를 찾지 못했습니다.");
    ok = false;
  }
  for (const dir of agyDirs) {
    const skillDest = path.join(dir, "skills", "jev");
    const vhDest = path.join(dir, "skills", "verify-harness");
    const baDest = path.join(dir, "skills", "blind-audit");
    const hooksPath = path.join(dir, "hooks.json");
    try {
      const updated = jevSrc ? syncDirRecursive(jevSrc, skillDest, dry) : 0;
      if (updated) notes.push(`Antigravity jev 스킬 갱신(${dir}): ${updated}개 파일`);
      if (vhSrc) {
        const vhUpdated = syncDirRecursive(vhSrc, vhDest, dry);
        syncFile(path.join(root, "scripts", "hook-bridge.mjs"), bridge, dry);
        if (vhUpdated) notes.push(`Antigravity verify-harness 스킬 갱신(${dir}): ${vhUpdated}개 파일`);
      }
      if (baSrc) {
        const baUpdated = syncDirRecursive(baSrc, baDest, dry);
        if (baUpdated) notes.push(`Antigravity blind-audit 스킬 갱신(${dir}): ${baUpdated}개 파일`);
      }

      const { changed } = configs.editJson(hooksPath, (hooksObj) => {
      const handlerCmd = `node "${path.join(skillDest, "hooks-handlers", "on-pre-dispatch.mjs").replace(/\\/g, "/")}"`;
      if (jevSrc) hooksObj["dotskills-jev-tier-guard"] = {
        PreToolUse: [
          {
            matcher: "run_command",
            hooks: [{ type: "command", command: handlerCmd, timeout: 5 }],
          },
        ],
      };
      if (vhSrc) {
        const pyWriteCmd = `node "${path.join(vhDest, "hooks-handlers", "on-pre-write.mjs").replace(/\\/g, "/")}"`;
        const pyShellCmd = `node "${path.join(vhDest, "hooks-handlers", "on-pre-shell-py.mjs").replace(/\\/g, "/")}"`;
        hooksObj["dotskills-rust-first-pyban"] = {
          PreToolUse: [
            {
              matcher: "write_file|edit_file|write_to_file|replace_file_content|multi_replace_file_content",
              hooks: [{ type: "command", command: pyWriteCmd, timeout: 5 }],
            },
            {
              matcher: "run_command",
              hooks: [{ type: "command", command: pyShellCmd, timeout: 5 }],
            },
          ],
        };
        hooksObj[AGY_BLOCK] = agyHubBlock(vhDest, bridge, hooksObj[AGY_BLOCK]);
      }
      if (baSrc) {
        const baCmd = `node "${path.join(baDest, "hooks-handlers", "on-pre-dispatch.mjs").replace(/\\/g, "/")}"`;
        hooksObj["dotskills-blind-audit-guard"] = {
          PreToolUse: [
            {
              matcher: "run_command",
              hooks: [{ type: "command", command: baCmd, timeout: 5 }],
            },
          ],
        };
      }
      });
      if (changed) {
        notes.push(`Antigravity 가드 훅 등록: ${hooksPath}`);
      }
      agySuccess++;
    } catch (e) {
      notes.push(`오류: Antigravity 훅 등록 실패(${hooksPath}): ${e?.message || e}`);
      ok = false;
    }
  }
  if (agyInstalled && agySuccess === 0) ok = false;

  // 2) Codex 홈마다 hooks.json 등록
  const codexInstalled = hosts.includes("codex") && Boolean(findCommand("codex", { env }));
  const codexDirs = hosts.includes("codex") ? codexHomes({ home, env }).filter((dir) => fs.existsSync(dir) || codexInstalled) : [];
  for (const codexDir of codexDirs) {
    const codexHooksPath = path.join(codexDir, "hooks.json");
    try {
        const codexHandler = path.join(codexDir, "skills", "jev", "hooks-handlers", "on-pre-dispatch.mjs").replace(/\\/g, "/");
        const codexCmd = `node "${codexHandler}"`;
        const hasJevPluginCache = hasCodexPlugin(codexDir, "jev");
        const hasVhPluginCache = hasCodexPlugin(codexDir, "verify-harness");
        const hasBaPluginCache = hasCodexPlugin(codexDir, "blind-audit");
        const wanted = [];
        let hub = { PreToolUse: [], Stop: [] };
        const want = (matcher, command) => wanted.push({ matcher, hooks: [{ type: "command", command, timeout: 5 }] });
        // 이 홈에서 Codex 플러그인으로 이미 돌면 중복 등록하지 않는다.
        if (jevSrc && !hasJevPluginCache) want("Agent|Task|Bash|shell", codexCmd);
        if (vhSrc) {
          const vhCodexDest = path.join(codexDir, "skills", "verify-harness");
          syncDirRecursive(vhSrc, vhCodexDest, dry);
          if (!hasVhPluginCache) {
            want("Write|Edit|MultiEdit|NotebookEdit|apply_patch", `node "${path.join(vhCodexDest, "hooks-handlers", "on-pre-write.mjs").replace(/\\/g, "/")}"`);
            want("Bash|PowerShell|shell|shell_command|exec_command", `node "${path.join(vhCodexDest, "hooks-handlers", "on-pre-shell-py.mjs").replace(/\\/g, "/")}"`);
            hub = codexHubHooks(vhCodexDest, vhSrc);
          }
        }
        if (baSrc) {
          const baCodexDest = path.join(codexDir, "skills", "blind-audit");
          syncDirRecursive(baSrc, baCodexDest, dry);
          if (!hasBaPluginCache) want("Bash|PowerShell|shell", `node "${path.join(baCodexDest, "hooks-handlers", "on-pre-dispatch.mjs").replace(/\\/g, "/")}"`);
        }
        const { changed } = configs.editJson(codexHooksPath, (value) => {
          value.hooks = value.hooks && typeof value.hooks === "object" ? value.hooks : {};
          value.hooks.PreToolUse = placeHooks(value.hooks.PreToolUse, [...wanted, ...hub.PreToolUse], guardName);
          // 남의 Stop 만 있거나 아무것도 없으면 그대로 둔다.
          const stop = placeHooks(value.hooks.Stop, hub.Stop, guardName);
          if (stop.length) value.hooks.Stop = stop; else delete value.hooks.Stop;
        });
        if (changed) notes.push(`Codex 가드 훅 ${hasJevPluginCache ? "중복 정리" : "등록"}: ${codexHooksPath}`);
    } catch (e) {
      notes.push(`오류: Codex 훅 등록 실패(${codexHooksPath}): ${e?.message || e}`);
      ok = false;
    }
  }

  // 3) Grok: 도구 이름과 입력 칸이 달라 훅 다리를 거친다.
  if (hosts.includes("grok")) {
    try {
      syncFile(path.join(root, "scripts", "hook-bridge.mjs"), bridge, dry);
      // jev 의 하위 에이전트 검사는 Claude 모델 이름을 견주므로 Antigravity 처럼 셸만 본다.
      const guards = [["jev", jevSrc, "Bash"], ["verify-harness", vhSrc, `Edit|Write|write|MultiEdit|NotebookEdit|Bash|Shell|run_terminal_command|run_terminal_cmd|StrReplace|search_replace|hashline_edit|EditNotebook|apply_patch|${GROK_DELEGATES}`], ["blind-audit", baSrc, "Bash"]].filter(([, src]) => src);
      const command = (event, dest) => `node "${slash(bridge)}" grok ${event} "${slash(path.join(dest, "hooks", "hooks.json"))}"`, skill = (name) => path.join(grokHome({ home, env }), "skills", name);
      const wanted = guards.map(([name, src, matcher]) => {
        const dest = skill(name), updated = syncDirRecursive(src, dest, dry);
        if (updated) notes.push(`Grok ${name} 스킬 갱신: ${updated}개 파일`);
        return { matcher, hooks: [{ type: "command", command: command("PreToolUse", dest), timeout: 10 }] };
      });
      const file = placeGrokHooks({ home, env, configs, events: { PreToolUse: wanted, ...(vhSrc && { Stop: [{ hooks: [{ type: "command", command: command("Stop", skill("verify-harness")), timeout: 10 }] }] }) }, nameOf: hookNameIn(guards.map(([name]) => `${name}/hooks/hooks.json`)) });
      if (file) notes.push(`Grok 가드 훅 등록: ${file}`);
    } catch (e) {
      notes.push(`오류: Grok 가드 훅 등록 실패: ${e?.message || e}`);
      ok = false;
    }
  }

  return { notes, agyDirs, ok };
});
