/**
 * registry — 저장소의 플러그인 선언(dotskills.plugin.json)을 읽어 무엇을 켤지 정한다.
 *
 * 순서: --without > --with > config.enabledPlugins > 선언의 기본값.
 * 기본이 꺼짐인 플러그인도 이 PC 에 이미 깔려 있으면 그대로 유지한다. 끄려면 `disable` 로 명시한다.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { dotskillsHome } from "../dotskills-config.mjs";
import { t } from "./cli-i18n.mjs";
import { codexHomes, uniqueDirs } from "./codex-homes.mjs";
import { discoverAgyConfigDirs, grokHome } from "./hook-files.mjs";
import { ALL_HOSTS, findCommand } from "./machine.mjs";

export const DECLARATION = "dotskills.plugin.json";
/** cli.mjs 가 직접 처리하는 명령. 로컬 플러그인은 이 이름도 덮지 못한다. */
export const CORE_COMMANDS = ["worker", "install", "enable", "disable", "doctor", "uninstall", "migrate", "instructions", "tmp-clean", "dm"];
/** 저장소에서 뺀 플러그인. 옛 설치본과 지시문에 이름이 남아 있을 수 있다. */
export const RETIRED_PLUGINS = new Set(["skill-finder", "swarm", "dsctx", "codemap", "skill-reviewer", "skillspector", "skill-sync", "dual-track", "inbox", "subagent-tier", "korean-reply"]);

const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));

/** 이름 → 선언. dir 은 저장소 기준 상대 경로다. */
export function loadRegistry(root) {
  const plugins = new Map();
  const candidates = ["plugins", "skills"].flatMap((parent) => {
    const dir = path.join(root, parent);
    return fs.existsSync(dir) ? fs.readdirSync(dir).sort().map((name) => `${parent}/${name}`) : [];
  });
  for (const dir of candidates) {
    const file = path.join(root, dir, DECLARATION);
    if (!fs.existsSync(file)) continue;
    const spec = readJson(file);
    if (spec.name !== path.posix.basename(dir)) throw new Error(t("registry.nameMismatch", { file }));
    if (plugins.has(spec.name)) throw new Error(t("registry.duplicate", { file }));
    plugins.set(spec.name, { requires: {}, commands: [], ...spec, dir });
  }
  return plugins;
}

export function hostSkillRoots({ home = os.homedir(), env = process.env } = {}) {
  return {
    claude: [path.join(home, ".claude", "skills")],
    // 계정 홈의 skills 는 보통 ~/.codex 를 가리키는 링크다. 같은 폴더를 두 번 세지 않는다.
    codex: uniqueDirs([path.join(home, ".codex"), ...codexHomes({ home, env })].map((dir) => path.join(dir, "skills"))),
    antigravity: discoverAgyConfigDirs({ home, env }).map((dir) => path.join(dir, "skills")),
    opencode: [path.join(home, ".config", "opencode", "skills")],
    grok: [path.join(grokHome({ home, env }), "skills")],
  };
}

const isInstalled = (name, { home, env }) =>
  [...Object.values(hostSkillRoots({ home, env })).flat(),
    ...[".claude", ".codex"].map((host) => path.join(home, host, "skills-archive")),
    ...codexHomes({ home, env }).map((dir) => path.join(dir, "plugins", "cache", "dotskills"))]
    .some((dir) => fs.existsSync(path.join(dir, name)));

/** 켜는 데 필요한 것 중 이 PC 에 없는 것. engine 은 설치기가 따로 놓으므로 여기서 세지 않는다. */
export function missingRequirements(plugin, { home = os.homedir(), env = process.env } = {}) {
  const { anyBin = [], anyEnv = [] } = plugin.requires;
  const missing = [];
  const dotHome = dotskillsHome({ env, home });
  if (anyBin.length && !anyBin.some((bin) => findCommand(bin, { env, extraDirs: [path.join(dotHome, "bin"), path.join(dotHome, bin, "bin")] }))) missing.push(`binary not found: ${anyBin.join(", ")}`);
  if (anyEnv.length && !anyEnv.some((name) => env[name])) missing.push(`environment variable not set: ${anyEnv.join(" or ")}`);
  return missing;
}

