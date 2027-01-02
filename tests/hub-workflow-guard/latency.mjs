/**
 * 지연 측정. 시험이 아니라 사람이 부른다: node tests/hub-workflow-guard/latency.mjs <엔진> [횟수=100]
 * 단계마다 따로 잰다. 훅 전체에는 node 를 띄우는 시간이 들어 있으므로 그 바탕값도 함께 낸다.
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createTempDir, removeTempDir } from "../../scripts/lib/tmp-cleanup.mjs";
import { handler, write } from "./support.mjs";
import { wantsHubCheck } from "../../plugins/verify-harness/scripts/hub-workflow-guard.mjs";

const [engine, count = "100"] = process.argv.slice(2), runs = Number(count);
if (!engine || !Number.isInteger(runs) || runs < 1) throw new Error("사용법: latency.mjs <엔진> [횟수]");
const base = createTempDir("dotskills-test-latency-"), hub = path.join(base, "hub"), plain = path.join(base, "plain"), dot = path.join(base, "dot");
const env = { ...process.env, DOTSKILLS_HOME: dot, DOTSKILLS_BIN: path.resolve(engine), DOTSKILLS_HUB_AGENT: "me" };
for (const name of ["GUARD_OFF", "DOTSKILLS_HUB_ISSUE", "CLAUDE_PROJECT_DIR", "DOTSKILLS_SKIP_HOOKS"]) { delete env[name]; delete process.env[name]; }
const spawn = (file, args, options = {}) => spawnSync(file, args, { env, cwd: hub, encoding: "utf8", windowsHide: true, ...options });
const must = (file, args) => { const r = spawn(file, args); if (r.status !== 0) throw new Error(`${args.join(" ")}: ${r.stdout}${r.stderr}`); };
const git = (...args) => must("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args]);

const failures = {};
function measure(name, times, run) {
  const samples = [];
  for (let i = 0; i < times; i++) {
    const began = process.hrtime.bigint(), ok = run();
    samples.push(Number(process.hrtime.bigint() - began) / 1e6); // 실패한 표본도 남긴다.
    if (!ok) failures[name] = (failures[name] ?? 0) + 1;
  }
  const sorted = samples.toSorted((a, b) => a - b), at = (share) => sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * share) - 1)].toFixed(3);
  return { name, n: times, first: samples[0].toFixed(3), p50: at(0.5), p95: at(0.95), p99: at(0.99), failed: failures[name] ?? 0 };
}

try {
  for (const dir of [hub, plain]) write(path.join(dir, "src", "a.js"), "1");
  fs.mkdirSync(path.join(plain, ".git"));
  git("init", "-q", "-b", "main");
  git("add", "--", "src");
  git("commit", "-qm", "c");
  for (const args of [["init"], ["spec", "create", "--title", "S", "--north-star", "N"], ["spec", "approve", "SPEC-1"], ["issue", "create", "--title", "T", "--goal", "G", "--spec", "SPEC-1", "--owns", "src/**", "--assignee", "me"], ["issue", "move", "HUB-1", "--to", "InProgress"], ["checkpoint", "--issue", "HUB-1", "--auto"]]) must(engine, ["hub", ...args]);
  const input = (dir) => ({ cwd: dir, session_id: "s", tool_name: "Edit", tool_input: { file_path: path.join(dir, "src", "a.js") } });
  const request = JSON.stringify({ event: "PreToolUse", projectRoot: hub, cwd: hub, agent: "me", toolName: "Edit", toolInput: input(hub).tool_input });
  const guard = (dir, body) => spawn(engine, ["hub", "guard-check", "--json", "--root", dir], { input: body });
  const hook = (dir) => spawn(process.execPath, [handler("on-hub-pretool")], { input: JSON.stringify(input(dir)) });
  console.table([
    measure("비Hub 판별(stat, 훅 안)", 1000, () => !wantsHubCheck("PreToolUse", input(plain))),
    measure("바탕: 엔진 기동(--version)", runs, () => spawn(engine, ["--version"]).status === 0),
    measure("엔진 guard-check, 비Hub", runs, () => { const r = guard(plain, request.replaceAll(JSON.stringify(hub).slice(1, -1), JSON.stringify(plain).slice(1, -1))); return r.status === 0 && !r.stdout; }),
    measure("엔진 guard-check, 정상 Hub", runs, () => { const r = guard(hub, request); return r.status === 0 && JSON.parse(r.stdout).decision === "allow"; }),
    measure("바탕: git status", runs, () => spawn("git", ["status", "--porcelain=v2", "--branch"]).status === 0),
    measure("바탕: node 기동", runs, () => spawn(process.execPath, ["-e", "0"]).status === 0),
    measure("훅 전체, 비Hub", runs, () => { const r = hook(plain); return r.status === 0 && !r.stdout; }),
    measure("훅 전체, 정상 Hub", runs, () => { const r = hook(hub); return r.status === 0 && !r.stdout; }),
  ]);
} finally { removeTempDir(base); }
process.exitCode = Object.keys(failures).length ? 1 : 0;
