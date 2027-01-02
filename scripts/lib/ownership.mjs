/**
 * ownership — 설치기가 놓은 파일의 목록(<DOTSKILLS_HOME>/state/install-manifest.json)을 적고, 그 목록에 있는 것만 지운다.
 *
 * 여러 홈이 DOTSKILLS_HOME 하나를 함께 쓸 수 있어 항목마다 어느 홈에 설치했는지(home) 적고, 지금 홈의 것만 다룬다.
 * 함께 쓰는 파일(엔진·결정 기록 CLI)은 마지막 홈이 제거할 때 지운다. 홈마다 경로 표기(대소문자·링크)가 다를 수 있어 언제나 keyOf 로 견준다.
 * 훅 등록은 명령 글만으로는 누구 것인지 알 수 없어, 플러그인마다 어느 파일의 어느 이벤트에 무슨 명령을 적었는지(hooks) 함께 적는다.
 * 호스트들이 함께 쓰는 스킬은 원본의 파일들과, 그것을 가리키는 링크(link 칸)를 적는다. 지울 때는 링크만 지우고, 원본은 쓰는 홈이 없을 때 지운다.
 * 설치 전부터 있던 파일은 내용이 원본과 같아도 우리 것이 아니므로 지우지 않는다. 플러그인을 끌 때(disablePlugins)는 그런 파일도 훅으로 돌기 때문에 지우는 대신 state/disabled/ 로 옮긴다. 그 파일을 부르는 훅 등록은 설치기가 쓴 것이라 뺀다. 설치 뒤 사용자가 고친 파일은 해시가 달라 남긴다. 훅·MCP 등록은 우리 파일을 가리키는 항목만 빼므로 다른 도구의 등록은 그대로다.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { dotskillsHome, pathKey, writeJsonAtomic } from "../dotskills-config.mjs";
import { codexHomes, disableCodexPlugins } from "./codex-homes.mjs";
import { copyAside, disabledDir, discoverAgyConfigDirs, grokHooksFile, hostJson, openCodePluginKey, SHARED_HOOK_FILES, writeTextAtomic } from "./hook-files.mjs";
import { collectMap, OPENCODE_PLUGINS } from "./install-map.mjs";
import { backupBytes, fileGuard, instructionSources, sha256 as hashOf } from "./host-instructions.mjs";
import { removeCommonBlocks } from "./master-prompt-install.mjs";
import { bridgeFile, hookKey, openCodeFolder } from "./plugin-hooks-install.mjs";
import { hostSkillRoots, loadRegistry } from "./registry.mjs";
import { isLink, linksTo, removeLink, sharedSkillDir } from "./shared-skill.mjs";

const manifestFile = (options) => path.join(dotskillsHome(options), "state", "install-manifest.json");
const sha256 = (file) => createHash("sha256").update(fs.readFileSync(file)).digest("hex");
const isFile = (file) => { try { return fs.lstatSync(file).isFile(); } catch { return false; } };
// Host settings may be links. Ownership and deletion still require a regular directory entry.
const editableFile = file => fs.existsSync(file) && fs.statSync(file).isFile();
/** 목록의 항목이 놓은 자리에 아직 있는지, 놓은 그대로인지. */
const isPresent = (item) => (item.link ? linksTo(item.path, item.link) : isFile(item.path));
const isIntact = (item) => Boolean(item.link) || sha256(item.path) === item.sha256;
const folderKeys = new Map();
/** 파일 경로를 견줄 때 쓰는 글. 폴더마다 한 번만 디스크를 본다. */
function keyOf(file) {
  const dir = path.dirname(file), base = path.basename(file);
  if (!folderKeys.has(dir)) folderKeys.set(dir, pathKey(dir));
  return path.join(folderKeys.get(dir), process.platform === "win32" ? base.toLowerCase() : base);
}
const text = (file) => fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n").replace(/\s+$/, "");
const sameText = (a, b) => isFile(a) && isFile(b) && text(a) === text(b);

function* filesUnder(dir, rel = "") {
  for (const entry of fs.existsSync(dir) ? fs.readdirSync(path.join(dir, rel), { withFileTypes: true }) : []) {
    if (entry.name === ".git" || entry.name === "node_modules") continue;
    const next = path.join(rel, entry.name);
    if (entry.isDirectory()) yield* filesUnder(dir, next);
    else if (entry.isFile()) yield next;
  }
}

const openCodeDir = ({ home, env }) => (env.OPENCODE_CONFIG_DIR ? path.resolve(env.OPENCODE_CONFIG_DIR) : path.join(home, ".config", "opencode"));
const claudeDir = ({ home, env }) => (env.CLAUDE_HOME ? path.resolve(env.CLAUDE_HOME) : path.join(home, ".claude"));

