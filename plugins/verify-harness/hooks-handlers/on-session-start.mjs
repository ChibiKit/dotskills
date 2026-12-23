#!/usr/bin/env node
/**
 * SessionStart — verify-harness 새 버전이 설치/릴리즈된 뒤 프로젝트에서 첫 세션이 열릴 때
 * 실행·검증 명령과 문서가 실제 코드와 맞는지 1회 점검하도록 안내를 주입한다.
 * 이미 현재 버전 점검을 마친 프로젝트나 비프로젝트 폴더에서는 조용히 통과한다.
 */
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const quiet = () => { try { process.stdout.write(JSON.stringify({ suppressOutput: true })); } catch {} process.exit(0); };
process.on("uncaughtException", quiet);

let raw = "";
try {
  raw = await new Promise(r => {
    let s = "";
    process.stdin.on("data", c => s += c);
    process.stdin.on("end", () => r(s));
    process.stdin.on("error", () => r(""));
  });
} catch { quiet(); }

let inp = {};
try { inp = JSON.parse(raw) || {}; } catch { inp = {}; }

const here = path.dirname(fileURLToPath(import.meta.url));
const pluginRoot = path.resolve(here, "..");
const cwd = typeof inp.cwd === "string" && inp.cwd.trim() ? inp.cwd : process.cwd();

let compat;
try {
  compat = await import(pathToFileURL(path.join(pluginRoot, "scripts", "compat-scan.mjs")).href);
} catch { quiet(); }

if (!compat.isProjectDir(cwd)) quiet();

const ver = compat.readPluginVersion(pluginRoot);
const st = compat.readState(cwd);
if (st && st.checkedVersion === ver) quiet();

const scan = compat.scanProject(cwd);
const scanCli = path.join(pluginRoot, "scripts", "compat-scan.mjs");
const lines = [
  `## [verify-harness v${ver}] 릴리즈 후 1회 실행·검증·문서 정합성 점검`,
  `이 프로젝트(${scan.root})는 \`verify-harness v${ver}\` 기준 1회 호환성 점검을 아직 완료하지 않았습니다.`,
  `본 작업을 시작하기 전에 아래를 먼저 1회 확인한 뒤 진행하십시오:`,
  `- 문서(${scan.docs.join(", ") || "없음"})에 적힌 실행·검증 명령이 실제 코드와 맞는지 확인`,
  `- 감지된 실행/검증 후보: ${scan.commands.join(", ") || "없음"}`,
  `- 프로젝트 전용 검증 스킬: ${scan.verifySkills.length ? scan.verifySkills.join(", ") : "없음 → 필요 시 .claude/skills/verify-<project>/SKILL.md 생성"}`,
];
if (scan.missingRefs.length) {
  lines.push(`- 문서 내 미존재 경로 의심: ${scan.missingRefs.slice(0, 5).join(", ")}`);
}
lines.push(
  `점검이 끝나면 아래 명령으로 완료를 기록하십시오(이후 세션부터는 이 안내가 뜨지 않습니다):`,
  `\`node "${scanCli}" --cwd "${scan.root}" --mark-done\``
);

process.stdout.write(JSON.stringify({
  hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: lines.join("\n") },
  suppressOutput: true,
}));
