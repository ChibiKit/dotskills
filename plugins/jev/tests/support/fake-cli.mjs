/** fake-cli — 4순위 시험용 가짜 구독형 CLI. FAKE_CLI_MODE 대로 답하고, 받은 인자·환경·입력을 FAKE_CLI_LOG 에 한 줄씩 남긴다. */
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const args = process.argv.slice(2), { FAKE_CLI_LOG: log, FAKE_CLI_ANSWER: answer, FAKE_CLI_JEV: jev } = process.env;
const kind = args[0] === "exec" ? "codex" : args[0] === "run" ? "opencode" : args.includes("--admin-policy") || args.includes("--delete-session") ? "gemini" : args.includes("--no-session-persistence") ? "claude" : "grok";
const mode = JSON.parse(process.env.FAKE_CLI_MODE || "{}")[kind] ?? "ok";
const cleanup = args.includes("--delete-session") || args[0] === "sessions";
const stdin = cleanup ? "" : fs.readFileSync(0, "utf8");
const record = more => fs.appendFileSync(log, `${JSON.stringify({ kind, cleanup, pid: process.pid, guard: process.ppid, args, stdin, cwd: process.cwd(), files: fs.readdirSync(process.cwd()), env: process.env, ...more })}\n`);

if (cleanup) {
  const { ms = 0, code = 0 } = JSON.parse(process.env.FAKE_CLI_CLEANUP || "{}");
  record({});
  await new Promise(resolve => setTimeout(resolve, ms));
  process.exit(code);
}
if (mode === "hang" || mode === "leave") {
  // 시험이 중간에 죽어도 남지 않게, 시험의 홈이 지워지거나 2분이 지나면 스스로 끝난다. 시험의 상한(12초)보다 훨씬 길어 정리 여부의 판정은 가리지 않는다.
  const home = path.dirname(log), linger = home => { setTimeout(() => process.exit(), 120_000); setInterval(() => process.getBuiltinModule("node:fs").existsSync(home) || process.exit(), 200); };
  // 손자 프로세스까지 끝나는지 본다. 윈도우에서는 떼어 놓아야 부모가 죽을 때 저절로 따라 죽지 않는다.
  const child = spawn(process.execPath, ["-e", `(${linger})(process.argv.at(-1))`, "jev-hang-fixture", home], { stdio: ["ignore", mode === "leave" ? "inherit" : "ignore", "ignore"], detached: process.platform === "win32" });
  record({ grandchild: child.pid });
  if (mode === "leave") process.exit(0); // 출력을 쥔 손자만 남기고 먼저 끝난다
  linger(home);
} else {
  const inner = mode === "recurse" ? spawnSync(process.execPath, [jev, "noul", "x", "--state", "안쪽 질문"], { encoding: "utf8" }) : null;
  record(inner ? { inner: JSON.parse(inner.stdout) } : {});
  if (mode === "fail") { console.error("로그인이 필요하다"); process.exit(1); }
  const text = mode === "garbage" ? "잘 모르겠습니다" : answer;
  const out = {
    claude: () => ({ type: "result", is_error: false, result: text, ...(mode === "garbage" ? {} : { structured_output: JSON.parse(text) }) }),
    grok: () => ({ result: text }),
    gemini: () => ({ response: text }),
    codex: () => ({ type: "item.completed", item: { type: "agent_message", text } }),
    opencode: () => ({ type: "text", part: { text } }),
  }[kind]();
  console.log(JSON.stringify(out));
}
