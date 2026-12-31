// node --test plugins/blind-audit/tests/dm-record.test.mjs
// 결정 기억이 잠겨 있어도 훅 제한 시간(5초) 안에, 막는 쪽으로 끝나는지 본다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { spawnSync } from "node:child_process";
import { Worker } from "node:worker_threads";
import { openStore } from "../../decision-memory/lib/store.mjs";
import { projectId } from "../../decision-memory/lib/project.mjs";
import { overridesPath } from "../lib/blind-worker.mjs";
import { dmRecordError } from "../lib/dm-record.mjs";
import { checkBlindAuditGates } from "../scripts/gates.mjs";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "ba-dm-lock-"));
const LIMIT_MS = 4000;
test.after(() => fs.rmSync(TMP, { recursive: true, force: true }));

/** 저장소와 두 결정 DB(저장소·공용)를 만들어 다른 스레드에서 배타로 잠근다. releases[i] 는 그 DB 를 푸는 시각(ms), 없으면 끝까지 잠근다. */
async function locked(name, releases = []) {
  const home = path.join(TMP, name), repo = path.join(home, "repo");
  fs.mkdirSync(repo, { recursive: true });
  spawnSync("git", ["init", "-q", repo], { windowsHide: true });
  const files = [projectId(repo), "default"].map(project => path.join(home, "decision-memory", `${project}.db`));
  files.forEach((file, i) => { const store = openStore(file); if (i === 1) store.add("decision", { text: "공용 결정" }); store.close(); });
  const worker = new Worker(`
    const { parentPort, workerData } = require("node:worker_threads");
    const { DatabaseSync } = require("node:sqlite");
    const dbs = workerData.files.map(file => { const db = new DatabaseSync(file); db.exec("PRAGMA journal_mode=DELETE; BEGIN EXCLUSIVE"); return db; });
    parentPort.postMessage("locked");
    workerData.releases.forEach((ms, i) => setTimeout(() => dbs[i].close(), ms));
    parentPort.once("message", () => { for (const db of dbs) if (db.isOpen) db.close(); process.exit(); });
  `, { eval: true, workerData: { files, releases } });
  await once(worker, "message");
  const env = { ...process.env, DOTSKILLS_HOME: home };
  for (const key of ["DM_CLI", "DM_DB"]) delete env[key];
  return { repo, env, unlock: async () => { worker.postMessage("done"); await once(worker, "exit"); } };
}

function timed(fn) {
  const start = performance.now(), value = fn();
  return { value, ms: performance.now() - start };
}

test("두 DB 가 차례로 잠겨 있어도 기다리는 시간을 함께 써 4초 안에 끝난다", async t => {
  for (const [name, releases] of [["both", []], ["first-released", [2000]]]) {
    const { repo, env, unlock } = await locked(name, releases);
    try {
      const { value, ms } = timed(() => dmRecordError(repo, ["dm-1"], env));
      assert.match(value, /읽지 못해.*locked/, name);
      t.diagnostic(`gate-ms ${Math.round(ms)}`);
      assert.ok(ms < LIMIT_MS, `${name}: ${Math.round(ms)}ms`);
    } finally { await unlock(); }
    assert.equal(dmRecordError(repo, ["dm-1"], env), null, "풀리면 공용 결정을 읽는다");
  }
});

test("잠금이 짧으면 기다렸다가 읽는다", async () => {
  const { repo, env, unlock } = await locked("short", [300, 600]);
  try { assert.equal(dmRecordError(repo, ["dm-1"], env), null); } finally { await unlock(); }
});

test("관문 여러 개가 우회를 확인해도 검사 한 번이 4초 안에 막는 쪽으로 끝난다", async t => {
  const { repo, env, unlock } = await locked("gates");
  fs.mkdirSync(path.join(repo, ".dotskills"));
  fs.writeFileSync(path.join(repo, ".dotskills", "audit-profile.json"), JSON.stringify({ active: true, freezeMode: "critical-high-only", requiredSuites: [] }));
  const saved = process.env.DOTSKILLS_HOME;
  process.env.DOTSKILLS_HOME = env.DOTSKILLS_HOME;
  try {
    fs.mkdirSync(path.dirname(overridesPath(repo)), { recursive: true });
    fs.writeFileSync(overridesPath(repo), JSON.stringify({ overrides: [{ gate: "*", dm: "dm-1" }] }));
    const command = "git push && git commit -m x";
    const { value, ms } = timed(() => checkBlindAuditGates({ tool_name: "Bash", tool_input: { command }, cwd: repo }, { repoRoot: repo }));
    assert.equal(value.deny, true);
    t.diagnostic(`gate-ms ${Math.round(ms)}`);
    assert.ok(ms < LIMIT_MS, `${Math.round(ms)}ms`);
  } finally {
    if (saved === undefined) delete process.env.DOTSKILLS_HOME; else process.env.DOTSKILLS_HOME = saved;
    await unlock();
  }
});

test("결정 확인 앞 단계가 느려도 관문에 들어온 때부터 잰 예산 안에서 끝난다", async t => {
  const { repo, env, unlock } = await locked("slow-prefix");
  fs.mkdirSync(path.join(repo, ".dotskills"));
  fs.writeFileSync(path.join(repo, ".dotskills", "audit-profile.json"), JSON.stringify({ active: true, freezeMode: "critical-high-only", requiredSuites: [] }));
  const saved = process.env.DOTSKILLS_HOME;
  process.env.DOTSKILLS_HOME = env.DOTSKILLS_HOME;
  // 부하로 저장소 확인·git 이 늦어지는 상황: 마감 시각 뒤에 읽는 환경값 하나가 1.5초 걸리게 한다.
  const slowEnv = { get BLIND_AUDIT_WORKER() { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1500); return ""; } };
  try {
    fs.mkdirSync(path.dirname(overridesPath(repo)), { recursive: true });
    fs.writeFileSync(overridesPath(repo), JSON.stringify({ overrides: [{ gate: "*", dm: "dm-1" }] }));
    const { value, ms } = timed(() => checkBlindAuditGates({ tool_name: "Bash", tool_input: { command: "git push && git commit -m x" }, cwd: repo }, { repoRoot: repo, env: slowEnv }));
    assert.equal(value.deny, true);
    t.diagnostic(`gate-ms ${Math.round(ms)}`);
    assert.ok(ms < LIMIT_MS, `${Math.round(ms)}ms`);
  } finally {
    if (saved === undefined) delete process.env.DOTSKILLS_HOME; else process.env.DOTSKILLS_HOME = saved;
    await unlock();
  }
});
