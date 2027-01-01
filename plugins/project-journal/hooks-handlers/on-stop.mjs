#!/usr/bin/env node
/**
 * Stop — 완료 항목을 이관하고, 기록이 뒤처지면 턴을 되돌려 기록시킨다.
 *
 * 여기가 강제성이 실제로 걸리는 지점이다. 나머지는 전부 알림이고, 알림은 무시된다.
 *
 * 두 가지를 한다:
 *   1. `- [x]` 로 표시된 항목을 .journal/done-YYYY-MM.md 로 옮긴다. 기계적인 이동이라
 *      모델이 판단할 여지가 없고, 아카이브를 먼저 쓴 뒤 백업을 남기고 지운다.
 *   2. 미기록 변경이 임계를 넘으면 decision:block 으로 턴을 이어붙여 기록하게 한다.
 *
 * 막는 데는 안전장치를 겹쳐 둔다. 훅이 사용자를 가두면 그 훅은 꺼지고, 꺼진 훅은 없는 훅이다.
 *   - stop_hook_active 면 절대 막지 않는다 (이미 막아서 돌아온 턴이다)
 *   - 세션당 최대 3회
 *   - 한 번 막은 뒤에는 미기록이 임계만큼 **더** 쌓여야 다시 막는다
 *   - .journal/config.json 에 {"enforce": false} 면 알림만 한다
 *   - 어떤 오류에도 exit 0
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const MAX_BLOCKS = 3;

const quiet = (extra) => {
  try { process.stdout.write(JSON.stringify({ suppressOutput: true, ...(extra || {}) })); } catch {}
  process.exit(0);
};
process.on("uncaughtException", () => quiet());
if (process.env.DOTSKILLS_SKIP_HOOKS === "1") quiet();

let raw = "";
try { raw = await new Promise(r => { let s = ""; process.stdin.setEncoding("utf8"); process.stdin.on("data", c => s += c); process.stdin.on("end", () => r(s)); process.stdin.on("error", () => r("")); }); } catch { quiet(); }

let inp = {};
try { inp = JSON.parse(raw) || {}; } catch { inp = {}; }

const here = path.dirname(fileURLToPath(import.meta.url));
let mod;
try { mod = await import(pathToFileURL(path.join(here, "..", "scripts", "journal.mjs")).href); } catch { quiet(); }
if (typeof mod.findRoot !== "function") quiet();

let P, root;
try {
  root = mod.findRoot(typeof inp.cwd === "string" ? inp.cwd : process.cwd());
  P = mod.paths(root);
} catch { quiet(); }

// 미기록 수는 이관 **전에** 센다. 이관이 JOURNAL.md 를 건드려 mtime 을 올리면
// 뒤처짐이 저절로 사라진 것처럼 보인다.
let u = { count: 0, files: [] };
try { u = mod.unrecorded(P); } catch {}

const notes = [];
try {
  const s = mod.sweep(P);
  if (s.moved) notes.push(`[journal] 완료 ${s.moved}건을 ${path.relative(root, s.dest).split(path.sep).join("/")} 로 이관했다.`);
} catch {}

// 설정은 없어도 되고, 깨져 있어도 기본값으로 돈다.
let enforce = true;
try {
  const c = JSON.parse(fs.readFileSync(path.join(P.arch, "config.json"), "utf8"));
  if (c && c.enforce === false) enforce = false;
} catch {}

let st = { session: null, blocks: 0, lastBlockAt: 0 };
try { st = { ...st, ...JSON.parse(fs.readFileSync(P.state, "utf8")) }; } catch {}
if (st.session !== (inp.session_id || null)) st = { session: inp.session_id || null, blocks: 0, lastBlockAt: 0 };

const hasJournal = mod.readJournal(P) != null;
const over = u.count >= mod.STALE_AT;
const grewEnough = u.count >= st.lastBlockAt + mod.STALE_AT;
const canBlock = enforce && !inp.stop_hook_active && over && grewEnough && st.blocks < MAX_BLOCKS;

if (!canBlock) {
  if (notes.length) quiet({ systemMessage: notes.join("\n") });
  quiet();
}

st.blocks += 1;
st.lastBlockAt = u.count;
try { fs.mkdirSync(path.dirname(P.state), { recursive: true }); fs.writeFileSync(P.state, JSON.stringify(st), "utf8"); } catch {}

const list = u.files.slice(0, 12).map(f => "  " + f).join("\n");
const reason = hasJournal
  ? [
      `기록이 뒤처졌다. ${path.join(root, "JOURNAL.md")} 에 반영하지 않은 변경이 ${u.count}건이다:`,
      list,
      u.count > 12 ? `  … 외 ${u.count - 12}개` : "",
      "",
      "끝내기 전에 JOURNAL.md 를 고쳐라. 요약하지 말고 기록하라:",
      "  지금  아직 진행 중인 것. 끝난 항목은 - [x] 로 표시하면 다음 종료 때 이관된다.",
      "  확정  이번에 검증한 사실·결정과 **어떻게 확인했는지**. 다음 세션의 재검증을 막는다.",
      "  폐기  시도했는데 안 된 것과 이유. 다음 세션의 재시도를 막는다.",
      "",
      "이번 세션에서 아무것도 확정되지 않았다면 '지금'만 고쳐도 된다. 다만 파일은 반드시 건드려라 —",
      "고치지 않으면 같은 이유로 다시 멈춘다.",
    ].filter(Boolean).join("\n")
  : [
      `이 프로젝트에 JOURNAL.md 가 없는데 파일 ${u.count}건이 바뀌었다.`,
      "지금 세션이 끊기면 무엇을 왜 바꿨는지가 전부 사라진다.",
      "",
      `만들어라:  node ${path.join(here, "..", "scripts", "journal.mjs")} init`,
      "그리고 이번 세션에서 확정한 것과 폐기한 길을 적어라.",
      "",
      "이 프로젝트에 기록이 필요 없다면 " + path.join(P.arch, "config.json") + ' 에 {"enforce": false} 를 넣어라.',
    ].join("\n");

process.stdout.write(JSON.stringify({
  decision: "block",
  reason: (notes.length ? notes.join("\n") + "\n\n" : "") + reason,
  systemMessage: `project-journal: 기록 미반영 ${u.count}건 — 저널 갱신을 요청했다 (${st.blocks}/${MAX_BLOCKS}).`,
}));
