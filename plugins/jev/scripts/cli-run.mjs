/** cli-run — 4순위 CLI 를 격리된 빈 폴더에서 한 번 띄우고, 시간이 지나면 자식 프로세스까지 확실히 끝낸다. */
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CLI_ADAPTERS, newSession } from "./cli-adapters.mjs";
import { KEY_NAMES, redactKeys } from "./llm-text.mjs";

const GUARD = fileURLToPath(new URL("./cli-guard.mjs", import.meta.url));
const MAX_OUTPUT = 4 * 1024 * 1024;
// 세션 정리의 상한. 답을 기다리느라 시간을 다 써도 정리는 하도록 요청 상한의 일부를 남겨 둔다.
const CLEANUP_MS = 10_000, CLEANUP_SHARE = 0.2;
// 멈춘 정리를 끊고 답을 내보낼 몫을 먼저 떼고, 남는 것이 MIN 보다 짧으면 띄우지 않는다.
const CLEANUP_KILL_MS = 1000, CLEANUP_MIN_MS = 50, RETURN_SHARE = 0.1;
// 끊기 시작한 뒤 자식이 끝나기를 기다렸다가 답을 돌려주는 상한. 그때까지 안 끝난 것은 cli-guard 가 마저 끊는다.
const KILL_GRACE_MS = 3000;

/** 자식 CLI 의 환경. 그 안의 dotskills 훅은 아무 일도 하지 않고, 그 안에서 jev 를 불러도 다시 CLI 를 띄우지 않는다. */
export function childEnv(extra = {}) {
  const env = { ...process.env, ...extra, DOTSKILLS_SKIP_HOOKS: "1", JEV_NO_CLI_FALLBACK: "1" };
  // 구독 로그인으로 부르는 단계라, 앞 단계에서 실패한 API 키가 로그인을 가로막지 않게 뺀다.
  for (const key of [...KEY_NAMES, "JEV_BACKEND"]) delete env[key];
  return env;
}

/** 아직 끝나지 않은 cli-guard 들 {guard, cwd}. */
const running = new Set();

/** 임시 작업 폴더를 지운다. 아직 거기서 CLI 를 끊고 있는 cli-guard 가 있으면 그것이 끝난 뒤 지우게 맡긴다. */
function releaseDir(dir) {
  const users = [...running].filter(r => r.cwd === dir);
  for (const { guard } of users) if (guard.connected) guard.disconnect();
  if (!users.length) try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); } catch { /* 임시 폴더라 정리기가 나중에 지운다 */ }
}

/**
 * 시간 초과면 CLI 를 끊게 하고, 끝난 것을 보거나 killMs 가 지나면 돌아온다. 그때 남은 것은 cli-guard 가 마저 끊으므로 호출자는 기다리지 않고 나가도 된다.
 * killBy 를 주면 답을 기다리는 상한은 그대로 두고, 끊기를 기다리는 것만 그 시각에 멈춘다.
 * temporaryCwd 면 cwd 는 이 호출만의 임시 폴더다. 다 쓴 뒤 releaseDir 로 지운다.
 * @returns {Promise<{code?: number, stdout: string, stderr: string, error?: string}>}
 */
export function runProcess({ file, args }, { input = "", timeoutMs, killMs, killBy = Infinity, cwd, env, temporaryCwd = false }) {
  return new Promise(resolve => {
    // killMs 가 있으면 띄우는 데 든 시간도 상한에 넣고, 끝낼 시각까지 남은 만큼만 끊고 기다린다.
    // 답을 받는 호출은 띄운 뒤부터 잰다. 바쁜 PC 에서는 띄우는 것도 오래 걸려, 그 시간까지 빼면 CLI 가 답하기 전에 끊긴다.
    const t0 = Date.now(), graceMs = () => (killMs ? Math.max(0, t0 + timeoutMs + killMs - Date.now()) : Math.max(0, Math.min(KILL_GRACE_MS, killBy - Date.now())));
    // detached 여야 jev 가 어떻게 끝나든 cli-guard 가 남아 정리를 마친다.
    const guard = spawn(process.execPath, [GUARD, temporaryCwd ? "remove" : "keep", file, ...args], { cwd, env, windowsHide: true, detached: true, stdio: ["pipe", "pipe", "pipe", "ipc"] });
    const entry = { guard, cwd }, pipes = [guard.stdin, guard.stdout, guard.stderr];
    if (guard.pid) running.add(entry);
    let stdout = "", stderr = "", error, grace;
    const stop = why => {
      if (error) return;
      error = why;
      // CLI 는 끝났는데 떼어 놓은 자식이 출력을 쥐고 있으면 cli-guard 도 이미 없다. 더 기다릴 것이 없다.
      if (!guard.connected) return finish();
      guard.send("stop", () => {});
      grace = setTimeout(finish, graceMs());
    };
    const timer = setTimeout(() => stop(`시간 초과 (${timeoutMs}ms)`), timeoutMs - (killMs ? Date.now() - t0 : 0));
    function finish(code) {
      clearTimeout(timer); clearTimeout(grace);
      // 정리가 덜 끝났어도 호출자의 프로세스를 붙잡지 않는다.
      if (error) { for (const pipe of pipes) pipe?.destroy(); guard.unref(); guard.channel?.unref(); }
      resolve({ code, stdout, stderr, ...(error ? { error } : {}) });
    }
    guard.stdout.setEncoding("utf8").on("data", c => { if (error) return; stdout += c; if (stdout.length > MAX_OUTPUT) stop("출력이 너무 크다"); });
    guard.stderr.setEncoding("utf8").on("data", c => { if (stderr.length < 4000) stderr += c; });
    guard.stdin.on("error", () => {});
    guard.on("error", e => { error ||= String(e.message || e); finish(); });
    // remove 인 cli-guard 는 작업 폴더를 지우려고 연결이 끊길 때까지 남는다. 닫히기를 기다리면 서로 기다리게 된다.
    guard.on("message", m => { if (m === "ended" && error) finish(); });
    guard.on("exit", () => running.delete(entry));
    guard.on("close", finish);
    guard.stdin.end(input);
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
    const options = { cwd: dir, env: childEnv(env), temporaryCwd: true };
    const r = await runProcess({ file: launch.file, args: [...launch.args, ...args] }, { ...options, input: prompt, timeoutMs: timeoutMs - reserve, killBy: deadline - Math.floor(reserve / 2) });
    const cleanupWarning = adapter.cleanup && await cleanSession(name, { file: launch.file, args: [...launch.args, ...adapter.cleanup(session)] }, { ...options, deadline });
    const warning = cleanupWarning ? { cleanupWarning } : {};
    if (r.error) return { error: r.error, ...warning };
    const raw = r.code === 0 ? adapter.read(r.stdout) : null;
    if (!raw) return { error: `exit ${r.code}: ${redactKeys((r.stderr.trim() || r.stdout.trim()).slice(-300)) || "답이 JSON 이 아니다"}`, ...warning };
    return { raw, ...warning };
  } catch (e) {
    return { error: redactKeys(e?.message || e) };
  } finally {
    releaseDir(dir);
  }
}
