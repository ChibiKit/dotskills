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
// 멈춘 정리를 끊는 데도 시간이 든다(윈도우의 taskkill 이 보통 200ms, 바쁘면 더). 그 몫을 먼저 떼고, 남는 것이 MIN 보다 짧으면 띄우지 않는다. 끊기는 늦었어도 MIN 은 준다.
// shortcut: 이 몫 안에 taskkill 이 못 끝나면 정리 명령만 끝내고 그 자식은 남을 수 있다. 실제로 남는 것이 보이면 비동기로 끊는다.
const CLEANUP_KILL_MS = 1000, CLEANUP_MIN_MS = 50;

/** 자식 CLI 의 환경. 그 안의 dotskills 훅은 아무 일도 하지 않고, 그 안에서 jev 를 불러도 다시 CLI 를 띄우지 않는다. */
export function childEnv(extra = {}) {
  const env = { ...process.env, ...extra, DOTSKILLS_SKIP_HOOKS: "1", JEV_NO_CLI_FALLBACK: "1" };
  // 구독 로그인으로 부르는 단계라, 앞 단계에서 실패한 API 키가 로그인을 가로막지 않게 뺀다.
  for (const key of [...KEY_NAMES, "JEV_BACKEND"]) delete env[key];
  return env;
}

function killTree(child, timeout = 5000) {
  // PATH 가 비었거나 바뀌어도 찾도록 시스템 폴더의 것을 부른다. 못 찾으면 손자 프로세스가 남는다.
  if (WINDOWS) spawnSync(path.join(process.env.SystemRoot || "", "System32", "taskkill.exe"), ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true, timeout });
  else try { process.kill(-child.pid, "SIGKILL"); } catch { /* 이미 끝났다 */ }
  child.kill("SIGKILL");
}

/** 시간 초과면 자식이 끝난 것을 본 뒤에 돌아온다. killMs 를 주면 끊고 기다리는 시간을 그 안으로 묶는다. @returns {Promise<{code?: number, stdout: string, stderr: string, error?: string}>} */
export function runProcess({ file, args }, { input = "", timeoutMs, killMs, cwd, env }) {
  return new Promise(resolve => {
    // killMs 가 있으면 띄우는 데 든 시간도 상한에 넣고, 끝낼 시각까지 남은 만큼만 끊고 기다린다.
    // 답을 받는 호출은 띄운 뒤부터 잰다. 바쁜 PC 에서는 띄우는 것도 오래 걸려, 그 시간까지 빼면 CLI 가 답하기 전에 끊긴다.
    const t0 = Date.now(), killLeft = () => killMs && Math.max(CLEANUP_MIN_MS, t0 + timeoutMs + killMs - Date.now());
    const child = spawn(file, args, { cwd, env, windowsHide: true, detached: !WINDOWS, stdio: "pipe" });
    let stdout = "", stderr = "", error, grace;
    const stop = why => { if (error) return; error = why; killTree(child, killLeft()); grace = setTimeout(finish, killLeft() ?? 3000); };
    const timer = setTimeout(() => stop(`시간 초과 (${timeoutMs}ms)`), timeoutMs - (killMs ? Date.now() - t0 : 0));
    const onExit = () => killTree(child);
    process.once("exit", onExit);
    function finish(code) {
      clearTimeout(timer); clearTimeout(grace); process.off("exit", onExit);
      resolve({ code, stdout, stderr, ...(error ? { error } : {}) });
    }
    child.stdout.setEncoding("utf8").on("data", c => { stdout += c; if (stdout.length > MAX_OUTPUT) stop("출력이 너무 크다"); });
    child.stderr.setEncoding("utf8").on("data", c => { if (stderr.length < 4000) stderr += c; });
    child.stdin.on("error", () => {});
    child.on("error", e => { error ||= String(e.message || e); finish(); });
    child.on("close", finish);
    child.stdin.end(input);
  });
}

/** CLI 가 남긴 세션을 deadline 안에서 지운다. 못 지우면 그 이유, 지웠으면 null. */
async function cleanSession(name, command, { deadline, ...options }) {
  const left = Math.min(CLEANUP_MS, deadline - Date.now()), killMs = Math.min(CLEANUP_KILL_MS, Math.floor(left / 2)), timeoutMs = left - killMs;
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
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); } catch { /* 임시 폴더라 정리기가 나중에 지운다 */ }
  }
}
