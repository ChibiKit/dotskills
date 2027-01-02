// node --test plugins/jev/tests/ladder-cli.test.mjs
// 4순위(로그인된 CLI): 격리 인자, 재귀 차단, 시간 초과 때 자식 정리, 다음 칸으로 넘어가기. 가짜 CLI 만 쓴다.
import { closed, FAKE, FAKE_KEY, gone, JEV, ladder, noul, REAPED_MS } from "./support/ladder-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { syncBuiltinESMExports } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { callCli, runProcess } from "../scripts/cli-run.mjs";

const NAMES = ["claude", "codex", "gemini", "opencode", "grok"];
const CLI_RUN = new URL("../scripts/cli-run.mjs", import.meta.url).href;
/** 멈추는 CLI 를 쓰는 시험의 환경. 단언이 실패해도 시험이 띄운 것을 모두 끝낸다. */
const hanging = (t, options) => { const f = ladder(options); t.after(f.reap); return f; };
// 손자는 2분 뒤에야 스스로 끝나므로, 이 안에 끝났으면 정리된 것이다.
const assertTreeGone = async call => { for (const pid of [call.pid, call.grandchild, call.guard]) assert.ok(await gone(pid, REAPED_MS), `${pid} 가 살아 있다`); };

/** runProcess 를 한 번 부르고 저절로 끝나는 프로세스를 돌린다. taskkill 은 모두 기록하고, 앞의 failures 번은 멈추거나(hang) 실패한다(fail). */
async function runOnce(f, { failures = 0, how = "fail" } = {}) {
  const log = path.join(f.home, "taskkill.log"), shim = path.join(f.home, "shim.cjs");
  fs.writeFileSync(log, "");
  fs.writeFileSync(shim, `const child = require("child_process"), fs = require("fs"), log = ${JSON.stringify(log)};
    for (const name of ["spawn", "spawnSync"]) {
      const real = child[name];
      child[name] = (file, args, options) => {
        if (!/taskkill/.test(file)) return real(file, args, options);
        const fake = fs.readFileSync(log, "utf8").split("\\n").length <= ${failures};
        const p = fake ? real(process.execPath, ["-e", ${JSON.stringify(how === "hang" ? "setTimeout(() => {}, 120000)" : "process.exit(1)")}], options) : real(file, args, options);
        fs.appendFileSync(log, p.pid + "\\n");
        return p;
      };
    }
    require("module").syncBuiltinESMExports();`);
  const script = `const { runProcess } = await import(${JSON.stringify(CLI_RUN)});
    const r = await runProcess({ file: process.execPath, args: [process.argv[1], "--no-session-persistence"] }, { timeoutMs: 3000, killMs: 50 });
    console.log(JSON.stringify(r));`;
  const t0 = Date.now(), p = spawn(process.execPath, ["--input-type=module", "-e", script, FAKE], { env: { ...f.env, NODE_OPTIONS: `--require "${shim.replaceAll("\\", "/")}"` }, windowsHide: true });
  let out = ""; p.stdout.on("data", c => { out += c; });
  await closed(p);
  return { ms: Date.now() - t0, result: JSON.parse(out), kills: () => fs.readFileSync(log, "utf8").split("\n").filter(Boolean).map(Number) };
}