/** 지금 엔진과, 설치기가 새 엔진을 놓을 때 앞의 것을 옮겨 두는 자리. */
const engineFiles = (dotHome) => ["", ".prev"].map((suffix) => path.join(dotHome, "bin", `dotskills${suffix}${process.platform === "win32" ? ".exe" : ""}`));

/** 설치기가 파일을 놓는 자리 가운데 지금 파일이 있는 곳. ours 는 그 파일이 우리가 놓은 내용인지다. */
function placedFiles({ root, sources, home, env }) {
  const dotHome = dotskillsHome({ home, env }), placed = new Map();
  const locals = new Set(sources.filter((source) => source.local).map(({ name }) => name));
  const add = (file, plugin, ours = true) => { if (isFile(file)) placed.set(keyOf(file), { path: file, plugin, ours, ...(locals.has(plugin) && { local: true }) }); };
  const addCopy = (from, to, plugin) => add(to, plugin, sameText(from, to));
  const addTree = (from, to, plugin) => { for (const rel of filesUnder(from)) addCopy(path.join(from, rel), path.join(to, rel), plugin); };
  const parents = [...Object.values(hostSkillRoots({ home, env })).flat(),
    ...[".claude", ".codex"].map((host) => path.join(home, host, "skills-archive"))];
  for (const { name, dir } of sources) {
    const store = sharedSkillDir(name, { home, env });
    for (const parent of parents) {
      const to = path.join(parent, name);
      if (linksTo(to, store)) placed.set(keyOf(to), { path: to, plugin: name, ours: true, link: store });
      else addTree(dir, to, name);
    }
    if (fs.existsSync(store)) addTree(dir, store, name);
  }
  addTree(path.join(root, "plugins", "decision-memory"), path.join(dotHome, "decision-memory"), "decision-memory");
  const hooksDir = path.join(claudeDir({ home, env }), "hooks");
  for (const [from, to] of [...SHARED_HOOK_FILES, ["scripts/worktree-safety.mjs", "worktree-safety.mjs"], ["scripts/push-worktree-cleanup.mjs", "push-worktree-cleanup.mjs"]]) {
    addCopy(path.join(root, from), path.join(hooksDir, to), "maintenance");
  }
  // 개인 저장소가 함께 놓은 파일. 스킬 폴더는 위에서 플러그인으로 셌다.
  for (const [dest, src, owner = "overlay"] of collectMap(home)) {
    const from = path.join(root, src);
    if (parents.some((parent) => dest.startsWith(parent + path.sep)) || !fs.existsSync(from)) continue;
    if (isFile(from)) addCopy(from, dest, owner);
    else addTree(from, dest, owner);
  }
  // 설치기가 만들어 쓰는 OpenCode 플러그인 폴더. 같은 이름의 남의 폴더를 세지 않도록 내용으로 우리 것인지 본다.
  for (const [folder, mark, plugin] of [...OPENCODE_PLUGINS, ...[...locals].map((name) => [openCodeFolder(name), path.basename(bridgeFile(dotHome)), name])]) {
    const dir = path.join(openCodeDir({ home, env }), "plugins", folder), index = path.join(dir, "index.js");
    const ours = isFile(index) && text(index).includes(mark);
    for (const name of ["index.js", "package.json"]) add(path.join(dir, name), plugin, ours);
  }
  // 여러 플러그인이 함께 쓰므로 하나를 꺼도 지우지 않는다.
  add(bridgeFile(dotHome), "hook-bridge");
  for (const file of engineFiles(dotHome)) add(file, "engine");
  for (const rel of filesUnder(path.join(dotHome, "gortex", "bin"))) add(path.join(dotHome, "gortex", "bin", rel), "gortex");
  add(path.join(home, ".dotskills", "hooks", "context-mode-post-tool.mjs"), "context-mode");
  add(path.join(dotHome, "MASTER_PROMPT.md"), "master-prompt");
  return [...placed.values()];
}

/**
 * 파일을 놓기 전에 부른다. 설치 자리에 이미 있던 남의 파일들을 keyOf 글로 돌려준다.
 * 전에 우리가 놓았다고 적어 둔 파일은 남의 파일이 아니다.
 */
export function snapshotForeign({ root, sources, home = os.homedir(), env = process.env }) {
  const known = new Set((readAll({ home, env })?.files ?? []).map((item) => keyOf(item.path)));
  const foreign = new Set(placedFiles({ root, sources, home, env }).filter((item) => !item.link).map((item) => keyOf(item.path)).filter((key) => !known.has(key)));
  // 남의 엔진은 설치하면서 .prev 로 옮겨지므로 그 자리도 남의 것이다.
  const [engine, previous] = engineFiles(dotskillsHome({ home, env })).map(keyOf);
  if (foreign.has(engine)) foreign.add(previous);
  return foreign;
}

