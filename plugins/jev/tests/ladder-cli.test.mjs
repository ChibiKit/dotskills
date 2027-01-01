// node --test plugins/jev/tests/ladder-cli.test.mjs
// 4순위(로그인된 CLI): 격리 인자, 재귀 차단, 시간 초과 때 자식 정리, 다음 칸으로 넘어가기. 가짜 CLI 만 쓴다.
import { FAKE, FAKE_KEY, gone, JEV, ladder, noul } from "./support/ladder-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";

const NAMES = ["claude", "codex", "gemini", "opencode", "grok"];
const CLI_RUN = new URL("../scripts/cli-run.mjs", import.meta.url).href;
/** 멈추는 CLI 를 쓰는 시험의 환경. 단언이 실패해도 시험이 띄운 것을 모두 끝낸다. */
const hanging = (t, options) => { const f = ladder(options); t.after(f.reap); return f; };
const assertTreeGone = async call => { for (const pid of [call.pid, call.grandchild]) assert.ok(await gone(pid), `${pid} 가 살아 있다`); };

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
  const f = hanging(t, { clis: ["claude", "codex"], mode: { claude: "hang", codex: "hang" }, JEV_CLI_TIMEOUT_MS: "1500" }), t0 = Date.now(), r = await f.jev(noul);
  assert.ok(Date.now() - t0 < 12_000, `${Date.now() - t0}ms`);
  assert.equal(r.status, 0);
  assert.equal(r.json.degraded, true);
  assert.match(r.json.attempts[0].error, /시간 초과/);
  const calls = f.asked();
  assert.deepEqual(calls.map(c => c.kind), ["claude"], "남은 시간이 없으면 다음 CLI 를 띄우지 않는다");
  await assertTreeGone(calls[0]);
  const strict = await f.jev([...noul, "--strict", "--timeout-ms", "800"]);
  assert.equal(strict.status, 1);
  assert.match(strict.json.error, /800ms/);
});

test("끊기가 기다리는 시간보다 오래 걸려도, 답을 돌려준 뒤 나가기 전에 자식과 손자를 끝낸다", async t => {
  const f = hanging(t, { clis: ["claude"], mode: { claude: "hang" } });
  // taskkill 은 50ms 안에 끝나지 않는다. 그때 끊기를 그만두면 손자가 남는다.
  const script = `const { runProcess } = await import(${JSON.stringify(CLI_RUN)});
    const r = await runProcess({ file: process.execPath, args: [process.argv[1], "--no-session-persistence"] }, { timeoutMs: 3000, killMs: 50 });
    console.log(JSON.stringify(r)); process.exit(0);`;
  const p = spawn(process.execPath, ["--input-type=module", "-e", script, FAKE], { env: f.env, windowsHide: true });
  let out = ""; p.stdout.on("data", c => { out += c; });
  await once(p, "close");
  assert.match(JSON.parse(out).error, /시간 초과/);
  await assertTreeGone(f.asked()[0]);
});

test("taskkill 이 거듭 실패해도 CLI 만 먼저 끝내지 않고 다시 불러 손자까지 끝낸다", { skip: process.platform !== "win32" && "taskkill 은 윈도우에만 있다" }, async t => {
  // 바로 나가면 나가기 직전의 정리가, 그냥 두면 뒤에서 도는 정리가 다시 부른다.
  await Promise.all([true, false].map(async exitNow => {
    const f = hanging(t, { clis: ["claude"], mode: { claude: "hang" } });
    const script = `import child from "node:child_process"; import { syncBuiltinESMExports } from "node:module";
      let calls = 0;
      for (const name of ["spawn", "spawnSync"]) {
        const real = child[name];
        child[name] = (file, args, options) => /taskkill/.test(file) && ++calls <= 3 ? real(process.execPath, ["-e", "process.exit(1)"], options) : real(file, args, options);
      }
      syncBuiltinESMExports();
      const { runProcess } = await import(${JSON.stringify(CLI_RUN)});
      process.on("exit", () => console.log(calls));
      await runProcess({ file: process.execPath, args: [process.argv[1], "--no-session-persistence"] }, { timeoutMs: 3000, killMs: 50 });
      if (${exitNow}) process.exit(0);`;
    const p = spawn(process.execPath, ["--input-type=module", "-e", script, FAKE], { env: f.env, windowsHide: true });
    let out = ""; p.stdout.on("data", c => { out += c; });
    await once(p, "close");
    await assertTreeGone(f.asked()[0]);
    if (!exitNow) assert.ok(Number(out) > 3, `실패한 뒤 다시 부른 횟수: ${out}`);
  }));
});

test("신호로 끝나도 자식과 손자를 먼저 끝내고 같은 신호로 나간다", { skip: process.platform === "win32" && "윈도우의 kill 은 신호를 전하지 않고 바로 끝낸다" }, async t => {
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) {
    const f = hanging(t, { clis: ["claude"], mode: { claude: "hang" } }), p = spawn(process.execPath, [JEV, ...noul], { env: f.env }), closed = once(p, "close");
    p.stdin.end();
    while (!f.asked().length && p.exitCode === null) await new Promise(r => setTimeout(r, 50));
    p.kill(signal);
    assert.deepEqual(await closed, [null, signal]);
    await assertTreeGone(f.asked()[0]);
  }
});

test("세션 정리: 요청의 상한 안에서 끝내고, 못 지운 것은 결과에 드러낸다", async t => {
  const slow = hanging(t, { clis: ["grok"], cleanup: { ms: 30_000 } }), t0 = Date.now(), r = await slow.jev([...noul, "--timeout-ms", "3000"]);
  assert.ok(Date.now() - t0 < 10_000, `${Date.now() - t0}ms`);
  assert.ok(r.json.ms <= 3000, `정리를 끊는 시간까지 상한에 든다: ${r.json.ms}ms`);
  assert.equal(r.json.ok, true, r.stdout);
  assert.match(r.json.cleanupWarning, /grok 세션 정리 실패.*시간 초과/);
  const fail = { clis: ["gemini"], cleanup: { code: 1 } };
  assert.match((await ladder(fail).jev(noul)).json.cleanupWarning, /gemini 세션 정리 실패.*exit 1/);
  assert.match((await ladder({ ...fail, mode: { gemini: "fail" } }).jev(noul)).json.attempts[0].error, /로그인이 필요하다.*세션 정리 실패/s);
  const graded = await ladder({ ...fail, answer: { q0: { choice: "standard", confidence: 0.9 } } }).jev(["tier", "--state", "표를 다듬는다"]);
  assert.match(graded.json.cleanupWarning, /세션 정리 실패/);
  assert.ok(!("cleanupWarning" in (await ladder({ clis: ["grok"] }).jev(noul)).json));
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