/** CLI 마다 도구·MCP·훅·세션을 끄는 인자나 환경. 하나라도 빠지면 격리가 깨진다. */
const ISOLATION = {
  claude: ({ args }) => args[args.indexOf("--tools") + 1] === "" && ["--safe-mode", "--strict-mcp-config", "--no-session-persistence", "--disable-slash-commands"].every(a => args.includes(a)),
  codex: ({ args }) => ["--ephemeral", "--ignore-user-config", "--ignore-rules", "--no-subagents"].every(a => args.includes(a)) && ["hooks", "shell_tool", "plugins"].every(f => args[args.indexOf(f) - 1] === "--disable") && args[args.indexOf("-s") + 1] === "read-only",
  gemini: ({ args, files, env }) => args[args.indexOf("-e") + 1] === "none" && args.includes("--allowed-mcp-server-names") && files.includes("deny.toml") && files.includes("settings.json") && Boolean(env.GEMINI_CLI_SYSTEM_SETTINGS_PATH),
  opencode: ({ env, cwd }) => env.OPENCODE_PERMISSION === '{"*":"deny"}' && env.OPENCODE_DB === ":memory:" && env.OPENCODE_PURE === "1" && fs.existsSync(cwd) === false,
  grok: ({ args, env }) => args[args.indexOf("--disallowed-tools") + 1].includes("todo_write") && args.includes("--no-memory") && args[args.indexOf("--max-turns") + 1] === "1" && env.GROK_CLAUDE_HOOKS_ENABLED === "false",
};

for (const name of NAMES) {
  test(`4순위 ${name}: 격리된 한 번 호출로 답하고 출처를 cli-self 로 적는다`, async () => {
    const f = ladder({ clis: [name] }), r = await f.jev(noul);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(r.json.ok, true);
    assert.equal(r.json.backend, "cli");
    assert.equal(r.json.cli, name);
    assert.equal(r.json.confidence_source, "cli-self");
    assert.deepEqual(r.json.answers.q, { noul: 0.9, confidence: 0.8, confidence_source: "cli-self" });
    const calls = f.asked();
    assert.equal(calls.length, 1);
    assert.equal(calls[0].kind, name);
    assert.ok(ISOLATION[name](calls[0]), JSON.stringify(calls[0].args));
    assert.ok(calls[0].stdin.includes("결제 금액을 바꾼다") && !calls[0].args.join(" ").includes("결제"), "질문은 표준 입력으로만 준다");
    assert.ok(!fs.existsSync(calls[0].cwd), "임시 폴더를 지운다");
    assert.equal(f.calls().length - 1, ["gemini", "grok"].includes(name) ? 1 : 0, "세션을 못 끄는 CLI 만 세션을 지운다");
  });
}

test("재귀 차단: 자식은 두 표시를 받고 키는 받지 않으며, 그 안에서 부른 jev 는 CLI 를 다시 띄우지 않는다", async () => {
  const f = ladder({ clis: NAMES, mode: { claude: "recurse" } }), r = await f.jev(noul);
  assert.equal(r.json.cli, "claude", r.stdout);
  const calls = f.asked();
  assert.equal(calls.length, 1, "안쪽 jev 가 CLI 를 또 띄웠다");
  assert.equal(calls[0].env.DOTSKILLS_SKIP_HOOKS, "1");
  assert.equal(calls[0].env.JEV_NO_CLI_FALLBACK, "1");
  assert.equal(calls[0].inner.degraded, true);
  assert.match(calls[0].inner.error, /JEV_NO_CLI_FALLBACK=1/);
  // 키가 있어도 3순위가 실패하면 CLI 로 내려가고, 그 키는 물려주지 않는다.
  const g = ladder({ clis: ["claude"], ANTHROPIC_API_KEY: FAKE_KEY, ANTHROPIC_BASE_URL: "http://127.0.0.1:9" }), s = await g.jev(noul);
  assert.equal(s.json.cli, "claude", s.stdout);
  assert.deepEqual(s.json.attempts.map(a => a.backend), ["anthropic"]);
  assert.ok(!("ANTHROPIC_API_KEY" in g.asked()[0].env));
});

test("지금 돌고 있는 호스트의 CLI 를 먼저 쓰고, JEV_CLI 로 하나만 고를 수 있다", async () => {
  assert.equal((await ladder({ clis: NAMES }).jev(["check"])).json.cli, "claude");
  assert.equal((await ladder({ clis: NAMES, CODEX_THREAD_ID: "t" }).jev(["check"])).json.cli, "codex");
  assert.equal((await ladder({ clis: NAMES, GROK_SESSION_ID: "t" }).jev(["check"])).json.cli, "grok");
  assert.equal((await ladder({ clis: NAMES, JEV_CLI: "opencode" }).jev(["check"])).json.cli, "opencode");
  assert.equal((await ladder({ clis: ["claude"], JEV_CLI: "codex" }).jev(["check"])).status, 3);
});

