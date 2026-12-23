/**
 * worktree-safety — "지워도 안전한 보조 워크트리"를 고르는 단일 판정기.
 *
 * push-worktree-cleanup.mjs 의 PostToolUse(자동 정리)와 Stop(종료 차단)이 같은 함수를 쓴다.
 * 판정할 수 없으면 언제나 보호한다(fail-closed). 아래를 모두 통과한 것만 removable 이다.
 *   1. 메인·bare·잠긴(locked)·디스크에 없는 워크트리가 아니다.
 *   2. 현재 CWD 가 워크트리 자신이나 그 안이 아니다. 메인 아래에 놓였다는 이유로는 제외하지 않는다.
 *   3. 기준·상설 브랜치(main, master, wip + 설정의 integrationBranches + DOTSKILLS_WORKTREE_BASE_BRANCHES)를 체크아웃하지 않았다.
 *   4. 경로와 안쪽 폴더가 영구 제외 패턴(cargo_target* + state/local.json 의 protectBoth + DOTSKILLS_WORKTREE_EXCLUDE)에 걸리지 않고, tmp-clean 보호 경로를 품지 않으며,
 *      보호 선언(protect-marker.mjs)이나 설정의 protectedPaths 에 걸리지 않고,
 *      안에 다른 저장소나 남겨야 할 워크트리, 바깥을 가리키는 junction 이 없다.
 *   5. 수정·미추적 파일이 없고, 무시된 파일은 다시 만들 수 있는 산출물(SAFE_IGNORED + DOTSKILLS_WORKTREE_SAFE_IGNORED)뿐이다.
 *   6. HEAD 가 원격 통합 브랜치(<원격>/HEAD + 설정의 integrationBranches, 기본 main·master)에 들어 있거나 같은 패치로 모두 반영됐다.
 *      자기 피처 브랜치를 원격에 올린 것은 병합이 아니다.
 *   7. 워크트리를 CWD·명령행·열린 파일로 쓰는 프로세스가 없다.
 *
 * 설치본은 ~/.claude/hooks/ 에 worktree-common.mjs 등 함께 쓰는 파일과 나란히 놓인다.
 */

import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { loadLocalState } from "./dotskills-config.mjs";
import {
  globsToRegExp,
  isProtectedPath,
  isSubpathOrEqual,
  isWorktreeActiveByProcess,
  loadProtectedPaths,
  loadWorktreeGuard,
  normalizePathForMatch,
  parseWorktreePorcelain,
} from "./worktree-common.mjs";

// 엔진 tmp-clean 의 WORKTREE_EXCLUDES(engine/src/tmpclean/config.rs)와 같은 목록이다.
export const DEFAULT_EXCLUDES = ["cargo_target*"];
// wip 은 wip-push.mjs 가 계속 쓰는 상설 워크트리(<저장소>-wip)의 브랜치다. 늘 깨끗하고 푸시돼 있어 따로 보호해야 한다.
const DEFAULT_BASE_BRANCHES = ["main", "master", "wip"];
// 다시 만들 수 있는 것만 드는 폴더. 안에 든 *.key 등은 패키지에 딸린 파일이다.
const CACHE_DIRS = ["target", "node_modules", "dist", "build", ".next", ".turbo", ".cache", ".vite", "coverage", "__pycache__", ".pytest_cache"];
// 그 밖의 허용 폴더(tmp, 환경변수로 더한 이름 등)에는 사용자 파일이 섞일 수 있어 비밀 파일이 있는지 안을 본다.
const SAFE_IGNORED = [...CACHE_DIRS, "out", "tmp", ".tmp", "*.tsbuildinfo", "*.log"];
const CACHE_DIR = globsToRegExp(CACHE_DIRS);
const SECRET_FILE = globsToRegExp([".env", ".env.*", "*.pem", "*.key", "*.p12", "*.pfx"]);
const SLEEP_BUF = new Int32Array(new SharedArrayBuffer(4));
const sleep = (ms) => Atomics.wait(SLEEP_BUF, 0, 0, ms);
const listEnv = (value) => String(value || "").split(/[;,\r\n]/).map((s) => s.trim()).filter(Boolean);
const baseBranches = (env) => [...DEFAULT_BASE_BRANCHES, ...listEnv(env.DOTSKILLS_WORKTREE_BASE_BRANCHES)];

