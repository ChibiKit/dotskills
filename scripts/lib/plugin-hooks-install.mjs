/**
 * plugin-hooks-install — 플러그인 폴더의 hooks/hooks.json(Claude 형식) 하나를 네 호스트에 등록한다.
 *
 * 결정 기억은 <DOTSKILLS_HOME>/decision-memory 의 사본 하나를 네 호스트가 함께 부른다.
 * 로컬 플러그인은 호스트마다 놓인 스킬 폴더의 사본을 부른다. Claude 는 그 폴더의 훅을 스스로 읽으므로 등록하지 않는다.
 * Antigravity 와 OpenCode 는 형식이 달라 hook-bridge.mjs 를 거친다.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { dotskillsHome } from "../dotskills-config.mjs";
import { codexHomes, disableCodexPlugins, hasCodexPlugin } from "./codex-homes.mjs";
import { discoverAgyConfigDirs, openCodePluginKey, placeHooks, readJsonOrEmpty, syncFile, withOpenCodePlugin, writeJsonIfChanged } from "./hook-files.mjs";
import { ALL_HOSTS } from "./machine.mjs";

const DECISIONS = "decision-memory";
// 결정 훅이 볼 도구만 적어, 읽기 도구마다 프로세스를 띄우지 않는다.
const AGY_GATED = "run_command|write_to_file|replace_file_content|multi_replace_file_content";
const slash = (file) => file.replaceAll("\\", "/");
export const bridgeFile = (dotHome) => path.join(dotHome, "hooks", "hook-bridge.mjs");
/** OpenCode plugins/ 에 만드는 폴더 이름. 사용자가 손으로 만든 같은 이름의 플러그인과 겹치지 않게 앞에 붙인다. */
export const openCodeFolder = (name) => `dotskills-${name}`;

const readHooks = (dir) => {
  const file = path.join(dir, "hooks", "hooks.json");
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")).hooks ?? {} : null;
};

/** 이벤트 → 훅 하나씩만 든 묶음들. 같은 명령이 matcher 만 달리 여러 번 나오면 하나로 합친다. */
function entriesFor(hooks, root, argsFor = () => "") {
  return Object.fromEntries(Object.entries(hooks).map(([event, groups]) => {
    const byCommand = new Map();
    for (const { matcher, hooks: list = [] } of groups) for (const hook of list) {
      const command = hook.command.replaceAll("${CLAUDE_PLUGIN_ROOT}", slash(root)) + argsFor(event), same = byCommand.get(command);
      byCommand.set(command, { matcher: !same ? matcher : same.matcher && matcher ? `${same.matcher}|${matcher}` : undefined, hook: { ...hook, command } });
    }
    return [event, [...byCommand.values()].map(({ matcher, hook }) => ({ ...(matcher && { matcher }), hooks: [hook] }))];
  }));
}

/** hooks 객체에서 root 의 훅을 wanted 로 맞춘다. 전에 등록했지만 이제 없는 이벤트의 것은 뺀다. */
function place(target, wanted, root) {
  const prefix = `${slash(root)}/`.toLowerCase();
  const nameOf = (command) => {
    const text = slash(String(command ?? "")), at = text.toLowerCase().indexOf(prefix);
    return at < 0 ? null : text.slice(at + prefix.length).replace(/ --journal "[^"]*"$/, "");
  };
  for (const event of new Set([...Object.keys(target), ...Object.keys(wanted)])) {
    if (event in target && !Array.isArray(target[event])) continue;
    const next = placeHooks(target[event], wanted[event] ?? [], nameOf);
    if (next.length) target[event] = next;
    else if (target[event]?.length) delete target[event];
  }
}

/**
 * @param plugins [{ name, local }] decision-memory 와, 설정에 적힌 로컬 플러그인
 * @returns {{ok:boolean, notes:string[], codexCommands:string[]}} codexCommands 는 codex-trust 가 신뢰할 명령
 */