test("실패한 CLI 다음에 다른 CLI 가 답하고, --strict·강제는 첫 실패에서 멈춘다", async () => {
  const mode = { claude: "fail", codex: "garbage" }, f = ladder({ clis: ["claude", "codex", "grok"], mode }), r = await f.jev(noul);
  assert.equal(r.json.cli, "grok", r.stdout);
  assert.deepEqual(r.json.attempts.map(a => a.backend), ["cli:claude", "cli:codex"]);
  assert.match(r.json.attempts[0].error, /로그인이 필요하다/);
  const strict = ladder({ clis: ["claude", "grok"], mode }), s = await strict.jev([...noul, "--strict"]);
  assert.equal(s.status, 1);
  assert.deepEqual(strict.asked().map(c => c.kind), ["claude"]);
  const both = ladder({ clis: ["claude", "codex"], mode: { claude: "fail" }, JEV_BACKEND: "cli" }), b = await both.jev([...noul, "--strict"]);
  assert.equal(b.status, 1, "강제와 함께 줘도 --strict 는 다음 CLI 로 넘어가지 않는다");
  assert.deepEqual(both.asked().map(c => c.kind), ["claude"]);
  const forced = await both.jev(noul);
  assert.equal(forced.json.cli, "codex", "--strict 없이 강제만 하면 CLI 안에서는 다음 것을 쓴다");
  const all = await ladder({ clis: ["claude"], mode, JEV_BACKEND: "cli" }).jev(noul);
  assert.equal(all.status, 1);
  assert.ok(!all.json.degraded);
});

test("시간 초과: 자식과 손자를 모두 끝낸 뒤 상한 안에서 강등한다", async t => {
  const f = hanging(t, { clis: ["claude", "codex"], mode: { claude: "hang", codex: "hang" }, JEV_CLI_TIMEOUT_MS: "4000" }), t0 = Date.now(), r = await f.jev(noul);
  assert.ok(Date.now() - t0 < 12_000, `${Date.now() - t0}ms`);
  assert.equal(r.status, 0);
  assert.equal(r.json.degraded, true);
  assert.match(r.json.attempts[0].error, /시간 초과/);
  const calls = f.asked();
  assert.deepEqual(calls.map(c => c.kind), ["claude"], "남은 시간이 없으면 다음 CLI 를 띄우지 않는다");
  await assertTreeGone(calls[0]);
  for (const until = Date.now() + 5000; fs.existsSync(calls[0].cwd) && Date.now() < until;) await new Promise(r => setTimeout(r, 50));
  assert.ok(!fs.existsSync(calls[0].cwd), "끊은 뒤 임시 폴더도 지운다");
  const strict = await f.jev([...noul, "--strict", "--timeout-ms", "800"]);
  assert.equal(strict.status, 1);
  assert.match(strict.json.error, /800ms/);
});

const WINDOWS_ONLY = { skip: process.platform !== "win32" && "taskkill 은 윈도우에만 있다" };

test("끊기가 오래 걸려도 호출자는 바로 끝나고, 자식과 손자는 그 뒤에 끝난다", async t => {
  const f = hanging(t, { clis: ["claude"], mode: { claude: "hang" } }), { ms, result } = await runOnce(f);
  assert.match(result.error, /시간 초과/);
  assert.ok(ms < 10_000, `${ms}ms`);
  await assertTreeGone(f.asked()[0]);
});

