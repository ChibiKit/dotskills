#!/usr/bin/env node
/**
 * PreCompact / PostCompact — 압축 앞뒤를 지킨다.
 *
 * 압축은 대화를 요약으로 갈아 끼운다. 요약은 결론만 남기고 근거를 버리므로,
 * 압축 직후의 모델은 자기가 무엇을 검증했는지 모른다. 이 스킬이 존재하는 이유가 이 순간이다.
 *
 * PreCompact  아직 저널에 안 들어간 변경 목록을 .journal/pending.md 에 **기계적으로** 붙인다.
 *             모델이 협조하지 않아도 "무엇이 바뀌었는가"는 살아남는다.
 *             압축 직전에는 모델을 시킬 시간이 없다. 그래서 시키지 않고 직접 적는다.
 *             허브를 쓰는 저장소면 HEAD 와 커밋하지 않은 파일도 체크포인트로 남긴다. PostCompact 의 브리프가 그것을 돌려준다.
 *
 * PostCompact 저널의 세 섹션을 그대로 다시 넣는다. 요약본이 잃은 근거를 되돌려준다.
 *
 * 두 이벤트를 한 파일로 처리한다. hook_event_name 으로 갈린다.
 */

import fs from "node:fs";
import { findHubRoot, hubBrief, hubCheckpoint } from "./hub-brief.mjs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { decisionBrief } from "../lib/decision-cli.mjs";

const quiet = () => { try { process.stdout.write(JSON.stringify({ suppressOutput: true })); } catch {} process.exit(0); };
process.on("uncaughtException", quiet);
if (process.env.DOTSKILLS_SKIP_HOOKS === "1") quiet();

let raw = "";
try { raw = await new Promise(r => { let s = ""; process.stdin.setEncoding("utf8"); process.stdin.on("data", c => s += c); process.stdin.on("end", () => r(s)); process.stdin.on("error", () => r("")); }); } catch { quiet(); }

let inp = {};
try { inp = JSON.parse(raw) || {}; } catch { inp = {}; }

const here = path.dirname(fileURLToPath(import.meta.url));

let mod;
try { mod = await import(pathToFileURL(path.join(here, "..", "scripts", "journal.mjs")).href); } catch { quiet(); }
if (typeof mod.findRoot !== "function") quiet();

const event = typeof inp.hook_event_name === "string" ? inp.hook_event_name : "";
const hookCwd = typeof inp.cwd === "string" ? inp.cwd : process.cwd();
let P, root, hubRoot;
try {
  root = mod.findRoot(hookCwd);
  P = mod.paths(root);
  hubRoot = findHubRoot(hookCwd, root);
} catch { quiet(); }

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
if (event === "PostCompact" && isBlindWorkerDir(hookCwd)) quiet();

// 저장소 루트에 CHECKLIST.md 가 있으면 짧은 요약(진행 중·막힘·다음 실행 가능)을 함께 낸다.
let checklist = null;
try {
  const cl = await import(pathToFileURL(path.join(here, "..", "scripts", "checklist.mjs")).href);
  checklist = cl.checklistBlock(typeof inp.cwd === "string" ? inp.cwd : process.cwd());
} catch { checklist = null; }

if (event === "PreCompact") {
  hubCheckpoint(hubRoot, inp);
  let u = { count: 0, files: [], rows: [] };
  try { u = mod.unrecorded(P); } catch { u = { count: 0, files: [], rows: [] }; }
  if (!u.count) {
    if (!checklist) quiet();
    process.stdout.write(JSON.stringify({ systemMessage: checklist, suppressOutput: true }));
    process.exit(0);
  }
  let report = `미기록 ${u.count}건을 .journal/pending.md 에 남겼다.`;
  try {
    fs.mkdirSync(P.arch, { recursive: true });
    const stamp = new Date().toISOString().replace("T", " ").slice(0, 16);
    const body = [
      `## ${stamp} — 압축 직전 미기록 ${u.count}건`,
      "",
      ...u.files.map(f => `- ${f}`),
      "",
    ].join("\n");
    const head = fs.existsSync(path.join(P.arch, "pending.md")) ? "" :
      "# 미기록 흔적\n\n압축 직전에 훅이 기계적으로 남긴 목록이다. 요약이 아니다.\nJOURNAL.md 에 반영한 항목은 여기서 지워도 된다.\n\n";
    fs.appendFileSync(path.join(P.arch, "pending.md"), head + body, "utf8");
  } catch (e) {
    // 압축은 막지 않는다. 남기지 못한 것을 남겼다고 하지 않는다.
    report = `미기록 ${u.count}건을 .journal/pending.md 에 저장하지 못했다(${e?.code ?? "오류"}). 바뀐 파일은 git status 로 확인하고 JOURNAL.md 에 직접 적어라.`;
  }
  process.stdout.write(JSON.stringify({
    systemMessage: `project-journal: ${report}` + (checklist ? `\n\n${checklist}` : ""),
    suppressOutput: true,
  }));
  process.exit(0);
}

// PostCompact — 잃은 근거를 되돌려준다.
let block = null;
try { block = mod.contextBlock(P); } catch { block = null; }
const decision = decisionBrief(typeof inp.cwd === "string" ? inp.cwd : process.cwd());
const hub = event === "PostCompact" ? hubBrief(hubRoot, inp) : null;
if (!hub && !block && !checklist && !decision) quiet();

const pending = path.join(P.arch, "pending.md");
const extra = block && fs.existsSync(pending)
  ? `\n\n압축 직전 미기록 목록: ${path.relative(root, pending).split(path.sep).join("/")}`
  : "";

process.stdout.write(JSON.stringify({
  hookSpecificOutput: { hookEventName: "PostCompact", additionalContext: [hub, block ? block + extra : null, checklist, decision].filter(Boolean).join("\n\n") },
  suppressOutput: true,
}));