/** 원래 있던 것을 보관하고 우리 것으로 덮어쓴 파일은 이제 우리 것이다. foreign 에서 뺀다. */
export const claimReplaced = (foreign, files) => files.forEach((file) => foreign.delete(keyOf(file)));

/**
 * 지금 놓여 있는 파일 가운데 내용이 원본과 같은 것.
 * files 는 설치기가 놓은 것이고, preexisting 은 설치 전부터 있던(foreign) 것이라 제거할 때 등록만 뺀다.
 */
export function collectOwned({ root, sources, foreign, home = os.homedir(), env = process.env }) {
  // 이번에 폴더와 링크가 서로 바뀌었을 수 있다. 다시 풀어야 링크 너머의 파일과 이번에 놓은 사본을 가린다.
  folderKeys.clear();
  const placed = placedFiles({ root, sources, home, env }).filter((item) => item.ours).sort((a, b) => (a.path < b.path ? -1 : 1));
  return {
    files: placed.filter((item) => !foreign.has(keyOf(item.path))).map(({ ours, ...item }) => (item.link ? item : { ...item, sha256: sha256(item.path) })),
    preexisting: placed.filter((item) => foreign.has(keyOf(item.path))).map(({ ours, ...item }) => item),
  };
}

function isFrom(home) {
  const own = pathKey(home), same = new Map();
  return ({ home: dir }) => {
    if (typeof dir !== "string") return false;
    if (!same.has(dir)) same.set(dir, pathKey(dir) === own);
    return same.get(dir);
  };
}

/** 모든 홈의 항목. */
function readAll({ home, env }) {
  const file = manifestFile({ home, env });
  return fs.existsSync(file) ? { preexisting: [], hooks: [], ...JSON.parse(fs.readFileSync(file, "utf8")) } : null;
}

/** 지금 홈의 항목. 목록 파일이 없으면 null 이다. */
export function readManifest({ home = os.homedir(), env = process.env } = {}) {
  const all = readAll({ home, env }), mine = isFrom(home);
  return all && { ...all, files: all.files.filter(mine), preexisting: all.preexisting.filter(mine), hooks: all.hooks.filter(mine) };
}

/** 같은 DOTSKILLS_HOME 을 쓰는 다른 홈들. 이미 있던 파일을 인수하기만 한(preexisting) 홈도 센다. */
export function otherHomes({ home = os.homedir(), env = process.env } = {}) {
  const mine = isFrom(home), all = readAll({ home, env });
  const homes = new Set([...all?.files ?? [], ...all?.preexisting ?? []].filter((item) => !mine(item)).map((item) => item.home ?? "알 수 없는 홈"));
  return [...new Map([...homes].map((dir) => [pathKey(dir), dir])).values()];
}

/** 이 홈에 설치기가 놓았고 그대로인 파일인지 답하는 함수. 새 판에서 사라진 파일을 지워도 되는지 볼 때 쓴다. */
export function ownedChecker({ home = os.homedir(), env = process.env } = {}) {
  const recorded = new Map((readManifest({ home, env })?.files ?? []).map((item) => [keyOf(item.path), item.sha256]));
  return (file) => recorded.has(keyOf(file)) && isFile(file) && sha256(file) === recorded.get(keyOf(file));
}

/** 이 홈의 훅 등록 기록을 바꿔 적는다. 등록한 직후에 불러, 설치가 그 뒤에 멈춰도 우리 훅을 알아보게 한다. */
export function writeHookRecords(hooks, { home = os.homedir(), env = process.env } = {}) {
  const all = readAll({ home, env }) ?? { version: 1, files: [], preexisting: [], hooks: [] }, mine = isFrom(home);
  if (!hooks.length && !all.hooks.some(mine)) return;
  writeJsonAtomic(manifestFile({ home, env }), { ...all, hooks: [...hooks.map((item) => ({ ...item, home: path.resolve(home) })), ...all.hooks.filter((item) => !mine(item))] });
}

