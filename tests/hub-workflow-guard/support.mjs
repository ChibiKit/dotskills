/** hub-workflow-guard 시험이 함께 쓰는 프로젝트와 가짜 엔진. 가짜 엔진은 받은 요청을 적고, 정해 둔 답을 한다. */
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { hostlessEnv } from "../../scripts/lib/hostless-env.mjs";
import { createTempDir, removeTempDir } from "../../scripts/lib/tmp-cleanup.mjs";

export const ROOT = path.resolve(import.meta.dirname, "..", "..");
export const PLUGIN = path.join(ROOT, "plugins", "verify-harness"), HOOKS = path.join(PLUGIN, "hooks", "hooks.json"), BRIDGE = path.join(ROOT, "scripts", "hook-bridge.mjs");
export const handler = (name) => path.join(PLUGIN, "hooks-handlers", `${name}.mjs`);
export const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, typeof text === "string" ? text : JSON.stringify(text)); return file; };

export const DENY = { code: 2, out: { decision: "deny", reasonCode: "NO_ISSUE", vars: { message: "[hub-workflow-guard/NO_ISSUE] 이슈가 없습니다. | dotskills hub issue list | http://127.0.0.1:4317/#/board" } } };
export const WARN = { code: 0, out: { decision: "warn", reasonCode: "STOP_LIMIT", vars: { message: "[hub-workflow-guard/STOP_LIMIT] 알림 | dotskills doctor | http://127.0.0.1:4317/#/board" } } };
export const ALLOW = { code: 0, out: { decision: "allow" } };

const ENGINE = `import fs from "node:fs";
const { dir, code, out, text, hang } = JSON.parse(fs.readFileSync(new URL("./answer.json", import.meta.url), "utf8"));
fs.appendFileSync(new URL("./asked.jsonl", import.meta.url), JSON.stringify({ args: process.argv.slice(2), input: JSON.parse(fs.readFileSync(0, "utf8")) }) + "\\n");
if (hang) setTimeout(() => {}, 60000);
else { process.stdout.write(text ?? (out ? JSON.stringify(out) : "")); process.exitCode = code; }
`;

export function fixture(t, { hub = true } = {}) {
  const base = createTempDir("dotskills-test-hub-guard-"), home = path.join(base, "home"), dot = path.join(home, ".dotskills"), work = path.join(base, "work");
  t.after(() => removeTempDir(base));
  fs.mkdirSync(path.join(work, ".git"), { recursive: true });
  fs.mkdirSync(dot, { recursive: true });
  if (hub) write(path.join(work, ".dotskills", "hub.sqlite"), "");
  const bin = write(path.join(base, "engine", "engine.mjs"), ENGINE), asked = path.join(base, "engine", "asked.jsonl");
  const answers = (answer) => write(path.join(base, "engine", "answer.json"), answer);
  answers(ALLOW);
  const env = { ...hostlessEnv(), HOME: home, USERPROFILE: home, DOTSKILLS_HOME: dot, DOTSKILLS_BIN: bin };
  for (const name of ["GUARD_OFF", "CLAUDE_PROJECT_DIR", "DOTSKILLS_HUB_AGENT", "DOTSKILLS_HUB_ROLE", "DOTSKILLS_HUB_ISSUE", "DOTSKILLS_HUB_PORT", "DOTSKILLS_SKIP_HOOKS", "LC_ALL", "LC_MESSAGES", "LANG", "GROK_HOOK_EVENT"]) delete env[name];
  /** 등록된 명령처럼 프로세스로 돌린다. */
  const run = (file, args, input, extra = {}) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [file, ...args], { env: { ...env, ...extra }, cwd: work, windowsHide: true });
    let out = "", err = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => { out += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { err += chunk; });
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve(out.trim() ? JSON.parse(out) : null) : reject(new Error(`${code} ${err}`))));
    child.stdin.end(typeof input === "string" ? input : JSON.stringify({ cwd: work, session_id: "s", ...input }));
  });
  return {
    base, home, dot, work, env, bin, answers, run,
    pre: (input, extra) => run(handler("on-hub-pretool"), [], input, extra),
    stop: (input, extra) => run(handler("on-hub-stop"), [], input, extra),
    asked: () => (fs.existsSync(asked) ? fs.readFileSync(asked, "utf8").trim().split("\n").map((line) => JSON.parse(line)) : []),
  };
}

export const edit = (file = "src/a.js") => ({ tool_name: "Edit", tool_input: { file_path: file, old_string: "비밀 내용", new_string: "비밀 내용" } });
/** 안내 한 줄의 네 칸. 꼴이 다르면 던진다. */
export function lineOf(answer) {
  const line = reasonOf(answer) ?? "", [, code, reason, command, url] = /^\[hub-workflow-guard\/([A-Z_]+)\] ([^|]+) \| ([^|]+) \| ([^|]+)$/.exec(line) ?? [];
  if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/#\/\S+$/.test(url ?? "")) throw new Error(`주소 칸이 아니다: ${line}`);
  return { code, reason, command, port: Number(new URL(url).port) };
}
export const reasonOf = (answer) => answer?.hookSpecificOutput?.permissionDecisionReason ?? answer?.reason;