test("호출자가 계속 살아 있어도, 작업 폴더를 지울 일이 없는 cli-guard 는 CLI 를 끝낸 뒤 나간다", async t => {
  const f = hanging(t, { clis: ["claude"], mode: { claude: "hang" } });
  // 이 시험 프로세스가 곧 오래 사는 호출자다.
  const r = await runProcess({ file: process.execPath, args: [FAKE, "--no-session-persistence"] }, { timeoutMs: 3000, killMs: 50, env: f.env });
  assert.match(r.error, /시간 초과/);
  await assertTreeGone(f.asked()[0]);
});

test("임시 폴더를 쓰는 호출도 CLI 가 끝나면 바로 돌아오고, 남겨 둔 몫으로 세션을 정리한다", async t => {
  const f = hanging(t, { clis: ["grok"], mode: { grok: "hang" } });
  for (const key of Object.keys(f.env).filter(k => k.startsWith("FAKE_CLI_"))) { process.env[key] = f.env[key]; t.after(() => { delete process.env[key]; }); }
  // 끊는 데 걸린 시간을 부모가 끝까지 기다렸는지 본다. 끝난 CLI 를 두고 더 기다리면 KILL_GRACE_MS(3초)를 꽉 채운다.
  // 정리 몫은 상한의 20% 이고 최대 10초다. 20초를 주면 끊기가 느릴 때 정리에 0.9초만 남아, 바쁜 PC 에서는 node 두 개를 띄우기에도 모자란다. 그래서 몫이 가장 큰 50초를 준다. 20초 상한의 계산은 아래 가짜 시계 시험이 지킨다.
  const timeoutMs = 50_000, launch = { file: process.execPath, args: [FAKE] }, t0 = Date.now();
  const r = await callCli({ name: "grok", model: "m", launch }, { prompt: "질문", timeoutMs }), ms = Date.now() - t0;
  assert.match(r.error, /시간 초과 \(40000ms\)/);
  assert.ok(ms <= timeoutMs, `${ms}ms`);
  assert.ok(!("cleanupWarning" in r), r.cleanupWarning);
  assert.ok(f.calls().some(c => c.cleanup), "세션 정리를 불렀다");
  // 짧은 상한에서는 정리할 시간이 모자랄 수 있어도 상한은 지킨다.
  const t1 = Date.now(), short = await callCli({ name: "grok", model: "m", launch }, { prompt: "질문", timeoutMs: 1500 });
  assert.match(short.error, /시간 초과 \(1200ms\)/);
  assert.ok(Date.now() - t1 < 1500 + 1000, `${Date.now() - t1}ms`);
  for (const call of f.asked()) await assertTreeGone(call);
});

/**
 * 가짜 시계와 가짜 cli-guard 로 callCli 를 한 번 돌린다. 프로세스를 띄우지 않아 PC 가 바빠도 같은 시각이 나온다.
 * answerMs·cleanupMs 는 답과 세션 정리가 끝나는 시각, killMs 는 끊으라고 한 뒤 끝나는 데 걸리는 시간이다. 없으면 영영 끝나지 않는다.
 */
async function virtualCall(t, { timeoutMs, answerMs, cleanupMs, killMs }) {
  const started = [], pipe = () => Object.assign(new EventEmitter(), { setEncoding() { return this; }, end() {}, destroy() {} });
  const later = (ms, run) => { if (ms !== undefined) setTimeout(run, ms); };
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  const spawned = t.mock.method(childProcess, "spawn", (_file, args, { cwd }) => {
    const cleanup = args.includes("delete"), guard = Object.assign(new EventEmitter(), { pid: 1, connected: true, stdin: pipe(), stdout: pipe(), stderr: pipe(), unref() {} });
    guard.send = () => later(killMs, () => guard.emit("message", "ended"));
    guard.disconnect = () => { guard.connected = false; fs.rmSync(cwd, { recursive: true, force: true }); guard.emit("exit", 0); };
    started.push({ cleanup, at: Date.now() - 1_000_000 });
    later(cleanup ? cleanupMs : answerMs, () => { if (!cleanup) guard.stdout.emit("data", '{"result":"{\\"q0\\":1}"}'); guard.emit("exit", 0); guard.emit("close", 0); });
    return guard;
  });
  syncBuiltinESMExports();
  try {
    let result, ms;
    callCli({ name: "grok", model: "m", launch: { file: "grok", args: [] } }, { prompt: "질문", timeoutMs }).then(r => { ms = Date.now() - 1_000_000; result = r; });
    for (let now = 0; !result && now <= timeoutMs * 2; now += 10) { await new Promise(setImmediate); if (!result) t.mock.timers.tick(10); }
    assert.ok(result, "상한의 두 배가 지나도 돌아오지 않는다");
    return { result, ms, started };
  } finally { spawned.mock.restore(); syncBuiltinESMExports(); t.mock.timers.reset(); }
}

