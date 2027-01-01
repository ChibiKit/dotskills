/**
 * cli-guard — CLI 하나를 띄워 지켜보다가, jev 가 그만두라고 하거나 jev 가 사라지면 CLI 와 그 자식들을 끝내는 작은 프로세스.
 *
 *   node cli-guard.mjs <keep|remove> <실행 파일> [인자…]     표준 입출력은 CLI 가 그대로 쓰고, jev 와는 IPC 로 잇는다
 *
 * jev 가 직접 끝내면 호출자가 그동안 함께 기다린다(윈도우의 taskkill 은 몇 초씩 걸린다). 기다리지 않고 나가면 윈도우가 CLI 만 먼저 끝내서 그 자식을 찾을 수 없다.
 * IPC: "stop" 이면 끝내기 시작하고, CLI 를 끝냈으면 "ended" 로 알린다. 연결이 끊기면 jev 가 작업 폴더까지 다 쓴 것이다. remove 면 그때까지 남아 작업 폴더를 지우고, keep 이면 CLI 를 끝낸 즉시 나간다.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const WINDOWS = process.platform === "win32";
// taskkill 은 WMI 로 모든 프로세스를 훑는다: 프로세스 1,100개인 PC 에서 4.5~5.5초, 16개가 함께 돌면 약 10초(실측). WMI 가 불안정하면 상태 1 로 실패한다.
// shortcut: REAP_MS 안에 taskkill 이 한 번도 성공하지 못하면 CLI 만 끝내고 그 자식은 남을 수 있다. 실제로 보이면 WMI 를 쓰지 않는 나열로 바꾼다.
const TASKKILL_MS = 15_000, REAP_MS = 30_000, RETRY_MS = 200;

const [cwdMode, file, ...args] = process.argv.slice(2), cwd = process.cwd();
process.chdir(path.parse(cwd).root); // 여기 머물면 윈도우에서 작업 폴더를 지울 수 없다
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const released = new Promise(resolve => process.once("disconnect", resolve));
let stopping = false;

const child = spawn(file, args, { cwd, stdio: "inherit", windowsHide: true, detached: !WINDOWS });
/** 끝난 것을 보기 전에는 Node 가 핸들을 쥐고 있어 PID 가 다시 쓰이지 않는다. 본 뒤에는 그 PID 로 아무것도 끝내지 않는다. */
const ended = () => child.exitCode !== null || child.signalCode !== null;
const exited = new Promise(resolve => child.once("exit", resolve));

child.once("error", e => { console.error(e.message); process.exit(127); });
child.once("exit", code => {
  if (!WINDOWS) killGroup(); // 한 번 부르고 끝나는 CLI 라 뒤에 남긴 것은 쓸 곳이 없다
  if (!stopping) process.exit(code ?? 1);
});
process.on("message", stop);
process.once("disconnect", stop);

function killGroup() { try { process.kill(-child.pid, "SIGKILL"); } catch { /* 남은 것이 없다 */ } }

/** taskkill 을 한 번 부른다. 멈추면 그것을 끝내고 기다리지 않는다. @returns {Promise<boolean>} 성공했는지 */
function taskkill(ms) {
  return new Promise(resolve => {
    // PATH 가 비었거나 바뀌어도 찾도록 시스템 폴더의 것을 부른다.
    const killer = spawn(path.join(process.env.SystemRoot || "", "System32", "taskkill.exe"), ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    const timer = setTimeout(() => { killer.kill("SIGKILL"); resolve(false); }, ms);
    const done = ok => { clearTimeout(timer); resolve(ok); };
    killer.once("error", () => done(false));
    killer.once("exit", code => done(code === 0));
  });
}

async function stop() {
  if (stopping || !child.pid) return;
  stopping = true;
  if (WINDOWS) {
    // CLI 만 먼저 끝내면 taskkill 이 그 자식을 찾지 못하므로, 직접 끝내는 것은 마지막이다.
    const until = Date.now() + REAP_MS;
    while (!ended() && Date.now() < until && !await taskkill(Math.min(TASKKILL_MS, until - Date.now()))) await sleep(RETRY_MS);
  } else if (!ended()) killGroup();
  if (!ended()) child.kill("SIGKILL");
  await Promise.race([exited, sleep(1000)]);
  // keep 이면 더 할 일이 없다. 오래 사는 호출자는 연결을 끊지 않으므로 기다리면 그동안 계속 남는다.
  if (cwdMode === "remove") {
    if (process.connected) process.send("ended", () => {}); // jev 는 이것을 보고 같은 폴더에서 세션 정리를 시작한다
    await released;
    try { fs.rmSync(cwd, { recursive: true, force: true, maxRetries: 5 }); } catch { /* 임시 폴더라 정리기가 나중에 지운다 */ }
  }
  process.exit(1);
}
