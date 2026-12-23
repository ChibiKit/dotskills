#!/usr/bin/env node
/**
 * PostToolUse — 대형 명령 출력·웹 페치를 dotskills.exe context hook으로 전달한다.
 * 어떤 예외에서도 툴 실행을 깨뜨리지 않고 fail-open({})으로 종료한다.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const failOpen = () => {
  process.stdout.write("{}\n");
  process.exit(0);
};
process.on("uncaughtException", failOpen);

function findEngine() {
  const exe = process.platform === "win32" ? "dotskills.exe" : "dotskills";
  const candidates = [];
  if (process.env.DOTSKILLS_ENGINE) candidates.push(process.env.DOTSKILLS_ENGINE);
  const dotHome = process.env.DOTSKILLS_HOME || path.join(os.homedir(), ".dotskills");
  candidates.push(path.join(dotHome, "bin", exe));
  for (const c of candidates) {
    try {
      if (c && fs.statSync(c).isFile()) return c;
    } catch { /* 무시 */ }
  }
  return exe;
}

let raw = "";
try {
  raw = await new Promise((resolve) => {
    let s = "";
    process.stdin.on("data", (c) => (s += c));
    process.stdin.on("end", () => resolve(s));
    process.stdin.on("error", () => resolve(""));
  });
} catch {
  failOpen();
}

if (!raw || !raw.trim()) failOpen();

const hostIdx = process.argv.indexOf("--host");
const cliArgs = ["context", "hook"];
if (hostIdx !== -1 && process.argv[hostIdx + 1]) {
  cliArgs.push("--host", process.argv[hostIdx + 1]);
}

try {
  const engine = findEngine();
  const res = spawnSync(engine, cliArgs, {
    input: raw,
    encoding: "utf8",
    timeout: 4500,
    windowsHide: true,
    maxBuffer: 32 * 1024 * 1024,
  });
  if (res.status === 0 && res.stdout && res.stdout.trim()) {
    process.stdout.write(res.stdout);
    process.exit(0);
  }
} catch { /* fail-open */ }

failOpen();
