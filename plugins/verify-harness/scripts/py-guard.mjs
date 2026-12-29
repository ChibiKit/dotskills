/**
 * py-guard — Rust 우선 / Python 구현·실행 강제 차단 모듈 (Claude · Codex · Antigravity · OpenCode 공통).
 *
 * 원칙:
 * - 외부 툴도 가급적 Rust로 이식하며, Rust화가 불필요한 경우가 아닌 한 모든 신규 구현은 Rust로 진행한다.
 * - .py/.pyi/.pyw 생성·편집 및 셸을 통한 .py 파일 작성·인라인 Python 구현은 항상 차단한다.
 * - blockPythonExec: true(기본값 false, ~/.dotskills/py-allow.json 에서 설정)일 때는
 *   python/python3/py/python.exe 실행(확장자 무관, -m, cmd/powershell 래핑, .cmd/.bat/.ps1 호출 포함)도 차단하고
 *   allowPaths 아래에 있는 실행 파일 또는 대상 스크립트만 허용한다.
 * - 예외가 필요한 경우 에이전트가 임의로 우회하지 말고 사용자에게 요청해야 한다(py-allow.json 자체 편집 차단).
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(HERE, "..");

export function isPythonSourcePath(p) {
  if (typeof p !== "string" || !p.trim()) return false;
  const base = p.trim().split(/[\\/]/).pop() || "";
  return /^(?!$).+\.py(?:i|w)?$/i.test(base);
}

export function isPyAllowFile(p, { cwd = process.cwd(), dotHome } = {}) {
  if (typeof p !== "string" || !p.trim()) return false;
  const baseHome = dotHome || process.env.DOTSKILLS_HOME || path.join(os.homedir(), ".dotskills");
  const allowPath = path.resolve(baseHome, "py-allow.json");
  const target = path.resolve(cwd || process.cwd(), p.trim());
  return process.platform === "win32"
    ? target.toLowerCase() === allowPath.toLowerCase()
    : target === allowPath;
}

// 적용 범위. "auto"=일반 Python 프로젝트면 해제·그 밖에선 적용(기본),
// "always"=항상 적용(Rust 우선 강제), "off"=끈다.
const VALID_SCOPES = new Set(["auto", "always", "off"]);
function normScope(v) { return VALID_SCOPES.has(v) ? v : "auto"; }

export function loadPyGuardConfig({ dotHome } = {}) {
  const baseHome = dotHome || process.env.DOTSKILLS_HOME || path.join(os.homedir(), ".dotskills");
  const userFile = path.join(baseHome, "py-allow.json");
  const defaultFile = path.join(PLUGIN_ROOT, "py-guard.json");

  let blockPythonExec = false;
  let scope = "auto";
  if (fs.existsSync(defaultFile)) {
    try {
      const def = JSON.parse(fs.readFileSync(defaultFile, "utf8"));
      if (typeof def?.blockPythonExec === "boolean") blockPythonExec = def.blockPythonExec;
      if (typeof def?.scope === "string") scope = normScope(def.scope);
    } catch { /* 기본 설정 무시 */ }
  }

  if (!fs.existsSync(userFile)) {
    return { blockPythonExec, scope, allowPaths: [], allowModules: [], corrupt: false, configPath: userFile };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(userFile, "utf8"));
    const list = Array.isArray(parsed?.allowPaths) ? parsed.allowPaths : [];
    const allowPaths = list.map(x => String(x || "").trim()).filter(Boolean);
    const modList = Array.isArray(parsed?.allowModules) ? parsed.allowModules : [];
    const allowModules = modList.map(x => String(x || "").trim()).filter(Boolean);
    if (typeof parsed?.blockPythonExec === "boolean") blockPythonExec = parsed.blockPythonExec;
    if (typeof parsed?.scope === "string") scope = normScope(parsed.scope);
    return { blockPythonExec, scope, allowPaths, allowModules, corrupt: false, configPath: userFile };
  } catch {
    // 손상 시 fail-closed 로 실행까지 차단
    return { blockPythonExec: true, scope: "always", allowPaths: [], allowModules: [], corrupt: true, configPath: userFile };
  }
}

