import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

export function globToRegExp(glob) {
  const escaped = String(glob || "").trim().replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".");
  return new RegExp(`^${escaped}$`, "i");
}

export function matchWorktreePattern(name, pattern = "secreview*") {
  const patterns = Array.isArray(pattern) ? pattern : [pattern || "secreview*"];
  const base = String(name || "").trim();
  if (!base) return false;
  return patterns.some(p => p && globToRegExp(p).test(base));
}

export function findRepoRoot(startDir = process.cwd()) {
  let cur = path.resolve(startDir || process.cwd());
  if (fs.existsSync(cur) && fs.statSync(cur).isFile()) cur = path.dirname(cur);
  while (true) {
    if (
      fs.existsSync(path.join(cur, ".dotskills", "audit-profile.json")) ||
      fs.existsSync(path.join(cur, ".git"))
    ) {
      return cur;
    }
    const parent = path.dirname(cur);
    if (parent === cur) return path.resolve(startDir || process.cwd());
    cur = parent;
  }
}

export function profilePath(repoRoot) {
  return path.join(path.resolve(repoRoot), ".dotskills", "audit-profile.json");
}

export function stampPath(repoRoot) {
  return path.join(path.resolve(repoRoot), ".dotskills", "audit-gate-stamp.json");
}

export function roundsPath(repoRoot) {
  return path.join(path.resolve(repoRoot), ".dotskills", "audit-rounds.json");
}

export function overridesPath(repoRoot) {
  return path.join(path.resolve(repoRoot), ".dotskills", "audit-overrides.json");
}

export function handoffStampPath(repoRoot) {
  return path.join(path.resolve(repoRoot), ".dotskills", "handoff-review-stamp.json");
}

export function registryPath(env = process.env) {
  if (env?.BLIND_AUDIT_REGISTRY && String(env.BLIND_AUDIT_REGISTRY).trim()) {
    return path.resolve(String(env.BLIND_AUDIT_REGISTRY).trim());
  }
  const home = env?.DOTSKILLS_HOME || path.join(os.homedir(), ".dotskills");
  return path.join(home, "audit-registry.json");
}

export function loadAuditRegistry(env = process.env) {
  const file = registryPath(env);
  const empty = { sessions: {}, items: {}, tmpPrefixes: [], repos: [] };
  if (!fs.existsSync(file)) return empty;
  try {
    const j = JSON.parse(fs.readFileSync(file, "utf8"));
    return {
      sessions: j?.sessions && typeof j.sessions === "object" ? j.sessions : {},
      items: j?.items && typeof j.items === "object" ? j.items : {},
      tmpPrefixes: Array.isArray(j?.tmpPrefixes) ? j.tmpPrefixes : [],
      repos: Array.isArray(j?.repos) ? j.repos : [],
    };
  } catch {
    return empty;
  }
}

export function saveAuditRegistry(data, env = process.env) {
  const file = registryPath(env);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + "\n", "utf8");
  return file;
}

export function normalizeSessionKey(id) {
  return String(id || "").trim().replace(/^orca_session_id:/i, "").toLowerCase();
}

export function loadAuditProfile(repoRoot) {
  const file = profilePath(repoRoot);
  if (!fs.existsSync(file)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch (e) {
    return { active: true, _parseError: e?.message || String(e), _file: file };
  }
}

export function isBlindAuditWorker(cwd = process.cwd(), env = process.env, profile = null) {
  if (String(env?.BLIND_AUDIT_WORKER ?? "").trim() === "1") return true;
  const resolved = path.resolve(cwd || process.cwd());
  let cur = resolved;
  while (true) {
    if (fs.existsSync(path.join(cur, ".blind-audit-worker"))) return true;
    if (fs.existsSync(path.join(cur, ".git"))) break;
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  const pat = profile?.blindWorktreePattern || "secreview*";
  if (matchWorktreePattern(path.basename(resolved), pat)) return true;
  if (cur !== resolved && matchWorktreePattern(path.basename(cur), pat)) return true;
  return false;
}

export function gitExec(args, cwd) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  }).trim();
}

export function currentHead(repoRoot) {
  try {
    return gitExec(["rev-parse", "HEAD"], repoRoot);
  } catch {
    return null;
  }
}

export function suiteIds(requiredSuites = []) {
  return (Array.isArray(requiredSuites) ? requiredSuites : []).map(s => {
    if (typeof s === "string") return s.trim();
    return String(s?.name || s?.cmd || "").trim();
  }).filter(Boolean);
}