export function installPluginHooks({ root, home = os.homedir(), env = process.env, dry = false, hosts = ALL_HOSTS, plugins }) {
  const dotHome = dotskillsHome({ home, env }), bridge = bridgeFile(dotHome);
  const notes = [], codexCommands = [];
  let ok = true;
  const update = (label, file, change) => {
    try {
      const value = readJsonOrEmpty(file);
      if (!value) throw new Error("JSON 파싱 실패");
      change(value);
      if (writeJsonIfChanged(file, value, dry)) notes.push(`${label}: ${file}`);
    } catch (error) { ok = false; notes.push(`오류: ${label} 실패(${file}): ${error.message}`); }
  };
  const nested = (wanted, dir) => (value) => {
    if (!value.hooks || typeof value.hooks !== "object") value.hooks = {};
    place(value.hooks, wanted, dir);
  };
  const claudeDir = env.CLAUDE_HOME ? path.resolve(env.CLAUDE_HOME) : path.join(home, ".claude"), settings = path.join(claudeDir, "settings.json");
  const openCodeDir = env.OPENCODE_CONFIG_DIR ? path.resolve(env.OPENCODE_CONFIG_DIR) : path.join(home, ".config", "opencode"), openCodeConfig = path.join(openCodeDir, "opencode.json");

  for (const { name, dir: source, local = false } of plugins) {
    let hooks;
    try { hooks = readHooks(source); } catch (error) { ok = false; notes.push(`오류: ${name} 의 hooks.json 을 읽지 못했습니다: ${error.message}`); continue; }
    if (!hooks) continue;
    const at = (skills) => (local ? path.join(skills, name) : path.join(dotHome, DECISIONS));
    /** 같은 호스트의 project-journal 이 결정 요약을 넣으면 그 자리를 알려 요약이 두 번 실리지 않게 한다. */
    const journal = (dir) => (event) => (!local && dir && ["SessionStart", "PostCompact"].includes(event) ? ` --journal "${slash(dir)}"` : "");

    if (hosts.includes("claude")) {
      const skill = at(path.join(home, ".claude", "skills"));
      if (!local) update(`Claude ${name} 훅 등록`, settings, nested(entriesFor(hooks, skill, journal(path.join(home, ".claude", "skills", "project-journal"))), skill));
      else {
        if (!fs.existsSync(path.join(source, ".claude-plugin", "plugin.json"))) notes.push(`알림: ${name} 에 .claude-plugin/plugin.json 이 없어 Claude Code 가 훅을 읽지 않습니다`);
        // 마켓플레이스로 깐 같은 이름의 옛 사본은 스킬 폴더의 사본보다 우선한다.
        if (fs.existsSync(settings)) update(`Claude ${name}@dotskills 끔`, settings, (value) => { if (value.enabledPlugins?.[`${name}@dotskills`] === true) value.enabledPlugins[`${name}@dotskills`] = false; });
      }
    }

    for (const dir of hosts.includes("codex") ? codexHomes({ home, env }).filter((item) => fs.existsSync(item)) : []) {
      const config = path.join(dir, "config.toml");
      if (local && fs.existsSync(config)) {
        const before = fs.readFileSync(config, "utf8"), after = disableCodexPlugins(before, new Set([name]));
        if (after !== before) {
          if (!dry) fs.writeFileSync(config, after);
          notes.push(`Codex ${name}@dotskills 끔: ${config}`);
        }
      }
      const skill = at(path.join(home, ".codex", "skills")), journalDir = hasCodexPlugin(dir, "project-journal") ? path.join(dir, "plugins", "cache", "dotskills", "project-journal") : null;
      const wanted = entriesFor(hooks, skill, journal(journalDir));
      update(`Codex ${name} 훅 등록`, path.join(dir, "hooks.json"), nested(wanted, skill));
      codexCommands.push(...Object.values(wanted).flat().map((entry) => entry.hooks[0].command));
    }

    const needsBridge = hosts.includes("antigravity") || hosts.includes("opencode");
    try { if (needsBridge && syncFile(path.join(root, "scripts", "hook-bridge.mjs"), bridge, dry)) notes.push(`훅 다리 갱신: ${bridge}`); }
    catch (error) { ok = false; notes.push(`오류: 훅 다리를 놓지 못했습니다(${bridge}): ${error.message}`); continue; }

    for (const dir of hosts.includes("antigravity") ? discoverAgyConfigDirs({ home, env }) : []) {
      if (!fs.existsSync(dir) && !fs.existsSync(path.dirname(dir))) continue;
      const file = slash(path.join(at(path.join(dir, "skills")), "hooks", "hooks.json"));
      // 안쪽 훅의 시간 상한보다 조금 길게 잡아, 다리가 먼저 끊기지 않게 한다.
      const handler = (event, from) => ({ type: "command", command: `node "${slash(bridge)}" antigravity ${event} "${file}"`, timeout: 5 + Math.max(...hooks[from].flatMap((group) => group.hooks ?? []).map((hook) => hook.timeout ?? 30)) });
      const events = {
        ...(hooks.SessionStart && { SessionStart: [handler("SessionStart", "SessionStart")] }),
        ...(hooks.UserPromptSubmit && { PreInvocation: [handler("PreInvocation", "UserPromptSubmit")] }),
        ...(hooks.PreToolUse && { PreToolUse: [{ matcher: local ? "*" : AGY_GATED, hooks: [handler("PreToolUse", "PreToolUse")] }] }),
        ...(hooks.Stop && { Stop: [handler("Stop", "Stop")] }),
      };
      update(`Antigravity ${name} 훅 등록`, path.join(dir, "hooks.json"), (value) => {
        // 사용자가 enabled: false 로 꺼 두었으면 그대로 둔다.
        const { enabled } = value[openCodeFolder(name)] ?? {};
        value[openCodeFolder(name)] = { ...(enabled !== undefined && { enabled }), ...events };
      });
    }

    if (hosts.includes("opencode") && fs.existsSync(openCodeConfig)) {
      const folder = path.join(openCodeDir, "plugins", openCodeFolder(name)), hooksFile = slash(path.join(at(path.join(openCodeDir, "skills")), "hooks", "hooks.json"));
      const files = {
        "index.js": `// dotskills 설치기가 만든 파일입니다. 고쳐도 다음 설치에서 되돌아갑니다.\nimport { pathToFileURL } from "node:url";\n\nconst { openCodePlugin } = await import(pathToFileURL(${JSON.stringify(slash(bridge))}).href);\nexport default openCodePlugin(${JSON.stringify({ id: `dotskills.${name}`, hooksFile })});\n`,
        "package.json": `${JSON.stringify({ name: openCodeFolder(name), type: "module", private: true, main: "./index.js" }, null, 2)}\n`,
      };
      try {
        let changed = false;
        for (const [file, text] of Object.entries(files)) {
          const target = path.join(folder, file);
          if (fs.existsSync(target) && fs.readFileSync(target, "utf8") === text) continue;
          changed = true;
          if (!dry) { fs.mkdirSync(folder, { recursive: true }); fs.writeFileSync(target, text); }
        }
        if (changed) notes.push(`OpenCode ${name} 플러그인 갱신: ${folder}`);
      } catch (error) { ok = false; notes.push(`오류: OpenCode 플러그인 쓰기 실패(${folder}): ${error.message}`); continue; }
      // 옛 판이 <DOTSKILLS_HOME>/opencode/<이름> 으로 등록한 같은 플러그인은 뺀다. 함께 두면 두 번 돈다.
      const old = openCodePluginKey(path.join(dotHome, "opencode", name));
      update(`OpenCode ${name} 플러그인 등록`, openCodeConfig, (value) => { value.plugins = withOpenCodePlugin((value.plugins ?? []).filter((item) => openCodePluginKey(item) !== old), folder); });
    }
  }
  return { ok, notes, codexCommands: [...new Set(codexCommands)] };
}