const PYTHON_MARKERS = ["pyproject.toml", "requirements.txt", "setup.py", "setup.cfg", "Pipfile", "poetry.lock"];

/**
 * cwd 부터 조상으로 올라가며 프로젝트 성격을 판정한다(가까운 마커 우선).
 *  - Cargo.toml 을 먼저 만나면 "rust"(rust-anything/Rust 이주 맥락 — Python 차단 유지).
 *  - Python 마커를 먼저 만나면 "python"(일반 Python 프로젝트).
 *  - 아무것도 없으면 "unknown".
 * 같은 디렉토리에 Cargo.toml 과 Python 마커가 함께 있으면 Rust 로 본다(차단 유지, 안전측).
 */
export function detectProjectKind(cwd) {
  let dir = path.resolve(cwd || process.cwd());
  for (let i = 0; i < 64; i++) {
    let names;
    try { names = new Set(fs.readdirSync(dir)); } catch { names = new Set(); }
    if (names.has("Cargo.toml")) return "rust";
    if (PYTHON_MARKERS.some(m => names.has(m))) return "python";
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return "unknown";
}

/** py-ban/exec 를 이 디렉토리에서 적용할지 결정한다. */
export function shouldEnforcePyGuard(cwd, cfg) {
  const scope = normScope(cfg?.scope);
  if (scope === "off") return false;
  if (scope === "always") return true;
  // auto: 일반 Python 프로젝트에서는 적용하지 않는다.
  return detectProjectKind(cwd) !== "python";
}

export function loadPyAllowList(opts = {}) {
  return loadPyGuardConfig(opts).allowPaths;
}

function isPathAllowed(candidate, allowPaths, cwd = process.cwd()) {
  if (!candidate || !allowPaths.length) return false;
  const cleaned = String(candidate).trim().replace(/^["']|["']$/g, "");
  if (!cleaned) return false;
  const target = path.resolve(cwd || process.cwd(), cleaned);
  const normTarget = (process.platform === "win32" ? target.toLowerCase() : target).replace(/\\/g, "/");
  return allowPaths.some(entry => {
    const resolved = path.resolve(cwd || process.cwd(), entry);
    const normEntry = (process.platform === "win32" ? resolved.toLowerCase() : resolved).replace(/\\/g, "/").replace(/\/+$/, "");
    return normTarget === normEntry || normTarget.startsWith(normEntry + "/");
  });
}

export function buildPyBanReason(target, kind = "py-ban") {
  if (kind === "python-exec" || kind === "batch-python-exec") {
    return (
      `error[py-exec-ban]: '${target}' — Python 실행이 차단되었습니다(allowPaths 예외 목록만 허용). ` +
      `Rust화가 불필요한 경우가 아닌 한 모든 작업과 외부 툴은 Rust로 구현해야 하며, Python 실행 예외가 필요하면 사용자에게 직접 요청·승인받으십시오.`
    );
  }
  return (
    `error[py-ban]: '${target}' — Rust화가 불필요한 경우가 아닌 한 모든 작업과 외부 툴(가급적 Rust 이식)은 Rust로 구현해야 합니다. ` +
    `Python(.py) 구현·인라인 실행 예외가 필요한 경우 임의로 작성하지 말고 사용자에게 직접 요청·승인받으십시오.`
  );
}

/**
 * apply_patch 본문에서 Delete File 을 제외한 Add/Update/Move 대상 경로를 추출한다.
 */
export function extractApplyPatchPaths(input) {
  const paths = [];
  const scan = (val) => {
    if (typeof val === "string") {
      for (const line of val.split(/\r?\n/)) {
        const m = /^\*\*\* (Add File|Update File|Move to): (.*)$/.exec(line);
        if (m && m[2]?.trim()) paths.push(m[2].trim());
      }
    } else if (val && typeof val === "object") {
      for (const v of Object.values(val)) scan(v);
    }
  };
  scan(input);
  return paths;
}

/**
 * 셸 명령에서 .py 파일 생성/수정 또는 인라인 Python(-c / stdin `-` / heredoc) 실행 여부를 판정한다.
 */
export function detectShellPythonViolation(command) {
  const cmd = String(command || "");
  if (!cmd.trim()) return null;

  // 1) 리다이렉션 또는 파일 쓰기 cmdlet 으로 .py/.pyi/.pyw 생성·수정 시도
  const writeToPy =
    /(?:>{1,2}\s*|tee\s+(?:-a\s+)?|(?:Set-Content|Out-File|Add-Content|New-Item)\s+(?:[^\n|;]*?-Path\s+)?|(?:sc|ac)\s+)["']?([^\s"'|;&>]+\.py(?:i|w)?)["']?/i.exec(cmd);
  if (writeToPy) {
    return { kind: "shell-write", target: writeToPy[1] };
  }

  // 2) python -c / python - / python <<EOF 인라인 구현 시도
  const interp = /(?:^|[\s;&|('"\\/])(?:python(?:3(?:\.\d+)?)?|py)(?:\.exe)?(?=\s|$)/gi;
  for (const m of cmd.matchAll(interp)) {
    let rest = cmd.slice(m.index + m[0].length);
    for (;;) {
      rest = rest.replace(/^\s+/, "");
      if (/^(?:-c(?=\s|$)|-(?=\s|$|[);<&|])|(?:-\s*)?<<)/.test(rest)) {
        return { kind: "inline-python", target: "인라인 Python 실행" };
      }
      const opt = /^(?:-[XW]\s+\S+|-(?:3(?:\.\d+)?|[a-zA-Z]))(?=\s|$)/.exec(rest);
      if (!opt || /^-(?:m|V)$/.test(optionValue(opt[0]))) break;
      rest = rest.slice(opt[0].length);
    }
  }

  return null;
}

function optionValue(s) { return s; }

function extractTargetInfo(rest) {
  let s = String(rest || "").replace(/^\s+/, "");
  while (s.length) {
    if (/^(?:--version|-V)(?=\s|$|["');|&])/.test(s)) return { versionOnly: true, arg: null, moduleName: null, inline: false };
    if (/^-m(?=\s|$)/.test(s)) {
      const afterM = s.slice(2).replace(/^\s+/, "");
      const mTok = /^(?:"([^"]+)"|'([^']+)'|([^\s"'|;&)]+))/.exec(afterM);
      return { versionOnly: false, arg: null, moduleName: mTok ? (mTok[1] || mTok[2] || mTok[3]) : "", inline: false };
    }
    if (/^-(?:c(?=\s|$)|(?=\s|$|[);<&|])|(?:-\s*)?<<)/.test(s)) return { versionOnly: false, arg: null, moduleName: null, inline: true };
    const optWithVal = /^(?:-[XW]\s+\S+|-[WXm]\S+)/.exec(s);
    if (optWithVal) { s = s.slice(optWithVal[0].length).replace(/^\s+/, ""); continue; }
    const shortOpt = /^-[a-zA-Z0-9.]+(?=\s|$)/.exec(s);
    if (shortOpt) { s = s.slice(shortOpt[0].length).replace(/^\s+/, ""); continue; }
    const tok = /^(?:"([^"]+)"|'([^']+)'|([^\s"'|;&)]+))/.exec(s);
    if (tok) return { versionOnly: false, arg: tok[1] || tok[2] || tok[3], moduleName: null, inline: false };
    break;
  }
  return { versionOnly: false, arg: null, moduleName: null, inline: false };
}

function isModuleAllowed(moduleName, interpToken, { cwd, allowPaths, allowModules }) {
  if (!moduleName) return false;
  if (allowModules.includes(moduleName)) return true;
  // 실제 모듈 파일 위치가 allowPaths 아래에 있는지 확인 (cwd 또는 인터프리터 Lib/site-packages)
  const modRel = moduleName.replace(/\./g, "/");
  const searchRoots = [cwd];
  if (/[\\/]/.test(interpToken)) {
    const interpDir = path.dirname(path.resolve(cwd || process.cwd(), interpToken));
    searchRoots.push(interpDir, path.join(interpDir, "Lib"), path.join(interpDir, "Lib", "site-packages"));
  }
  for (const root of searchRoots) {
    for (const candidate of [path.join(root, `${modRel}.py`), path.join(root, modRel, "__init__.py")]) {
      if (fs.existsSync(candidate) && isPathAllowed(candidate, allowPaths, cwd)) {
        return true;
      }
    }
  }
  return false;
}

/**
 * 셸/배치 명령에서 python/python3/py/python.exe(전체 경로 포함) 실행을 탐지한다.
 * - 실행 대상(스크립트, -m 모듈, -c 인라인)이 있으면 인터프리터 경로가 allowPaths 에 있더라도 대상이 허용돼야 통과한다.
 * - 대상이 없는 경우(--version, 대화형 등)에만 인터프리터 경로로 허용한다.
 */
export function detectPythonExecution(command, { cwd = process.cwd(), allowPaths = [], allowModules = [], seenFiles = new Set() } = {}) {
  const cmd = String(command || "");
  if (!cmd.trim()) return null;

  const interpRe = /(?:^|[\s;&|(]|&\s*)(?:(["'])((?:[^"']*[\\/])?(?:python(?:3(?:\.\d+)?)?|py)(?:w)?(?:\.exe)?)\1(?=\s|$|[;)|&])|(["']?)((?:[a-zA-Z]:[\\/][^\s"'`|;&]*?[\\/]|(?:\.{1,2}|~)[\\/][^\s"'`|;&]*?[\\/]|[a-zA-Z0-9_.-]+[\\/][^\s"'`|;&]*?[\\/])?(?:python(?:3(?:\.\d+)?)?|py)(?:w)?(?:\.exe)?)(?=\s|$|["'`;)|&]))/gi;
  for (const m of cmd.matchAll(interpRe)) {
    const interpToken = m[2] || m[4];
    if (!interpToken) continue;
    const base = path.basename(interpToken).toLowerCase();
    if (!/^(?:python(?:3(?:\.\d+)?)?|py)(?:w)?(?:\.exe)?$/.test(base)) continue;

    const rest = cmd.slice(m.index + m[0].length);
    const parsed = extractTargetInfo(rest);
    if (parsed.versionOnly) continue;

    if (parsed.inline) {
      return { kind: "python-exec", target: `${interpToken} (인라인 코드)` };
    }
    if (parsed.moduleName !== null) {
      if (isModuleAllowed(parsed.moduleName, interpToken, { cwd, allowPaths, allowModules })) {
        continue;
      }
      return { kind: "python-exec", target: `${interpToken} -m ${parsed.moduleName}` };
    }
    if (parsed.arg) {
      if (isPathAllowed(parsed.arg, allowPaths, cwd)) {
        continue;
      }
      return { kind: "python-exec", target: `${interpToken} ${parsed.arg}` };
    }

    // 대상이 없을 때만 인터프리터 경로 허용 여부로 판정
    if (/[\\/]/.test(interpToken) && isPathAllowed(interpToken, allowPaths, cwd)) {
      continue;
    }
    return { kind: "python-exec", target: interpToken };
  }

  // 배치/스크립트(.cmd/.bat/.ps1)가 python 을 호출하는지 검사
  const batchRe = /(?:^|[\s;&|('"`]|&\s*)["']?([^\s"'`|;&>]+\.(?:cmd|bat|ps1))["']?/gi;
  for (const bm of cmd.matchAll(batchRe)) {
    const scriptRel = bm[1];
    if (isPathAllowed(scriptRel, allowPaths, cwd)) continue;
    const resolved = path.resolve(cwd || process.cwd(), scriptRel);
    if (seenFiles.has(resolved)) continue;
    seenFiles.add(resolved);
    try {
      const st = fs.statSync(resolved);
      if (st.isFile() && st.size <= 1048576) {
        const body = fs.readFileSync(resolved, "utf8");
        const innerHit = detectPythonExecution(body, {
          cwd: path.dirname(resolved),
          allowPaths,
          allowModules,
          seenFiles,
        });
        if (innerHit) {
          return { kind: "batch-python-exec", target: `${scriptRel} -> ${innerHit.target}` };
        }
      }
    } catch { /* 파일이 없거나 읽을 수 없으면 건너뜀 */ }
  }

  return null;
}

/**
 * 도구 호출(Claude/Codex snake_case, Antigravity toolCall camelCase, OpenCode)을 검사한다.
 * @returns {{ deny: boolean, reason?: string }}
 */
export function checkPythonPolicy(payload, opts = {}) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return { deny: false };

  const isAgy = Boolean(payload.toolCall && typeof payload.toolCall === "object");
  const tool = String(isAgy ? payload.toolCall.name : (payload.tool_name ?? payload.tool ?? "")).trim();
  const toolLower = tool.toLowerCase();
  const input = isAgy
    ? (payload.toolCall.args && typeof payload.toolCall.args === "object" ? payload.toolCall.args : {})
    : (payload.tool_input && typeof payload.tool_input === "object"
      ? payload.tool_input
      : (payload.input && typeof payload.input === "object" ? payload.input : null));
  if (!input) return { deny: false };

  const cwd = typeof payload.cwd === "string" && payload.cwd.trim()
    ? payload.cwd
    : (payload.location?.directory || process.cwd());

  const cfg = loadPyGuardConfig({ dotHome: opts.dotHome });
  // 일반 Python 프로젝트(pyproject.toml/requirements.txt 등, Cargo.toml 없음)에서는
  // py-ban/exec 를 적용하지 않는다. py-allow.json 보호는 범위와 무관하게 유지한다.
  const enforce = shouldEnforcePyGuard(cwd, cfg);

  // 1) 셸 도구 검사
  if (["bash", "powershell", "shell", "shell_command", "exec_command", "run_command"].includes(toolLower)) {
    if (!enforce) return { deny: false };
    const cmd = String(input.command ?? input.cmd ?? input.CommandLine ?? "");
    const hit = detectShellPythonViolation(cmd);
    if (hit) {
      if (hit.kind === "shell-write" && isPathAllowed(hit.target, cfg.allowPaths, cwd)) {
        return { deny: false };
      }
      return { deny: true, reason: buildPyBanReason(hit.target, hit.kind) };
    }
    if (cfg.blockPythonExec) {
      const execHit = detectPythonExecution(cmd, { cwd, allowPaths: cfg.allowPaths, allowModules: cfg.allowModules });
      if (execHit) {
        return { deny: true, reason: buildPyBanReason(execHit.target, execHit.kind) };
      }
    }
    return { deny: false };
  }

  // 2) 파일 편집/생성 도구 검사
  const fileTools = new Set([
    "write", "edit", "multiedit", "notebookedit", "apply_patch",
    "write_file", "edit_file",
    "write_to_file", "replace_file_content", "multi_replace_file_content",
  ]);
  if (!fileTools.has(toolLower)) return { deny: false };

  const paths = [];
  if (toolLower === "apply_patch") {
    paths.push(...extractApplyPatchPaths(input));
  } else {
    for (const k of ["file_path", "filePath", "path", "notebook_path", "target_notebook", "Path", "TargetFile", "target_file"]) {
      if (typeof input[k] === "string" && input[k].trim()) paths.push(input[k].trim());
    }
  }

  for (const p of paths) {
    if (isPyAllowFile(p, { cwd, dotHome: opts.dotHome })) {
      return {
        deny: true,
        reason: "error[py-allow-protected]: py-allow.json 은 에이전트가 직접 수정할 수 없습니다. Python 예외가 필요하면 사용자에게 요청하십시오.",
      };
    }
    if (enforce && isPythonSourcePath(p) && !isPathAllowed(p, cfg.allowPaths, cwd)) {
      return { deny: true, reason: buildPyBanReason(p, "py-ban") };
    }
  }

  return { deny: false };
}
