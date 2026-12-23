import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { codexHomes } from "./codex-homes.mjs";
import { ALL_HOSTS } from "./machine.mjs";

export function gortexBinName(platform = process.platform) {
  return platform === "win32" ? "gortex.exe" : "gortex";
}

function findGortexBin({ env = process.env, home = os.homedir(), dotHome, platform = process.platform } = {}) {
  const bin = gortexBinName(platform);
  const resolvedDotHome = dotHome || env.DOTSKILLS_HOME || path.join(home, ".dotskills");
  const candidates = [
    env.DOTSKILLS_GORTEX_BIN,
    env.GORTEX_BIN,
    path.join(resolvedDotHome, "gortex", "bin", bin),
    path.join(resolvedDotHome, "bin", bin),
    platform === "win32" && env.LOCALAPPDATA ? path.join(env.LOCALAPPDATA, "Programs", "gortex", bin) : null,
    path.join(home, ".local", "bin", bin),
    "/usr/local/bin/gortex",
  ].filter(Boolean);
  for (const candidate of candidates) {
    try { if (fs.statSync(candidate).isFile()) return candidate; } catch {}
  }
  for (const dir of String(env.PATH || "").split(path.delimiter).filter(Boolean)) {
    const full = path.join(dir, bin);
    try { if (fs.statSync(full).isFile()) return full; } catch {}
  }
  return null;
}

export const GORTEX_VERSION = "v0.64.11";
const RELEASE_BASE = `https://github.com/zzet/gortex/releases/download/${GORTEX_VERSION}`;

export function releaseAssetName(platform = process.platform, arch = process.arch) {
  const osMap = { win32: "windows", darwin: "darwin", linux: "linux" };
  const archMap = { x64: "amd64", arm64: "arm64" };
  const osName = osMap[platform];
  const archName = archMap[arch];
  if (!osName || !archName) return null;
  const ext = platform === "win32" ? "zip" : "tar.gz";
  return `gortex_${osName}_${archName}.${ext}`;
}

export function shouldSkipNetworkDownload({ env = process.env, dry = false, skipDownload = false } = {}) {
  if (dry || skipDownload) return true;
  if (env.DOTSKILLS_SKIP_GORTEX_DOWNLOAD === "1" || env.DOTSKILLS_TEST_TMP || env.NODE_TEST_CONTEXT) return true;
  if (typeof env.DOTSKILLS_CARGO === "string" && env.DOTSKILLS_CARGO.includes("fake-cargo")) return true;
  return false;
}

export function sha256File(filePath) {
  const h = createHash("sha256");
  h.update(fs.readFileSync(filePath));
  return h.digest("hex").toLowerCase();
}

export function parseChecksums(text, assetName) {
  for (const line of String(text || "").split(/\r?\n/)) {
    const m = /^([a-fA-F0-9]{64})\s+[*]?(.+?)\s*$/.exec(line.trim());
    if (m && path.posix.basename(m[2]) === assetName) return m[1].toLowerCase();
  }
  return null;
}

export function downloadFile(url, destPath) {
  const curl = process.platform === "win32" ? "curl.exe" : "curl";
  execFileSync(curl, ["-fsSL", "--retry", "2", "--max-time", "120", url, "-o", destPath], {
    stdio: "pipe",
    windowsHide: true,
    timeout: 130000,
  });
}

function extractArchive(archivePath, destDir, platform = process.platform) {
  fs.mkdirSync(destDir, { recursive: true });
  if (platform === "win32") {
    try {
      execFileSync("tar.exe", ["-xf", archivePath, "-C", destDir], { stdio: "pipe", windowsHide: true, timeout: 60000 });
      return;
    } catch {
      execFileSync("powershell.exe", [
        "-NoProfile", "-Command",
        `Expand-Archive -LiteralPath '${archivePath.replace(/'/g, "''")}' -DestinationPath '${destDir.replace(/'/g, "''")}' -Force`,
      ], { stdio: "pipe", windowsHide: true, timeout: 60000 });
      return;
    }
  }
  execFileSync("tar", ["-xzf", archivePath, "-C", destDir], { stdio: "pipe", timeout: 60000 });
}

