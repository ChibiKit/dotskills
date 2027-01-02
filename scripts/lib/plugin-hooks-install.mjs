/**
 * plugin-hooks-install — 플러그인 폴더의 hooks/hooks.json(Claude 형식) 하나를 다섯 호스트에 등록한다.
 *
 * 결정 기억은 <DOTSKILLS_HOME>/decision-memory 의 사본 하나를 모든 호스트가 함께 부른다.
 * 로컬 플러그인은 호스트마다 놓인 스킬 폴더의 사본을 부른다. Claude 는 그 폴더의 훅을 스스로 읽으므로 등록하지 않는다.
 * Antigravity·OpenCode·Grok 은 형식이나 도구 이름이 달라 hook-bridge.mjs 를 거친다.
 * Claude·Codex 의 세션 시작은 플러그인마다 등록하지 않고 hook-bridge.mjs 하나만 등록한다. 어느 플러그인을 돌릴지는 다리가 그때 찾는다.
 *
 * 명령 글만으로는 누가 적은 훅인지 알 수 없으므로, 적은 명령을 records 로 돌려주고 다음 설치에서 recorded 로 받아 그 자리만 바꾸거나 뺀다.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { dotskillsHome, pathKey } from "../dotskills-config.mjs";
import { commandGroups, readHooks as hooksIn, timeoutOf } from "../hook-bridge.mjs";
import { codexHomes, disableCodexPlugins, hasCodexPlugin } from "./codex-homes.mjs";
import { discoverAgyConfigDirs, grokHome, grokHooksFile, openCodePluginKey, placeHooks, syncFile, withOpenCodePlugin } from "./hook-files.mjs";
import { patching } from "./host-config-patch.mjs";
import { ALL_HOSTS } from "./machine.mjs";

const DECISIONS = "decision-memory";
// 세션 시작 항목 하나를 설치 목록에 적을 때 쓰는 이름. 플러그인 하나의 것이 아니다.
const SESSION_ENTRY = "hook-bridge";
const SESSION_TIMEOUT_SEC = 20;
// 결정 훅이 볼 도구만 적는다. 읽기 도구는 개인키 파일을 막으려고 본다.
const AGY_GATED = "run_command|write_file|edit_file|write_to_file|replace_file_content|multi_replace_file_content|view_file|read_file|read_many_files";
// Grok 은 Claude 의 도구 이름을 자기 것으로 바꿔 견준다. write 는 이름표에 없어 따로 적는다.
const GROK_GATED = "Edit|Write|write|MultiEdit|NotebookEdit|Task|Bash|Shell|run_terminal_command|run_terminal_cmd|StrReplace|search_replace|hashline_edit|EditNotebook|apply_patch|Read|read_file|hashline_read|Grep|grep|hashline_grep";
const slash = (file) => file.replaceAll("\\", "/");
export const bridgeFile = (dotHome) => path.join(dotHome, "hooks", "hook-bridge.mjs");
/** OpenCode plugins/ 에 만드는 폴더 이름. 사용자가 손으로 만든 같은 이름의 플러그인과 겹치지 않게 앞에 붙인다. */
export const openCodeFolder = (name) => `dotskills-${name}`;

/** 설치 목록에 적는 훅 하나를 견줄 때 쓰는 글. */
export const hookKey = ({ event, matcher, command }) => JSON.stringify([event, matcher ?? "", command]);

/** 그 플러그인의 훅 가운데 옮길 수 있는 것(이벤트 → 묶음들)과 못 옮기는 이유. hooks.json 이 없으면 declared 가 false 다. */
function readHooks(dir) {
  const file = path.join(dir, "hooks", "hooks.json");
  if (!fs.existsSync(file)) return { declared: false, hooks: {}, skipped: [] };
  const read = Object.entries(hooksIn(file)).map(([event, value]) => [event, commandGroups(value)]);
  return {
    declared: true,
    hooks: Object.fromEntries(read.filter(([, { groups }]) => groups.length).map(([event, { groups }]) => [event, groups])),
    skipped: read.flatMap(([event, { skipped }]) => [...new Set(skipped)].map((why) => `${event}(${why})`)),
  };
}