test("상한 20초·3초를 가짜 시계로 지킨다: 끊기와 세션 정리가 늦거나 멈춰도 그 안에 돌아온다", async t => {
  const quick = await virtualCall(t, { timeoutMs: 20_000, cleanupMs: 500, killMs: 1000 });
  assert.match(quick.result.error, /시간 초과 \(16000ms\)/);
  assert.ok(!("cleanupWarning" in quick.result), quick.result.cleanupWarning);
  assert.deepEqual(quick.started, [{ cleanup: false, at: 0 }, { cleanup: true, at: 17_000 }], "CLI 가 끝나면 더 기다리지 않고 정리한다");
  assert.equal(quick.ms, 17_500);
  const stuck = await virtualCall(t, { timeoutMs: 20_000 });
  assert.deepEqual(stuck.started.map(c => c.at), [0, 18_000], "끊기가 멈춰도 정리 몫의 절반은 남긴다");
  assert.match(stuck.result.cleanupWarning, /grok 세션 정리 실패.*시간 초과/);
  assert.ok(stuck.ms <= 20_000, `${stuck.ms}ms`);
  const slow = await virtualCall(t, { timeoutMs: 3000, answerMs: 300 });
  assert.deepEqual(slow.result.raw, { q0: 1 });
  assert.match(slow.result.cleanupWarning, /grok 세션 정리 실패.*시간 초과/);
  assert.ok(slow.ms <= 3000, `${slow.ms}ms`);
});

test("시험 도구: jev 가 상한 안에 끝나지 않으면 끝내고 실패한다", async t => {
  const f = hanging(t, { clis: ["claude"], mode: { claude: "hang" } });
  await assert.rejects(f.jev(noul, "", 4000), /4000ms 안에 닫히지 않았다/);
  await assertTreeGone(f.asked()[0]);
});

test("taskkill 이 거듭 실패하거나 멈춰도 호출자를 막지 않고, 다시 불러 손자까지 끝낸다", WINDOWS_ONLY, async t => {
  await Promise.all([["fail", 3], ["hang", 1]].map(async ([how, failures]) => {
    const f = hanging(t, { clis: ["claude"], mode: { claude: "hang" } }), { ms, kills } = await runOnce(f, { how, failures });
    assert.ok(ms < 10_000, `${how}: ${ms}ms`);
    await assertTreeGone(f.asked()[0]);
    assert.ok(kills().length > failures, `${how}: 다시 불렀다`);
    assert.ok(await gone(kills()[0]), `${how}: 멈춘 taskkill 도 끝낸다`);
  }));
});

test("taskkill 이 한 번도 성공하지 못해도 WMI 없이 프로세스 나무를 찾아 손자까지 끝낸다", WINDOWS_ONLY, async t => {
  // 상관없는 프로세스는 건드리지 않는다.
  const bystander = spawn(process.execPath, ["-e", "setTimeout(() => {}, 120000)"], { stdio: "ignore", windowsHide: true });
  t.after(() => bystander.kill());
  await Promise.all(["fail", "hang"].map(async how => {
    const f = hanging(t, { clis: ["claude"], mode: { claude: "hang" } }), { ms, kills } = await runOnce(f, { how, failures: Infinity });
    assert.ok(ms < 10_000, `${how}: ${ms}ms`);
    await assertTreeGone(f.asked()[0]);
    assert.ok(kills().length > 0, `${how}: taskkill 을 먼저 불렀다`);
  }));
  assert.equal(bystander.exitCode ?? bystander.signalCode, null, "남의 프로세스가 끝났다");
});