/** 이번에 놓은 것에, 전에 놓았고 아직 그대로인 것을 더해 적는다. 다른 홈의 항목은 남긴다. */
export function writeManifest({ files, preexisting, createdConfigs = [] }, { home = os.homedir(), env = process.env } = {}) {
  // 이번에 폴더를 링크로 바꿨을 수 있다. 다시 풀어야 옛 사본의 항목이 공유 원본의 파일로 세어져 빠진다.
  folderKeys.clear();
  const now = new Set([...files, ...preexisting].map((item) => keyOf(item.path))), all = readAll({ home, env }) ?? { files: [], preexisting: [], hooks: [] };
  const mine = isFrom(home), stamp = (item) => ({ ...item, home: path.resolve(home) });
  const still = (item) => mine(item) && !now.has(keyOf(item.path)) && isPresent(item), theirs = (item) => !mine(item);
  // 함께 쓰는 파일을 이번에 새 판으로 바꿨으면 다른 홈의 항목에도 새 해시를 적는다. 옛 해시로 두면 사용자가 고친 파일로 보인다.
  const hashes = new Map(files.map((item) => [keyOf(item.path), item.sha256]));
  writeJsonAtomic(manifestFile({ home, env }), {
    version: 1,
    files: [...files.map(stamp), ...all.files.filter((item) => still(item) && isIntact(item)),
      ...all.files.filter(theirs).map((item) => (item.link ? item : { ...item, sha256: hashes.get(keyOf(item.path)) ?? item.sha256 }))],
    preexisting: [...preexisting.map(stamp), ...all.preexisting.filter(still), ...all.preexisting.filter(theirs)],
    hooks: all.hooks,
    createdConfigs: [...(all.createdConfigs ?? []).filter(item => isFile(item.path)), ...createdConfigs.map(file => stamp({ path: file }))],
  });
}

// 따옴표는 "<폴더>"/파일 처럼 경로 중간에서 닫힐 수 있어 빼고 견준다.
const slashes = (value) => String(value).replaceAll("\\", "/").replaceAll('"', "").toLowerCase();

/** 훅 묶음 배열에서 mine(명령, 묶음) 에 맞는 명령만 뺀다. 비게 된 묶음은 없앤다. */
function dropCommands(list, mine) {
  return list.flatMap((entry) => {
    if (mine(entry?.command, entry)) return [];
    if (!Array.isArray(entry?.hooks) || !entry.hooks.some((hook) => mine(hook?.command, entry))) return [entry];
    const hooks = entry.hooks.filter((hook) => !mine(hook?.command, entry));
    return hooks.length ? [{ ...entry, hooks }] : [];
  });
}

/** { 이벤트: 묶음 배열 } 에서 빼고, 비게 된 이벤트도 없앤다. */
function dropFromEvents(events, mine) {
  for (const [event, list] of Object.entries(events)) {
    if (!Array.isArray(list)) continue;
    const next = dropCommands(list, (command, entry) => mine(command, entry, event));
    if (next.length) events[event] = next;
    else if (list.length) delete events[event];
  }
  return events;
}

/** Codex 홈의 skills 가 링크면 훅은 어느 쪽 표기로든 적혀 있을 수 있다. 같은 파일의 모든 표기를 돌려준다. */
function spellings(files, { home, env }) {
  const roots = codexHomes({ home, env }).map((dir) => path.join(dir, "skills")).map((dir) => [dir, pathKey(dir) + path.sep]);
  return files.flatMap((file) => {
    const key = keyOf(file), hits = roots.filter(([, root]) => key.startsWith(root));
    return hits.length ? [file, ...hits.map(([dir, root]) => path.join(dir, key.slice(root.length)))] : [file];
  });
}

/** 플러그인의 훅이 놓이는 자리들. 설치 목록에 없는 옛 판의 등록도 이 글로 찾는다. */
function hookPlaces(name, { home, env }) {
  const claudeHooks = path.join(claudeDir({ home, env }), "hooks");
  return [
    ...[...Object.values(hostSkillRoots({ home, env })).flat(), ...codexHomes({ home, env }).map((dir) => path.join(dir, "skills"))].map((dir) => path.join(dir, name) + path.sep),
    ...({
      "decision-memory": [path.join(dotskillsHome({ home, env }), "decision-memory") + path.sep],
      "maintenance": ["push-worktree-cleanup.mjs", "secreview-worktree-cleanup.mjs"].map((file) => path.join(claudeHooks, file)),
      "context-mode": [path.join(home, ".dotskills", "hooks", "context-mode-post-tool.mjs"), `${path.join(dotskillsHome({ home, env }), "bin", process.platform === "win32" ? "dotskills.exe" : "dotskills")} context hook`],
    }[name] ?? []),
  ];
}

/** OpenCode 플러그인 폴더 가운데 그 이름의 dotskills 것. 남이 만든 같은 이름의 폴더는 세지 않는다. */
function openCodeFolders(name, { home, env }) {
  const plugins = path.join(openCodeDir({ home, env }), "plugins");
  const folders = [path.join(dotskillsHome({ home, env }), "opencode", name), path.join(plugins, name), path.join(plugins, openCodeFolder(name)), ...OPENCODE_PLUGINS.filter(([, , owner]) => owner === name).map(([folder]) => path.join(plugins, folder))];
  return folders.filter((dir) => ["package.json", "index.js", path.join("opencode", "index.js")].map((file) => path.join(dir, file)).some((file) => isFile(file) && /dotskills/i.test(text(file))));
}

