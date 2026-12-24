/**
 * worktree-common — 워크트리를 지우는 훅들이 함께 쓰는 경로 비교·보호 목록·프로세스 점유 판정.
 *
 * 설치본은 <CLAUDE_HOME|~/.claude>/hooks/ 에 훅과 나란히 놓이므로 같은 폴더의 파일과 Node 내장 모듈만 쓴다.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { loadConfig, loadLocalState, resolvePortablePath } from "./dotskills-config.mjs";
import { isMarkerName, outerProtection, readDeclaration } from "./protect-marker.mjs";

// 저장소 안 기록 폴더. PC 마다 다른 이름은 state/local.json 의 protectBoth·protectWorktreePath 에 둔다.
const PROTECTED_SEGMENT_RE = /^\.journal$/i;
const TARGET_PROC_NAMES = new Set([
  "cargo", "cargo.exe",
  "rustc", "rustc.exe",
  "node", "node.exe",
  "vitest", "vitest.exe",
  "agy", "agy.exe",
  "codex", "codex.exe",
  "claude", "claude.exe",
  "opencode", "opencode.exe",
  "grok", "grok.exe",
  "python", "python.exe",
  "python3", "python3.exe",
  "pythonw", "pythonw.exe",
]);

/** 하나라도 전체가 맞으면 참인 정규식. 대소문자는 무시한다. */
export function globsToRegExp(globs) {
  const one = (glob) => glob.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".");
  return new RegExp(`^(?:${globs.map(one).join("|") || "(?!)"})$`, "i");
}

export function normalizePathForMatch(p, platform = process.platform) {
  if (!p) return "";
  const resolved = path.resolve(String(p)).replace(/\\/g, "/").replace(/\/+$/, "");
  return platform === "win32" ? resolved.toLowerCase() : resolved;
}

export function isSubpathOrEqual(child, parent, platform = process.platform) {
  const c = normalizePathForMatch(child, platform);
  const p = normalizePathForMatch(parent, platform);
  if (!c || !p) return false;
  return c === p || c.startsWith(`${p}/`);
}

/** tmp-clean 보호 경로. 설정이 있는데 읽지 못하거나 형식이 틀리면 무엇이 보호 대상인지 모르므로 예외를 낸다. */
export function loadProtectedPaths({ home = os.homedir(), env = process.env } = {}) {
  const dotHome = env.DOTSKILLS_HOME ? path.resolve(env.DOTSKILLS_HOME) : path.join(home, ".dotskills");
  const file = path.join(dotHome, "tmp-clean.json");
  let protect = [];
  try {
    const config = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!config || typeof config !== "object" || Array.isArray(config)) throw new Error("최상위가 객체가 아님");
    if ("protect" in config) protect = config.protect;
    if (!Array.isArray(protect) || !protect.every((p) => typeof p === "string" && p.trim())) throw new Error("protect 가 경로 문자열 배열이 아님");
  } catch (err) {
    if (err?.code !== "ENOENT") throw new Error(`tmp-clean 보호 설정을 읽지 못함(${file}): ${err?.message || err}`);
  }
  const extra = String(env.WORKTREE_CLEANUP_PROTECT || "").split(path.delimiter);
  return [...protect, ...extra].map((p) => p.trim()).filter(Boolean);
}

export function isProtectedPath(targetPath, protectedPaths = [], platform = process.platform) {
  const norm = normalizePathForMatch(targetPath, platform);
  if (!norm) return true;
  const segments = norm.split("/").filter(Boolean);
  if (segments.some((seg) => PROTECTED_SEGMENT_RE.test(seg))) {
    return true;
  }
  for (const prot of protectedPaths) {
    if (isSubpathOrEqual(norm, prot, platform)) return true;
  }
  return false;
}

export function parseWorktreePorcelain(stdout) {
  const blocks = String(stdout || "").trim().split(/\r?\n\r?\n+/);
  const worktrees = [];
  for (const block of blocks) {
    if (!block.trim()) continue;
    const entry = {
      path: "",
      head: "",
      branch: null,
      detached: false,
      bare: false,
      locked: false,
      prunable: false,
    };
    for (const rawLine of block.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (line.startsWith("worktree ")) {
        entry.path = line.slice("worktree ".length).trim();
      } else if (line.startsWith("HEAD ")) {
        entry.head = line.slice("HEAD ".length).trim();
      } else if (line.startsWith("branch ")) {
        entry.branch = line.slice("branch ".length).trim();
      } else if (line === "detached") {
        entry.detached = true;
      } else if (line === "bare") {
        entry.bare = true;
      } else if (line === "locked" || line.startsWith("locked ")) {
        entry.locked = true;
      } else if (line === "prunable" || line.startsWith("prunable ")) {
        entry.prunable = true;
      }
    }
    if (entry.path) worktrees.push(entry);
  }
  return worktrees;
}

/**
 * 워크트리 정리에 쓰는 설정과 보호 선언. 설정을 해석하지 못하면 무엇이 보호 대상인지 모르므로 예외를 낸다.
 * reasonFor 는 폴더 자신과 바깥을, entryReason 은 안쪽을 훑다 만난 항목 하나를, deepReason 은 안팎 전부를 본다.
 */