/** 부모 git 프로세스가 물려준 GIT_DIR 등이 다른 저장소를 가리키지 않게 지운다. */
export function runGit(args, { timeout = 30_000 } = {}) {
  const env = { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0" };
  for (const k of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_PREFIX"]) delete env[k];
  return execFileSync("git", args, {
    encoding: "utf8",
    env,
    stdio: ["ignore", "pipe", "pipe"],
    timeout,
    windowsHide: true,
    maxBuffer: 64 * 1024 * 1024,
  });
}

export function canonicalPath(p) {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return path.resolve(p);
  }
}

/** 구분자가 없는 패턴은 경로의 각 폴더 이름과, 있으면 전체 경로(와 그 하위)와 비교한다. */
function excludeMatcher(env) {
  const patterns = [...DEFAULT_EXCLUDES, ...loadLocalState({ env }).protectBoth, ...listEnv(env.DOTSKILLS_WORKTREE_EXCLUDE)].map((raw) => raw.replace(/\\/g, "/").replace(/\/+$/, ""));
  const name = globsToRegExp(patterns.filter((p) => !p.includes("/")));
  const full = globsToRegExp(patterns.filter((p) => p.includes("/")).flatMap((p) => [p, `${p}/*`]));
  return (target) => {
    const norm = normalizePathForMatch(target);
    return full.test(norm) || norm.split("/").some((segment) => name.test(segment));
  };
}

/** 워크트리 경로 자체의 제외 여부. isProtectedPath 의 이름(.journal 등)은 저장소 안에 흔하므로 안쪽 폴더에는 대지 않는다. */
export const isExcludedPath = (target, env = process.env) => isProtectedPath(target) || excludeMatcher(env)(target);

/**
 * 지우면 보호 경로가 함께 사라지는가(워크트리 자신이거나 그 안). 상위 항목(예: 작업 드라이브 전체)은 세지 않는다.
 * 그런 항목은 여러 저장소의 워크트리를 통째로 덮을 뿐 이 워크트리를 남기라는 뜻이 아니다.
 */
const holdsProtected = (dir, protectedPaths) => protectedPaths.some((p) => isSubpathOrEqual(canonicalPath(p), canonicalPath(dir)));

// 에이전트 CLI 는 명령행에 경로가 없는 경우가 많아 PEB 에서 CWD 를 읽는다. 명령행·부모 PID 도 함께 읽는다.
// WMI(Win32_Process)는 CWD 를 주지 않고, 부하가 크면 호출 자체가 취소된다(0x80041032).
const WINDOWS_PROCESS_SCRIPT = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
Add-Type -TypeDefinition '
using System; using System.Runtime.InteropServices;
public class DotskillsProc {
  public int pid; public long ppid; public string commandLine; public string cwd;
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32.dll")] static extern bool ReadProcessMemory(IntPtr h, IntPtr at, byte[] buf, IntPtr size, out IntPtr read);
  [DllImport("ntdll.dll")] static extern int NtQueryInformationProcess(IntPtr h, int cls, IntPtr[] info, int size, out int len);
  static byte[] Read(IntPtr h, long at, int size) {
    var buf = new byte[size]; IntPtr read;
    return ReadProcessMemory(h, new IntPtr(at), buf, new IntPtr(size), out read) && read.ToInt64() == size ? buf : null;
  }
  static string Text(IntPtr h, long at) {
    var b = Read(h, at, 16); if (b == null) return null;
    int n = BitConverter.ToUInt16(b, 0); if (n == 0) return null;
    b = Read(h, BitConverter.ToInt64(b, 8), n);
    return b == null ? null : System.Text.Encoding.Unicode.GetString(b);
  }
  public static DotskillsProc Get(int pid) {
    var p = new DotskillsProc { pid = pid };
    IntPtr h = OpenProcess(0x410, false, pid);
    if (h == IntPtr.Zero) return p;
    try {
      var info = new IntPtr[6]; int len;
      if (NtQueryInformationProcess(h, 0, info, IntPtr.Size * 6, out len) != 0) return p;
      p.ppid = info[5].ToInt64();
      if (info[1] == IntPtr.Zero) return p;
      var b = Read(h, info[1].ToInt64() + 0x20, 8); if (b == null) return p;
      long parameters = BitConverter.ToInt64(b, 0);
      p.cwd = Text(h, parameters + 0x38);
      p.commandLine = Text(h, parameters + 0x70);
      return p;
    } finally { CloseHandle(h); }
  }
}'
$list = @([System.Diagnostics.Process]::GetProcesses() | ForEach-Object { [DotskillsProc]::Get($_.Id) })
ConvertTo-Json -Compress -InputObject $list
`;

/** PID → { cwd, files }. 자기 사용자의 프로세스를 읽지 못하면 예외를 낸다(점유 여부를 알 수 없음). */
function posixOpenPaths() {
  const found = new Map();
  if (fs.existsSync("/proc/self/cwd")) {
    for (const pid of fs.readdirSync("/proc").filter((name) => /^\d+$/.test(name))) {
      try {
        const files = [];
        for (const fd of fs.readdirSync(`/proc/${pid}/fd`)) {
          try { files.push(fs.readlinkSync(`/proc/${pid}/fd/${fd}`)); } catch (err) { if (err.code !== "ENOENT") throw err; }
        }
        found.set(Number(pid), { cwd: fs.readlinkSync(`/proc/${pid}/cwd`), files });
      } catch (err) {
        if (["ENOENT", "ESRCH"].includes(err.code)) continue; // 그사이 끝난 프로세스
        // 일반 권한으로는 다른 사용자(시스템 데몬 등)의 프로세스를 읽을 수 없다. 이것까지 실패로 보면 언제나 정리하지 못한다.
        const owner = fs.statSync(`/proc/${pid}`, { throwIfNoEntry: false })?.uid;
        if (owner === process.getuid()) throw err;
      }
    }
    return found;
  }
  const out = execFileSync("lsof", ["-nPw", "-Fpfn"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 25_000, maxBuffer: 256 * 1024 * 1024 });
  let entry, fd;
  for (const line of out.split("\n")) {
    const value = line.slice(1);
    if (line[0] === "p") found.set(Number(value), (entry = { cwd: "", files: [] }));
    else if (line[0] === "f") fd = value;
    else if (line[0] === "n") { if (fd === "cwd") entry.cwd = value; else entry.files.push(value); }
  }
  return found;
}

/**
 * 이름으로 거르지 않은 전체 프로세스. 명령 실패·시간 초과·미지원이면 ok:false 이고, 판정기는 아무것도 지우지 않는다.
 * Windows 에서 권한이 없어 읽지 못한 프로세스는 isFreeToMove 가 잡는다(열린 핸들·CWD 가 있으면 누구 것이든 이름을 못 바꾼다).
 */
export function snapshotProcesses() {
  try {
    let processes;
    if (process.platform === "win32") {
      processes = JSON.parse(execFileSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", WINDOWS_PROCESS_SCRIPT], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 25_000,
        windowsHide: true,
        maxBuffer: 64 * 1024 * 1024,
      }));
    } else {
      const open = posixOpenPaths();
      const out = execFileSync("ps", ["-eo", "pid=,ppid=,args="], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 15_000, maxBuffer: 64 * 1024 * 1024 });
      processes = [...out.matchAll(/^\s*(\d+)\s+(\d+)\s+(.*)$/gm)].map(([, pid, ppid, commandLine]) => ({ pid: Number(pid), ppid: Number(ppid), commandLine, ...open.get(Number(pid)) }));
    }
    // 자기 자신의 CWD 도 못 읽었다면 조회가 동작하지 않은 것이다.
    if (!processes.find((p) => p.pid === process.pid)?.cwd) throw new Error("프로세스 CWD 조회 불가");
    return { ok: true, processes };
  } catch (err) {
    // 실패한 명령 전체가 담긴 message 보다 stderr 첫 줄이 원인을 알려 준다.
    return { ok: false, processes: [], error: String(err?.stderr || err?.message || err).trim().split("\n")[0] };
  }
}

/**
 * 훅 자신·조상·직계 자식은 명령행 대조에서만 뺀다(방금 실행한 `git -C <워크트리> push` 가 명령행에 남는다).
 * CWD 는 빼지 않는다. 조상 에이전트가 그 워크트리에서 실행 중이면 지우면 안 되기 때문이다.
 */
function comparableProcesses(processes, selfPid = process.pid) {
  const byPid = new Map(processes.map((p) => [p.pid, p]));
  const own = new Set();
  for (let pid = selfPid; pid && !own.has(pid); pid = byPid.get(pid)?.ppid) own.add(pid);
  return processes.map((p) => {
    const cmd = own.has(p.pid) || p.ppid === selfPid ? "" : String(p.commandLine || "");
    // Git Bash 명령행의 /d/work/x 도 d:/work/x 로 비교한다.
    const msys = process.platform === "win32" ? cmd.replace(/(^|[\s"'=;])\/([a-z])\//gi, "$1$2:/") : cmd;
    return { commandLine: msys === cmd ? cmd : `${cmd}\n${msys}`, cwd: p.cwd || "", files: p.files || [] };
  });
}

/**
 * Windows 전용. 폴더 이름의 대소문자만 바꿨다 되돌려, 하위에 열린 핸들이나 CWD 가 있는지 본다.
 * git worktree remove 는 점유된 폴더의 내용을 다 지운 뒤에야 실패하므로 지우기 전에 알아야 한다.
 * 대소문자만 바꾸므로 도중에 죽어도 같은 경로로 계속 열린다.
 */
export function isFreeToMove(dir) {
  if (process.platform !== "win32") return true;
  const base = path.basename(dir);
  const flipped = base === base.toUpperCase() ? base.toLowerCase() : base.toUpperCase();
  if (flipped === base) return false; // 글자가 없는 이름은 이 방법으로 확인할 수 없다.
  const other = path.join(path.dirname(dir), flipped);
  const tryRename = (from, to, attempts) => {
    for (let i = 0; i < attempts; i++) {
      try { fs.renameSync(from, to); return true; } catch { sleep(100); }
    }
    return false;
  };
  if (!tryRename(dir, other, 3)) return false;
  return tryRename(other, dir, 20);
}

/** 원격 통합 브랜치: 각 원격의 HEAD 가 가리키는 브랜치와 설정의 통합 브랜치 중 있는 것. */
function integrationRefs(git, root, branches) {
  const remotes = git(["-C", root, "remote"]).split(/\r?\n/).filter(Boolean);
  const wanted = remotes.flatMap((r) => ["HEAD", ...branches].map((name) => ({ prefix: `refs/remotes/${r}/`, ref: `refs/remotes/${r}/${name}` })));
  if (!wanted.length) return [];
  const existing = new Map(git(["-C", root, "for-each-ref", "--format=%(refname) %(symref)", ...wanted.map((w) => w.ref)])
    .split(/\r?\n/).filter(Boolean).map((line) => line.split(" ")).map(([ref, target]) => [ref, target || ref]));
  const refs = new Map();
  for (const { prefix, ref } of wanted) {
    const target = existing.get(ref);
    if (target?.startsWith(prefix)) refs.set(target, target.slice(prefix.length));
  }
  return [...refs].map(([ref, name]) => ({ ref, name }));
}

/** 원격 통합 브랜치에 병합된 워크트리인지 답하는 함수. ref 가 많은 저장소에서 느려지지 않도록 조상 여부는 한 번에 묻는다. */
function mergeChecker(git, root, worktrees, branches) {
  const all = integrationRefs(git, root, branches);
  const missingFrom = (refs, heads) => new Set(refs.length && heads.length
    ? git(["-C", root, "rev-list", ...heads, "--not", ...refs.map((r) => r.ref)]).split(/\r?\n/) : heads);
  const missing = missingFrom(all, [...new Set(worktrees.map((wt) => wt.head).filter((head) => /[1-9a-f]/.test(head)))]);
  return (wt) => {
    // 자기 브랜치의 원격 사본은 병합 증거가 아니다.
    const own = wt.branch?.replace(/^refs\/heads\//, "");
    const refs = all.filter((r) => r.name !== own);
    const lacks = refs.length === all.length ? missing : missingFrom(refs, [wt.head]);
    if (!lacks.has(wt.head)) return /[1-9a-f]/.test(wt.head);
    return refs.some(({ ref }) => {
      // 해시는 달라도 같은 패치가 모두 있으면 병합된 것이다(rebase·cherry-pick·커밋 하나짜리 squash).
      // git cherry 는 머지 커밋을 건너뛴다. 머지에서 손으로 푼 충돌이 빠질 수 있으므로 머지가 있으면 보호한다.
      if (git(["-C", root, "rev-list", "--count", "--merges", `${ref}..${wt.head}`]).trim() !== "0") return false;
      const cherry = git(["-C", root, "cherry", ref, wt.head]).split(/\r?\n/).filter(Boolean);
      return cherry.length > 0 && cherry.every((l) => l.startsWith("- "));
    });
  };
}

/** 지우면 잃는 파일이 있으면 그 사유. git 이 무시하거나 숨기는 파일까지 본다. */
function fileReason(git, dir, env) {
  const list = (...args) => git(["-C", dir, ...args]).split("\0").filter(Boolean);
  const status = list("status", "--porcelain", "-z", "--untracked-files=all", "--ignored=matching", "--ignore-submodules=none");
  if (status.some((line) => !line.startsWith("!! "))) return "dirty";
  // assume-unchanged(소문자)·skip-worktree(S) 파일은 고쳐도 status 에 나오지 않는다. sparse checkout 으로 빠진 파일은 디스크에 없다.
  const tracked = list("ls-files", "-v", "-z").map((line) => ({ tag: line[0], file: line.slice(2) }));
  if (tracked.some(({ tag, file }) => /[a-zS]/.test(tag) && fs.existsSync(path.join(dir, file)))) return "dirty";

  const safe = globsToRegExp([...SAFE_IGNORED, ...listEnv(env.DOTSKILLS_WORKTREE_SAFE_IGNORED)]);
  const holdsSecret = (folder) => fs.readdirSync(folder, { withFileTypes: true })
    .some((entry) => SECRET_FILE.test(entry.name) || (entry.isDirectory() && holdsSecret(path.join(folder, entry.name))));
  const regenerable = (file) => {
    const parts = file.replace(/\/$/, "").split("/");
    const name = parts.at(-1);
    if (SECRET_FILE.test(name)) return false;
    // 산출물 폴더 안의 파일이 따로 나열되기도 한다. 추적 파일이 든 폴더(예: 소스인 build/)는 산출물 폴더가 아니다.
    const matched = parts.filter((part, i) => safe.test(part)
      && (i === parts.length - 1 || !tracked.some((t) => t.file.startsWith(`${parts.slice(0, i + 1).join("/")}/`))));
    if (!matched.length) return false;
    return !file.endsWith("/") || matched.some((part) => CACHE_DIR.test(part)) || !holdsSecret(path.join(dir, file));
  };
  return status.every((line) => regenerable(line.slice(3))) ? "" : "ignored-user-files";
}

/**
 * 안쪽에 바깥을 가리키는 폴더 링크, 영구 제외 폴더나 다른 저장소·워크트리가 있으면 그 사유.
 * skip 은 먼저 지울 안쪽 워크트리이고, 안을 가리키는 폴더 링크는 links 에 담는다.
 * Windows 의 git worktree remove 는 junction 을 따라가 대상 폴더의 내용까지 지운다(git 2.52 실측, 2026-12-22).
 */
function insideReason(dir, env, guard, { skip = [], links = [] } = {}) {
  const excluded = excludeMatcher(env);
  const skipped = new Set(skip.map((p) => normalizePathForMatch(p)));
  const realDir = canonicalPath(dir);
  const dirs = [dir];
  while (dirs.length) {
    const current = dirs.pop();
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      if (entry.name.toLowerCase() === ".git" && current !== dir) return "nested-repository";
      const child = path.join(current, entry.name);
      if (skipped.has(normalizePathForMatch(child))) continue;
      const declared = guard.entryReason(current, entry);
      if (declared) return declared;
      if ((entry.isDirectory() || entry.isSymbolicLink()) && excluded(child)) return "excluded";
      if (process.platform === "win32" && entry.isSymbolicLink() && fs.statSync(child, { throwIfNoEntry: false })?.isDirectory()) {
        if (!isSubpathOrEqual(canonicalPath(child), realDir)) return "links-outside";
        links.push(child);
      }
      if (entry.isDirectory()) dirs.push(child);
    }
  }
  return "";
}

/** dir 이 속한 저장소의 기준 폴더. .git 폴더를 직접 받아도 되고, bare 저장소면 그 폴더 자신이다. 저장소가 아니면 null. */
export function repoRootOf(dir) {
  try {
    const common = path.resolve(dir, runGit(["-C", dir, "rev-parse", "--git-common-dir"], { timeout: 5000 }).trim());
    return path.basename(common).toLowerCase() === ".git" ? path.dirname(common) : common;
  } catch {
    return null;
  }
}

/** 워크트리와 바깥의 보호 선언·설정. 워크트리에 든 프로젝트 설정도 본다(브랜치마다 다를 수 있다). */
function protectReason(paths, guard, env) {
  const own = loadWorktreeGuard({ dir: paths[0], env });
  if (!own.enabled) return "disabled";
  for (const one of [guard, own]) for (const target of paths) {
    const reason = one.reasonFor(target) || (one.holds(target) ? "protected-config" : "");
    if (reason) return reason;
  }
  return "";
}

/**
 * @param {{repoDir:string, cwds:string[], env?:object, deps?:{git?:Function, snapshotProcesses?:Function, isFreeToMove?:Function}}} o
 * @returns {{ok:boolean, error?:string, root:string, removable:{path:string,name:string,branch:string|null,head:string}[], kept:{path:string,reason:string}[]}}
 */
export function judgeWorktrees({ repoDir, cwds = [], env = process.env, deps = {} }) {
  const git = deps.git || runGit;
  const result = { ok: true, root: repoDir, removable: [], kept: [] };
  const keep = (wt, reason) => { result.kept.push({ path: wt.path, reason }); return false; };

  let worktrees, isMerged, guarded, guard;
  try {
    worktrees = parseWorktreePorcelain(git(["-C", repoDir, "worktree", "list", "--porcelain"]));
    if (!worktrees.length) return result;
    result.root = path.resolve(worktrees[0].path);
    guard = loadWorktreeGuard({ dir: result.root, env });
    isMerged = mergeChecker(git, result.root, worktrees, guard.integrationBranches);
    guarded = loadProtectedPaths({ env });
  } catch (err) {
    return { ...result, ok: false, error: String(err?.message || err).split("\n")[0] };
  }
  const real = new Map(worktrees.map((wt) => [wt, canonicalPath(wt.path)]));
  const activeCwds = cwds.filter(Boolean).map(canonicalPath);

  const candidates = worktrees.filter((wt, i) => {
    const dir = real.get(wt);
    if (i === 0 || wt.bare) return keep(wt, "main");
    if (wt.locked) return keep(wt, "locked");
    if (wt.prunable || !fs.existsSync(wt.path)) return keep(wt, "missing");
    if (activeCwds.some((c) => isSubpathOrEqual(c, dir))) return keep(wt, "current-cwd");
    if (!guard.enabled) return keep(wt, "disabled");
    try {
      const reason = protectReason([wt.path, dir], guard, env);
      if (reason) return keep(wt, reason);
    } catch {
      return keep(wt, "protect-check-failed");
    }
    if (isExcludedPath(wt.path, env) || isExcludedPath(dir, env) || holdsProtected(dir, guarded)) return keep(wt, "excluded");
    if (wt.branch && [...baseBranches(env), ...guard.integrationBranches].includes(wt.branch.replace(/^refs\/heads\//, ""))) return keep(wt, "base-branch");
    // git 이 --force 없이는 지우지 않으므로 종료를 막아도 풀 수 없다.
    if (fs.existsSync(path.join(wt.path, ".gitmodules"))) return keep(wt, "submodules");
    try {
      if (!isMerged(wt)) return keep(wt, "unmerged");
      const reason = fileReason(git, wt.path, env);
      return reason ? keep(wt, reason) : true;
    } catch {
      return keep(wt, "git-check-failed");
    }
  });
  if (!candidates.length) return result;

  const snap = (deps.snapshotProcesses || snapshotProcesses)();
  if (!snap.ok) {
    for (const wt of candidates) keep(wt, "process-check-failed");
    return { ...result, ok: false, error: `프로세스 조회 실패: ${snap.error || "unknown"}` };
  }
  const processes = comparableProcesses(snap.processes);
  // 안쪽 워크트리를 먼저 판정하고 먼저 지운다. 안쪽을 남겨야 하면 바깥도 남긴다.
  for (const wt of candidates.sort((a, b) => real.get(b).length - real.get(a).length)) {
    const dir = real.get(wt);
    const inner = worktrees.filter((o) => o !== wt && fs.existsSync(o.path) && isSubpathOrEqual(real.get(o), dir));
    if (!inner.every((o) => result.removable.some((r) => r.path === path.resolve(o.path)))) { keep(wt, "contains-worktree"); continue; }
    let reason;
    try { reason = insideReason(wt.path, env, guard, { skip: inner.map((o) => o.path) }); } catch { reason = "inside-check-failed"; }
    if (reason) { keep(wt, reason); continue; }
    const active = [wt.path, dir].some((p) => isWorktreeActiveByProcess(p, processes) || processes.some((proc) => proc.files.some((file) => isSubpathOrEqual(file, p))));
    if (active || !(deps.isFreeToMove || isFreeToMove)(path.resolve(wt.path))) { keep(wt, "active-process"); continue; }
    result.removable.push({
      path: path.resolve(wt.path),
      name: path.basename(wt.path),
      branch: wt.branch ? wt.branch.replace(/^refs\/heads\//, "") : null,
      head: wt.head,
    });
  }
  return result;
}

/**
 * 판정을 통과한 워크트리 하나를 지운다. --force 와 -D 는 쓰지 않는다.
 * gitignore 된 산출물(target/ 등)은 git 이 --force 없이도 지운다(2026-12-22 실측, git worktree remove rc=0).
 */
export function removeJudgedWorktree(root, wt, { env = process.env, deps = {} } = {}) {
  const git = deps.git || runGit;
  try {
    // 판정 뒤에 커밋·파일이 생겼거나 누가 들어왔으면 건드리지 않는다. 무시된 파일은 git 이 묻지 않고 지우므로 여기서 다시 본다.
    if (git(["-C", wt.path, "rev-parse", "HEAD"]).trim() !== wt.head) return { removed: false, error: "판정 뒤 HEAD 가 바뀜" };
    if (!(deps.isFreeToMove || isFreeToMove)(wt.path)) return { removed: false, error: "사용 중" };
    const links = [];
    // 판정 뒤 보호 설정이 바뀌었을 수 있다. 읽지 못하면 예외가 나 지우지 않는다.
    if (holdsProtected(wt.path, loadProtectedPaths({ env }))) return { removed: false, error: "보호 경로가 됨" };
    const guard = loadWorktreeGuard({ dir: root, env });
    if (!guard.enabled || protectReason([wt.path, canonicalPath(wt.path)], guard, env)) return { removed: false, error: "보호 선언이 생김" };
    const reason = fileReason(git, wt.path, env) || insideReason(wt.path, env, guard, { links });
    if (reason) return { removed: false, error: `판정 뒤 상태가 바뀜(${reason})` };
    // 안쪽 junction(pnpm 의 node_modules 등)이 있으면 git 이 등록만 풀고 폴더를 남기므로 링크만 먼저 뗀다. 추적되는 링크는 두어야 변경으로 보이지 않는다.
    if (links.length) {
      const tracked = new Set(git(["-C", wt.path, "ls-files", "-z"]).split("\0").map((file) => normalizePathForMatch(path.join(wt.path, file))));
      for (const link of links) if (!tracked.has(normalizePathForMatch(link))) fs.unlinkSync(link);
    }
    // 큰 target/ 삭제를 도중에 끊으면 반쯤 지워진 폴더가 남으므로 제한 시간을 두지 않는다.
    git(["-C", root, "-c", "status.showUntrackedFiles=normal", "-c", "core.longpaths=true", "worktree", "remove", wt.path], { timeout: 0 });
  } catch (err) {
    return { removed: false, error: String(err?.stderr || err?.message || err).trim().split("\n")[0] };
  }
  let branchDeleted = false;
  if (wt.branch) {
    try { git(["-C", root, "branch", "-d", "--", wt.branch]); branchDeleted = true; } catch { /* git 이 미병합으로 본 브랜치는 남긴다. */ }
  }
  return { removed: true, branchDeleted };
}