/**
 * 우리 등록을 뺀 뒤의 설정 파일 내용들. 바뀌지 않는 파일은 넣지 않는다.
 * hooks 는 설치 목록에 적어 둔 등록이다. 우리 파일의 경로가 들지 않은 명령도 이것으로 찾는다.
 * undo 는 다시 켤 때 설치기가 스스로 되살리지 못하는 등록이고, failed 는 고치지 못한 파일이다.
 */
function unregister({ home, env, owned: files, hooks, plugins, created }) {
  const owned = spellings(files, { home, env });
  const edits = [], problems = [], undo = [], folders = [...owned, ...[...plugins ?? []].flatMap((name) => hookPlaces(name, { home, env }))].map(slashes);
  const mine = (command) => typeof command === "string" && folders.some((folder) => slashes(command).includes(folder));
  /** 그 파일에서 우리 훅인지 답하는 함수. */
  const mineIn = (file) => {
    const keys = new Set(hooks.filter((item) => keyOf(item.file) === keyOf(file)).map(hookKey));
    return (command, entry, event) => mine(command) || keys.has(hookKey({ event, matcher: entry?.matcher, command }));
  };
  const failed = new Set();
  const edit = (file, change) => {
    if (!editableFile(file)) return;
    // 링크로 이어진 같은 파일은 앞에서 고친 글에 이어 고친다.
    const key = pathKey(file), earlier = edits.find((item) => item.key === key);
    const bytes = earlier?.bytes ?? fs.readFileSync(file), isCurrent = earlier?.isCurrent ?? fileGuard(file, hashOf(bytes)), original = bytes.toString("utf8"), before = earlier?.after ?? original;
    try {
      const after = change(before);
      if (after === null || after === before) return;
      if (!Buffer.from(original, "utf8").equals(bytes)) throw new Error("UTF-8 이 아니라 다시 쓰면 글자가 깨집니다. 직접 지우십시오");
      if (earlier) earlier.after = after;
      else edits.push({ file, key, bytes, after, isCurrent });
    } catch (error) { failed.add(keyOf(file)); problems.push(`${file}: ${error.message}`); }
  };
  const editJson = (file, change) => edit(file, (before) => {
    const value = JSON.parse(before.replace(/^\uFEFF/, "")), original = JSON.stringify(value);
    change(value);
    const empty = !Object.keys(value).length ||
      (path.basename(file) === "opencode.json" && Object.keys(value).every(key => key === "$schema")) || (path.basename(file) === "hooks.json" &&
      Object.keys(value).length === 1 && value.hooks && !Array.isArray(value.hooks) &&
      typeof value.hooks === "object" && !Object.keys(value.hooks).length);
    if (empty && isFile(file) && created.has(pathKey(file))) return "";
    return JSON.stringify(value) === original ? null : hostJson(file, value);
  });
  const nested = (file) => (value) => { if (value.hooks && typeof value.hooks === "object") dropFromEvents(value.hooks, mineIn(file)); };
  const dropGortexServer = (value) => {
    if (plugins && !plugins.has("gortex")) return;
    const server = value.mcpServers?.gortex;
    if (server && isOurGortex(server.command, server.args)) delete value.mcpServers.gortex;
  };
  const isOurGortex = (command, args) => mine(command) || JSON.stringify(args) === '["mcp","--tools","compact"]';
  const settings = path.join(claudeDir({ home, env }), "settings.json");
  editJson(settings, (value) => {
    nested(settings)(value);
    // 마켓플레이스로 깐 같은 이름의 플러그인은 스킬 폴더의 사본보다 우선하므로 함께 끈다.
    for (const name of plugins ?? []) if (value.enabledPlugins?.[`${name}@dotskills`] === true) {
      value.enabledPlugins[`${name}@dotskills`] = false;
      undo.push({ plugin: name, claudePlugin: `${name}@dotskills` });
    }
  });
  const codexDirs = codexHomes({ home, env });
  for (const file of codexDirs.map((dir) => path.join(dir, "hooks.json"))) editJson(file, nested(file));
  const grokHooks = grokHooksFile({ home, env });
  edit(grokHooks, (before) => {
    const value = JSON.parse(before.replace(/^\uFEFF/, "")), original = JSON.stringify(value);
    nested(grokHooks)(value);
    if (JSON.stringify(value) === original) return null;
    // 우리 훅만 들어 있던 파일이면 빈 글을 돌려주어 지우게 한다.
    return isFile(grokHooks) && Object.keys(value).length === 1 && !Object.keys(value.hooks).length ? "" : hostJson(grokHooks, value);
  });
  editJson(path.join(home, ".claude.json"), dropGortexServer);
  for (const dir of discoverAgyConfigDirs({ home, env })) {
    editJson(path.join(dir, "mcp_config.json"), dropGortexServer);
    const file = path.join(dir, "hooks.json"), isMine = mineIn(file);
    editJson(file, (value) => {
      for (const [name, events] of Object.entries(value)) {
        if (!events || typeof events !== "object" || Array.isArray(events)) continue;
        const had = Object.keys(events).length;
        if (had && !Object.keys(dropFromEvents(events, isMine)).length) delete value[name];
      }
    });
  }
  editJson(path.join(openCodeDir({ home, env }), "opencode.json"), (value) => {
    const ours = new Set(owned.filter(file => path.basename(file) === "index.js").map(openCodePluginKey).filter(Boolean));
    for (const key of ["plugin", "plugins"]) {
      if (!Array.isArray(value[key])) continue;
      for (const name of plugins ?? []) {
        const folders = new Set(openCodeFolders(name, { home, env }).map(openCodePluginKey));
        for (const item of value[key]) if (folders.has(openCodePluginKey(item))) undo.push({ plugin: name, openCodePlugin: item });
        for (const folder of folders) ours.add(folder);
      }
      value[key] = value[key].filter(item => !ours.has(openCodePluginKey(item)));
      if (!value[key].length) delete value[key];
    }
  });
  const dropGortexSection = (before) => {
    const section = /^\[mcp_servers\.gortex\]\r?\n(?:(?!\[).*(?:\r?\n|$))*(?:\[mcp_servers\.gortex\.[^\]]+\]\r?\n(?:(?!\[).*(?:\r?\n|$))*)*/m;
    const found = section.exec(before);
    return found && (mine(found[0]) || found[0].includes('["mcp", "--tools", "compact"]')) ? before.replace(section, "") : before;
  };
  for (const dir of codexDirs) edit(path.join(dir, "config.toml"), (before) => {
    const rest = !plugins || plugins.has("gortex") ? dropGortexSection(before) : before;
    return plugins ? disableCodexPlugins(rest, plugins) : rest;
  });
  if (!plugins || plugins.has("master-prompt")) for (const { file, role, writable } of instructionSources({ home, env })) {
    if (role !== "source") continue;
    if (writable) edit(file, removeCommonBlocks);
    else if (fs.existsSync(file) && fs.statSync(file).isFile()) {
      try {
        const original = text(file);
        if (removeCommonBlocks(original) !== original) problems.push(file + ": 계정별 사본 또는 외부 링크에 관리 블록이 남아 있습니다");
      } catch (error) { problems.push(file + ": " + error.message); }
    }
  }
  return { edits, problems, undo, failed };
}

function pruneEmpty(dir, stop) {
  const inside = (current) => { const rel = path.relative(stop, current); return rel && rel.split(path.sep)[0] !== ".." && !path.isAbsolute(rel); };
  for (let current = dir; inside(current); current = path.dirname(current)) {
    try { if (fs.lstatSync(current).isSymbolicLink()) return; fs.rmdirSync(current); } catch { return; }
  }
}

// 이 가운데 하나라도 남으면 호스트가 폴더를 플러그인이나 스킬로 읽는다. 옛 판에만 있던 것도 함께 치운다.
const ACTIVE_FILES = [".claude-plugin/plugin.json", ".codex-plugin/plugin.json", "hooks/hooks.json", "SKILL.md"].map((file) => path.normalize(file));

/**
 * 스킬 폴더에 있는 그 플러그인의 파일. 설치 전부터 있던 것과 고친 것도 넣고, 원본에 없는 개인 파일은 넣지 않는다.
 * 이름만 같은 남의 스킬이면 빈 배열이다.
 */
function installedPluginFiles({ root, plugins, recorded, home, env }) {
  const registry = loadRegistry(root), found = new Map();
  for (const name of plugins) {
    const source = path.join(root, registry.get(name).dir), rels = [...new Set([...filesUnder(source), ...ACTIVE_FILES])];
    for (const parent of Object.values(hostSkillRoots({ home, env })).flat()) {
      const dir = path.join(parent, name), prefix = pathKey(dir) + path.sep;
      const declared = () => { try { return JSON.parse(text(path.join(dir, ".claude-plugin", "plugin.json"))).name === name; } catch { return false; } };
      if (!declared() && !recorded.some((item) => item.plugin === name && keyOf(item.path).startsWith(prefix)) && !rels.some((rel) => sameText(path.join(source, rel), path.join(dir, rel)))) continue;
      if (isLink(dir)) { found.set(keyOf(dir), dir); continue; }
      for (const rel of rels) if (isFile(path.join(dir, rel))) found.set(keyOf(path.join(dir, rel)), path.join(dir, rel));
    }
  }
  return [...found.values()];
}

const undoFile = (options) => path.join(dotskillsHome(options), "state", "disabled-registrations.json");
const readUndo = (options) => (fs.existsSync(undoFile(options)) ? JSON.parse(fs.readFileSync(undoFile(options), "utf8")).entries : []);

/**
 * 플러그인을 완전히 끈다. removeOwned 에 더해, 설치 목록이 없던 판이 놓은 것까지 모든 호스트에서 훅이 돌지 않게 한다.
 * 우리가 놓지 않은 파일은 지우지 않고 state/disabled/<시각>/ 으로 옮긴다.
 * @returns removeOwned 의 결과에 moved(옮긴 원래 경로들)와 movedDir 를 더한 것
 */
export function disablePlugins({ root, home = os.homedir(), env = process.env, plugins, dry = false }) {
  const mine = isFrom(home), all = readAll({ home, env });
  const recorded = [...all?.files ?? [], ...all?.preexisting ?? []].filter(mine);
  const present = installedPluginFiles({ root, plugins, recorded, home, env });
  const result = removeOwned({ home, env, plugins, dry });
  const removed = new Set(result.removed.map(keyOf)), moving = present.filter((file) => !removed.has(keyOf(file)));
  const base = disabledDir({ home, env });
  result.moved = moving;
  result.movedDir = moving.length ? base : null;
  const movedKeys = new Set(moving.map(keyOf));
  result.kept = result.kept.filter((file) => !movedKeys.has(keyOf(file)));
  if (dry) return result;
  for (const file of moving) {
    try {
      // 링크 너머의 원본은 다른 호스트나 사용자가 쓴다.
      if (isLink(file)) { removeLink(file); continue; }
      // 데이터 폴더가 다른 드라이브에 있을 수 있어 이름 바꾸기 대신 복사한 뒤 지운다.
      copyAside(file, base, home);
      fs.rmSync(file);
      pruneEmpty(path.dirname(file), home);
    } catch (error) { result.problems.push(`${file}: ${error.message}`); }
  }
  result.moved = moving.filter((file) => !fs.existsSync(file));
  if (result.undo.length) {
    const entries = readUndo({ home, env }), added = result.undo.map((item) => ({ home: path.resolve(home), ...item }));
    writeJsonAtomic(undoFile({ home, env }), { version: 1, entries: [...entries, ...added.filter((item) => !entries.some((have) => JSON.stringify(have) === JSON.stringify(item)))] });
  }
  return result;
}

/** 끌 때 뺀 등록 가운데 설치기가 되살리지 못하는 것을 되돌리고, 고친 파일을 돌려준다. */
export function restoreRegistrations(name, { home = os.homedir(), env = process.env } = {}) {
  const entries = readUndo({ home, env }), mine = isFrom(home), chosen = entries.filter((item) => item.plugin === name && mine(item)), changed = [];
  if (!chosen.length) return changed;
  const change = (file, apply) => {
    if (!editableFile(file)) return;
    const value = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "")), before = JSON.stringify(value);
    apply(value);
    if (JSON.stringify(value) !== before) { writeTextAtomic(file, hostJson(file, value)); changed.push(file); }
  };
  change(path.join(claudeDir({ home, env }), "settings.json"), (value) => {
    for (const { claudePlugin } of chosen) if (claudePlugin && value.enabledPlugins?.[claudePlugin] === false) value.enabledPlugins[claudePlugin] = true;
  });
  change(path.join(openCodeDir({ home, env }), "opencode.json"), (value) => {
    for (const { openCodePlugin } of chosen) {
      const key = openCodePlugin && openCodePluginKey(openCodePlugin);
      if (key && fs.existsSync(key) && !(value.plugin ?? []).some((item) => openCodePluginKey(item) === key)) value.plugin = [...value.plugin ?? [], openCodePlugin];
    }
  });
  writeJsonAtomic(undoFile({ home, env }), { version: 1, entries: entries.filter((item) => !chosen.includes(item)) });
  return changed;
}

