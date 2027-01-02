// node --test tests/chrome-support.test.mjs
// 화면 시험이 쓰는 Chrome 조종 도구(support/chrome.mjs)가 바쁜 PC 와 격리된 홈에서도 뜨고, 뒤를 남기지 않는지.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createTempDir, removeTempDir } from "../scripts/lib/tmp-cleanup.mjs";
import { findChrome, openBrowser, until } from "./support/chrome.mjs";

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