/** 이벤트 → 훅 하나씩만 든 묶음들. 같은 명령이 matcher 만 달리 여러 번 나오면 하나로 합친다. */
function entriesFor(hooks, root, argsFor = () => "") {
  return Object.fromEntries(Object.entries(hooks).map(([event, groups]) => {
    const byCommand = new Map();
    for (const { matcher, hooks: list } of groups) for (const hook of list) {
      const command = hook.command.replaceAll("${CLAUDE_PLUGIN_ROOT}", slash(root)) + argsFor(event), same = byCommand.get(command);
      byCommand.set(command, { matcher: !same ? matcher : same.matcher && matcher ? `${same.matcher}|${matcher}` : undefined, hook: { ...hook, command } });
    }
    return [event, [...byCommand.values()].map(({ matcher, hook }) => ({ ...(matcher && { matcher }), hooks: [hook] }))];
  }));
}

/**
 * hooks 객체에서 우리 훅을 wanted 로 맞추고, 우리가 적은 것으로 남길 { event, matcher, command } 들을 돌려준다.
 * 우리 훅은 전에 적었다고 기록된 것(recorded)과, prefix(우리 폴더나 파일)로 부르는 것이다. 뒤의 것은 기록이 없던 판의 등록을 찾는다.
 * 사용자가 이미 같은 명령을 적어 두었으면 더하지 않고 우리 것으로 세지도 않는다.
 */
function place(target, wanted, ours, recorded) {
  const prefix = ours.toLowerCase(), known = new Set(recorded.map(hookKey)), records = [];
  const tailOf = (command) => {
    const text = slash(String(command ?? "")).replace(/ --journal "[^"]*"$/, "").replaceAll('"', ""), at = text.toLowerCase().indexOf(prefix);
    return at < 0 ? null : text.slice(at + prefix.length);
  };
  for (const event of new Set([...Object.keys(target), ...Object.keys(wanted)])) {
    if (event in target && !Array.isArray(target[event])) continue;
    const keyOf = (command, entry) => hookKey({ event, matcher: entry?.matcher, command });
    const present = new Set((target[event] ?? []).flatMap((entry) => (Array.isArray(entry?.hooks) ? entry.hooks : [entry]).map((hook) => keyOf(hook?.command, entry))));
    const keyed = (wanted[event] ?? []).map((entry) => ({ entry, command: entry.hooks[0].command, key: keyOf(entry.hooks[0].command, entry) }))
      .filter(({ command, key }) => tailOf(command) !== null || known.has(key) || !present.has(key));
    const wantedKeys = new Set(keyed.map(({ key }) => key));
    // 같은 파일을 부르는데 인자나 따옴표만 달라진 훅은 옛것의 자리를 물려받는다.
    const heirs = new Map(keyed.filter(({ command, key }) => tailOf(command) !== null && !present.has(key)).map(({ command, key }) => [tailOf(command), key]));
    const next = placeHooks(target[event], keyed.map(({ entry }) => entry), (command, entry) => {
      const key = keyOf(command, entry), tail = tailOf(command);
      if (wantedKeys.has(key)) return key;
      if (tail !== null) return heirs.get(tail) ?? "stale";
      return known.has(key) ? "stale" : null;
    });
    if (next.length) target[event] = next;
    else if (target[event]?.length) delete target[event];
    records.push(...keyed.map(({ entry, command }) => ({ event, ...(entry.matcher && { matcher: entry.matcher }), command })));
  }
  return records;
}

/**
 * @param plugins [{ name, local }] decision-memory 와, 설정에 적힌 로컬 플러그인
 * @param recorded 전 설치의 records
 * @param sessionStart 세션 시작 훅을 낼 플러그인이 하나라도 켜져 있는지. 아니면 다리 항목을 뺀다
 * @param configs 설정을 모으는 HostConfigPatch. 주지 않으면 끝에 바로 쓴다
 * @returns {{ok:boolean, notes:string[], codexCommands:string[], records:object[]}} codexCommands 는 codex-trust 가 신뢰할 명령, records 는 설치 목록에 적을 등록 { plugin, local, file, event, matcher, command }
 */
