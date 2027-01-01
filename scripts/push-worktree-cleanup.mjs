#!/usr/bin/env node
/**
 * push-worktree-cleanup — 푸시 뒤 남은 병합 완료 보조 워크트리를 정리하는 2단계 훅.
 *
 *   node push-worktree-cleanup.mjs post --host <claude|codex|antigravity|opencode|grok>
 *     PostToolUse. 성공한 git push(와 이 PC 의 푸시 명령)의 저장소를 세션 상태에 적고, 안전한 워크트리를 바로 지운다. 막지 않는다.
 *   node push-worktree-cleanup.mjs stop --host <...>
 *     Stop. 적어 둔 저장소에 지울 수 있는 워크트리가 남았으면 종료를 막는다. 같은 목록은 2회까지만 막는다.
 *
 * 무엇을 지워도 되는지는 worktree-safety.mjs 만 정한다. 어떤 입력·오류에도 exit 0 이다.
 * 상태: <DOTSKILLS_HOME|~/.dotskills>/state/worktree-cleanup-<세션>.json
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadLocalState } from "./dotskills-config.mjs";
import { normalizePathForMatch } from "./worktree-common.mjs";
import { judgeWorktrees, removeJudgedWorktree, repoRootOf, runGit } from "./worktree-safety.mjs";

const TAG = "[push-worktree-cleanup]";
const envInt = (value, fallback) => (/^\d+$/.test(String(value ?? "")) ? Number(value) : fallback);

// ---- 푸시 명령 인식 ----------------------------------------------------------
//
// 호스트는 명령 전체의 종료 코드 하나만 준다. 그래서 "종료 코드가 0 이면 그 폴더에서 푸시가 실행됐다"고 말할 수 있는
// 형태만 푸시로 인정한다: 마지막 명령 목록이 && 와 파이프로만 이어지고, 폴더는 그 안의 cd·-C·--git-dir 로만 바뀐 경우.
// 나머지(괄호 묶음, || , 푸시 뒤의 ; 등)는 인정하지 않는다. 놓치면 정리를 한 번 건너뛸 뿐이다.

/** 짝이 맞는 닫는 괄호의 위치. 없으면 끝. */
function closingIndex(src, open, [left, right]) {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === left) depth++;
    else if (src[i] === right && --depth === 0) return i;
  }
  return src.length;
}

/**
 * 따옴표·주석을 해석해 명령 목록들(; 나 줄바꿈으로 나뉜 단위)로 나눈다. heredoc·here-string·블록 주석은 실행문이 아니므로 버린다.
 * @returns {{commands:{tokens:string[], piped:boolean}[], proven:boolean}[]|null} 묶음 (...)·{...} 이 있거나 끝까지 해석하지 못하면 null
 */