export function ensureGortexBinary({ home = os.homedir(), dotHome, env = process.env, dry = false, skipDownload = false, notes = [] } = {}) {
  const targetHome = dotHome || env.DOTSKILLS_HOME || path.join(home, ".dotskills");
  const binName = gortexBinName();
  const destBin = path.join(targetHome, "gortex", "bin", binName);

  const existing = findGortexBin({ env, home, dotHome: targetHome });
  if (existing) {
    const skipCopy = shouldSkipNetworkDownload({ env, dry, skipDownload }) && !env.DOTSKILLS_GORTEX_BIN && !env.GORTEX_BIN;
    if (!skipCopy && path.resolve(existing).toLowerCase() !== path.resolve(destBin).toLowerCase() && !dry && !fs.existsSync(destBin)) {
      try {
        fs.mkdirSync(path.dirname(destBin), { recursive: true });
        fs.copyFileSync(existing, destBin);
        if (process.platform !== "win32") fs.chmodSync(destBin, 0o755);
      } catch { /* 기존 경로 그대로 사용 */ }
    }
    return fs.existsSync(destBin) ? destBin : existing;
  }

  if (shouldSkipNetworkDownload({ env, dry, skipDownload })) {
    notes.push("gortex 미설치 — 테스트/옵션/dry-run 으로 내려받기 건너뜀");
    return destBin;
  }

  const asset = releaseAssetName();
  if (!asset) {
    notes.push(`gortex 자동 설치 미지원 플랫폼: ${process.platform}/${process.arch}`);
    return null;
  }

  const stage = fs.mkdtempSync(path.join(os.tmpdir(), "dotskills-gortex-"));
  try {
    const sumsPath = path.join(stage, "checksums.txt");
    const archivePath = path.join(stage, asset);
    const extractDir = path.join(stage, "out");
    downloadFile(`${RELEASE_BASE}/checksums.txt`, sumsPath);
    const expected = parseChecksums(fs.readFileSync(sumsPath, "utf8"), asset);
    if (!expected) throw new Error(`checksums.txt 에 ${asset} 해시가 없습니다`);
    downloadFile(`${RELEASE_BASE}/${asset}`, archivePath);
    const actual = sha256File(archivePath);
    if (actual !== expected) throw new Error(`gortex SHA-256 불일치: 기대 ${expected} ≠ 실제 ${actual}`);
    extractArchive(archivePath, extractDir);
    const extracted = path.join(extractDir, binName);
    if (!fs.existsSync(extracted)) throw new Error(`압축 해제 뒤 ${binName} 없음`);
    fs.mkdirSync(path.dirname(destBin), { recursive: true });
    fs.copyFileSync(extracted, destBin);
    if (process.platform !== "win32") fs.chmodSync(destBin, 0o755);
    notes.push(`gortex ${GORTEX_VERSION} 설치(SHA-256 검증 완료): ${destBin}`);
    return destBin;
  } catch (error) {
    notes.push(`gortex 자동 설치 실패(건너뜀): ${error.message}`);
    return null;
  } finally {
    try { fs.rmSync(stage, { recursive: true, force: true }); } catch {}
  }
}

function readJsonOrEmpty(filePath) {
  try {
    if (!fs.existsSync(filePath)) return {};
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8").replace(/^\uFEFF/, ""));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return null;
  }
}

function writeJsonIfChanged(filePath, obj, dry) {
  const next = JSON.stringify(obj, null, 2) + "\n";
  try {
    if (fs.existsSync(filePath) && fs.readFileSync(filePath, "utf8").replace(/\r\n/g, "\n") === next) {
      return false;
    }
  } catch {}
  if (!dry) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, next, "utf8");
  }
  return true;
}

export function upsertCodexTomlMcp(rawText, gortexBin) {
  const lines = String(rawText || "").replace(/\r\n/g, "\n").split("\n");
  const out = [];
  let skip = false;
  for (const line of lines) {
    const hdr = /^\s*\[([^\]]+)\]\s*$/.exec(line);
    if (hdr) {
      const sec = hdr[1].trim();
      skip = sec === "mcp_servers.gortex" || sec.startsWith("mcp_servers.gortex.");
    }
    if (!skip) out.push(line);
  }
  while (out.length && !out[out.length - 1].trim()) out.pop();
  const cmd = gortexBin.replace(/\\/g, "/");
  out.push(
    "",
    "[mcp_servers.gortex]",
    `command = ${JSON.stringify(cmd)}`,
    'args = ["mcp", "--tools", "compact"]',
    "",
    "[mcp_servers.gortex.env]",
    'GORTEX_TOOLS = "compact"',
    "",
  );
  return out.join("\n");
}

function sameTextFile(a, b) {
  try {
    const norm = p => fs.readFileSync(p, "utf8").replace(/\r\n/g, "\n").replace(/\s+$/, "");
    return norm(a) === norm(b);
  } catch { return false; }
}

function syncDir(srcDir, destDir, dry) {
  let changed = 0;
  const walk = (cur, rel = "", out = []) => {
    for (const e of fs.readdirSync(cur, { withFileTypes: true })) {
      if (e.name === ".git" || e.name === "node_modules") continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(path.join(cur, e.name), r, out);
      else if (e.isFile()) out.push(r);
    }
    return out;
  };
  const wanted = new Set(walk(srcDir));
  for (const rel of wanted) {
    const s = path.join(srcDir, ...rel.split("/"));
    const d = path.join(destDir, ...rel.split("/"));
    if (fs.existsSync(d) && sameTextFile(s, d)) continue;
    changed++;
    if (!dry) {
      fs.mkdirSync(path.dirname(d), { recursive: true });
      fs.copyFileSync(s, d);
    }
  }
  if (!dry && fs.existsSync(destDir)) {
    for (const rel of walk(destDir)) {
      if (!wanted.has(rel) && !path.basename(rel).startsWith(".")) {
        fs.rmSync(path.join(destDir, ...rel.split("/")), { force: true });
      }
    }
  }
  return changed;
}