export const installPluginHooks = patching(function registerPluginHooks({ root, home = os.homedir(), env = process.env, dry = false, hosts = ALL_HOSTS, plugins, recorded = [], sessionStart = plugins.some(({ name }) => name === DECISIONS), configs }) {
  const dotHome = dotskillsHome({ home, env }), bridge = bridgeFile(dotHome);
  const notes = [], codexCommands = [];
  let ok = true, records = recorded;
  const update = (label, file, change) => {
    try {
      const { changed, result } = configs.editJson(file, change);
      if (changed) notes.push(`${label}: ${file}`);
      return result;
    } catch (error) { ok = false; notes.push(`오류: ${label} 실패(${file}): ${error.message}`); return null; }
  };
  /** 훅 파일 하나를 고치고 그 파일의 기록을 바꾼다. 고치지 못했으면 옛 기록을 둔다. 적은 명령들을 돌려준다. */
  const register = ({ name, local }, label, file, change) => {
    const its = (item) => item.plugin === name && pathKey(item.file) === pathKey(file);
    const known = records.filter(its), placed = update(label, file, (value) => change(value, known));
    if (placed) records = [...records.filter((item) => !its(item)), ...placed.map((item) => ({ plugin: name, ...(local && { local }), file, ...item }))];
    return (placed ?? []).map((item) => item.command);
  };
  const nested = (wanted, dir) => (value, known) => {
    if (!value.hooks || typeof value.hooks !== "object") {
      if (!Object.keys(wanted).length) return [];
      value.hooks = {};
    }
    return place(value.hooks, wanted, typeof dir === "string" ? `${slash(dir)}/` : dir.prefix, known);
  };
  const claudeDir = env.CLAUDE_HOME ? path.resolve(env.CLAUDE_HOME) : path.join(home, ".claude"), settings = path.join(claudeDir, "settings.json");
  const openCodeDir = env.OPENCODE_CONFIG_DIR ? path.resolve(env.OPENCODE_CONFIG_DIR) : path.join(home, ".config", "opencode"), openCodeConfig = path.join(openCodeDir, "opencode.json");

  const installOne = ({ name, dir: source, local = false, openCodeOnly = false }) => {
    const targets = openCodeOnly ? hosts.filter(host => host === "opencode") : hosts;
    let declared, hooks, skipped;
    try { ({ declared, hooks, skipped } = readHooks(source)); } catch (error) { ok = false; notes.push(`오류: ${name} 의 hooks.json 을 읽지 못했습니다: ${error.message}`); return; }
    if (skipped.length) notes.push(`알림: ${name} 의 훅 가운데 명령이 아닌 것은 Codex·Antigravity·OpenCode·Grok 에 옮기지 않습니다: ${skipped.join(", ")}`);
    // 옮길 훅이 없어도 끝까지 간다. 전에 등록한 것을 빼야 한다.
    const { SessionStart: _, ...withoutStart } = hooks, direct = local ? hooks : withoutStart;
    const any = Object.keys(hooks).length > 0, plugin = { name, local };
    const at = (skills) => (local ? path.join(skills, name) : path.join(dotHome, DECISIONS));
    /** 같은 호스트의 project-journal 이 결정 요약을 넣으면 그 자리를 알려 요약이 두 번 실리지 않게 한다. */
    const journal = (dir) => (event) => (!local && dir && event === "PostCompact" ? ` --journal "${slash(dir)}"` : "");

    if (targets.includes("claude")) {
      const skill = at(path.join(home, ".claude", "skills"));
      if (!local) register(plugin, `Claude ${name} 훅 등록`, settings, nested(entriesFor(direct, skill, journal(path.join(home, ".claude", "skills", "project-journal"))), skill));
      else if (declared) {
        if (!fs.existsSync(path.join(source, ".claude-plugin", "plugin.json"))) notes.push(`알림: ${name} 에 .claude-plugin/plugin.json 이 없어 Claude Code 가 훅을 읽지 않습니다`);
        // 마켓플레이스로 깐 같은 이름의 옛 사본은 스킬 폴더의 사본보다 우선한다.
        if (fs.existsSync(settings)) update(`Claude ${name}@dotskills 끔`, settings, (value) => { if (value.enabledPlugins?.[`${name}@dotskills`] === true) value.enabledPlugins[`${name}@dotskills`] = false; });
      }
    }

    for (const dir of targets.includes("codex") ? codexHomes({ home, env }).filter((item) => fs.existsSync(item)) : []) {
      const config = path.join(dir, "config.toml");
      if (local && declared && fs.existsSync(config)) {
        if (configs.editText(config, (text) => disableCodexPlugins(text, new Set([name])))) notes.push(`Codex ${name}@dotskills 끔: ${config}`);
      }
      const skill = at(path.join(home, ".codex", "skills")), journalDir = hasCodexPlugin(dir, "project-journal") ? path.join(dir, "plugins", "cache", "dotskills", "project-journal") : null;
      codexCommands.push(...register(plugin, `Codex ${name} 훅 등록`, path.join(dir, "hooks.json"), nested(entriesFor(direct, skill, journal(journalDir)), skill)));
    }

    const needsBridge = any && (["antigravity", "opencode", "grok"].some((host) => targets.includes(host)));
    try { if (needsBridge && syncFile(path.join(root, "scripts", "hook-bridge.mjs"), bridge, dry)) notes.push(`훅 다리 갱신: ${bridge}`); }
    catch (error) { ok = false; notes.push(`오류: 훅 다리를 놓지 못했습니다(${bridge}): ${error.message}`); return; }

    // 안쪽 훅의 시간 상한보다 조금 길게 잡아, 다리가 먼저 끊기지 않게 한다.
    const outerTimeout = (from) => 5 + Math.max(...hooks[from].flatMap((group) => group.hooks).map(timeoutOf));

    if (targets.includes("grok")) {
      const skill = at(path.join(grokHome({ home, env }), "skills")), file = slash(path.join(skill, "hooks", "hooks.json"));
      const group = (event, { timeout = outerTimeout(event), matcher } = {}) => [{ ...(matcher && { matcher }), hooks: [{ type: "command", command: `node "${slash(bridge)}" grok ${event} "${file}"`, timeout }] }];
      const saved = ["SessionStart", "UserPromptSubmit", "PostCompact"].filter((event) => hooks[event]);
      const wanted = {
        ...Object.fromEntries([...saved, ...(hooks.Stop ? ["Stop"] : [])].map((event) => [event, group(event)])),
        ...(hooks.PreToolUse && { PreToolUse: group("PreToolUse", { matcher: local ? "*" : GROK_GATED }) }),
        // 위 세 이벤트의 글은 Grok 이 버린다. 다리가 적어 두었다가 다음 도구 결과에 붙인다.
        ...(saved.length && { PostToolUse: group("PostToolUse", { matcher: "*", timeout: 5 }) }),
      };
      register(plugin, `Grok ${name} 훅 등록`, grokHooksFile({ home, env }), nested(wanted, skill));
    }

    for (const dir of targets.includes("antigravity") ? discoverAgyConfigDirs({ home, env }) : []) {
      if (!fs.existsSync(dir) && !fs.existsSync(path.dirname(dir))) continue;
      const file = slash(path.join(at(path.join(dir, "skills")), "hooks", "hooks.json"));
      const handler = (event, from) => ({ type: "command", command: `node "${slash(bridge)}" antigravity ${event} "${file}"`, timeout: outerTimeout(from) });
      const events = {
        ...(hooks.SessionStart && { SessionStart: [handler("SessionStart", "SessionStart")] }),
        ...(hooks.UserPromptSubmit && { PreInvocation: [handler("PreInvocation", "UserPromptSubmit")] }),
        ...(hooks.PreToolUse && { PreToolUse: [{ matcher: local ? "*" : AGY_GATED, hooks: [handler("PreToolUse", "PreToolUse")] }] }),
        ...(hooks.Stop && { Stop: [handler("Stop", "Stop")] }),
      };
      register(plugin, `Antigravity ${name} 훅 등록`, path.join(dir, "hooks.json"), (value) => {
        // 사용자가 enabled: false 로 꺼 두었으면 그대로 둔다.
        const { enabled } = value[openCodeFolder(name)] ?? {}, block = { ...(enabled !== undefined && { enabled }), ...events };
        if (Object.keys(block).length) value[openCodeFolder(name)] = block;
        else delete value[openCodeFolder(name)];
        return Object.entries(events).flatMap(([event, list]) => list.map((entry) => ({ event, ...(entry.matcher && { matcher: entry.matcher }), command: (entry.hooks?.[0] ?? entry).command })));
      });
    }

    if (targets.includes("opencode") && fs.existsSync(openCodeConfig)) {
      // standalone-skill-install은 OPENCODE_CONFIG_DIR과 관계없이 홈에 스킬을 배치한다.
      const skillsRoot = openCodeOnly ? path.join(home, ".config", "opencode") : openCodeDir;
      const folder = path.join(openCodeDir, "plugins", openCodeFolder(name));
      const hooksFile = slash(path.join(at(path.join(skillsRoot, "skills")), "hooks", "hooks.json"));
      if (!any) {
        const index = path.join(folder, "index.js");
        // 다리를 부르는 index.js 만 설치기가 만든 것이다.
        if (!fs.existsSync(index) || !fs.readFileSync(index, "utf8").includes(path.basename(bridge))) return;
        const removed = update(`OpenCode ${name} 플러그인 해제`, openCodeConfig, (value) => {
          if (Array.isArray(value.plugins)) value.plugins = value.plugins.filter((item) => openCodePluginKey(item) !== openCodePluginKey(folder));
          return true;
        });
        // 등록을 뺀 설정을 쓴 다음에 파일을 지운다. 순서가 반대면 없는 파일을 부르는 등록이 남을 수 있다.
        if (removed) configs.after(openCodeConfig, () => {
          for (const file of ["index.js", "package.json"]) fs.rmSync(path.join(folder, file), { force: true });
          if (!fs.readdirSync(folder).length) fs.rmdirSync(folder);
        });
        return;
      }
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
      } catch (error) { ok = false; notes.push(`오류: OpenCode 플러그인 쓰기 실패(${folder}): ${error.message}`); return; }
      // 옛 판이 <DOTSKILLS_HOME>/opencode/<이름> 으로 등록한 같은 플러그인은 뺀다. 함께 두면 두 번 돈다.
      const old = openCodePluginKey(path.join(dotHome, "opencode", name));
      update(`OpenCode ${name} 플러그인 등록`, openCodeConfig, (value) => { value.plugins = withOpenCodePlugin((value.plugins ?? []).filter((item) => openCodePluginKey(item) !== old), folder); });
    }
  };
  /** Claude·Codex 의 세션 시작 항목 하나. */
  const installSessionStart = () => {
    const codexDirs = hosts.includes("codex") ? codexHomes({ home, env }).filter((dir) => fs.existsSync(dir)) : [];
    if (!hosts.includes("claude") && !codexDirs.length) return;
    if (sessionStart && syncFile(path.join(root, "scripts", "hook-bridge.mjs"), bridge, dry)) notes.push(`훅 다리 갱신: ${bridge}`);
    const put = (host, file, where) => register({ name: SESSION_ENTRY }, `${host === "claude" ? "Claude" : "Codex"} 세션 시작 훅 등록`, file, nested(
      sessionStart ? { SessionStart: [{ hooks: [{ type: "command", command: `node "${slash(bridge)}" ${host} SessionStart "${slash(where)}"`, timeout: SESSION_TIMEOUT_SEC }] }] } : {},
      { prefix: `${slash(bridge)} ` },
    ));
    if (hosts.includes("claude")) put("claude", settings, path.join(home, ".claude", "skills"));
    for (const dir of codexDirs) codexCommands.push(...put("codex", path.join(dir, "hooks.json"), dir));
  };
  for (const plugin of plugins) {
    // 하나가 잘못돼도 다음 플러그인과 남은 설치 단계는 계속한다.
    try { installOne(plugin); } catch (error) { ok = false; notes.push(`오류: ${plugin.name} 의 훅을 등록하지 못했습니다: ${error.message}`); }
  }
  try { installSessionStart(); } catch (error) { ok = false; notes.push(`오류: 세션 시작 훅을 등록하지 못했습니다: ${error.message}`); }
  return { ok, notes, codexCommands: [...new Set(codexCommands)], records };
});