function parseLists(source) {
  const src = String(source)
    .replace(/(?<!<)<<(?!<)-?[ \t]*(['"]?)(\w+)\1([^\n]*)\n(?:[\s\S]*?\n)??[ \t]*\2(?=\r?\n|$)/g, "$3")
    .replace(/@(['"])\r?\n[\s\S]*?\n\1@/g, "''")
    .replace(/<#[\s\S]*?#>/g, " ");
  const lists = [];
  let list = { commands: [], proven: true };
  let awaiting = false; // 연산자 바로 뒤의 줄바꿈은 명령 목록을 끝내지 않는다.
  let fromPipe = false;
  let tokens = [];
  let token = null;
  let quote = "";
  const endToken = () => { if (token !== null) tokens.push(token); token = null; };
  const endCommand = (intoPipe = false) => {
    endToken();
    if (tokens.length) { list.commands.push({ tokens, piped: fromPipe || intoPipe }); awaiting = false; fromPipe = false; }
    if (intoPipe) fromPipe = true;
    tokens = [];
  };
  const endList = () => {
    endCommand();
    if (list.commands.length) lists.push(list);
    list = { commands: [], proven: true };
    fromPipe = false;
  };
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    const next = src[i + 1] ?? "";
    if (quote) {
      if (c === quote) quote = "";
      else if ((c === "\\" || c === "`") && quote === '"' && next === '"') { token += next; i++; }
      else token += c;
    } else if (c === '"' || c === "'") { quote = c; token ??= ""; }
    else if ((c === "\\" || c === "`") && /[\r\n]/.test(next)) { if (next === "\r") i++; i++; endToken(); }
    else if (c === "\\" && /[\s"'&;|()$]/.test(next) && next) { token = (token ?? "") + next; i++; }
    else if (c === "#" && token === null) { while (i + 1 < src.length && src[i + 1] !== "\n") i++; }
    else if (c === "&" && (src[i - 1] === ">" || next === ">")) token = (token ?? "") + c;
    else if ((c === "(" && /\$$/.test(token ?? "")) || (c === "{" && /[$@]$/.test(token ?? ""))) {
      // $(명령)·${변수}·HEAD@{1} 은 한 토큰이다. $(...) 안의 cd 는 바깥 폴더를 바꾸지 않는다.
      const end = closingIndex(src, i, c === "(" ? "()" : "{}");
      token += src.slice(i, end + 1);
      i = end;
    } else if (/[(){}]/.test(c) || (c === "<" && next === "<" && src[i + 2] !== "<")) return null;
    else if (c === "<" && next === "<") { endToken(); i += 2; }
    else if (/[|&]/.test(c) && next === c) {
      endCommand();
      if (c === "|") list.proven = false;
      awaiting = true;
      i++;
    } else if (c === "|") { endCommand(true); awaiting = true; if (next === "&") i++; }
    else if (c === "&") { endCommand(); list.proven = false; endList(); awaiting = false; } // 백그라운드 실행
    else if (c === ";") { endList(); awaiting = false; }
    else if (c === "\n") { endCommand(); if (!awaiting) endList(); }
    else if (/\s/.test(c)) endToken();
    else token = (token ?? "") + c;
  }
  if (quote) return null;
  endList();
  return lists;
}

const PREFIX_WORDS = new Set(["sudo", "env", "time", "command", "builtin", "nohup", "call"]);
const CONTROL_WORDS = new Set(["if", "then", "elif", "else", "while", "until", "do", "!"]);
const CD_COMMANDS = new Set(["cd", "chdir", "pushd", "set-location", "sl"]);
// 뒤 명령의 폴더를 알 수 없게 하거나, 뒤 명령을 실행하지 않고도 종료 코드 0 으로 끝낼 수 있는 명령.
const OPAQUE_COMMANDS = new Set(["popd", "pop-location", "push-location", "exit", "return", "break", "continue", "exec", "eval", "source", ".", "trap", "iex", "invoke-expression"]);
const SHELLS = new Set(["bash", "sh", "zsh", "dash", "pwsh", "powershell", "cmd"]);
const PACKAGE_RUNNERS = new Set(["npm", "pnpm", "yarn", "bun", "npx"]);
const GIT_VALUE_OPTIONS = new Set(["-c", "--work-tree", "--namespace", "--config-env", "--super-prefix"]);
const programName = (token) => String(token ?? "").replace(/\\/g, "/").split("/").pop().toLowerCase().replace(/\.(?:exe|cmd|bat|ps1|sh|mjs|js)$/, "");
const isDryRun = (args) => args.some((a) => (a.length > 4 && "--dry-run".startsWith(a)) || a === "--help" || /^-[a-z]*[nh][a-z]*$/i.test(a));

/** 확정할 수 없는 경로(변수·없는 폴더)는 null. 엉뚱한 저장소를 푸시한 것으로 적지 않는다. */
function resolveDir(base, target) {
  let t = target.replace(/^~(?=$|[\\/])/, os.homedir());
  if (process.platform === "win32") t = t.replace(/^\/([a-z])(?=\/|$)/i, "$1:/");
  if (base === null && !path.isAbsolute(t)) return null;
  const dir = path.resolve(base ?? "", t);
  return fs.existsSync(dir) ? dir : null;
}

/** `--이름 값` 또는 `--이름=값` 의 값. 없으면 undefined. */
function optionValue(args, name) {
  const at = args.findIndex((a) => a === name || a.startsWith(`${name}=`));
  if (at === -1) return undefined;
  return args[at] === name ? args[at + 1] ?? "" : args[at].slice(name.length + 1);
}

/** 앞의 환경변수 대입·sudo 같은 접두어를 걷어 낸 실행 부분. */
function leadCommand(input, prefixes = PREFIX_WORDS) {
  let tokens = input;
  let gitDir;
  for (;;) {
    const first = tokens[0];
    if (first === undefined) break;
    if (/^[A-Za-z_]\w*=/.test(first) || prefixes.has(first.toLowerCase())) {
      if (first.startsWith("GIT_DIR=")) gitDir = first.slice("GIT_DIR=".length);
      tokens = tokens.slice(1);
    } else if (/^\$[\w:]+$/.test(first) && tokens[1] === "=") tokens = tokens.slice(2);
    else if (first === "timeout") { tokens = tokens.slice(1); while (/^(?:-|\d)/.test(tokens[0] ?? "")) tokens = tokens.slice(1); }
    else break;
  }
  return { name: programName(tokens[0]), args: tokens.slice(1), gitDir };
}

/** 이 명령 뒤에 오는 푸시의 폴더나 실행 여부를 알 수 없는가. */
function isOpaque(tokens, prefixes) {
  const { name, args } = leadCommand(tokens, prefixes);
  if (name === "exit" && /^[1-9]\d*$/.test(args[0] ?? "")) return false; // 종료 코드로 드러난다.
  return OPAQUE_COMMANDS.has(name) || (name !== "git" && tokens.some((t) => /GIT_(?:DIR|WORK_TREE)\b/.test(t)));
}

function changeDir(state, args) {
  const target = args.find((a) => !/^(?:-\w+|--|\/d)$/i.test(a));
  if (!target) { state.dir = null; return; }
  const from = state.dir;
  state.dir = resolveDir(from, target);
  // 호스트가 옮겨 간 뒤의 위치를 cwd 로 주면 상대 경로가 다시 풀리지 않는다. 이미 그 폴더에 있을 때만 그대로 둔다.
  if (state.dir === null && from !== null && !path.isAbsolute(target) && normalizePathForMatch(from).endsWith(normalizePathForMatch(path.resolve(path.parse(from).root, target)).replace(/^[a-z]:/i, ""))) state.dir = from;
}

function scanTokens(tokens, state) {
  const { name, args, gitDir: envGitDir } = leadCommand(tokens);
  let gitDir = envGitDir;
  const pushed = (dir) => { if (dir !== null) state.pushDirs.push(dir); };

  if (CD_COMMANDS.has(name)) changeDir(state, args);
  else if (name === "git") {
    let dir = state.dir;
    let i = 0;
    for (; i < args.length && args[i].startsWith("-"); i++) {
      if (args[i] === "-C") dir = resolveDir(dir, args[++i] ?? "");
      else if (args[i] === "--git-dir") gitDir = args[++i] ?? "";
      else if (args[i].startsWith("--git-dir=")) gitDir = args[i].slice("--git-dir=".length);
      else if (GIT_VALUE_OPTIONS.has(args[i])) i++;
      else if (/^(?:-h|--help|-v|--version)$/.test(args[i])) return;
    }
    if (args[i] === "push" && !isDryRun(args.slice(i + 1))) pushed(gitDir === undefined ? dir : resolveDir(dir, gitDir));
  } else if (state.pushCommands.has(name)) {
    const root = optionValue(args, "--root");
    if (!isDryRun(args)) pushed(root === undefined ? state.dir : resolveDir(state.dir, root));
  } else if (SHELLS.has(name)) {
    const flag = args.findIndex((a) => /^(?:-[a-z]*c|-command|\/[ck])$/i.test(a));
    if (flag !== -1) {
      const inner = ["pwsh", "powershell", "cmd"].includes(name) ? args.slice(flag + 1).join(" ") : args[flag + 1] ?? "";
      scanSource(inner, { ...state });
    } else scanScript(args, state);
  } else if (name === "node") scanScript(args, state);
  else if (PACKAGE_RUNNERS.has(name)) scanScript(args.filter((a) => a !== "run" && a !== "exec"), state);
}

function scanSource(source, state) {
  const lists = parseLists(source);
  const last = lists?.pop();
  if (!last?.proven) return;
  // 앞 목록은 실패해도 드러나지 않으므로, 거기서 옮긴 폴더는 믿지 않는다.
  const anyPrefix = new Set([...PREFIX_WORDS, ...CONTROL_WORDS]);
  if (lists.some((l) => l.commands.some(({ tokens }) => isOpaque(tokens, anyPrefix) || CD_COMMANDS.has(leadCommand(tokens, anyPrefix).name)))) return;
  if (last.commands.some(({ tokens }) => isOpaque(tokens))) return;
  for (const { tokens, piped } of last.commands) {
    // 파이프 안의 cd 는 하위 셸에서 돌 수도, 아닐 수도 있다.
    if (piped && CD_COMMANDS.has(leadCommand(tokens).name)) state.dir = null;
    else scanTokens(tokens, state);
  }
}

/** `bash my-push.sh`, `node scripts/my-push.mjs`, `npm run my-push` 처럼 다른 프로그램이 등록된 푸시 명령을 실행하는 형태. */
function scanScript(args, state) {
  const at = args.findIndex((a) => !a.startsWith("-"));
  if (at !== -1 && state.pushCommands.has(programName(args[at]))) scanTokens(args.slice(at), state);
}

/** git push 를 감싼 이 PC 의 명령 이름(state/local.json 의 pushCommands). 못 읽으면 정리를 한 번 건너뛸 뿐이다. */
function localPushCommands() {
  try { return loadLocalState().pushCommands; } catch { return []; }
}

/** @returns {{pushDirs:string[], shellDir:string|null}} 푸시한 것이 분명한 폴더들과, 명령 안의 cd 를 반영한 마지막 셸 위치 */
export function findPushes(command, cwd, { pushCommands = localPushCommands() } = {}) {
  const state = { dir: cwd, pushDirs: [], pushCommands: new Set(pushCommands) };
  if (Array.isArray(command)) scanTokens(command.map(String), state);
  else if (typeof command === "string" && /push/i.test(command)) scanSource(command, state);
  return { pushDirs: [...new Set(state.pushDirs)], shellDir: state.dir };
}

// ---- 호스트 입력 정규화 --------------------------------------------------------

export function normalizePayload(payload) {
  const p = payload && typeof payload === "object" ? payload : {};
  const args = [p.toolCall?.args, p.tool_input, p.args].find((a) => a && typeof a === "object") || {};
  const str = (...values) => values.find((v) => typeof v === "string" && v.trim()) || "";
  const cwd = str(p.cwd, p.workspacePaths?.[0]) || process.cwd();
  const workdir = str(args.Cwd, args.workdir, args.cwd);
  const session = str(p.session_id, p.sessionID, p.conversationId);
  return {
    command: args.command ?? args.CommandLine ?? args.cmd ?? "",
    cwd,
    shellCwd: workdir ? path.resolve(cwd, workdir) : cwd,
    session: /^[\w-]{1,100}$/.test(session) ? session : session && createHash("sha256").update(session).digest("hex").slice(0, 32),
    terminationReason: str(p.terminationReason),
    succeeded: toolSucceeded(p),
  };
}

/** 실패가 드러나면 false. 종료 코드를 주지 않는 호스트가 있어, 아무 신호가 없으면 성공으로 본다(지울지는 판정기가 따로 증명한다). */
function toolSucceeded(p) {
  if (p.error) return false;
  let res = p.tool_response ?? p.toolResponse ?? p.tool_output ?? p.output ?? "";
  if (typeof res === "string") {
    try { const parsed = JSON.parse(res); if (parsed && typeof parsed === "object") res = parsed; } catch { /* 일반 텍스트 */ }
  }
  const obj = typeof res === "object" && res ? res : {};
  // Grok 의 백그라운드 명령은 끝나기 전에 결과가 온다.
  if (p.tool_input?.is_background === true) return false;
  if (obj.interrupted || obj.is_error || obj.isError || obj.backgroundTaskId) return false;
  const codes = [p, obj, obj.metadata].flatMap((o) => [o?.exit_code, o?.exitCode, o?.exit]).filter((c) => typeof c === "number");
  if (codes.some((c) => c !== 0)) return false;
  const text = typeof res === "string" ? res : [obj.stdout, obj.stderr, obj.output].filter((s) => typeof s === "string").join("\n");
  const reported = /^(?:Process exited with code|Exit code:?)\s+(-?\d+)/im.exec(text);
  if (reported && reported[1] !== "0") return false;
  return !/^(?:fatal: |error: failed to push| ! \[(?:remote )?rejected\])/m.test(text);
}

// ---- 세션 상태 ---------------------------------------------------------------

export function stateFile(session, env = process.env) {
  return path.join(env.DOTSKILLS_HOME || path.join(os.homedir(), ".dotskills"), "state", `worktree-cleanup-${session}.json`);
}

/**
 * pushedRepo: { <정규화한 저장소 경로>: { root, pushId, blockKey, blockCount } } — 종료 때 확인할 저장소. 한 세션이 여러 저장소에 푸시할 수 있다.
 * passed: { <같은 키>: { blockKey, blockCount } } — 횟수 상한으로 해제한 저장소. 다시 푸시해도 같은 목록을 새로 세지 않는 데만 쓴다.
 */
function readState(file) {
  let saved;
  try { saved = JSON.parse(fs.readFileSync(file, "utf8")); } catch { /* 없거나 깨진 상태는 빈 것으로 본다. */ }
  const object = (value) => (value && typeof value === "object" ? value : {});
  return { pushedRepo: object(saved?.pushedRepo), passed: object(saved?.passed) };
}

const LOCK_WAIT_MS = 3_000;
const LOCK_STALE_MS = 10_000;
const SLEEP_BUF = new Int32Array(new SharedArrayBuffer(4));
/** Windows 에서 다른 프로세스가 파일을 잡은 짧은 순간의 실패를 다시 시도한다. */
function retry(fn, until) {
  for (;;) {
    try { return fn(); } catch (err) {
      if (!["EEXIST", "EPERM", "EACCES", "EBUSY"].includes(err.code) || Date.now() > until) throw err;
      Atomics.wait(SLEEP_BUF, 0, 0, 20);
    }
  }
}

/** 최신 상태를 읽어 change 로 고치고 원자적으로 바꾼다. 병렬 훅이 서로의 기록을 덮지 않도록 잠금 안에서 한다. */
export function updateState(file, change) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const lock = `${file}.lock`;
  const until = Date.now() + LOCK_WAIT_MS;
  retry(() => {
    // 죽은 훅이 남긴 잠금. 잠금 안의 일은 파일 하나를 읽고 쓰는 것뿐이라 이만큼 걸리지 않는다.
    const held = fs.statSync(lock, { throwIfNoEntry: false });
    if (held && Date.now() - held.mtimeMs > LOCK_STALE_MS) fs.rmSync(lock, { force: true });
    fs.closeSync(fs.openSync(lock, "wx"));
  }, until);
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    const state = readState(file);
    change(state);
    if (!Object.keys(state.pushedRepo).length && !Object.keys(state.passed).length) { retry(() => fs.rmSync(file, { force: true }), until); return; }
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2) + "\n", "utf8");
    retry(() => fs.renameSync(tmp, file), until);
  } finally {
    fs.rmSync(tmp, { force: true });
    fs.rmSync(lock, { force: true });
  }
}

// ---- 1단계: PostToolUse --------------------------------------------------------

export function handlePostToolUse(payload, { env = process.env, deps = {} } = {}) {
  const input = normalizePayload(payload);
  const { pushDirs, shellDir } = findPushes(input.command, input.shellCwd);
  if (!pushDirs.length || !input.succeeded) return null;
  const roots = new Map();
  for (const dir of pushDirs) {
    const root = repoRootOf(dir);
    if (root) roots.set(normalizePathForMatch(root), root);
  }
  if (!roots.size) return null;

  if (input.session) {
    try {
      updateState(stateFile(input.session, env), ({ pushedRepo, passed }) => {
        for (const [key, root] of roots) {
          const { blockKey = "", blockCount = 0 } = pushedRepo[key] || passed[key] || {};
          pushedRepo[key] = { root, pushId: randomUUID(), blockKey, blockCount };
          delete passed[key];
        }
      });
    } catch { /* 상태를 못 남겨도 자동 정리는 한다. */ }
  }

  const summary = { removed: [], remaining: [], errors: [] };
  const git = deps.git || runGit;
  const deadline = Date.now() + envInt(env.DOTSKILLS_WORKTREE_CLEANUP_BUDGET_MS, 60_000);
  for (const root of roots.values()) {
    const judged = judgeWorktrees({ repoDir: root, cwds: [input.cwd, input.shellCwd, shellDir], env, deps });
    if (!judged.ok) summary.errors.push(judged.error);
    let removedHere = 0;
    for (const wt of judged.removable) {
      // 시작한 삭제는 끝까지 두고, 예산을 넘기면 새로 시작하지 않는다. 남은 것은 Stop 이 알린다.
      const res = Date.now() > deadline ? { removed: false, error: "시간 예산 초과" } : removeJudgedWorktree(judged.root, wt, { env, deps });
      if (res.removed) { removedHere++; summary.removed.push({ ...wt, branchDeleted: res.branchDeleted }); }
      else summary.remaining.push({ ...wt, error: res.error });
    }
    if (removedHere) {
      try { git(["-C", judged.root, "worktree", "prune"]); } catch { /* 다음 정리에서 다시 시도한다. */ }
    }
  }
  const lines = [];
  if (summary.removed.length) {
    lines.push(`${TAG} 병합 완료 워크트리 ${summary.removed.length}개를 정리했습니다: ` + summary.removed
      .map((w) => `${w.path}${w.branch ? ` (브랜치 ${w.branch} ${w.branchDeleted ? "삭제" : "유지"})` : ""}`).join(", "));
  }
  if (summary.remaining.length) lines.push(`${TAG} 정리하지 못했습니다: ${summary.remaining.map((w) => `${w.path} (${w.error})`).join(", ")}`);
  if (summary.errors.length) lines.push(`${TAG} 안전 여부를 확인하지 못해 건너뛰었습니다: ${summary.errors.join(", ")}`);
  return { ...summary, message: lines.join("\n") };
}

// ---- 2단계: Stop --------------------------------------------------------------

/** 이름 속 $()·백틱 등이 실행되지 않게 작은따옴표로 감싼다. */
const shellQuote = (value) => `'${value.replace(/'/g, "'\\''")}'`;

function blockReason(blocked) {
  const lines = [`${TAG} 푸시한 저장소에 병합이 끝난 보조 워크트리가 남아 있습니다. 아래 명령으로 정리한 뒤 종료하십시오.`];
  for (const { root, removable } of blocked) {
    for (const wt of removable) lines.push(`- ${wt.path} (브랜치: ${wt.branch || "없음(detached)"})`);
    // PowerShell 은 '\'' 를 다르게 읽고 둥근 작은따옴표도 따옴표로 본다.
    if ([root, ...removable.flatMap((wt) => [wt.path, wt.branch])].some((v) => /['\u2018-\u201b]/.test(v ?? ""))) lines.push("  (이름에 작은따옴표가 있습니다. 아래 명령은 PowerShell 이 아니라 bash 에서 실행하십시오.)");
    const git = `  git -C ${shellQuote(root)}`;
    for (const wt of removable) {
      lines.push(`${git} worktree remove ${shellQuote(wt.path)}`);
      if (wt.branch) lines.push(`${git} branch -d ${shellQuote(wt.branch)}`);
    }
    lines.push(`${git} worktree prune`);
  }
  lines.push("--force 와 branch -D 는 쓰지 마십시오. 명령이 거부되면 그 워크트리는 그대로 두고 이유를 보고하십시오.");
  return lines.join("\n");
}

/** @returns {string} 차단 사유. 빈 문자열이면 종료를 허용한다. */
export function handleStop(payload, { env = process.env, deps = {} } = {}) {
  const input = normalizePayload(payload);
  if (!input.session) return "";
  // Antigravity 는 취소·오류로 끝날 때도 Stop 을 부른다. 그때는 이어서 일하게 만들지 않는다.
  if (input.terminationReason && input.terminationReason !== "NO_TOOL_CALL") return "";
  const file = stateFile(input.session, env);
  const maxBlocks = envInt(env.DOTSKILLS_WORKTREE_MAX_BLOCKS, 2);
  const release = (state, key) => {
    const { blockKey, blockCount } = state.pushedRepo[key];
    state.passed[key] = { blockKey, blockCount };
    delete state.pushedRepo[key];
  };
  const pending = Object.entries(readState(file).pushedRepo);
  if (!pending.length) return "";
  // 호스트 쪽 상한(OpenCode 플러그인)에 닿아 더 막지 않는다. 확인 대상에서 내린다.
  if (payload.release === true) {
    updateState(file, (state) => { for (const key of Object.keys(state.pushedRepo)) release(state, key); });
    return "";
  }
  const judgements = [];
  for (const [key, record] of pending) {
    const judged = typeof record?.root === "string" && fs.existsSync(record.root)
      ? judgeWorktrees({ repoDir: record.root, cwds: [input.cwd], env, deps }) : { ok: true, removable: [] };
    // 판정하지 못했으면 막지 않고 기록만 남겨 다음 종료 때 다시 본다.
    if (judged.ok) judgements.push({ key, pushId: record?.pushId, judged });
  }
  if (!judgements.length) return "";
  const blocked = [];
  // 저장하지 못하면 예외가 나고 main 이 통과시킨다. 횟수를 못 남기고 막으면 끝없이 막는다.
  updateState(file, (state) => {
    for (const { key, pushId, judged } of judgements) {
      const record = state.pushedRepo[key];
      const blockKey = judged.removable.map((w) => normalizePathForMatch(w.path)).sort().join("\n");
      if (!record) continue; // 동시에 끝난 다른 훅이 해제했다.
      // 판정하는 사이에 새로 푸시했으면 그 기록은 다음 종료 때 다시 본다.
      const current = record.pushId === pushId;
      if (!blockKey) { if (current) delete state.pushedRepo[key]; continue; }
      const count = record.blockKey === blockKey ? envInt(record.blockCount, 0) : 0;
      if (count >= maxBlocks) { if (current) release(state, key); continue; }
      Object.assign(record, { blockKey, blockCount: count + 1 });
      blocked.push(judged);
    }
  });
  return blocked.length ? blockReason(blocked) : "";
}

// ---- CLI ---------------------------------------------------------------------

/** 호스트별 출력. Antigravity 는 PostToolUse 에 빈 객체만 받고, Stop 은 decision:"continue" 로 막는다. */
export function formatOutput(event, host, message) {
  if (!message) return {};
  if (host === "opencode") return { message };
  if (event === "stop") return { decision: host === "antigravity" ? "continue" : "block", reason: message };
  if (host === "antigravity") return {};
  return { hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: message } };
}

function main() {
  let output = {};
  try {
    const event = process.argv[2];
    const host = process.argv[process.argv.indexOf("--host") + 1 || process.argv.length] || "claude";
    const payload = JSON.parse(fs.readFileSync(0, "utf8") || "{}");
    // Grok 은 ~/.claude/settings.json 의 훅도 돌린다. grok 으로 등록한 쪽만 일하게 한다. 세션이 끝날 때 한 번 더 오는 Stop 은 이어서 시킬 수 없다.
    const skip = process.env.DOTSKILLS_SKIP_HOOKS === "1" || process.env.GROK_HOOK_EVENT && (host !== "grok" || (event === "stop" && payload.reason && payload.reason !== "end_turn"));
    const cleaned = skip ? null : event === "post" ? handlePostToolUse(payload) : null;
    const message = skip ? "" : event === "stop" ? handleStop(payload) : cleaned?.message;
    if (message) process.stderr.write(`${message}\n`);
    output = formatOutput(event, host, message);
    if (host === "opencode" && cleaned) output.pushed = true; // 플러그인이 새 푸시를 알아보는 표시
  } catch { /* 훅 오류로 작업을 막지 않는다. */ }
  process.stdout.write(`${JSON.stringify(output)}\n`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
