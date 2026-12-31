#!/usr/bin/env node
/**
 * journal — 세션이 끊겨도 남는 프로젝트 기록.
 *
 * 컨텍스트가 넘치면 대화는 요약된다. 요약은 결론만 남기고 근거를 버린다.
 * 그래서 다음 세션은 이미 검증한 것을 다시 검증하고, 이미 실패한 길을 다시 간다.
 * 이 도구는 요약이 아니라 **기록**을 남긴다. 세 종류만 남긴다:
 *
 *   지금  진행 중인 항목. 작아야 한다. 완료되면 이관된다.
 *   확정  검증된 사실과 결정. **절대 이관하지 않는다.** 재검증을 막는 유일한 장치다.
 *   폐기  시도했고 안 된 것. 재시도를 막는다.
 *
 * 흔적(어떤 파일이 언제 바뀌었는지)은 모델이 아니라 훅이 기계적으로 쌓는다.
 * 모델이 기록을 잊어도 무엇이 바뀌었는지는 남는다.
 *
 *   node journal.mjs init            JOURNAL.md 생성
 *   node journal.mjs status          활성 항목과 미기록 변경 수
 *   node journal.mjs sweep           완료([x]) 항목을 .journal/done-YYYY-MM.md 로 이관
 *   node journal.mjs check           기록이 흔적보다 뒤처졌으면 exit 1
 *   node journal.mjs context         세션 시작에 주입할 블록 출력
 *   node journal.mjs show <sel>      색인에서 고른 항목의 전문 (확정-3, 폐기, all)
 *   node journal.mjs trace <f> <a>   흔적 한 줄 추가 (훅 전용)
 *   node journal.mjs checklist ...   git 저장소 루트의 CHECKLIST.md 관리 (scripts/checklist.mjs)
 *                                    show [--all] | add | start|done|block|todo <id> | triage [<id>...]
 */

import fs from "node:fs";
import path from "node:path";
import { runChecklistAsync } from "./checklist.mjs";

const MARKERS = [".git", ".claude", "package.json", "pyproject.toml", "go.mod", "Cargo.toml", "MODULE_MAP.md", "bot.json"];
const SECTIONS = ["지금", "확정", "폐기"];
export const STALE_AT = 8;        // 미기록 변경이 이만큼 쌓이면 뒤처진 것으로 본다
const TRACE_KEEP = 800;
const CTX_MAX = 3000;      // 주입 블록 전체 상한
const NOW_MAX = 1500;      // `지금` 이 가져갈 수 있는 최대치
const MIN_SECTION = 420;   // `확정`·`폐기` 각각의 최소 보장분 — 뒤쪽이 굶지 않게 한다

/** 프로젝트 루트를 찾는다. 표식이 없으면 시작 지점을 그대로 쓴다. */
export function findRoot(start = process.cwd()) {
  let d = path.resolve(start);
  for (;;) {
    for (const m of MARKERS) {
      if (fs.existsSync(path.join(d, m))) return d;
    }
    const up = path.dirname(d);
    if (up === d) return path.resolve(start);
    d = up;
  }
}

/**
 * 흔적과 상태는 프로젝트 안(`.journal/`)에 둔다.
 *
 * 처음에는 홈(`~/.claude/journal-trace/`)에 뒀다. 사용자 저장소를 세션 부산물로
 * 더럽히지 않으려는 의도였는데, Codex 에서 훅이 **샌드박스 안에서 실행된다**는 걸 확인하고
 * 바꿨다. 워크스페이스 밖 쓰기가 막혀 흔적이 한 줄도 안 쌓이고, 그러면 미기록 판정이
 * 항상 0 이라 강제가 통째로 죽는다. read-only 세션에서는 여전히 못 쓰지만 그건 읽기 전용이
 * 의도된 상황이라 맞다.
 *
 * 대신 `.journal/.gitignore` 로 기기별 파일을 커밋에서 빼둔다.
 */
/** git 연결 작업 폴더면 루트의 .git 이 디렉터리가 아니라 "gitdir: …" 파일이다. */
export function isLinkedWorktree(root) {
  try { return fs.statSync(path.join(root, ".git")).isFile(); } catch { return false; }
}

export function readBotMeta(root) {
  const f = path.join(root, "bot.json");
  if (!fs.existsSync(f)) return null;
  const dirName = path.basename(path.resolve(root));
  try {
    const data = JSON.parse(fs.readFileSync(f, "utf8"));
    const name = typeof data?.name === "string" ? data.name.trim() : "";
    return { name: name || null, dirName };
  } catch {
    return { name: null, dirName };
  }
}

