/**
 * protect-discover — 이 PC 의 저장소·보호 폴더를 찾아 tmp-clean 의 보호 목록에 더한다.
 *
 * 규칙(protect-targets.json)은 첫 커밋이나 폴더 모양으로 적으므로 경로가 PC 마다 달라도 된다.
 * 규칙에 맞는 폴더가 이 PC 에 없는 것은 정상이다. 멈추지 않고 알린다.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

const SKIP_DIRS = new Set(["node_modules", ".git", "$Recycle.Bin", "System Volume Information", "Windows", "Program Files", "Program Files (x86)", "ProgramData"]);

/** 준비된 드라이브의 루트와 종류. Windows 가 아니면 파일시스템 루트 하나다. */
export function listDrives() {
  if (process.platform !== "win32") return [{ root: path.parse(process.cwd()).root, type: "Fixed" }];
  try {
    const script = "[IO.DriveInfo]::GetDrives() | Where-Object IsReady | ForEach-Object { $_.Name + '|' + $_.DriveType }";
    return execFileSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", script], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 20_000, windowsHide: true })
      .split(/\r?\n/).filter(Boolean).map((line) => line.split("|")).map(([root, type]) => ({ root, type }));
  } catch {
    return [{ root: path.parse(os.homedir()).root, type: "Unknown" }];
  }
}

export const isRemote = (drive) => ["Network", "CDRom"].includes(drive.type);

export function defaultScanRoots({ env = process.env, home = os.homedir(), drives = listDrives() } = {}) {
  if (env.DOTSKILLS_PROTECT_SCAN_ROOTS) return env.DOTSKILLS_PROTECT_SCAN_ROOTS.split(path.delimiter).map((s) => s.trim()).filter(Boolean);
  // Windows 가 아니면 파일시스템 루트 전체를 훑지 않는다. 네트워크 드라이브는 이 PC 의 것이 아니고 느리다.
  return [home, ...(process.platform === "win32" ? drives.filter((drive) => !isRemote(drive)).map((drive) => drive.root) : [])];
}

export function gitRootCommit(dir) {
  try {
    const out = execFileSync("git", ["-C", dir, "rev-list", "--max-parents=0", "HEAD"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 3000,
    }).trim();
    return out.split(/\r?\n/)[0]?.trim() || "";
  } catch {
    return "";
  }
}

/** scanRoots 아래 maxDepth 단계까지의 폴더. 읽지 못하는 폴더와 링크는 건너뛴다. */
export function* walkFolders({ scanRoots = defaultScanRoots(), maxDepth = 2 } = {}) {
  const seen = new Set();
  const queue = scanRoots.map((dir) => ({ dir, depth: 1 }));
  while (queue.length) {
    const { dir, depth } = queue.shift();
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      if (!entry.isDirectory() || SKIP_DIRS.has(entry.name) || entry.name.startsWith("$")) continue;
      const full = path.join(dir, entry.name);
      if (seen.has(full)) continue;
      seen.add(full);
      yield full;
      if (depth < maxDepth) queue.push({ dir: full, depth: depth + 1 });
    }
  }
}

export function matchesSignature(dir, { name, markers = [], anyExt = [] }) {
  if (path.basename(dir).toLowerCase() !== String(name || "").toLowerCase()) return false;
  if (!markers.every((marker) => fs.existsSync(path.join(dir, marker)))) return false;
  if (!anyExt.length) return true;
  try { return fs.readdirSync(dir).some((file) => anyExt.some((ext) => file.toLowerCase().endsWith(ext.toLowerCase()))); } catch { return false; }
}

/** 규칙에 맞는 폴더와 그 이유. */
export function matchProtectRules(spec, { scanRoots, maxDepth } = {}) {
  const commits = new Map((spec.gitRootCommits || []).filter((rule) => rule.rootCommit).map((rule) => [String(rule.rootCommit).toLowerCase(), rule]));
  const signatures = spec.folderSignatures || [];
  if (!commits.size && !signatures.length) return [];
  const found = [];
  for (const dir of walkFolders({ scanRoots, maxDepth })) {
    const commit = commits.size && fs.existsSync(path.join(dir, ".git")) ? gitRootCommit(dir).toLowerCase() : "";
    if (commits.has(commit)) found.push({ path: dir, kind: "repository", rootCommit: commit });
    else if (signatures.some((rule) => matchesSignature(dir, rule))) found.push({ path: dir, kind: "folder" });
  }
  return found.sort((a, b) => (a.path < b.path ? -1 : 1));
}

export const readProtectRules = ({ root, dotHome }) => {
  const file = [path.join(dotHome, "protect-targets.json"), path.join(root, "scripts", "protect-targets.example.json")].find((candidate) => fs.existsSync(candidate));
  return file ? { file, spec: JSON.parse(fs.readFileSync(file, "utf8")) } : { file: null, spec: {} };
};

export function syncTmpcleanProtect({ root, dotHome, dry = false, scanRoots } = {}) {
  const { file, spec } = readProtectRules({ root, dotHome });
  const rules = (spec.gitRootCommits?.length || 0) + (spec.folderSignatures?.length || 0);
  const discovered = matchProtectRules(spec, { scanRoots }).map((item) => item.path);
  const warnings = rules && !discovered.length ? [`보호 규칙 ${rules}개에 맞는 폴더를 이 PC 에서 찾지 못했습니다(${file}). 이미 있던 보호 목록은 그대로 둡니다`] : [];
  const cfgFile = path.join(dotHome, "tmp-clean.json");
  let cfg = {};
  if (fs.existsSync(cfgFile)) {
    // 손상된 설정을 빈 것으로 보고 덮어쓰면 기존 보호 목록이 사라진다.
    try { cfg = JSON.parse(fs.readFileSync(cfgFile, "utf8").replace(/^\uFEFF/, "")) || {}; } catch (err) {
      return { added: 0, total: 0, file: cfgFile, discovered, warnings: [...warnings, `보호 목록을 읽지 못해 그대로 둡니다(${cfgFile}): ${err.message}`] };
    }
  }
  const existing = Array.isArray(cfg.protect) ? cfg.protect : [];
  const seen = new Set(existing.map(p => (process.platform === "win32" ? p.toLowerCase() : p)));
  const merged = [...existing];
  let added = 0;
  for (const p of discovered) {
    const key = process.platform === "win32" ? p.toLowerCase() : p;
    if (!seen.has(key)) {
      seen.add(key);
      merged.push(p);
      added++;
    }
  }
  if (!dry && added > 0) {
    fs.mkdirSync(path.dirname(cfgFile), { recursive: true });
    cfg.protect = merged;
    fs.writeFileSync(cfgFile, JSON.stringify(cfg, null, 2) + "\n", "utf8");
  }
  return { added, total: merged.length, file: cfgFile, discovered, warnings };
}