export function loadWorktreeGuard({ dir, env = process.env, home = os.homedir() }) {
  const loaded = loadConfig({ env, home, cwd: dir });
  if (!loaded.ok) throw new Error(`설정을 해석하지 못함: ${loaded.errors[0]}`);
  const { protectedPaths, worktreeCleanup } = loaded.config;
  const local = loadLocalState({ env, home });
  const names = globsToRegExp([...local.protectBoth, ...local.protectWorktreePath]);
  const signatures = protectedPaths.flatMap((item) => (item.signature ? [item.signature] : []));
  const rootCommits = new Set(protectedPaths.flatMap((item) => (item.gitRootCommit ? [item.gitRootCommit.toLowerCase()] : [])));
  const paths = protectedPaths.flatMap((item) => (item.path ? [resolvePortablePath(item.path, { env, home })] : [])).filter(Boolean);
  const hasSignature = (folder) => signatures.some((entries) => entries.every((name) => fs.lstatSync(path.join(folder, name), { throwIfNoEntry: false })));
  const entryReason = (parent, entry) => {
    if (isMarkerName(entry.name) && readDeclaration(parent).worktreeCleanup) return "protected-marker";
    return entry.isDirectory() && hasSignature(path.join(parent, entry.name)) ? "protected-config" : "";
  };
  const guard = {
    enabled: worktreeCleanup.enabled,
    integrationBranches: [...new Set([...worktreeCleanup.integrationBranches, ...local.integrationBranches])],
    entryReason,
    /** 지우면 설정의 보호 경로가 함께 사라지는가. */
    holds: (target) => paths.some((folder) => isSubpathOrEqual(folder, target)),
    reasonFor(target) {
      const chain = [path.resolve(target)];
      while (path.dirname(chain.at(-1)) !== chain.at(-1)) chain.push(path.dirname(chain.at(-1)));
      if (outerProtection(target).worktreeCleanup) return "protected-marker";
      if (chain.some((folder) => names.test(path.basename(folder)))) return "excluded";
      if (paths.some((folder) => isSubpathOrEqual(target, folder)) || chain.some(hasSignature)) return "protected-config";
      if (rootCommits.size) {
        const roots = execFileSync("git", ["-C", target, "rev-list", "--max-parents=0", "HEAD"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 15_000, windowsHide: true });
        if (roots.split(/\s+/).some((commit) => rootCommits.has(commit))) return "protected-config";
      }
      return "";
    },
    deepReason(target) {
      if (!fs.existsSync(target)) return "";
      try {
        const outer = guard.reasonFor(target) || (guard.holds(target) ? "protected-config" : "");
        if (outer) return outer;
        const dirs = [path.resolve(target)];
        while (dirs.length) {
          const current = dirs.pop();
          for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
            const reason = entryReason(current, entry);
            if (reason) return reason;
            if (entry.isDirectory()) dirs.push(path.join(current, entry.name));
          }
        }
        return "";
      } catch {
        return "protect-check-failed";
      }
    },
  };
  return guard;
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function isWorktreeActiveByProcess(wtPath, processes = [], currentCwd = "", platform = process.platform) {
  if (currentCwd && isSubpathOrEqual(currentCwd, wtPath, platform)) {
    return true;
  }
  // Check git index.lock inside worktree gitdir if present
  try {
    const dotGit = path.join(wtPath, ".git");
    if (fs.existsSync(dotGit)) {
      const st = fs.statSync(dotGit);
      if (st.isFile()) {
        const content = fs.readFileSync(dotGit, "utf8");
        const m = /^gitdir:\s*(.+)$/im.exec(content);
        if (m) {
          const gitDir = path.resolve(wtPath, m[1].trim());
          if (fs.existsSync(path.join(gitDir, "index.lock"))) return true;
        }
      } else if (st.isDirectory()) {
        if (fs.existsSync(path.join(dotGit, "index.lock"))) return true;
      }
    }
  } catch { /* ignore */ }
  const normWt = normalizePathForMatch(wtPath, platform);
  if (!normWt) return false;
  const boundaryRe = new RegExp(`(^|[^a-z0-9_/-])${escapeRegExp(normWt)}(?=$|[/\\s"'\\x00,;:])`, platform === "win32" ? "i" : "");

  for (const proc of processes) {
    if (!proc) continue;
    const pname = String(proc.name || "").trim().toLowerCase();
    if (pname && !TARGET_PROC_NAMES.has(pname)) continue;
    const cmd = String(proc.commandLine || "").replace(/\\/g, "/");
    const cwd = String(proc.cwd || "").replace(/\\/g, "/");
    const cmdNorm = platform === "win32" ? cmd.toLowerCase() : cmd;
    const cwdNorm = platform === "win32" ? cwd.toLowerCase() : cwd;
    if ((cwdNorm && isSubpathOrEqual(cwdNorm, normWt, platform)) || (cmdNorm && boundaryRe.test(cmdNorm))) {
      return true;
    }
  }
  return false;
}
