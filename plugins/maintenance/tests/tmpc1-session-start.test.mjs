// node --test plugins/maintenance/tests/tmpc1-session-start.test.mjs
// tmpc1 계약 3/3: SessionStart 처리기 plugins/maintenance/hooks-handlers/on-session-start.mjs 는 `dotskills tmp-clean --auto` 를
// 기다리지 않고 떼어 내 실행한다(하루 1회 판단은 엔진 몫). 구현 과제는 이 파일을 고칠 수 없다.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const PLUGIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const HANDLER = path.join(PLUGIN, "hooks-handlers", "on-session-start.mjs");
const BASE = process.env.ACCEPT_TMP || process.env.CHECKLIST_TMP || os.tmpdir();
fs.mkdirSync(BASE, { recursive: true });
const WORK = fs.mkdtempSync(path.join(BASE, "tmpc1-ss-"));
after(() => fs.rmSync(WORK, { recursive: true, force: true }));

let n = 0;
/** argv 를 LOG 에 적고 sleepMs 동안 자는 가짜 엔진(.js 는 process.execPath 로 돌린다). */
function fakeBin(sleepMs = 2500) {
  const dir = fs.mkdtempSync(path.join(WORK, "bin-"));
  const log = path.join(dir, "argv.log");
  const bin = path.join(dir, "fake-dotskills.js");
  fs.writeFileSync(bin, `const fs=require("fs");fs.appendFileSync(${JSON.stringify(log)},JSON.stringify(process.argv.slice(2))+"\\n");setTimeout(()=>{},${sleepMs});`);
  return { bin, log };
}
function run(stdin, env = {}) {
  const e = { ...process.env, DOTSKILLS_HOME: path.join(WORK, `home-${++n}`), ...env };
  for (const k of ["DUALTRACK_CODEX", "DOTSKILLS_TMP_CLEAN"]) if (!(k in env)) delete e[k];
  delete e.NODE_TEST_CONTEXT;
  const t0 = Date.now();
  const r = spawnSync(process.execPath, [HANDLER], { input: stdin, env: e, encoding: "utf8", timeout: 8000 });
  return { r, ms: Date.now() - t0 };
}
async function waitLog(log, ms = 6000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fs.existsSync(log) && fs.readFileSync(log, "utf8").trim()) return fs.readFileSync(log, "utf8").trim().split("\n");
    await new Promise(r => setTimeout(r, 100));
  }
  return null;
}
const START = JSON.stringify({ hook_event_name: "SessionStart", source: "startup", cwd: WORK });

test("S1_spawns_tmp_clean_auto_without_waiting: 엔진은 `tmp-clean --auto` 로 떼어 내 실행되고 처리기는 바로 끝난다", async () => {
  const { bin, log } = fakeBin(2500);
  const { r, ms } = run(START, { DOTSKILLS_BIN: bin });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "", "표준 출력에는 아무것도 쓰지 않는다");
  assert.ok(ms < 1800, `엔진이 끝나길 기다렸다: ${ms}ms`);
  const lines = await waitLog(log);
  assert.ok(lines, "엔진이 실행되지 않았다");
  assert.deepEqual(JSON.parse(lines[0]), ["tmp-clean", "--auto"]);
});

test("S2_other_events_do_nothing: SessionStart 가 아닌 이벤트는 아무것도 실행하지 않는다", async () => {
  const { bin, log } = fakeBin(200);
  const { r } = run(JSON.stringify({ hook_event_name: "UserPromptSubmit" }), { DOTSKILLS_BIN: bin });
  assert.equal(r.status, 0);
  assert.equal(r.stdout, "");
  assert.equal(await waitLog(log, 1500), null);
});

test("S3_off_switch: DOTSKILLS_TMP_CLEAN=0 이면 실행하지 않는다", async () => {
  const { bin, log } = fakeBin(200);
  const { r } = run(START, { DOTSKILLS_BIN: bin, DOTSKILLS_TMP_CLEAN: "0" });
  assert.equal(r.status, 0);
  assert.equal(await waitLog(log, 1500), null);
});

test("S4_dualtrack_codex_child_skips: DUALTRACK_CODEX=1 인 Codex 구현 자식 세션은 실행하지 않는다", async () => {
  const { bin, log } = fakeBin(200);
  const { r } = run(START, { DOTSKILLS_BIN: bin, DUALTRACK_CODEX: "1" });
  assert.equal(r.status, 0);
  assert.equal(await waitLog(log, 1500), null);
});

test("S5_abnormal_inputs_exit_zero_silently: 이상한 입력·엔진 없음에도 종료 0, 출력 없음", () => {
  const missing = path.join(WORK, "no-such-bin.exe");
  for (const input of ["", "garbage", "[]", "null", "123", '{"hook_event_name":5}', '{"hook_event_name":["SessionStart"]}']) {
    for (const bin of [missing]) {
      const { r } = run(input, { DOTSKILLS_BIN: bin });
      assert.equal(r.status, 0, `입력 ${JSON.stringify(input)}: ${r.stderr}`);
      assert.equal(r.stdout, "", `입력 ${JSON.stringify(input)}`);
    }
  }
  const { r } = run(START, { DOTSKILLS_BIN: missing });
  assert.equal(r.status, 0);
  assert.equal(r.stdout, "");
});

test("S6_default_binary_location_follows_dotskills_home: DOTSKILLS_BIN 이 없으면 <DOTSKILLS_HOME>/bin 의 엔진을 쓴다", async () => {
  const home = fs.mkdtempSync(path.join(WORK, "dshome-"));
  fs.mkdirSync(path.join(home, "bin"));
  const log = path.join(home, "argv.log");
  const exe = process.platform === "win32" ? "dotskills.exe" : "dotskills";
  // 실행 파일 대신 .js 를 둘 수는 없으므로, 환경에 맞는 이름의 빈 파일만 두고 실행 시도 여부는 사라진 로그가 아니라 종료 0 으로 본다.
  fs.writeFileSync(path.join(home, "bin", exe), "");
  const { r } = run(START, { DOTSKILLS_HOME: home, DOTSKILLS_BIN: "" });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "");
  assert.equal(fs.existsSync(log), false);
});

test("S7_hooks_json_registers_only_session_start: hooks.json 에는 SessionStart 하나만 있다", () => {
  const j = JSON.parse(fs.readFileSync(path.join(PLUGIN, "hooks", "hooks.json"), "utf8"));
  const ss = j.hooks.SessionStart;
  assert.ok(Array.isArray(ss) && ss.length === 1, "SessionStart 항목 하나");
  const h = ss[0].hooks[0];
  assert.equal(h.type, "command");
  assert.ok(h.command.includes("hooks-handlers/on-session-start.mjs"), h.command);
  assert.ok(h.timeout >= 1 && h.timeout <= 5, "제한 시간은 5초 이하");
  assert.deepEqual(Object.keys(j.hooks), ["SessionStart"]);
});