/**
 * Gortex 바이너리 확인/설치 + Claude·Codex·Antigravity MCP 및 Antigravity 훅 비파괴 등록.
 */
export function installGortex({ root, home = os.homedir(), dotHome, env = process.env, dry = false, skipDownload = false, hosts = ALL_HOSTS } = {}) {
  const notes = [];
  const gortexBin = ensureGortexBinary({ home, dotHome, env, dry, skipDownload, notes });
  const mcpCmd = (gortexBin || gortexBinName()).replace(/\\/g, "/");

  if (hosts.includes("antigravity")) {
  // 1. Antigravity 스킬 사본 + hooks.json + mcp_config.json (Orca/비-Orca 공통)
  const agyDir = path.join(home, ".gemini", "config");
  const agySkillDest = path.join(agyDir, "skills", "gortex");
  const pluginSrc = path.join(root, "plugins", "gortex");
  if (fs.existsSync(pluginSrc)) {
    const skillUpdates = syncDir(pluginSrc, agySkillDest, dry);
    if (skillUpdates) notes.push(`Antigravity gortex 스킬 갱신: ${skillUpdates}개 파일`);
  }

  const agyMcpPath = path.join(agyDir, "mcp_config.json");
  const agyMcp = readJsonOrEmpty(agyMcpPath);
  if (agyMcp) {
    agyMcp.mcpServers = {
      ...(agyMcp.mcpServers && typeof agyMcp.mcpServers === "object" ? agyMcp.mcpServers : {}),
      gortex: { command: mcpCmd, args: ["mcp", "--tools", "compact"], env: { GORTEX_TOOLS: "compact" } },
    };
    if (writeJsonIfChanged(agyMcpPath, agyMcp, dry)) notes.push(`Antigravity MCP 등록: ${agyMcpPath}`);
  }

  const agyHooksPath = path.join(agyDir, "hooks.json");
  const agyHooks = readJsonOrEmpty(agyHooksPath);
  if (agyHooks) {
    const sessionHandler = path.join(agySkillDest, "hooks-handlers", "on-session-start.mjs").replace(/\\/g, "/");
    const preHandler = path.join(agySkillDest, "hooks-handlers", "on-pretool.mjs").replace(/\\/g, "/");
    agyHooks["dotskills-gortex"] = {
      SessionStart: [
        { type: "command", command: `node "${sessionHandler}"`, timeout: 10 },
      ],
      PreToolUse: [
        {
          matcher: "read_file|run_command|grep_search|find_by_name",
          hooks: [{ type: "command", command: `node "${preHandler}"`, timeout: 5 }],
        },
      ],
    };
    if (writeJsonIfChanged(agyHooksPath, agyHooks, dry)) notes.push(`Antigravity 훅 병합(orca-status 보존): ${agyHooksPath}`);
  }

  }

  if (hosts.includes("claude")) {
  // 2. Claude Code ~/.claude.json MCP 등록
  const claudeJsonPath = path.join(home, ".claude.json");
  const claudeJson = readJsonOrEmpty(claudeJsonPath);
  if (claudeJson) {
    claudeJson.mcpServers = {
      ...(claudeJson.mcpServers && typeof claudeJson.mcpServers === "object" ? claudeJson.mcpServers : {}),
      gortex: { type: "stdio", command: mcpCmd, args: ["mcp", "--tools", "compact"], env: { GORTEX_TOOLS: "compact" } },
    };
    if (writeJsonIfChanged(claudeJsonPath, claudeJson, dry)) notes.push(`Claude MCP 등록: ${claudeJsonPath}`);
  }

  }

  if (hosts.includes("codex")) {
  // 3. Codex 홈마다 config.toml MCP 등록 (기존 hooks/servers 보존)
  for (const codexDir of codexHomes({ home, env })) {
  const codexTomlPath = path.join(codexDir, "config.toml");
  const curToml = fs.existsSync(codexTomlPath) ? fs.readFileSync(codexTomlPath, "utf8") : "";
  const nextToml = upsertCodexTomlMcp(curToml, mcpCmd);
  if (curToml.replace(/\r\n/g, "\n") !== nextToml) {
    if (!dry) {
      fs.mkdirSync(codexDir, { recursive: true });
      fs.writeFileSync(codexTomlPath, nextToml, "utf8");
    }
    notes.push(`Codex MCP 등록: ${codexTomlPath}`);
  }
  }

  }

  return { ok: true, gortexBin, notes };
}
