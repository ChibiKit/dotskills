#!/usr/bin/env node
/**
 * run-bench — README 의 실측 표를 만든다.
 *
 *   node benchmarks/run-bench.mjs                  엔진을 임시 폴더에 빌드해 잰다(cargo 필요, CARGO_TARGET_DIR 을 따른다)
 *   node benchmarks/run-bench.mjs --engine <파일>   이미 있는 엔진 실행 파일로 잰다
 *   node benchmarks/run-bench.mjs --json           JSON 으로 낸다
 *   node benchmarks/run-bench.mjs --baseline <폴더>  다른 판의 체크아웃과도 견준다. 예: git worktree add <폴더> <태그>
 *
 * 합성 데이터만 쓴다. 홈·데이터 폴더를 임시 폴더로 돌려 실제 설정과 기록을 읽지도 쓰지도 않고, 끝나면 지운다.
 * 바이트 수와 삭제 건수는 항상 같다. 시간은 PC 와 그때의 부하에 따라 달라진다.
 * 요약이 오류 줄을 잃거나 보호한 폴더가 지워지면 종료 코드 1 이다. 경로·PC 이름·사용자 이름은 출력하지 않는다.
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { openStore } from "../plugins/decision-memory/lib/store.mjs";
import { hostlessEnv } from "../scripts/lib/hostless-env.mjs";
import { createTempDir, removeTempDir } from "../scripts/lib/tmp-cleanup.mjs";
import { benchTools } from "./tools.mjs";
import { benchVersions } from "./versions.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const EXE = process.platform === "win32" ? "dotskills.exe" : "dotskills";
const RUNS = 20, SCANS = 5;
const STORED_OUTPUTS = 100, DECISIONS = 1000, FOLDERS = 500, FILES_PER_FOLDER = 20;

let options;
try { options = parseArgs({ options: { engine: { type: "string" }, baseline: { type: "string" }, json: { type: "boolean" } } }).values; } catch { /* 아래에서 사용법을 보인다. */ }
if (!options || options.engine === "" || options.baseline === "") {
  console.error("사용법: node benchmarks/run-bench.mjs [--engine <파일>] [--baseline <폴더>] [--json]");
  process.exit(2);
}

const base = createTempDir("dotskills-test-bench-");
const home = path.join(base, "home"), dotHome = path.join(home, ".dotskills");
fs.mkdirSync(dotHome, { recursive: true });
// 사용자의 dotskills 설정 변수가 남으면 결과가 PC 마다 달라진다.
const env = {
  ...Object.fromEntries(Object.entries(hostlessEnv()).filter(([key]) => !/^(?:DOTSKILLS_|DM_|DUALTRACK_|BLIND_AUDIT_)/i.test(key))),
  HOME: home, USERPROFILE: home, TEMP: base, TMP: base, TMPDIR: base, DOTSKILLS_HOME: dotHome,
};

