/**
 * py-guard — Rust 우선 / Python 구현·실행 강제 차단 모듈 (Claude · Codex · Antigravity · OpenCode 공통).
 *
 * 원칙:
 * - 외부 툴도 가급적 Rust로 이식하며, Rust화가 불필요한 경우가 아닌 한 모든 신규 구현은 Rust로 진행한다.
 * - 적용 여부는 작업 폴더가 아니라 고치는 파일이 속한 프로젝트로 정한다. 기본(auto)은 Rust 프로젝트 안에서만
 *   .py/.pyi/.pyw 생성·편집과 셸을 통한 .py 작성·인라인 Python 구현을 차단한다.
 * - blockPythonExec: true(기본값 false, ~/.dotskills/py-allow.json 에서 설정)일 때는
 *   python/python3/py/python.exe 실행(확장자 무관, -m, cmd/powershell 래핑, .cmd/.bat/.ps1 호출 포함)도 차단하고
 *   allowPaths 아래에 있는 실행 파일 또는 대상 스크립트만 허용한다.
 * - 예외가 필요한 경우 에이전트가 임의로 우회하지 말고 사용자에게 요청해야 한다(py-allow.json 자체 편집 차단).
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { withoutQuotedText, writesGuardrails } from "./guardrails-command.mjs";
import { shellWords, changesPolicyEnv, isPolicyTarget, nativePath, patchTargets, resolveTarget, shellTargets } from "./policy-targets.mjs";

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

/**
 * 적용 범위. py-allow.json 의 `mode`(없으면 옛 이름 `scope`)에 적는다.
 *  - off: 끈다.
 *  - rust-only: Rust 프로젝트 안에서만 막는다.
 *  - auto(기본): rust-only 와 같고, blockPythonExec 를 켰다면 성격을 모르는 폴더의 Python 실행도 막는다.
 *  - always: 어디서나 막는다.
 */
const MODES = new Set(["off", "rust-only", "auto", "always"]);
const modeOf = (cfg, fallback = "auto") => [cfg?.mode, cfg?.scope].find(v => MODES.has(v)) ?? fallback;

export function loadPyGuardConfig({ dotHome } = {}) {
  const baseHome = dotHome || process.env.DOTSKILLS_HOME || path.join(os.homedir(), ".dotskills");
  const userFile = path.join(baseHome, "py-allow.json");
  const defaultFile = path.join(PLUGIN_ROOT, "py-guard.json");

  let blockPythonExec = false;
  let mode = "auto";
  if (fs.existsSync(defaultFile)) {
    try {
      const def = JSON.parse(fs.readFileSync(defaultFile, "utf8"));
      if (typeof def?.blockPythonExec === "boolean") blockPythonExec = def.blockPythonExec;
      mode = modeOf(def);
    } catch { /* 기본 설정 무시 */ }
  }

  if (!fs.existsSync(userFile)) {
    return { blockPythonExec, mode, allowPaths: [], allowModules: [], corrupt: false, configPath: userFile };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(userFile, "utf8"));
    const list = Array.isArray(parsed?.allowPaths) ? parsed.allowPaths : [];
    const allowPaths = list.map(x => String(x || "").trim()).filter(Boolean);
    const modList = Array.isArray(parsed?.allowModules) ? parsed.allowModules : [];
    const allowModules = modList.map(x => String(x || "").trim()).filter(Boolean);
    if (typeof parsed?.blockPythonExec === "boolean") blockPythonExec = parsed.blockPythonExec;
    mode = modeOf(parsed, mode);
    return { blockPythonExec, mode, allowPaths, allowModules, corrupt: false, configPath: userFile };
  } catch {
    // 손상 시 fail-closed 로 실행까지 차단
    return { blockPythonExec: true, mode: "always", allowPaths: [], allowModules: [], corrupt: true, configPath: userFile };
  }
}

const PYTHON_MARKERS = ["pyproject.toml", "requirements.txt", "setup.py", "setup.cfg", "Pipfile", "poetry.lock", "uv.lock",
  "environment.yml", "environment.yaml", ".venv", "conda-meta"];

/**
 * 폴더부터 조상으로 올라가며 프로젝트 성격을 판정한다(가까운 마커 우선). 아직 없는 폴더는 건너뛴다.
 *  - Cargo.toml 을 먼저 만나면 "rust", Python 마커를 먼저 만나면 "python", 아무것도 없으면 "unknown".
 * 같은 디렉토리에 Cargo.toml 과 Python 마커가 함께 있으면 Rust 로 본다(차단 유지, 안전측).
 */
