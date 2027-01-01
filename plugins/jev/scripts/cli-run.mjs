/** cli-run — 4순위 CLI 를 격리된 빈 폴더에서 한 번 띄우고, 시간이 지나면 자식 프로세스까지 확실히 끝낸다. */
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CLI_ADAPTERS, newSession } from "./cli-adapters.mjs";
import { KEY_NAMES, redactKeys } from "./llm-text.mjs";

const WINDOWS = process.platform === "win32";
const MAX_OUTPUT = 4 * 1024 * 1024;
// 세션 정리의 상한. 답을 기다리느라 시간을 다 써도 정리는 하도록 요청 상한의 일부를 남겨 둔다.
const CLEANUP_MS = 10_000, CLEANUP_SHARE = 0.2;
// 멈춘 정리를 끊고 답을 내보낼 몫을 먼저 떼고, 남는 것이 MIN 보다 짧으면 띄우지 않는다.
const CLEANUP_KILL_MS = 1000, CLEANUP_MIN_MS = 50, RETURN_SHARE = 0.1;
// 끊기 시작한 뒤 자식이 끝나기를 기다렸다가 답을 돌려주는 상한. 그때까지 안 끝난 것은 뒤에서 마저 끊는다.
const KILL_GRACE_MS = 3000;
// taskkill 은 WMI 로 모든 프로세스를 훑는다: 프로세스 1,100개인 PC 에서 한 번에 4.5~5.5초(실측), 여럿이 함께 부르면 더 걸린다. WMI 가 불안정하면 상태 1 로 실패하기도 해서(실측), CLI 가 살아 있는 동안 이 상한까지 다시 부른다.
// shortcut: 그래도 taskkill 이 못 끝내면 CLI 만 끝내고 그 자식은 남을 수 있다. 실제로 보이면 WMI 를 쓰지 않는 나열로 바꾼다.
const REAP_MS = 30_000;
const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"];

/** 자식 CLI 의 환경. 그 안의 dotskills 훅은 아무 일도 하지 않고, 그 안에서 jev 를 불러도 다시 CLI 를 띄우지 않는다. */
export function childEnv(extra = {}) {
  const env = { ...process.env, ...extra, DOTSKILLS_SKIP_HOOKS: "1", JEV_NO_CLI_FALLBACK: "1" };
  // 구독 로그인으로 부르는 단계라, 앞 단계에서 실패한 API 키가 로그인을 가로막지 않게 뺀다.
  for (const key of [...KEY_NAMES, "JEV_BACKEND"]) delete env[key];
  return env;
}

// PATH 가 비었거나 바뀌어도 찾도록 시스템 폴더의 것을 부른다.
const taskkill = pid => [path.join(process.env.SystemRoot || "", "System32", "taskkill.exe"), ["/PID", String(pid), "/T", "/F"]];
const alive = child => { try { return Boolean(child?.pid) && process.kill(child.pid, 0); } catch { return false; } };
const ended = child => !child?.pid || child.exitCode !== null || child.signalCode !== null;

/** 끝난 것을 아직 보지 못한 자식들 {child, cwd, killer}. 비어 있지 않은 동안은 어떻게 나가든 먼저 끝낸다. */
const live = new Set();

function track(tree) {
  if (!live.size) { process.on("exit", reapAll); for (const s of SIGNALS) process.on(s, onSignal); }
  live.add(tree);
}

/** CLI(와 그 출력을 쥔 자식), 그것을 끊는 taskkill 이 모두 끝났으면 목록에서 빼고, 미뤄 둔 작업 폴더를 지운다. */
function settle(tree) {
  if (!ended(tree.child) || !ended(tree.killer) || !live.delete(tree)) return;
  if (tree.removeCwd) removeDir(tree.cwd);
  if (!live.size) untrack();
}

function untrack() { process.off("exit", reapAll); for (const s of SIGNALS) process.off(s, onSignal); }

/** 기본 동작은 "exit" 없이 바로 끝나서, 프로세스 그룹을 따로 쓰는 CLI 가 남는다. 먼저 끝내고 같은 신호로 나간다. */
function onSignal(signal) {
  untrack(); reapAll();
  if (!process.listenerCount(signal)) process.kill(process.pid, signal);
}

/** CLI 와 그 자식들을 끊기 시작한다. CLI 만 먼저 끝내면 taskkill 이 그 자식을 찾지 못하므로, 직접 끝내는 것은 taskkill 이 끝난 뒤다. */
function killTree(tree, until = Date.now() + REAP_MS) {
  const { child } = tree;
  if (!WINDOWS) return killGroup(child);
  tree.killer = spawn(...taskkill(child.pid), { stdio: "ignore", windowsHide: true });
  tree.killer.on("error", () => child.kill("SIGKILL"));
  tree.killer.on("close", code => {
    if (code && !ended(child) && Date.now() < until) return killTree(tree, until);
    child.kill("SIGKILL"); settle(tree);
  });
}

function killGroup(child) {
  try { process.kill(-child.pid, "SIGKILL"); } catch { /* 이미 끝났다 */ }
  child.kill("SIGKILL");
}

/** 프로세스가 끝나기 직전에 부른다. 이벤트 루프가 멈춰 있어 동기로 기다린다. */
function reapAll() {
  const until = Date.now() + REAP_MS, nap = new Int32Array(new SharedArrayBuffer(4));
  for (const { child, killer, cwd, removeCwd } of live) {
    if (WINDOWS) {
      while (alive(killer) && Date.now() < until) Atomics.wait(nap, 0, 0, 25);
      while (alive(child) && Date.now() < until) {
        if (spawnSync(...taskkill(child.pid), { stdio: "ignore", windowsHide: true, timeout: Math.max(1000, until - Date.now()) }).error) break;
      }
      child.kill("SIGKILL");
    } else killGroup(child);
    if (removeCwd) removeDir(cwd);
  }
  live.clear();
}