/** 이름 → { enabled, reason, plugin }. 모르는 이름을 받으면 예외를 낸다. */
export function resolvePlugins({ registry, config, withNames = [], withoutNames = [], home = os.homedir(), env = process.env }) {
  const configured = config.enabledPlugins ?? {};
  for (const name of [...withNames, ...withoutNames]) if (!registry.has(name)) throw new Error(t("plugins.unknown", { name, names: [...registry.keys()].join(", ") }));
  const decide = (name, plugin) => {
    if (withoutNames.includes(name)) return [false, "--without"];
    if (withNames.includes(name)) return [true, "--with"];
    const setting = configured[name];
    if (typeof setting === "boolean") return [setting, "config"];
    if (setting !== "auto" && plugin.default === "on") return [true, "default"];
    if (isInstalled(name, { home, env })) return [true, "already installed"];
    if (setting !== "auto") return [false, "off by default"];
    const missing = missingRequirements(plugin, { home, env });
    return missing.length ? [false, missing.join("; ")] : [true, "auto"];
  };
  return new Map([...registry].map(([name, plugin]) => {
    const [enabled, reason] = decide(name, plugin);
    return [name, { enabled, reason, plugin }];
  }));
}

export function resolveHosts({ config, only = null, home = os.homedir(), env = process.env, detected }) {
  for (const host of only ?? []) if (!ALL_HOSTS.includes(host)) throw new Error(t("registry.unknownHost", { name: host, names: ALL_HOSTS.join(", ") }));
  return ALL_HOSTS.filter((host) => {
    if (only) return only.includes(host);
    const setting = config.hosts?.[host] ?? "auto";
    return typeof setting === "boolean" ? setting : detected[host];
  });
}

/**
 * 설정에 적힌 로컬 플러그인을 <DOTSKILLS_HOME>/local-plugins/<이름> 에서 읽는다.
 * 코어 플러그인·명령과 겹치거나, 적힌 커밋과 다른 사본은 쓰지 않고 errors 로 알린다.
 */
export function loadLocalPlugins({ registry, config, home = os.homedir(), env = process.env, fetch = false }) {
  const base = path.join(dotskillsHome({ env, home }), "local-plugins");
  const taken = new Set([...CORE_COMMANDS, ...[...registry.values()].flatMap((plugin) => plugin.commands)]);
  const plugins = [], errors = [], seen = new Set();
  for (const entry of config.localPlugins ?? []) {
    const name = entry.name.slice("local/".length), dir = path.join(base, name);
    const reject = (why) => errors.push(`${entry.name}: ${why}`);
    if (registry.has(name)) { reject(t("registry.coreName")); continue; }
    if (seen.has(name)) { reject(t("registry.listedTwice")); continue; }
    seen.add(name);
    try {
      if (entry.source === "git") syncGitPlugin({ dir, entry, fetch });
      if (!fs.existsSync(path.join(dir, "SKILL.md"))) { reject(t("registry.noSkill", { dir })); continue; }
      const file = path.join(dir, DECLARATION);
      const spec = fs.existsSync(file) ? readJson(file) : {};
      const commands = Array.isArray(spec.commands) ? spec.commands : [];
      const clash = commands.filter((command) => taken.has(command));
      if (clash.length) { reject(t("registry.clash", { commands: clash.join(", ") })); continue; }
      commands.forEach((command) => taken.add(command));
      plugins.push({ name, dir, commands, local: true });
    } catch (error) { reject(error.message); }
  }
  return { plugins, errors };
}

function syncGitPlugin({ dir, entry, fetch }) {
  const git = (...args) => execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 120_000, windowsHide: true }).trim();
  const head = () => { try { return git("-C", dir, "rev-parse", "HEAD"); } catch { return null; } };
  if (fs.existsSync(path.join(dir, ".git")) && head() === entry.ref) {
    if (git("-C", dir, "status", "--porcelain")) throw new Error(t("registry.modified", { dir }));
    return;
  }
  if (!fetch) throw new Error(t("registry.notFetched"));
  if (fs.existsSync(dir)) {
    if (!fs.existsSync(path.join(dir, ".git")) || git("-C", dir, "status", "--porcelain")) throw new Error(t("registry.occupied", { dir }));
  } else {
    fs.mkdirSync(dir, { recursive: true });
    git("-C", dir, "init", "-q");
  }
  git("-C", dir, "-c", "protocol.ext.allow=never", "fetch", "-q", "--depth", "1", "--", entry.repo, entry.ref);
  git("-C", dir, "checkout", "-q", "--detach", entry.ref);
}
