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
import { findHubRoot, hubBrief } from "./hub-brief.mjs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { decisionBrief, startDecisionBackup } from "../lib/decision-cli.mjs";
import { checklistBlock } from "../scripts/checklist.mjs";
import * as journal from "../scripts/journal.mjs";
import { checkAgentMemory } from "../scripts/worklog.mjs";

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
const attempt = (run) => { try { return run(); } catch { return null; } };

/** 넣을 글이 없으면 null. briefed 는 결정 요약을 같은 실행의 decision-memory 가 이미 낸다는 뜻이다. hook-bridge 는 이 함수를 직접 부른다. */
export function handle(inp, { briefed = false } = {}) {
  if (process.env.DOTSKILLS_SKIP_HOOKS === "1" || ["minimal", "isolated"].includes(process.env.DOTSKILLS_PROFILE)) return null;
  if (inp?.hook_event_name === "SessionStart" && process.env.DUALTRACK_CODEX !== "1") startDecisionBackup();
  // 각 에이전트(Claude·Codex·Agy·OpenCode)의 내장 메모리가 켜져 있으면 조용히 끈다.
  attempt(() => checkAgentMemory({ fix: true }));

  const cwd = typeof inp?.cwd === "string" ? inp.cwd : process.cwd();
  if (isBlindWorkerDir(cwd)) return null;
  const root = attempt(() => journal.findRoot(cwd));
  const block = [
    attempt(() => hubBrief(findHubRoot(cwd, root), inp)),
    root && attempt(() => journal.contextBlock(journal.paths(root))),
    // 저장소 루트에 CHECKLIST.md 가 있으면 짧은 요약(진행 중·막힘·다음 실행 가능)을 덧붙인다.
    attempt(() => checklistBlock(cwd)),
    briefed ? null : decisionBrief(cwd),
  ].filter(Boolean).join("\n\n");
  return block ? { hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: block }, suppressOutput: true } : null;
}

const isMain = () => { try { return import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href; } catch { return false; } };
if (isMain() && process.env.DOTSKILLS_SKIP_HOOKS !== "1") {
  let input = {}, output = null;
  try { input = JSON.parse(fs.readFileSync(0, "utf8")) || {}; } catch { /* 입력을 못 읽어도 지금 폴더의 기록은 싣는다. */ }
  try { output = await handle(input); } catch { /* 훅 오류로 세션 시작을 막지 않는다. */ }
  process.stdout.write(JSON.stringify(output ?? { suppressOutput: true }));
}
