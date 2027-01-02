// node --test tests/chrome-support.test.mjs
// 화면 시험이 쓰는 Chrome 조종 도구(support/chrome.mjs)가 바쁜 PC 와 격리된 홈에서도 뜨고, 뒤를 남기지 않는지.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { createTempDir, removeTempDir } from "../scripts/lib/tmp-cleanup.mjs";
import { CLOSE_GRACE_MS, dispose, findChrome, openBrowser, REMOVE_MS, SLOW_CLOSE_MS, TASKKILL_MS, until } from "./support/chrome.mjs";

test("다른 프로세스가 프로필을 몇 초 더 쥐고 있어도 풀리는 대로 지운다", { skip: (process.platform !== "win32" && "폴더 잠금은 윈도우에만 있다") || (!findChrome() && "Chrome 이 없다"), timeout: 90_000 }, async (t) => {
  const temp = createTempDir("dotskills-hub-ui-locked-"), saved = process.env.DOTSKILLS_TEST_TMP;
  t.after(() => { if (saved === undefined) delete process.env.DOTSKILLS_TEST_TMP; else process.env.DOTSKILLS_TEST_TMP = saved; removeTempDir(temp); });
  process.env.DOTSKILLS_TEST_TMP = temp;
  const page = await openBrowser("about:blank"), [profile] = fs.readdirSync(temp);
  // 작업 폴더로 쓰는 프로세스가 있으면 지울 수 없다. 늦게 끝나는 Chrome 의 도우미와 같다.
  const holder = spawn(process.execPath, ["-e", "process.stdin.resume().on('end', () => setTimeout(() => {}, 4000))"], { cwd: path.join(temp, profile), stdio: ["pipe", "ignore", "ignore"] });
  await once(holder, "spawn");
  const exited = once(holder, "exit");
  // Chrome 이 스스로 끝난 뒤에도 4초를 더 쥔다.
  const closed = page.close();
  await until(() => { try { process.kill(page.pid, 0); return false; } catch { return true; } }, "Chrome 종료", 30_000);
  holder.stdin.end();
  await closed;
  assert.deepEqual(fs.readdirSync(temp), []);
  await exited;
});

test("홈이 빈 임시 폴더여도 Chrome 이 뜬다", { skip: !findChrome() && "Chrome 이 없다", timeout: 90_000 }, async (t) => {
  const home = createTempDir("dotskills-hub-ui-home-"), saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  t.after(() => { for (const [key, value] of Object.entries(saved)) if (value === undefined) delete process.env[key]; else process.env[key] = value; removeTempDir(home); });
  process.env.HOME = process.env.USERPROFILE = home;
  const page = await openBrowser("about:blank");
  try { assert.equal(await page.evaluate(() => 1 + 1), 2); } finally { await page.close(); }
});

test("평소의 닫기는 실제 Chrome 에서 8초 안에 프로필까지 치운다", { skip: !findChrome() && "Chrome 이 없다", timeout: 90_000 }, async (t) => {
  const temp = createTempDir("dotskills-hub-ui-quick-"), saved = process.env.DOTSKILLS_TEST_TMP;
  t.after(() => { if (saved === undefined) delete process.env.DOTSKILLS_TEST_TMP; else process.env.DOTSKILLS_TEST_TMP = saved; removeTempDir(temp); });
  process.env.DOTSKILLS_TEST_TMP = temp;
  const page = await openBrowser("about:blank"), t0 = Date.now();
  await page.close();
  assert.ok(Date.now() - t0 <= 8000, `${Date.now() - t0}ms`);
  assert.deepEqual(fs.readdirSync(temp), []);
});

// 느린 정리의 상한은 단계마다의 몫을 더한 SLOW_CLOSE_MS 다. 가짜 시계로 끝내기와 지우기에 든 시간까지 센다.
test("닫기: 3초 안에 강제 종료로 넘어가고, 도우미·끝내기·지우기가 느려도 정해 둔 상한 안이다", async () => {
  const close = async (behavior) => {
    let now = 0;
    const child = Object.assign(new EventEmitter(), { pid: 1, exitCode: null, signalCode: null }), log = [];
    const exit = () => { child.exitCode = 0; child.emit("exit", 0); };
    await dispose({ child, port: "1" }, "profile", CLOSE_GRACE_MS, {
      wait: async (ms) => { now += ms; if (behavior === "self") exit(); },
      askHelpers: async (port, ms) => { assert.ok(ms <= 3000); return [7]; },
      kill: async (target, pids) => { log.push(["kill", now, pids]); if (behavior === "killed") exit(); },
      remove: async (profile) => { log.push(["remove", profile]); },
    });
    return { now, log };
  };
  assert.deepEqual((await close("self")).log, [["remove", "profile"]], "스스로 끝나면 강제로 끝내지 않는다");
  for (const behavior of ["killed", "never"]) {
    const { now, log } = await close(behavior);
    assert.deepEqual(log, [["kill", 3000, [7]], ["remove", "profile"]], behavior);
    assert.ok(now <= 8000, `${behavior}: ${now}ms`);
  }
  // 도우미 번호를 못 얻어 taskkill 을 끝까지 기다리고, 프로필도 끝까지 잠겨 있는 가장 느린 경우.
  let now = 0;
  await dispose({ child: Object.assign(new EventEmitter(), { pid: 1, exitCode: null, signalCode: null }), port: "1" }, "profile", CLOSE_GRACE_MS, {
    wait: async (ms) => { now += ms; },
    askHelpers: async () => [],
    kill: async () => { now += TASKKILL_MS; },
    remove: async () => { now += REMOVE_MS + 500; },
  });
  assert.equal(now, SLOW_CLOSE_MS);
  assert.ok(SLOW_CLOSE_MS <= 33_500, `${SLOW_CLOSE_MS}ms`);
});