test("CLI 가 먼저 끝났으면 다시 쓰였을 수 있는 그 PID 로 taskkill 을 부르지 않는다", WINDOWS_ONLY, async t => {
  const f = hanging(t, { clis: ["claude"], mode: { claude: "leave" } }), { ms, result, kills } = await runOnce(f);
  assert.match(result.error, /시간 초과/);
  assert.ok(ms < 10_000, `${ms}ms`);
  assert.deepEqual(kills(), []);
});

test("jev 가 신호나 강제 종료로 끝나도 자식과 손자가 남지 않는다", async t => {
  await Promise.all(["SIGTERM", "SIGINT", "SIGKILL", ...(process.platform === "win32" ? [] : ["SIGHUP"])].map(async signal => {
    const f = hanging(t, { clis: ["claude"], mode: { claude: "hang" } }), p = spawn(process.execPath, [JEV, ...noul], { env: f.env, windowsHide: true }), end = closed(p);
    p.stdin.end();
    for (const until = Date.now() + 30_000; !f.asked().length && p.exitCode === null && Date.now() < until;) await new Promise(r => setTimeout(r, 50));
    p.kill(signal);
    assert.deepEqual(await end, [null, signal]);
    assert.equal(f.asked().length, 1, "CLI 가 뜬 뒤에 끝냈다");
    await assertTreeGone(f.asked()[0]);
  }));
});

test("세션 정리: 요청의 상한 안에서 끝내고, 못 지운 것은 결과에 드러낸다", async t => {
  const slow = hanging(t, { clis: ["grok"], cleanup: { ms: 120_000 } }), t0 = Date.now();
  // 답을 내보낼 몫은 남은 시간의 10% 다. 3초를 주면 0.3초뿐이라 바쁜 PC 에서는 프로세스를 띄우는 것만으로 넘는다. 3초 상한은 위의 가짜 시계 시험이 지킨다.
  const r = await slow.jev([...noul, "--timeout-ms", "8000"]);
  assert.ok(Date.now() - t0 < 15_000, `${Date.now() - t0}ms`);
  assert.ok(r.json.ms <= 8000, `정리를 끊는 시간까지 상한에 든다: ${r.json.ms}ms`);
  assert.equal(r.json.ok, true, r.stdout);
  assert.match(r.json.cleanupWarning, /grok 세션 정리 실패.*시간 초과/);
  const fail = { clis: ["gemini"], cleanup: { code: 1 } };
  assert.match((await ladder(fail).jev(noul)).json.cleanupWarning, /gemini 세션 정리 실패.*exit 1/);
  assert.match((await ladder({ ...fail, mode: { gemini: "fail" } }).jev(noul)).json.attempts[0].error, /로그인이 필요하다.*세션 정리 실패/s);
  const graded = await ladder({ ...fail, answer: { q0: { choice: "standard", confidence: 0.9 } } }).jev(["tier", "--state", "표를 다듬는다"]);
  assert.match(graded.json.cleanupWarning, /세션 정리 실패/);
  assert.ok(!("cleanupWarning" in (await ladder({ clis: ["grok"] }).jev(noul)).json));
});