function removeDir(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); } catch { /* 임시 폴더라 정리기가 나중에 지운다 */ }
}

/** 작업 폴더를 지운다. 거기서 도는 자식이 남아 있으면 그것이 끝난 뒤로 미룬다. */
function removeCwd(dir) {
  const users = [...live].filter(tree => tree.cwd === dir);
  for (const tree of users) tree.removeCwd = true;
  if (!users.length) removeDir(dir);
}

/**
 * 시간 초과면 자식을 끊고, 끝난 것을 보거나 killMs 가 지나면 돌아온다. 그때 남은 것은 뒤에서 마저 끊고, 프로세스가 나가기 전에 끝난 것을 확인한다.
 * @returns {Promise<{code?: number, stdout: string, stderr: string, error?: string}>}
 */
export function runProcess({ file, args }, { input = "", timeoutMs, killMs, cwd, env }) {
  return new Promise(resolve => {
    // killMs 가 있으면 띄우는 데 든 시간도 상한에 넣고, 끝낼 시각까지 남은 만큼만 끊고 기다린다.
    // 답을 받는 호출은 띄운 뒤부터 잰다. 바쁜 PC 에서는 띄우는 것도 오래 걸려, 그 시간까지 빼면 CLI 가 답하기 전에 끊긴다.
    const t0 = Date.now(), graceMs = () => (killMs ? Math.max(0, t0 + timeoutMs + killMs - Date.now()) : KILL_GRACE_MS);
    const child = spawn(file, args, { cwd, env, windowsHide: true, detached: !WINDOWS, stdio: "pipe" }), tree = { child, cwd };
    if (child.pid) track(tree);
    let stdout = "", stderr = "", error, grace;
    const stop = why => { if (error) return; error = why; killTree(tree); grace = setTimeout(finish, graceMs()); };
    const timer = setTimeout(() => stop(`시간 초과 (${timeoutMs}ms)`), timeoutMs - (killMs ? Date.now() - t0 : 0));
    function finish(code) {
      clearTimeout(timer); clearTimeout(grace);
      resolve({ code, stdout, stderr, ...(error ? { error } : {}) });
    }
    child.stdout.setEncoding("utf8").on("data", c => { if (error) return; stdout += c; if (stdout.length > MAX_OUTPUT) stop("출력이 너무 크다"); });
    child.stderr.setEncoding("utf8").on("data", c => { if (stderr.length < 4000) stderr += c; });
    child.stdin.on("error", () => {});
    child.on("error", e => { error ||= String(e.message || e); finish(); });
    // "exit" 가 아니라 "close" 다: CLI 가 먼저 끝나도 출력을 쥔 자식이 남아 있으면 아직 끊을 것이 있다.
    child.on("close", code => { settle(tree); finish(code); });
    child.stdin.end(input);
  });
}

/** CLI 가 남긴 세션을 deadline 안에서 지운다. 못 지우면 그 이유, 지웠으면 null. */
async function cleanSession(name, command, { deadline, ...options }) {
  const left = Math.min(CLEANUP_MS, Math.floor((deadline - Date.now()) * (1 - RETURN_SHARE))), killMs = Math.min(CLEANUP_KILL_MS, Math.floor(left / 2)), timeoutMs = left - killMs;
  const r = timeoutMs >= CLEANUP_MIN_MS ? await runProcess(command, { ...options, timeoutMs, killMs }) : { error: "남은 시간이 없다" };
  if (!r.error && r.code === 0) return null;
  return `${name} 세션 정리 실패: ${r.error ? redactKeys(r.error) : `exit ${r.code} ${redactKeys((r.stderr.trim() || r.stdout.trim()).slice(-200))}`.trim()}`;
}

/** timeoutMs 는 세션 정리까지 합친 상한이다. 정리가 실패하면 답이든 오류든 cleanupWarning 을 함께 준다. @returns {Promise<{raw?: object, error?: string, cleanupWarning?: string}>} */
export async function callCli({ name, model, launch }, { prompt, schema, timeoutMs }) {
  const deadline = Date.now() + timeoutMs, adapter = CLI_ADAPTERS[name], session = newSession();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jev-cli-"));
  try {
    const reserve = adapter.cleanup ? Math.min(CLEANUP_MS, Math.floor(timeoutMs * CLEANUP_SHARE)) : 0;
    const { args, env } = adapter.call({ model, schema, dir, session });
    const options = { cwd: dir, env: childEnv(env) };
    const r = await runProcess({ file: launch.file, args: [...launch.args, ...args] }, { ...options, input: prompt, timeoutMs: timeoutMs - reserve });
    const cleanupWarning = adapter.cleanup && await cleanSession(name, { file: launch.file, args: [...launch.args, ...adapter.cleanup(session)] }, { ...options, deadline });
    const warning = cleanupWarning ? { cleanupWarning } : {};
    if (r.error) return { error: r.error, ...warning };
    const raw = r.code === 0 ? adapter.read(r.stdout) : null;
    if (!raw) return { error: `exit ${r.code}: ${redactKeys((r.stderr.trim() || r.stdout.trim()).slice(-300)) || "답이 JSON 이 아니다"}`, ...warning };
    return { raw, ...warning };
  } catch (e) {
    return { error: redactKeys(e?.message || e) };
  } finally {
    removeCwd(dir);
  }
}
