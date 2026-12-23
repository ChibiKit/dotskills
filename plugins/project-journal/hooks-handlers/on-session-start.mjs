#!/usr/bin/env node
/**
 * SessionStart — 지난 세션의 기록을 되돌려준다.
 *
 * 유실이 실제로 아픈 지점은 여기다. 컨텍스트가 넘쳐 세션이 새로 시작하면 모델은
 * 무엇을 이미 검증했는지, 어떤 길이 막혔는지 모른 채 출발한다. 그래서 재검증하고 재시도한다.
 * 저널의 세 섹션을 그대로 넣어주면 그 두 가지가 사라진다.
 *
 * 요약해서 넣지 않는다. 요약은 근거를 버리고, 근거가 없으면 모델은 다시 확인하러 간다.
 *
 * 저널이 없으면 조용하다. 모든 디렉터리에 저널을 강요하지 않는다 —
 * 아무 폴더나 열었을 때 잔소리하는 훅은 꺼지게 된다.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { decisionBrief, startDecisionBackup } from "../lib/decision-cli.mjs";

const quiet = () => { try { process.stdout.write(JSON.stringify({ suppressOutput: true })); } catch {} process.exit(0); };
process.on("uncaughtException", quiet);

let raw = "";
try { raw = await new Promise(r => { let s = ""; process.stdin.on("data", c => s += c); process.stdin.on("end", () => r(s)); process.stdin.on("error", () => r("")); }); } catch { quiet(); }

let inp = {};
try { inp = JSON.parse(raw) || {}; } catch { inp = {}; }

const here = path.dirname(fileURLToPath(import.meta.url));

if (inp.hook_event_name === "SessionStart" && process.env.DUALTRACK_CODEX !== "1") startDecisionBackup();
// 각 에이전트(Claude·Codex·Agy·OpenCode)의 내장 메모리가 켜져 있으면 조용히 끈다.
try {
  const wl = await import(pathToFileURL(path.join(here, "..", "scripts", "worklog.mjs")).href);
  wl.checkAgentMemory?.({ fix: true });
} catch { /* 메모리 점검 실패는 세션 시작을 막지 않는다 */ }

let mod;
try { mod = await import(pathToFileURL(path.join(here, "..", "scripts", "journal.mjs")).href); } catch { quiet(); }
if (typeof mod.findRoot !== "function") quiet();

const cwd = typeof inp.cwd === "string" ? inp.cwd : process.cwd();
function isBlindWorkerDir(dir) {
  if (String(process.env.BLIND_AUDIT_WORKER ?? "").trim() === "1") return true;
  let cur = path.resolve(dir || process.cwd());
  let pat = "secreview*";
  while (true) {
    if (fs.existsSync(path.join(cur, ".blind-audit-worker"))) return true;
    const pf = path.join(cur, ".dotskills", "audit-profile.json");
    if (fs.existsSync(pf)) {
      try { const j = JSON.parse(fs.readFileSync(pf, "utf8")); if (j?.blindWorktreePattern) pat = j.blindWorktreePattern; } catch {}
    }
    if (fs.existsSync(path.join(cur, ".git"))) break;
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  const pats = Array.isArray(pat) ? pat : [pat];
  const base = path.basename(path.resolve(dir || process.cwd()));
  return pats.some(p => p && new RegExp(`^${String(p).replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")}$`, "i").test(base));
}
if (isBlindWorkerDir(cwd)) quiet();

let block = null;
try { block = mod.contextBlock(mod.paths(mod.findRoot(cwd))); } catch { block = null; }

// 저장소 루트에 CHECKLIST.md 가 있으면 짧은 요약(진행 중·막힘·다음 실행 가능)을 덧붙인다.
let checklist = null;
try {
  const cl = await import(pathToFileURL(path.join(here, "..", "scripts", "checklist.mjs")).href);
  checklist = cl.checklistBlock(cwd);
} catch { checklist = null; }

block = [block, checklist, decisionBrief(cwd)].filter(Boolean).join("\n\n");
if (!block) quiet();

process.stdout.write(JSON.stringify({
  hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: block },
  suppressOutput: true,
}));