// Grant only explicit relative package roots. Unknown TOML shapes retain the Rust default.
function pythonPackage(root, from) {
  const relative = normalizePath(path.relative(root, from));
  if (!relative) return false;
  const roots = ["python", "tests"];
  let table = "";
  try {
    for (const line of fs.readFileSync(path.join(root, "pyproject.toml"), "utf8").split(/\r?\n/)) {
      const header = /^\s*\[([^\]]+)\]/.exec(line);
      if (header) table = header[1];
      const field = /^\s*([\w-]+)\s*=\s*(.*)/.exec(line);
      if (!field) continue;
      const key = table + "." + field[1];
      const value = field[2].split("#")[0];
      if (key === "tool.maturin.python-source") {
        const dir = /^["']([^"']+)["']\s*$/.exec(value)?.[1];
        if (dir) roots.push(dir);
      } else if (["tool.setuptools.packages.find.where", "tool.maturin.python-packages", "tool.setuptools.packages"].includes(key)) {
        for (const match of value.matchAll(/["']([^"']+)["']/g)) roots.push(match[1]);
      } else if (key === "tool.setuptools.package-dir") {
        for (const match of value.matchAll(/=\s*["']([^"']+)["']/g)) roots.push(match[1]);
      }
    }
  } catch { return false; }
  return roots.some(dir => {
    const name = normalizePath(path.normalize(dir));
    return !path.isAbsolute(dir) && name && !name.split("/").includes("..") &&
      (relative === name || relative.startsWith(name + "/"));
  });
}

export function detectProjectKind(from) {
  let dir = path.resolve(from || process.cwd());
  for (;;) {
    let names;
    try { names = new Set(fs.readdirSync(dir)); } catch { names = new Set(); }
    if (names.has("Cargo.toml")) return names.has("pyproject.toml") && pythonPackage(dir, path.resolve(from || process.cwd())) ? "python" : "rust";
    if (PYTHON_MARKERS.some(m => names.has(m))) return "python";
    const parent = path.dirname(dir);
    if (parent === dir) return "unknown";
    dir = parent;
  }
}

/** 이 디렉토리의 Python 작성을 막을지 결정한다. */
export function shouldEnforcePyGuard(dir, cfg) {
  const mode = modeOf(cfg);
  if (mode === "off") return false;
  return mode === "always" || detectProjectKind(dir) === "rust";
}

/** 이 디렉토리의 Python 실행을 막을지 결정한다. auto 는 성격을 모르는 폴더도 막는다(blockPythonExec 를 직접 켠 사람의 기존 동작). */
function shouldBlockExec(dir, cfg) {
  if (!cfg.blockPythonExec) return false;
  return modeOf(cfg) === "auto" ? detectProjectKind(dir) !== "python" : shouldEnforcePyGuard(dir, cfg);
}

export function loadPyAllowList(opts = {}) {
  return loadPyGuardConfig(opts).allowPaths;
}

/** 구분자는 `/` 로, Windows 에서는 소문자로 맞춘다. */
function normalizePath(p) {
  return (process.platform === "win32" ? p.toLowerCase() : p).replaceAll("\\", "/").replace(/\/+$/, "");
}

// Relative entries belong to the target repository, even when invoked from outside it.
function projectRoot(target, fallback) {
  let workspace;
  for (let dir = target; ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, ".git"))) return dir;
    if (fs.existsSync(path.join(dir, "Cargo.toml"))) workspace = dir;
    if (dir === path.dirname(dir)) return workspace ?? fallback;
  }
}