export function formatBotDisplay(root) {
  const meta = readBotMeta(root);
  const dirName = path.basename(path.resolve(root));
  if (!meta) return dirName;
  return meta.name ? `${meta.name} (${dirName})` : dirName;
}

export function paths(root) {
  const arch = path.join(root, ".journal");
  return {
    root,
    journal: path.join(root, "JOURNAL.md"),
    arch,
    trace: path.join(arch, "trace.jsonl"),
    state: path.join(arch, "session.state.json"),
  };
}

/** 기기별·고빈도 파일은 커밋 대상이 아니다. 아카이브를 만들 때 함께 깔아둔다. */
function ensureIgnore(arch) {
  const f = path.join(arch, ".gitignore");
  if (fs.existsSync(f)) return;
  fs.writeFileSync(f, ["trace.jsonl", "session.state.json", "JOURNAL.bak.md", ""].join("\n"), "utf8");
}

/**
 * 흔적에 넣지 않을 경로.
 *
 * 저널 자신은 당연히 뺀다 — 넣으면 갱신이 갱신을 부른다.
 *
 * 나머지는 실사용에서 드러난 것이다. 홈 디렉터리에는 `.claude` 표식이 있어서 프로젝트
 * 루트로 잡히는데, 그러면 `AppData/Local/Temp` 아래 임시 스크래치패드와 다른 세션의
 * 부산물까지 전부 "이 프로젝트의 변경"이 된다. 실제로 미기록 23건이 쌓여 종료가 막혔고,
 * 분류해 보니 임시 18건 · 도구 상태 5건 · **실제 작업 파일 0건**이었다.
 * 오탐으로 사람을 붙잡는 훅은 꺼진다. 꺼진 훅은 없는 훅이다.
 */
const IGNORED = [
  /^AppData\//i,                 // Windows 사용자 데이터·임시
  /^\.(claude|codex)\//,         // 도구 자신의 상태
  /(^|\/)(node_modules|__pycache__|\.git|\.venv|venv|dist|build|coverage)\//,
  /(^|\/)(Temp|tmp|temp)\//,
];

export function isIgnoredPath(root, file) {
  const r = path.relative(root, path.resolve(file)).split(path.sep).join("/");
  if (r === "JOURNAL.md" || r.startsWith(".journal/") || r.startsWith("../")) return true;
  return IGNORED.some(re => re.test(r));
}

const TEMPLATE = (name) => `# JOURNAL — ${name}

세션이 끊겨도 남는 기록이다. 요약하지 말고 기록하라.
완료된 \`지금\` 항목은 \`.journal/done-YYYY-MM.md\` 로 이관된다. \`확정\`과 \`폐기\`는 이관하지 않는다.

## 지금

<!-- 진행 중인 것만. 끝나면 - [x] 로 표시하면 이관된다. -->

## 확정

<!-- 검증된 사실·결정과 **어떻게 확인했는지**. 이게 있어야 다음 세션이 재검증하지 않는다. -->

## 폐기

<!-- 시도했고 안 된 것과 이유. 이게 있어야 다음 세션이 같은 길을 다시 가지 않는다. -->
`;