function run(file, argv, { input, extra, cwd = home } = {}) {
  const started = performance.now();
  const result = spawnSync(file, argv, { cwd, env: { ...env, ...extra }, input, encoding: "utf8", windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  const ms = performance.now() - started;
  if (result.error || result.status !== 0) throw new Error(`${path.basename(file)} ${argv.slice(0, 2).map((arg) => path.basename(arg)).join(" ")} 실패(종료 ${result.status})`);
  return { ms, stdout: result.stdout };
}

function times(count, once) {
  once(); // 첫 회는 디스크 캐시를 데우는 데 쓰고 버린다.
  const all = Array.from({ length: count }, once).sort((a, b) => a - b);
  const rank = (q) => all[Math.ceil(q * all.length) - 1];
  return { median: rank(0.5), p95: rank(0.95), runs: count };
}

function buildEngine() {
  const target = process.env.CARGO_TARGET_DIR ? path.resolve(process.env.CARGO_TARGET_DIR) : path.join(base, "target");
  console.error("엔진을 릴리스로 빌드합니다. 처음에는 몇 분 걸릴 수 있습니다.");
  const built = spawnSync("cargo", ["build", "--quiet", "--release", "--locked", "--manifest-path", path.join(ROOT, "engine", "Cargo.toml"), "--target-dir", target], { stdio: ["ignore", "ignore", "inherit"], windowsHide: true });
  if (built.error || built.status !== 0) throw new Error("엔진을 빌드하지 못했습니다. Rust 를 설치하거나 --engine 으로 실행 파일을 지정하십시오.");
  return path.join(target, "release", EXE);
}

const pad = (n, width = 3) => String(n).padStart(width, "0");

/** 대부분 통과하고 두 건만 실패하는 시험 로그. */
function testLog() {
  const lines = ["running 600 tests"], keep = [];
  for (let i = 0; i < 600; i++) lines.push(`test sample::module_${pad(i % 40, 2)}::case_${pad(i, 4)} ... ${i === 217 || i === 403 ? "FAILED" : "ok"}`);
  for (const i of [217, 403]) {
    const message = `assertion failed: expected ${i}, got ${i + 1}`;
    lines.push("", `---- sample::module_${pad(i % 40, 2)}::case_${pad(i, 4)} stdout ----`, `thread 'case_${pad(i, 4)}' panicked at src/sample.rs:${i}:9:`, message);
    keep.push(message);
  }
  lines.push("", "test result: FAILED. 598 passed; 2 failed; 0 ignored");
  return { name: "Test log, 2 failures", command: "cargo test", text: lines.join("\n"), keep };
}

/** 컴파일 줄 사이에 오류 하나가 든 빌드 로그. */
function buildLog() {
  const lines = [], error = "error[E0308]: mismatched types in sample_crate_250";
  for (let i = 0; i < 400; i++) {
    lines.push(`   Compiling sample_crate_${pad(i)} v0.${i % 20}.${i % 7}`);
    if (i === 250) lines.push(error, "   --> src/lib.rs:42:17", "    |", "42  |     let total: u32 = \"text\";", "    |                      ^^^^^^ expected `u32`, found `&str`");
  }
  lines.push("error: could not compile `sample_crate_250` due to 1 previous error");
  return { name: "Build log, 1 error", command: "cargo build", text: lines.join("\n"), keep: [error] };
}

/** 모양이 같은 항목 280개 중 하나만 실패한 API 응답. */
function apiJson() {
  const items = Array.from({ length: 280 }, (_, i) => ({ id: i, name: `item-${pad(i)}`, status: i === 137 ? 503 : 200, ok: i !== 137, region: `zone-${i % 4}`, tags: ["sample", `group-${i % 10}`] }));
  return { name: "JSON response, 1 bad item", command: "curl https://api.example.com/items", text: JSON.stringify(items), keep: ["item-137"] };
}

const checks = [];
const check = (name, ok) => checks.push({ name, ok });

function benchContext(engine) {
  const payload = ({ command, text }, i = 0) => JSON.stringify({
    hook_event_name: "PostToolUse", session_id: `bench-${i}`, cwd: home, tool_name: "Bash", tool_input: { command },
    tool_response: { stdout: text, stderr: "", interrupted: false, isImage: false },
  });
  // 호스트가 부르는 명령 그대로다.
  const hook = (sample, i) => run(engine, ["context", "hook", "--host", "claude"], { input: payload(sample, i) });
  const samples = [testLog(), buildLog(), apiJson()].map((sample) => {
    const summary = JSON.parse(hook(sample).stdout).hookSpecificOutput?.updatedToolOutput?.stdout ?? sample.text;
    check(`context-mode 요약이 오류를 남김: ${sample.name}`, sample.keep.every((line) => summary.includes(line)));
    const raw = Buffer.byteLength(sample.text), kept = Buffer.byteLength(summary);
    return { name: sample.name, rawBytes: raw, summaryBytes: kept, rawTokens: Math.round(raw / 4), summaryTokens: Math.round(kept / 4), savedPercent: (1 - kept / raw) * 100 };
  });
  for (let i = samples.length; i < STORED_OUTPUTS; i++) hook({ command: `sample-task ${i}`, text: testLog().text.replaceAll("sample::", `sample_${i}::`) }, i);
  const stats = JSON.parse(run(engine, ["context", "stats", "--json"]).stdout);
  check(`context-mode 원문 ${STORED_OUTPUTS}건 저장`, stats.total_runs === STORED_OUTPUTS);
  const search = () => run(engine, ["context", "search", "mismatched types", "--json"]);
  check("context search 가 저장한 원문을 찾음", JSON.parse(search().stdout).hits.some((hit) => hit.command === "cargo build"));
  return { samples, search: times(RUNS, () => search().ms), hook: times(RUNS, () => hook(testLog(), 0).ms) };
}

function benchDecisions() {
  const db = path.join(dotHome, "decision-memory", "bench.db"), topics = ["cache", "retry", "logging", "schema", "release"];
  fs.mkdirSync(path.dirname(db), { recursive: true });
  const store = openStore(db);
  try { for (let i = 0; i < DECISIONS; i++) store.add("decision", { text: `Sample decision ${i}: use option ${i % 7} for ${topics[i % topics.length]}`, project: "bench" }); }
  finally { store.close(); }
  const dm = path.join(ROOT, "plugins", "decision-memory", "scripts", "dm.mjs");
  const search = () => run(process.execPath, [dm, "search", "retry", "--db", db]);
  check("dm search 가 기록을 찾음", JSON.parse(search().stdout).length > 0);
  // hook_event_name 을 비우면 하루 한 번 도는 백업이 뜨지 않는다. 백업은 분리 실행이라 훅 시간에 들지 않는다.
  const handler = path.join(ROOT, "plugins", "project-journal", "hooks-handlers", "on-session-start.mjs");
  const hook = () => run(process.execPath, [handler], { input: JSON.stringify({ cwd: home }), extra: { DM_DB: db, DM_CLI: dm } });
  check("SessionStart 훅이 결정 요약을 넣음", hook().stdout.includes("Sample decision"));
  return { node: times(RUNS, () => run(process.execPath, ["-e", "0"]).ms), search: times(RUNS, () => search().ms), hook: times(RUNS, () => hook().ms) };
}

function benchCleanup(engine) {
  const root = path.join(base, "scan"), marker = [], tmpOnly = [], plain = [];
  for (let i = 0; i < FOLDERS; i++) {
    const dir = path.join(root, `dotskills-test-${pad(i)}`);
    fs.mkdirSync(path.join(dir, "sub"), { recursive: true });
    for (let j = 0; j < FILES_PER_FOLDER; j++) fs.writeFileSync(path.join(dir, j % 2 ? "sub" : ".", `file-${j}.txt`), "sample\n");
    if (i % 10 === 0) { fs.writeFileSync(path.join(dir, ".dotskills-protect"), ""); marker.push(dir); }
    else if (i % 10 === 5) { fs.writeFileSync(path.join(dir, ".dotskills.json"), JSON.stringify({ tmpclean: { protected: true } })); tmpOnly.push(dir); }
    else plain.push(dir);
  }
  // 파일 시각을 고치는 대신 기준 시각을 30일 뒤로 둔다.
  const now = new Date(Date.now() + 30 * 86_400_000).toISOString();
  const clean = (...extra) => run(engine, ["tmp-clean", "--root", root, "--now", now, "--json", ...extra]);
  const scan = times(SCANS, () => clean("--dry-run").ms);
  const files = (dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).length;
  const intact = (dirs) => dirs.filter((dir) => fs.existsSync(dir) && files(dir) === FILES_PER_FOLDER + 1).length;
  check("미리 보기는 아무것도 지우지 않음", fs.readdirSync(root).length === FOLDERS);
  const removal = clean(), report = JSON.parse(removal.stdout);
  const removed = plain.filter((dir) => !fs.existsSync(dir)).length;
  const kept = { marker: [intact(marker), marker.length], tmpcleanProtected: [intact(tmpOnly), tmpOnly.length] };
  const wronglyRemoved = marker.length + tmpOnly.length - kept.marker[0] - kept.tmpcleanProtected[0];
  check("보호한 폴더 오삭제 0건", wronglyRemoved === 0);
  check("보호하지 않은 옛 폴더는 모두 지움", removed === plain.length && report.removed.length === plain.length && report.errors.length === 0);
  return { folders: FOLDERS, files: FOLDERS * FILES_PER_FOLDER, scan, removeMs: removal.ms, removed, removable: plain.length, kept, wronglyRemoved };
}

function environment() {
  const rustc = spawnSync("rustc", ["--version"], { encoding: "utf8", windowsHide: true });
  return {
    os: `${{ win32: "Windows", darwin: "macOS", linux: "Linux" }[process.platform] ?? process.platform} ${process.arch}`,
    node: process.versions.node,
    rust: rustc.status === 0 ? rustc.stdout.split(" ")[1] : "not installed",
  };
}

const count = (n) => n.toLocaleString("en-US"), ms = (n) => `${n.toFixed(1)} ms`;

function toolTables({ map, affected, guideBytes }) {
  return [
    "| Finding a module in this repository | Bytes | Estimated tokens |",
    "|---|---:|---:|",
    `| Read all of \`MODULE_MAP.md\` | ${count(map.mapBytes)} B | ${count(Math.round(map.mapBytes / 4))} |`,
    `| \`map query --with-guide\`, median of ${map.queries} queries (${map.min} to ${map.max} B) | ${count(map.median)} B, ${map.savedPercent.toFixed(1)}% less | ${count(Math.round(map.median / 4))} |`,
    `| \`GUIDE.md\`, limit 3,072 B | ${count(guideBytes)} B | ${count(Math.round(guideBytes / 4))} |`,
    "",
    "| `test-affected` in a generated project | Mode | Tests selected |",
    "|---|---|---:|",
    ...affected.map((row) => `| ${row.name} | \`${row.mode}\` | ${row.selected} of ${row.total} |`),
  ];
}

function versionTable({ before, after }) {
  const change = (from, to) => `${((to / from - 1) * 100).toFixed(1)}%`;
  const row = (name, pick, show) => `| ${name} | ${show(pick(before))} | ${show(pick(after))} | ${change(pick(before), pick(after))} |`;
  return [
    `| Same work on both versions | ${before.version} | ${after.version} | Change |`,
    "|---|---:|---:|---:|",
    row("Session-start hook commands, core plugins", (side) => side.sessionStart.commands, String),
    row(`Session start, all hooks finished, median of ${after.sessionStart.runs}`, (side) => side.sessionStart.median, ms),
    row(`Repeated decision check, nothing changed, median of ${after.decisionCheck.runs}`, (side) => side.decisionCheck.median, (n) => `${n.toFixed(2)} ms`),
    row(`\`cli.mjs --help\`, median of ${after.help.runs}`, (side) => side.help.median, ms),
    row("Six large `SKILL.md` files", (side) => side.skillBytes, (n) => `${count(n)} B`),
  ];
}

function markdown({ environment: host, context, decisions, cleanup, tools, versions }) {
  const timing = (name, { median, p95, runs }) => `| ${name} | ${ms(median)} | ${ms(p95)} | ${runs} |`;
  return [
    `Environment: ${host.os}, Node.js ${host.node}, Rust ${host.rust}`,
    "",
    "| `context-mode` sample | Raw | Summary | Estimated tokens | Reduction |",
    "|---|---:|---:|---:|---:|",
    ...context.samples.map((s) => `| ${s.name} | ${count(s.rawBytes)} B | ${count(s.summaryBytes)} B | ${count(s.rawTokens)} → ${count(s.summaryTokens)} | ${s.savedPercent.toFixed(1)}% |`),
    "",
    "| Operation | Median | p95 | Runs |",
    "|---|---:|---:|---:|",
    timing(`\`dotskills context search\`, ${STORED_OUTPUTS} stored outputs`, context.search),
    timing("`context-mode` hook, one test log", context.hook),
    timing(`\`dm.mjs search\`, ${count(DECISIONS)} decisions`, decisions.search),
    timing("Session-start hook with the decision brief", decisions.hook),
    timing("Empty Node.js process, for comparison", decisions.node),
    timing("`dotskills map query --with-guide`, the query with the median answer size", tools.map.time),
    timing("`cli.mjs --help`", tools.help),
    timing("`eval-gate`, only documentation changed, suites skipped", tools.evalGate.skip),
    timing(`\`eval-gate\`, a skill changed, all ${tools.evalGate.suites} suites (${tools.evalGate.testFiles} test files) run`, tools.evalGate.trigger),
    timing(`\`tmp-clean --dry-run\`, ${count(cleanup.folders)} folders and ${count(cleanup.files)} files`, cleanup.scan),
    "",
    "| Cleanup safety | Result |",
    "|---|---:|",
    `| Unprotected old folders removed | ${cleanup.removed} of ${cleanup.removable} |`,
    `| Folders with \`.dotskills-protect\` kept | ${cleanup.kept.marker.join(" of ")} |`,
    `| Folders with \`tmpclean.protected\` kept | ${cleanup.kept.tmpcleanProtected.join(" of ")} |`,
    `| Protected folders deleted by mistake | ${cleanup.wronglyRemoved} |`,
    "",
    ...toolTables(tools),
    ...(versions ? ["", ...versionTable(versions)] : []),
  ].join("\n");
}

try {
  const engine = options.engine ? path.resolve(options.engine) : buildEngine();
  const result = { environment: environment(), context: benchContext(engine), decisions: benchDecisions(), cleanup: benchCleanup(engine), tools: benchTools({ root: ROOT, base, engine, run, times, check }), checks };
  if (options.baseline) result.versions = await benchVersions({ root: ROOT, baseline: path.resolve(options.baseline), base, env, times });
  console.log(options.json ? JSON.stringify(result, null, 2) : markdown(result));
  for (const { name } of checks.filter((item) => !item.ok)) { console.error(`실패: ${name}`); process.exitCode = 1; }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  removeTempDir(base);
}