/**
 * 목록에 있는 이 홈의 파일과 그 등록을 지운다. 다른 홈도 쓰는 파일은 등록만 빼고 남긴다. plugins 를 주면 그 플러그인 것만 지운다.
 * 목록이 없으면 문제로 알리되, plugins 를 주면 목록 없이 찾을 수 있는 등록은 뺀다.
 * @returns {{removed:string[], kept:string[], edited:string[], problems:string[], undo:object[], backupDir:string|null}}
 */
export function removeOwned({ home = os.homedir(), env = process.env, plugins = null, dry = false }) {
  const dotHome = dotskillsHome({ home, env }), recorded = readAll({ home, env }), all = recorded ?? { files: [], preexisting: [], hooks: [] };
  if (!recorded && !plugins) return { removed: [], kept: [], edited: [], problems: ["설치 목록(state/install-manifest.json)이 없습니다. install 을 한 번 실행하면 만들어집니다"], undo: [], backupDir: null };
  const mine = isFrom(home), wanted = (item) => mine(item) && (!plugins || plugins.has(item.plugin));
  const chosen = all.files.filter(wanted);
  // 다른 홈도 쓰는 파일. 데이터 폴더의 파일은 묶음(플러그인)째 쓰므로, 다른 홈이 그 묶음을 쓰면 직전 엔진처럼 이 홈만 적은 파일도 남긴다.
  // 인수만 한 홈(preexisting)도 그 파일을 쓴다.
  const data = pathKey(dotHome) + path.sep, inData = (item) => keyOf(item.path).startsWith(data);
  const theirs = [...all.files, ...all.preexisting].filter((item) => !mine(item));
  const byPath = new Map(theirs.map((item) => [keyOf(item.path), item])), byPlugin = new Map(theirs.filter(inData).map((item) => [item.plugin, item]));
  const heirOf = (item) => byPath.get(keyOf(item.path)) ?? (inData(item) ? byPlugin.get(item.plugin) : undefined);
  const heirs = new Map(chosen.map((item) => [item, heirOf(item)]).filter(([, heir]) => heir));
  const present = chosen.filter((item) => !heirs.has(item) && isPresent(item));
  // 링크를 먼저 지운다. 원본부터 지우다 멈추면 호스트가 끊어진 링크를 읽는다.
  const unchanged = present.filter(isIntact).sort((a, b) => Boolean(b.link) - Boolean(a.link));
  const created = new Set((all.createdConfigs ?? []).filter(mine).map(item => pathKey(item.path)));
  const { edits, problems, undo, failed: unread } = unregister({
    home, env, plugins, created, hooks: all.hooks.filter(wanted),
    owned: [...chosen, ...all.preexisting.filter(wanted)].map((item) => item.path),
  });
  const result = { removed: unchanged.map((item) => item.path), kept: present.filter((item) => !unchanged.includes(item)).map((item) => item.path), edited: edits.map((item) => item.file), problems, undo, backupDir: null };
  if (dry) return result;
  // 등록을 먼저 뺀다. 순서가 반대면 중간에 멈췄을 때 없는 파일을 부르는 훅이 남는다.
  if (edits.length) {
    result.backupDir = path.join(dotHome, "state", "uninstall-backup", new Date().toISOString().replace(/[:.]/g, "-"));
    edits.forEach(({ file, bytes }, index) => backupBytes(result.backupDir, `${index}-${path.basename(file)}`, bytes));
    const emptied = [];
    for (const { file, after, isCurrent } of edits) {
      const isEmptied = after === "" && isFile(file) && (file === grokHooksFile({ home, env }) || created.has(pathKey(file)));
      // 등록이 남은 채 파일을 지우면 없는 훅을 부르게 되므로 여기서 멈춘다. 설치 목록은 그대로라 다시 실행하면 이어진다.
      if (isEmptied ? !isCurrent() : !writeTextAtomic(file, after, isCurrent)) throw new Error(`읽은 뒤 다른 프로그램이 고친 파일이라 덮지 않고 멈췄습니다: ${file}. 다시 실행하십시오. 고치기 전 사본: ${result.backupDir}`);
      if (isEmptied) { fs.rmSync(file); emptied.push(path.dirname(file)); }
    }
    for (const dir of emptied) pruneEmpty(dir, home);
  }
  const failed = new Set(), inUse = [];
  for (const item of unchanged) {
    // 지우지 못한 링크가 가리키는 원본은 남긴다. 지우면 호스트가 끊어진 링크를 읽는다.
    if (inUse.some((store) => keyOf(item.path).startsWith(store))) { failed.add(item.path); continue; }
    try { if (item.link) removeLink(item.path); else fs.rmSync(item.path); pruneEmpty(path.dirname(item.path), home); }
    catch (error) {
      failed.add(item.path);
      if (item.link) inUse.push(pathKey(item.link) + path.sep);
      result.problems.push(`${item.path}: ${error.message}${item.link ? ` (링크를 지우지 못해 공유 원본도 남깁니다: ${item.link})` : ""}`);
    }
  }
  result.removed = result.removed.filter((file) => !failed.has(file));
  if (recorded) writeJsonAtomic(manifestFile({ home, env }), {
    version: 1,
    createdConfigs: (all.createdConfigs ?? []).filter(item => isFile(item.path)),
    files: all.files.flatMap((item) => {
      if (!wanted(item) || failed.has(item.path)) return [item];
      const heir = heirs.get(item);
      return heir && keyOf(heir.path) !== keyOf(item.path) ? [{ ...item, home: heir.home }] : [];
    }),
    preexisting: all.preexisting.filter((item) => !wanted(item)),
    // 고치지 못한 파일의 기록은 남겨 다음번에 다시 뺀다.
    hooks: all.hooks.filter((item) => !wanted(item) || unread.has(keyOf(item.file))),
  });
  return result;
}