function isPathAllowed(candidate, allowPaths, cwd = process.cwd()) {
  if (!candidate || !allowPaths.length) return false;
  const cleaned = String(candidate).trim().replace(/^["']|["']$/g, "");
  if (!cleaned) return false;
  const base = cwd || process.cwd();
  const target = normalizePath(path.resolve(base, nativePath(cleaned)));
  return allowPaths.some(entry => {
    const expanded = nativePath(entry.replaceAll("\\", "/")).replace(/^~(?=\/|$)/, () => os.homedir());
    const anchor = path.isAbsolute(expanded) || /^\.{1,2}(?:\/|$)/.test(expanded) ? base : projectRoot(target, base);
    const root = normalizePath(path.resolve(anchor, expanded));
    return target === root || target.startsWith(root + "/");
  });
}

const korean = locale => /^ko(?:[-_.]|$)/i.test(locale || process.env.DOTSKILLS_LOCALE || process.env.DOTSKILLS_LANG || process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG || "en");

export function buildPyBanReason(target, kind = "py-ban", locale) {
  const code = ["python-exec", "batch-python-exec"].includes(kind) ? "py-exec-ban" : "py-ban";
  const reason = korean(locale)
    ? "Rust 프로젝트에서 성능 저하를 막기 위해 Python 사용을 제한합니다. 예외가 필요하면 사용자에게 Hub → Guardrails → allowPaths에 해당 경로를 추가해 달라고 요청하세요."
    : "Rust projects restrict Python to avoid performance regressions. For an exception, ask the user to add the exact path in Hub → Guardrails → allowPaths (py-allow.json).";
  return "error[" + code + "]: " + target + " — " + reason;
}

/**
 * apply_patch 본문에서 Delete File 을 제외한 Add/Update/Move 대상 경로를 추출한다.
 */
export function extractApplyPatchPaths(input) {
  return Array.from(patchTargets(input)).filter(p => !p.remove).map(p => p.file);
}

/**
 * 셸 명령에서 .py 파일 생성/수정 또는 인라인 Python(-c / stdin `-` / heredoc) 실행 여부를 판정한다.
 */
export function detectShellPythonViolation(command) {
  const cmd = String(command || "");
  if (!cmd.trim()) return null;

  for (const { file, remove } of shellTargets(cmd, process.cwd())) {
    if (!remove && isPythonSourcePath(file)) return { kind: "shell-write", target: file };
  }
  return firstHit(withoutQuotedText(cmd), inlinePython);
}

function firstHit(texts, find) {
  for (const text of texts) {
    const hit = find(text);
    if (hit) return hit;
  }
  return null;
}

function inlinePython(cmd) {
  const interp = /(?:^|[\s;&|('"\\/])(?:python(?:3(?:\.\d+)?)?|py)(?:\.exe)?(?=\s|$)/gi;
  for (const m of cmd.matchAll(interp)) {
    let rest = cmd.slice(m.index + m[0].length);
    for (;;) {
      rest = rest.replace(/^\s+/, "");
      if (/^(?:-c(?=\s|$)|-(?=\s|$|[);<&|])|(?:-\s*)?<<)/.test(rest)) {
        return { kind: "inline-python", target: "Python -c / stdin" };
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
export function detectPythonExecution(command, { cwd = process.cwd(), allowPaths = [], allowModules = [], seenFiles = new Set(), blocks = () => true } = {}) {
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
    // 스크립트를 실행하면 그 파일이 속한 프로젝트로, 나머지는 작업 폴더로 판정한다.
    if (!blocks(parsed.arg ? path.dirname(path.resolve(cwd || process.cwd(), nativePath(parsed.arg))) : cwd)) continue;

    if (parsed.inline) {
      return { kind: "python-exec", target: `${interpToken} (-c / stdin)` };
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
    const resolved = path.resolve(cwd || process.cwd(), nativePath(scriptRel));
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
          blocks,
        });
        if (innerHit) {
          return { kind: "batch-python-exec", target: `${scriptRel} -> ${innerHit.target}` };
        }
      }
    } catch { /* 파일이 없거나 읽을 수 없으면 건너뜀 */ }
  }

  return null;
}

/** 맨 앞의 `cd <폴더> &&` 를 따라간 작업 폴더. 없는 폴더면 셸도 옮기지 못하므로 그대로 둔다. */
function shellCwd(command, cwd, dotHome) {
  let rest = command;
  for (;;) {
    const m = /^\s*(?:cd|pushd|set-location)\s+(?:\/d\s+|-(?:literal)?path\s+)?("[^"\r\n]+"|'[^'\r\n]+'|[^\s"';&|]+)\s*(?:&&|;|\r?\n)/i.exec(rest);
    if (!m) return cwd;
    const next = resolveTarget(m[1].replace(/^(['"])(.*)\1$/, "$2"), cwd, dotHome);
    try { if (fs.statSync(next).isDirectory()) cwd = next; } catch { /* 없는 폴더 */ }
    rest = rest.slice(m[0].length);
  }
}

/** 셸 도구가 실제로 시작하는 폴더. 도구마다 이름이 다른 작업 폴더 입력이 있으면 세션 폴더를 기준으로 푼다. */
export function toolCwd(payload) {
  const session = nativePath(typeof payload.cwd === "string" && payload.cwd.trim()
    ? payload.cwd
    : (payload.location?.directory || process.cwd()));
  const input = payload.toolCall?.args ?? payload.tool_input ?? payload.input;
  const own = [input?.workdir, input?.Cwd, input?.cwd].find(dir => typeof dir === "string" && dir.trim());
  return own ? path.resolve(session, nativePath(own.trim())) : session;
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

  const sessionCwd = nativePath(typeof payload.cwd === "string" && payload.cwd.trim()
    ? payload.cwd
    : (payload.location?.directory || process.cwd()));

  const cfg = loadPyGuardConfig({ dotHome: opts.dotHome });
  // py-allow.json 과 설치된 훅의 보호는 mode 와 무관하게 유지한다.
  const dotHome = path.dirname(cfg.configPath);
  function protectedReason(label) {
    if (!korean(opts.locale)) return { deny: true, reason: "error[py-allow-protected]: Guard policy, project markers and installed hooks are protected. Ask the user to manage exceptions in Hub → Guardrails → allowPaths (py-allow.json)." };
    return { deny: true, reason: "error[py-allow-protected]: " + label +
      " — 마커 생성이나 설정·예외 파일 변경을 통한 우회는 금지합니다. 사용자에게 Hub → Guardrails → allowPaths에서 py-allow.json 예외 승인을 요청하십시오." };
  }
  function checkTargets(targets, cwd = sessionCwd) {
    for (const { file, remove } of targets) {
      if (!file) continue;
      const target = resolveTarget(file, cwd, dotHome);
      if (isPolicyTarget(target, dotHome)) return protectedReason("설치된 훅·설정 보호");
      const name = path.basename(target).toLowerCase();
      const isMarker = PYTHON_MARKERS.some(m => m.toLowerCase() === name);
      // 관계없는 파일은 디스크를 읽지 않고 넘긴다.
      if (remove ? name !== "cargo.toml" : !isMarker && !isPythonSourcePath(target)) continue;
      if (!shouldEnforcePyGuard(path.dirname(target), cfg)) continue;
      if (remove) return protectedReason("Cargo.toml 삭제·이동 금지");
      if (isPathAllowed(target, cfg.allowPaths, cwd)) continue;
      if (!isMarker) return { deny: true, reason: buildPyBanReason(file, "py-ban", opts.locale) };
      if (name === "pyproject.toml" && fs.existsSync(path.join(path.dirname(target), "Cargo.toml"))) {
        // The same declarations that grant package roots must be user controlled.
        const grants = /python-source|python-packages|package-dir|packages|where|tool\.(?:maturin|setuptools)/i;
        if (grants.test(JSON.stringify(input)) || (fs.existsSync(target) && grants.test(fs.readFileSync(target, "utf8")))) {
          return protectedReason("Rust 프로젝트의 Python 패키지 경로 보호");
        }
      }
      if (!fs.existsSync(target)) return protectedReason("Python 마커 파일 신규 생성 금지");
    }
  }

  // 1) 셸 도구 검사
  if (["bash", "powershell", "shell", "shell_command", "exec_command", "run_command"].includes(toolLower)) {
    const cmd = String(input.command ?? input.cmd ?? input.CommandLine ?? "");
    const words = shellWords(cmd);
    if (changesPolicyEnv(cmd, words)) return protectedReason("훅 환경변수 변경 금지");
    if (writesGuardrails(input.command ?? input.cmd ?? input.CommandLine, toolLower)) return protectedReason("허브를 통한 py-allow.json 변경 금지");
    const cwd = shellCwd(cmd, toolCwd(payload), dotHome);
    const blocked = checkTargets(shellTargets(words, cwd), cwd);
    if (blocked) return blocked;
    const texts = withoutQuotedText(cmd, toolLower);
    const hit = firstHit(texts, inlinePython);
    if (hit && shouldEnforcePyGuard(cwd, cfg) && !isPathAllowed(cwd, cfg.allowPaths, sessionCwd)) {
      return { deny: true, reason: buildPyBanReason(hit.target, hit.kind, opts.locale) };
    }
    if (cfg.blockPythonExec) {
      const execHit = firstHit(texts, text => detectPythonExecution(text, { cwd, allowPaths: cfg.allowPaths, allowModules: cfg.allowModules, blocks: dir => shouldBlockExec(dir, cfg) }));
      if (execHit) {
        return { deny: true, reason: buildPyBanReason(execHit.target, execHit.kind, opts.locale) };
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

  if (toolLower === "apply_patch") {
    return checkTargets(patchTargets(input)) ?? { deny: false };
  }
  const keys = ["file_path", "filePath", "path", "notebook_path", "target_notebook", "Path", "TargetFile", "target_file"];
  return checkTargets(keys.map(k => ({ file: typeof input[k] === "string" && input[k].trim() }))) ?? { deny: false };
}