test("세션 정리: 짧은 상한 3초에서 실제 정리가 멈춰도 끊고 돌아온다", async t => {
  const f = hanging(t, { clis: ["grok"], cleanup: { ms: 120_000 } });
  for (const key of Object.keys(f.env).filter(k => k.startsWith("FAKE_CLI_"))) { process.env[key] = f.env[key]; t.after(() => { delete process.env[key]; }); }
  // jev 를 띄우는 시간을 빼고 잰다. 바쁜 PC 에서 답이 늦어 끊겨도 정리 몫은 남아, 멈춘 정리를 실제로 띄우고 끊는다.
  const t0 = Date.now(), r = await callCli({ name: "grok", model: "m", launch: { file: process.execPath, args: [FAKE] } }, { prompt: "질문", timeoutMs: 3000 }), ms = Date.now() - t0;
  assert.ok(ms < 3000 + 1000, `${ms}ms`);
  assert.match(r.cleanupWarning, /grok 세션 정리 실패.*시간 초과/);
});

test("답 형식이 틀리고 세션 정리도 실패하면 두 이유를 모두 남긴다", async () => {
  const opts = { clis: ["gemini"], cleanup: { code: 7 }, answer: { q0: { choice: "standard", confidence: 0.9 } } };
  for (const extra of [{}, { JEV_BACKEND: "cli" }]) {
    const r = await ladder({ ...opts, ...extra }).jev(noul), [a] = r.json.attempts;
    assert.match(a.error, /답 형식이 틀렸다.*gemini 세션 정리 실패.*exit 7/);
    assert.match(a.cleanupWarning, /gemini 세션 정리 실패.*exit 7/);
    assert.match(r.json.error, /exit 7/);
  }
  const [failed] = (await ladder({ ...opts, mode: { gemini: "fail" } }).jev(noul)).json.attempts;
  assert.match(failed.cleanupWarning, /exit 7/, "CLI 가 실패한 칸도 같은 모양이다");
  assert.equal(failed.error.match(/세션 정리 실패/g).length, 1, "같은 글을 두 번 적지 않는다");
});

test("세션 정리 몫을 남긴다: 답이 없어 시간이 다 가도 세션을 지우거나, 못 지웠다고 적는다", async t => {
  const f = hanging(t, { clis: ["grok"], mode: { grok: "hang" } }), r = await f.jev([...noul, "--timeout-ms", "5000"]), [{ error }] = r.json.attempts;
  assert.match(error, /시간 초과 \(4000ms\)/, "상한의 20% 를 정리 몫으로 남긴다");
  // 느린 PC 에서는 자식을 끝내는 데 그 몫을 다 쓸 수 있다. 그때는 못 지웠다고 적어야 한다.
  assert.ok(f.calls().some(c => c.cleanup) || /세션 정리 실패/.test(error), error);
});

test("OpenCode 찾기: LOCALAPPDATA 를 쓰는 래퍼와 데스크톱 앱이 둔 실행 파일을 찾는다", { skip: process.platform !== "win32" && "윈도우 설치 경로" }, async () => {
  const check = async (wrapper, { exe = true, appData = true } = {}) => {
    const f = ladder({ clis: ["claude"], JEV_CLI: "opencode" }), bin = path.join(f.home, "bin"), app = path.join(f.home, "Programs", "ai.opencode.desktop");
    fs.mkdirSync(bin); fs.mkdirSync(app, { recursive: true });
    if (wrapper) fs.writeFileSync(path.join(bin, "opencode.cmd"), wrapper);
    if (exe) fs.writeFileSync(path.join(app, wrapper ? "wrapped.exe" : "opencode-cli.exe"), "");
    f.env.PATH = bin; delete f.env.Path;
    if (!appData) delete f.env.LOCALAPPDATA;
    return (await f.jev(["check"])).json;
  };
  const wrapper = '@"%LOCALAPPDATA%\\Programs\\ai.opencode.desktop\\wrapped.exe" %*\r\n';
  assert.equal((await check(wrapper)).cli, "opencode");
  assert.equal((await check(null)).cli, "opencode");
  for (const more of [{ exe: false }, { appData: false }]) for (const w of [wrapper, null]) assert.equal((await check(w, more)).backend, null, JSON.stringify([w, more]));
});
