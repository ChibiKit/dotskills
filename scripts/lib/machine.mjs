/** machine — 이 PC 를 감지해 <DOTSKILLS_HOME>/state/machine.json 에 적는다. 지워도 다시 만들어지고 다른 PC 로 옮기지 않는다. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { dotskillsHome, writeJsonAtomic } from "../dotskills-config.mjs";
import { discoverAgyConfigDirs, grokHome } from "./hook-files.mjs";
import { commonRepositoryRoot } from "../protect-marker.mjs";
import { defaultScanRoots, gitRootCommit, listDrives, walkFolders } from "./protect-discover.mjs";

export const ALL_HOSTS = ["claude", "codex", "antigravity", "opencode", "grok"];

export function findCommand(bin, { env = process.env, extraDirs = [] } = {}) {
  const exts = process.platform === "win32" ? [".exe", ".cmd", ".bat", ""] : [""];
  for (const dir of [...extraDirs, ...String(env.PATH || env.Path || "").split(path.delimiter).filter(Boolean)]) {
    for (const ext of exts) {
      const file = path.join(dir, bin + ext);
      try { if (fs.statSync(file).isFile()) return file; } catch { /* 다음 후보 */ }
    }
  }
  return null;
}

/** 호스트마다 환경변수 → 설정 폴더 → 실행 파일 순으로 본다. */
export function detectHosts({ home = os.homedir(), env = process.env } = {}) {
  const has = (vars, dir, bin) => vars.some((name) => env[name]) || fs.existsSync(dir) || Boolean(findCommand(bin, { env }));
  return {
    claude: has(["CLAUDE_HOME"], path.join(home, ".claude"), "claude"),
    codex: has(["CODEX_HOME"], path.join(home, ".codex"), "codex"),
    antigravity: has(["AGY_CONFIG_DIR", "ANTIGRAVITY_CONFIG_DIR", "GEMINI_CONFIG_DIR"], path.join(home, ".gemini"), "agy"),
    opencode: has(["OPENCODE_CONFIG_DIR"], path.join(home, ".config", "opencode"), "opencode"),
    grok: has(["GROK_HOME"], grokHome({ home, env }), "grok"),
  };
}

const isDirectory = (dir) => { try { return fs.statSync(dir).isDirectory(); } catch { return false; } };
const machineFile = (options) => path.join(dotskillsHome(options), "state", "machine.json");

export function readMachine({ home = os.homedir(), env = process.env } = {}) {
  // 손상됐으면 버리고 다시 감지한다.
  try { return JSON.parse(fs.readFileSync(machineFile({ home, env }), "utf8")); } catch { return null; }
}

/** dir 을 품은 git 저장소의 루트. 연결 워크트리면 공통 저장소의 루트다. */
function enclosingRepository(dir) {
  for (let current = path.resolve(dir); ; current = path.dirname(current)) {
    if (fs.existsSync(path.join(current, ".git"))) {
      try { return commonRepositoryRoot(current) ?? current; } catch { return null; }
    }
    if (path.dirname(current) === current) return null;
  }
}

/**
 * 저장소는 지금 폴더가 속한 것과 전에 찾아 둔 것만 적는다.
 * discover 면 드라이브를 훑어 다시 찾는다(폴더 두 단계, 수십 초가 걸릴 수 있다).
 */
export function detectMachine({ home = os.homedir(), env = process.env, cwd = process.cwd(), discover = false, scanRoots } = {}) {
  const drives = listDrives();
  const known = new Map();
  const add = (dir) => {
    // 연결 워크트리(.git 이 파일)는 세지 않는다. 세면 저장소 기준 상대 위치가 워크트리 수만큼 늘어난다.
    if (known.has(dir) || !isDirectory(path.join(dir, ".git"))) return;
    const rootCommit = gitRootCommit(dir);
    if (rootCommit) known.set(dir, rootCommit);
  };
  for (const item of readMachine({ home, env })?.repositories ?? []) if (typeof item?.path === "string") add(item.path);
  const current = enclosingRepository(cwd);
  if (current) add(current);
  if (discover) for (const dir of walkFolders({ scanRoots: scanRoots ?? defaultScanRoots({ env, home, drives }) })) add(dir);
  return {
    version: 1,
    detectedAt: new Date().toISOString(),
    os: { platform: process.platform, arch: process.arch, release: os.release() },
    home,
    temp: os.tmpdir(),
    memoryBytes: os.totalmem(),
    cpus: os.cpus().length,
    hosts: detectHosts({ home, env }),
    agyConfigDirs: discoverAgyConfigDirs({ home, env }).filter((dir) => fs.existsSync(dir)),
    drives,
    repositories: [...known].map(([dir, rootCommit]) => ({ path: dir, rootCommit })).sort((a, b) => (a.path < b.path ? -1 : 1)),
  };
}

export function writeMachine(machine, { home = os.homedir(), env = process.env } = {}) {
  const file = machineFile({ home, env });
  writeJsonAtomic(file, machine);
  return file;
}