// ---- 섹션 파싱 --------------------------------------------------------------
// 코드 펜스 안의 '## ' 는 제목이 아니다. MODULE_MAP 파서에서 같은 것에 물렸다.
function parse(text) {
  const lines = text.split(/\r?\n/);
  const out = { head: [], sec: new Map(), order: [] };
  let cur = null, fence = false;
  for (const l of lines) {
    if (/^\s*(```|~~~)/.test(l)) fence = !fence;
    const m = fence ? null : l.match(/^##\s+(.+?)\s*$/);
    if (m) { cur = m[1]; out.sec.set(cur, []); out.order.push(cur); continue; }
    (cur === null ? out.head : out.sec.get(cur)).push(l);
  }
  return out;
}

function render(p) {
  const parts = [p.head.join("\n").replace(/\s+$/, "")];
  for (const t of p.order) parts.push("## " + t + "\n" + p.sec.get(t).join("\n").replace(/\s+$/, ""));
  return parts.join("\n\n") + "\n";
}

export function readJournal(P) {
  try { return fs.readFileSync(P.journal, "utf8"); } catch { return null; }
}

// ---- 흔적 -------------------------------------------------------------------
export function trace(P, file, action, session) {
  try {
    fs.mkdirSync(path.dirname(P.trace), { recursive: true });
    ensureIgnore(P.arch);
    const rel = path.relative(P.root, path.resolve(file)).split(path.sep).join("/");
    fs.appendFileSync(P.trace, JSON.stringify({ t: Date.now(), s: session || null, f: rel, a: action || "edit" }) + "\n", "utf8");
    // 무한히 자라지 않게 자른다. 오래된 흔적은 이미 저널에 반영됐거나 무의미하다.
    const lines = fs.readFileSync(P.trace, "utf8").split("\n").filter(Boolean);
    if (lines.length > TRACE_KEEP * 1.5) {
      fs.writeFileSync(P.trace, lines.slice(-TRACE_KEEP).join("\n") + "\n", "utf8");
    }
  } catch { /* 흔적 실패가 도구 사용을 막으면 안 된다 */ }
}

export function readTrace(P) {
  try {
    return fs.readFileSync(P.trace, "utf8").split("\n").filter(Boolean)
      .map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  } catch { return []; }
}

/**
 * 저널이 마지막으로 손질된 이후 쌓인 흔적. 이것이 '미기록 변경'이다.
 *
 * 무시 규칙을 **읽을 때 한 번 더** 건다. 쓸 때 이미 거르는데도 그러는 이유는,
 * 낡은 사본이 거르지 않고 쓴 흔적이 남아 있을 수 있어서다. 실제로 그랬다 —
 * `~/.claude/skills/` 사본을 고쳐도 같은 이름의 마켓플레이스 플러그인이 우선권을 가져
 * 그쪽 낡은 캐시가 돌았고, 임시 파일 29건이 쌓여 종료가 막혔다. 전부 무시 대상이었다.
 *
 * 정확성을 캐시 신선도에 맡기지 않는다. 거르는 쪽이 싸고 되돌릴 것도 없다.
 */
export function unrecorded(P) {
  let since = 0;
  try { since = fs.statSync(P.journal).mtimeMs; } catch { /* 저널 없음 → 전부 미기록 */ }
  const rows = readTrace(P)
    .filter(r => r.t > since)
    .filter(r => !isIgnoredPath(P.root, path.resolve(P.root, r.f)));
  const files = [...new Set(rows.map(r => r.f))];
  return { count: files.length, files, rows };
}

// ---- 완료 이관 ---------------------------------------------------------------
/**
 * `- [x]` 로 표시된 활성 항목을 월별 아카이브로 옮긴다.
 *
 * 아카이브를 **먼저** 쓰고, 디스크에 있는 걸 확인한 뒤에 활성에서 지운다.
 * 순서를 뒤집으면 중간에 죽었을 때 기록이 사라진다. 백업도 함께 남긴다 —
 * 이 도구가 유일하게 사용자 파일을 자동으로 고치는 지점이라서 되돌릴 수 있어야 한다.
 */
export function sweep(P) {
  // 연결 작업 폴더(git worktree, .git 이 파일)는 메인 저널의 사본이다. 여기서 이관하면 메인과 갈라진
  // 변경이 작업 폴더에 남아 병합·범위 검사를 깨뜨린다. 이관은 메인 저장소에서만 한다.
  if (isLinkedWorktree(P.root)) return { moved: 0, reason: "연결 작업 폴더 — 이관은 메인에서만" };
  const text = readJournal(P);
  if (text == null) return { moved: 0, reason: "저널 없음" };
  const p = parse(text);
  const act = p.sec.get("지금");
  if (!act) return { moved: 0, reason: "지금 섹션 없음" };

  const keep = [], move = [];
  let taking = false;
  for (const l of act) {
    if (/^\s*-\s*\[[ xX]\]/.test(l)) taking = /^\s*-\s*\[[xX]\]/.test(l);
    else if (taking && !/^\s{2,}\S/.test(l)) taking = false;   // 들여쓴 이어짐만 딸려간다
    (taking ? move : keep).push(l);
  }
  const items = move.filter(l => l.trim()).length;
  if (!items) return { moved: 0, reason: "완료 표시 없음" };

  const now = new Date();
  const ym = now.toISOString().slice(0, 7);
  const ymd = now.toISOString().slice(0, 10);
  const dest = path.join(P.arch, `done-${ym}.md`);
  fs.mkdirSync(P.arch, { recursive: true });
  ensureIgnore(P.arch);
  const header = fs.existsSync(dest) ? "" : `# 완료 — ${ym}\n\n지금 섹션에서 이관된 항목이다. 원문 그대로 옮긴다.\n`;
  fs.appendFileSync(dest, `${header}\n## ${ymd}\n\n${move.join("\n").trim()}\n`, "utf8");
  fs.readFileSync(dest, "utf8");                       // 디스크에 있는지 확인하고 나서 지운다

  fs.writeFileSync(path.join(P.arch, "JOURNAL.bak.md"), text, "utf8");
  p.sec.set("지금", keep);
  fs.writeFileSync(P.journal, render(p), "utf8");
  return { moved: items, dest, reason: null };
}

// ---- 항목 파싱 ---------------------------------------------------------------
/**
 * 섹션 본문을 항목 단위로 나눈다. `- ` 로 시작하는 줄이 항목의 시작이고,
 * 들여쓴 줄은 그 항목의 이어짐이다.
 */
export function parseEntries(lines) {
  const out = [];
  for (const l of lines || []) {
    if (!l.trim() || /^\s*<!--/.test(l)) continue;
    if (/^\s*-\s/.test(l)) out.push({ head: l.trim(), body: [l] });
    else if (out.length) out[out.length - 1].body.push(l);
  }
  return out.map((e, i) => ({ ...e, n: i + 1, text: e.body.join("\n") }));
}

/**
 * 색인에 넣을 한 줄. 주장만 남기고 근거는 뗀다 — 근거는 `show` 로 펼치면 된다.
 *
 * 항목은 대개 `- **주장** · 근거 · 날짜` 꼴이라 굵은 부분이 곧 주장이다.
 * 굵게 쓰지 않은 항목은 첫 ` · ` 앞까지 자른다.
 */
function headline(head, max = 100) {
  let s = head.replace(/^\s*-\s*(\[[ xX]\]\s*)?/, "").trim();
  const bold = s.match(/^\*\*(.+?)\*\*/);
  if (bold) s = bold[1];
  else {
    s = s.replace(/\*\*/g, "");
    const dot = s.indexOf(" · ");
    if (dot >= 10) s = s.slice(0, dot);
  }
  s = s.replace(/\s+/g, " ").trim();
  return s.length > max ? s.slice(0, max - 1) + "…" : s;
}

// ---- 주입 블록 ---------------------------------------------------------------
/**
 * 세션 시작에 넣을 블록.
 *
 * 예전에는 세 섹션을 이어 붙이고 상한에서 통째로 잘랐다. 그러면 마지막에 오는 `폐기` 가
 * 통째로 사라진다 — 실제로 저널 14,900자가 4,046자로 잘리면서 `폐기` 가 한 줄도 안 갔다.
 * 재시도를 막으려고 만든 섹션이 도달을 못 하면 그 절반은 죽은 것이다.
 *
 * 그래서 두 가지를 바꿨다. 섹션마다 예산을 따로 주어 뒤쪽이 굶지 않게 하고, 예산을 넘는
 * 섹션은 **주장만 색인으로** 넣는다. 근거가 필요하면 `show` 로 펼친다.
 * 색인 한 줄이 100자 남짓이라 항목 30개도 3천 자 안에 들어간다.
 *
 * `지금` 은 색인하지 않는다. 진행 중인 작업은 전문이 곧 작업 상태라서 요약하면 쓸모가 없다.
 */
export function contextBlock(P) {
  const text = readJournal(P);
  if (text == null) return null;
  const p = parse(text);
  const sec = Object.fromEntries(SECTIONS.map(n => [n, parseEntries(p.sec.get(n))]));
  if (!SECTIONS.some(n => sec[n].length)) return null;

  const out = [];
  let used = 0;

  // 지금 — 전문. 넘치면 앞에서부터 담고 나머지는 건수만 알린다.
  if (sec["지금"].length) {
    out.push("## 지금");
    let shown = 0;
    for (const e of sec["지금"]) {
      if (used + e.text.length > NOW_MAX && shown) break;
      out.push(e.text);
      used += e.text.length + 1;
      shown++;
    }
    const rest = sec["지금"].length - shown;
    if (rest > 0) out.push(`  … 외 ${rest}건 (journal.mjs show 지금)`);
  }

  // 확정·폐기 — 남은 예산을 반씩 나누되 각각 최소치를 보장한다.
  const rest = SECTIONS.filter(n => n !== "지금" && sec[n].length);
  const room = Math.max(CTX_MAX - used, MIN_SECTION * rest.length);
  const per = Math.max(MIN_SECTION, Math.floor(room / Math.max(rest.length, 1)));

  for (const name of rest) {
    const entries = sec[name];
    const full = entries.map(e => e.text).join("\n");
    out.push("");
    if (full.length <= per) {                       // 예산 안에 들어가면 근거째로 넣는다
      out.push(`## ${name} (${entries.length}건)`, full);
      used += full.length;
      continue;
    }
    out.push(`## ${name} (${entries.length}건) — 근거는 journal.mjs show ${name}-<번호>`);
    let spent = 0, shown = 0;
    for (const e of entries) {
      const line = `  ${name}-${e.n}  ${headline(e.head)}`;
      if (spent + line.length > per && shown) break;
      out.push(line);
      spent += line.length + 1;
      shown++;
    }
    if (entries.length > shown) out.push(`  … 외 ${entries.length - shown}건 (show ${name})`);
    used += spent;
  }

  const u = unrecorded(P);
  const tail = u.count
    ? `\n\n미기록 변경 ${u.count}건: ${u.files.slice(0, 10).join(", ")}${u.count > 10 ? " 외" : ""}`
    : "";
  const meta = readBotMeta(P.root);
  const botTag = meta ? ` [${formatBotDisplay(P.root)}]` : "";
  return `[project-journal]${botTag} ${path.join(P.root, "JOURNAL.md")}\n지난 세션의 기록이다. 확정된 것은 다시 검증하지 말고, 폐기된 길은 다시 가지 마라.\n\n${out.join("\n")}${tail}`;
}

/**
 * 색인에서 고른 항목의 전문을 돌려준다.
 *
 *   show 확정          섹션 전체
 *   show 확정-3        3번 항목
 *   show 확정-1,4,7    여러 개
 *   show all           저널 전문
 */
export function showEntries(P, sel) {
  const text = readJournal(P);
  if (text == null) return "저널이 없다.";
  if (!sel || sel === "all") return text;
  const p = parse(text);
  const m = String(sel).match(/^([^\-]+)(?:-(.+))?$/);
  const name = m && m[1].trim();
  if (!name || !SECTIONS.includes(name)) return `섹션 이름이 아니다: ${sel} (${SECTIONS.join(" / ")})`;
  const entries = parseEntries(p.sec.get(name));
  if (!entries.length) return `${name} 섹션이 비어 있다.`;
  if (!m[2]) return `## ${name}\n` + entries.map(e => e.text).join("\n");
  const want = new Set(m[2].split(",").map(x => Number(x.trim())).filter(Boolean));
  const hit = entries.filter(e => want.has(e.n));
  if (!hit.length) return `${name} 에 ${m[2]} 번 항목이 없다 (1~${entries.length}).`;
  return hit.map(e => e.text).join("\n");
}

// ---- CLI --------------------------------------------------------------------
const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]).endsWith("journal.mjs");
if (invokedDirectly) {
  const [cmd = "status", ...rest] = process.argv.slice(2);
  const P = paths(findRoot());

  if (cmd === "init") {
    if (fs.existsSync(P.journal)) { console.log(`이미 있다: ${P.journal}`); process.exit(0); }
    fs.writeFileSync(P.journal, TEMPLATE(formatBotDisplay(P.root)), "utf8");
    console.log(`생성: ${P.journal}`);
  } else if (cmd === "status") {
    const text = readJournal(P);
    if (text == null) { console.log(`저널 없음. 만들려면: node ${process.argv[1]} init  (루트: ${P.root})`); process.exit(0); }
    const p = parse(text);
    for (const s of SECTIONS) {
      const n = (p.sec.get(s) || []).filter(l => l.trim() && !/^\s*<!--/.test(l)).length;
      console.log(`  ${s}  ${n}줄`);
    }
    const u = unrecorded(P);
    console.log(u.count ? `\n미기록 변경 ${u.count}건 (임계 ${STALE_AT}):\n  ${u.files.slice(0, 15).join("\n  ")}` : "\n미기록 변경 없음.");
  } else if (cmd === "sweep") {
    const r = sweep(P);
    console.log(r.moved ? `이관 ${r.moved}건 → ${r.dest}` : `이관 없음 (${r.reason})`);
  } else if (cmd === "check") {
    const u = unrecorded(P);
    if (readJournal(P) == null) { console.log(`저널 없음: ${P.root}`); process.exit(1); }
    if (u.count >= STALE_AT) { console.log(`기록이 뒤처졌다. 미기록 ${u.count}건:\n  ${u.files.slice(0, 15).join("\n  ")}`); process.exit(1); }
    console.log(`최신 (미기록 ${u.count}건).`);
  } else if (cmd === "show") {
    console.log(showEntries(P, rest[0]));
  } else if (cmd === "context") {
    const b = contextBlock(P);
    console.log(b || "(없음)");
  } else if (cmd === "trace") {
    trace(P, rest[0] || "", rest[1], rest[2]);
  } else if (cmd === "checklist") {
    runChecklistAsync(rest, { cwd: process.cwd() }).then((code) => { process.exitCode = code; });
  } else {
    console.error("명령: init | status | sweep | check | context | show | trace | checklist");
    process.exit(2);
  }
}
