/**
 * checklist — 저장소 루트의 CHECKLIST.md 관리 (journal.mjs checklist ... 로 부른다).
 *
 * 형식 계약(plugins/session-workflow/lib/checklist.mjs 와 같다):
 *   - [ ] E01 제목 — mode: parallel, after: A01+B02, owner: codex, evidence: ..., blocked: ..., jev: parallel 0.82
 *   상태: ' ' 할 일, '~' 진행 중, 'x' 완료, '!' 막힘. 항목이 아닌 줄은 그대로 둔다. 섹션은 `## ` 제목.
 *
 * 쓰기는 모두 잠금(CHECKLIST.md.lock, 10분 지나면 낡은 잠금) 안에서 읽고-고치고-쓰며,
 * 고유한 임시 파일에 쓴 뒤 rename 으로 바꿔 끼운다. 줄 끝(CRLF/LF)과 BOM 을 지킨다.
 *
 * triage 는 Jev(plugins/jev/scripts/jev.mjs)에 묻는다. 이름 끝이 Async 인 함수는 이 프로세스 안에서 ask 를 부르고,
 * jevChoice·triage·runChecklist 는 jev.mjs choice 를 띄워 기다린 뒤 값을 바로 돌려준다(동기). 확신 0.5 미만이면 아무것도 쓰지 않는다.
 * Jev 를 못 쓰면(답할 백엔드 없음·강등 응답·스크립트 없음) 알리고 아무것도 바꾸지 않는다. 추측하지 않는다.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

// ---- 파서 (plugins/session-workflow/lib/checklist.mjs 와 같은 코드) ------------------------------------------
export const ITEM_RE = /^- \[( |~|x|!)\] ([A-Z][A-Z0-9]*\d+(?:[a-z][a-z0-9]*)?) (.+?)(?: — (.+))?$/;
export const STATUS = { " ": "todo", "~": "doing", "x": "done", "!": "blocked" };

/** `key: value, key: value` → [[key, value], ...]. 키 꼴이 아닌 조각은 앞 값에 붙인다. 첫 조각부터 아니면 null. */
export function parseAttrs(s) {
  const out = [];
  for (const piece of String(s).split(", ")) {
    const m = piece.match(/^([a-z][a-z0-9_-]*):(?: (.*))?$/);
    if (m) out.push([m[1], m[2] ?? ""]);
    else if (out.length) out[out.length - 1][1] += ", " + piece;
    else return null;
  }
  return out;
}

export function parseChecklist(text) {
  let src = String(text ?? "");
  const bom = src.charCodeAt(0) === 0xfeff;
  if (bom) src = src.slice(1);
  const eol = src.includes("\r\n") ? "\r\n" : "\n";
  const lines = src.split(/\r?\n/);
  const out = { bom, eol, lines, title: null, goal: null, updated: null, sections: [], items: [] };
  let section = null, fence = false;
  lines.forEach((line, index) => {
    if (/^\s*(```|~~~)/.test(line)) { fence = !fence; return; }
    if (fence) return;
    let m;
    if ((m = line.match(/^## +(.+?)\s*$/))) { section = { name: m[1], index, items: [] }; out.sections.push(section); return; }
    if (!section && out.title === null && (m = line.match(/^# +(.+?)\s*$/))) { out.title = m[1]; return; }
    if (!section && out.goal === null && (m = line.match(/^목표:\s*(.*?)\s*$/))) { out.goal = m[1]; return; }
    if (!section && out.updated === null && (m = line.match(/^갱신:\s*(.*?)\s*$/))) { out.updated = m[1]; return; }
    if (!(m = line.match(ITEM_RE))) return;
    let title = m[3], pairs = [];
    if (m[4] !== undefined) {
      const a = parseAttrs(m[4]);
      const cut = a ? -1 : m[4].lastIndexOf(" — ");                   // 제목에 ' — ' 가 든 경우: 마지막 구분자 뒤를 본다
      const b = cut === -1 ? null : parseAttrs(m[4].slice(cut + 3));
      if (a) pairs = a;
      else if (b) { pairs = b; title = `${m[3]} — ${m[4].slice(0, cut)}`; }
      else title = `${m[3]} — ${m[4]}`;
    }
    const attrs = Object.fromEntries(pairs);
    const after = attrs.after ? attrs.after.split("+").map(s => s.trim()).filter(Boolean) : [];
    const item = { index, mark: m[1], status: STATUS[m[1]], id: m[2], title, attrs, after, section: section ? section.name : null };
    out.items.push(item);
    if (section) section.items.push(item);
  });
  return out;
}

/** 진행 상황: 상태별 묶음과 '다음 실행 가능'(할 일 중 after 가 모두 완료인 것). 모르는 id 는 완료로 치지 않는다. */
export function analyze(parsed) {
  const byId = new Map();
  for (const it of parsed.items) if (!byId.has(it.id)) byId.set(it.id, it);
  const isDone = id => byId.get(id)?.status === "done";
  const of = s => parsed.items.filter(it => it.status === s);
  // 급한 순 정렬(고정 순서 아님): urgency(P0~P3, 없으면 P2) → 이 항목을 after 로 기다리는 미완료 항목 수(많을수록 먼저) → 파일 순서.
  // 막혀 기다린 시간은 항목에 시작·막힘 시각 기록이 없어 키에 넣지 않는다.
  const waiters = new Map();
  for (const it of parsed.items) if (it.status !== "done") for (const id of new Set(it.after)) waiters.set(id, (waiters.get(id) || 0) + 1);
  for (const it of parsed.items) { it.urgency = urgencyOf(it); it.waiters = waiters.get(it.id) || 0; }
  const byRank = (x, y) => x.urgency - y.urgency || y.waiters - x.waiters || x.index - y.index;
  const ready = parsed.items.filter(it => it.status === "todo" && it.after.every(isDone)).sort(byRank);   // 새로 시작할 후보만: [ ] 중 선행이 모두 완료. [~] 진행 중은 resume 으로 따로, [!] 막힘은 뺀다
  return {
    byId,
    total: parsed.items.length,
    todo: of("todo"), doing: of("doing"), done: of("done"), blocked: of("blocked"),
    actionable: ready.filter(it => it.status === "todo"),   // 시작 안 한 것만(병렬 점검 등이 쓴다)
    next: ready,                                           // 사람에게 보이는 '다음 실행 가능'(새로 시작할 [ ] 후보, 급한 순)
    resume: of("doing").sort(byRank),                      // '진행 중(이어서)': [~] 항목(같은 정렬 규칙, 새 후보와 섞지 않는다)
  };
}

/** `urgency: P0~P3` → 0~3 (P0 이 가장 급함). 없거나 모르는 값이면 P2. */
export function urgencyOf(it) {
  const m = String((it.attrs && it.attrs.urgency) || "").trim().toUpperCase().match(/^P([0-3])$/);
  return m ? Number(m[1]) : 2;
}

/** 다음 실행 가능 항목 뒤에 붙이는 짧은 표기: `P0 · 기다림 3`. */
export function rankTag(it) {
  return `P${it.urgency ?? urgencyOf(it)} · 기다림 ${it.waiters ?? 0}`;
}
// ---- kind (ds04 뼈대: 동작은 dual-track 과제 ds04 에서 구현한다) ------------------------------------------
/** 항목 종류 여덟 개(소문자 고정). */
export const KINDS = ["feature", "copy", "qa", "release", "desktop", "rust", "infra", "small"];

/** 항목 → { kind, warning }. 속성에 kind 가 없으면 { small, "kind-missing" }, 여덟 값이 아니면 { small, "kind-invalid" }. 구현 전에는 던진다. */
export function kindOf(item) {
  if (!Object.hasOwn(item.attrs || {}, "kind")) return { kind: "small", warning: "kind-missing" };
  const kind = String(item.attrs.kind).trim().toLowerCase();
  return KINDS.includes(kind) ? { kind, warning: null } : { kind: "small", warning: "kind-invalid" };
}
// ---- 파서 끝 --------------------------------------------------------------------------------------

const clip = (s, n = 60) => (s.length > n ? s.slice(0, n - 1) + "…" : s);
const MODE_KO = { parallel: "병렬", solo: "단독" };
const MARK = { todo: " ", doing: "~", done: "x", blocked: "!" };
const STALE_MS = 10 * 60 * 1000;

/** 훅용 짧은 요약: 건수, 진행 중, 막힘, 다음 실행 가능 3개. */
export function summary(text) {
  const p = parseChecklist(text);
  const a = analyze(p);
  const lines = [];
  if (p.goal) lines.push(`목표: ${clip(p.goal, 100)}`);
  lines.push(`전체 ${a.total} · 완료 ${a.done.length} · 진행 중 ${a.doing.length} · 막힘 ${a.blocked.length} · 할 일 ${a.todo.length}` +
    (p.updated ? ` (갱신 ${p.updated})` : ""));
  const inline = (items, extra) => {
    const shown = items.slice(0, 3).map(it => `${it.id} ${clip(it.title, 40)}${extra(it)}`);
    return shown.join(" · ") + (items.length > 3 ? ` 외 ${items.length - 3}건` : "");
  };
  if (a.resume.length) lines.push("진행 중(이어서): " + inline(a.resume, it => (it.attrs.owner ? `(${it.attrs.owner})` : "")));
  if (a.blocked.length) lines.push("막힘: " + inline(a.blocked, it => (it.attrs.blocked ? `(${clip(it.attrs.blocked, 40)})` : "")));
  if (!a.next.length) lines.push("다음 실행 가능: 없음");
  else {
    lines.push(`다음 실행 가능 (${a.next.length}):`);
    for (const it of a.next.slice(0, 3)) lines.push(`- ${it.id} ${clip(it.title)} [${MODE_KO[it.attrs.mode] || "모드 미정"}] ${rankTag(it)}`);
  }
  return lines.join("\n");
}

/** CHECKLIST.md 가 있는 git 저장소 루트(.git 디렉터리 또는 파일). 없으면 null. */
export function findGitRoot(start) {
  if (typeof start !== "string" || !start) return null;
  let d = path.resolve(start);
  for (;;) {
    const marker = path.join(d, ".git");
    try {
      if (fs.existsSync(path.join(marker, "HEAD")) || fs.statSync(marker, { throwIfNoEntry: false })?.isFile()) return d;
    } catch { return null; }
    const up = path.dirname(d);
    if (up === d) return null;
    d = up;
  }
}

/** 훅용 블록. CHECKLIST.md 가 없으면 null. 던지지 않는다. */
export function checklistBlock(cwd) {
  try {
    const root = findGitRoot(cwd);
    if (!root) return null;
    const file = path.join(root, "CHECKLIST.md");
    let text;
    try { text = fs.readFileSync(file, "utf8"); } catch { return null; }
    return `[project-journal] 체크리스트 ${file}\n${summary(text)}`;
  } catch {
    return null;
  }
}

// ---- 쓰기 ---------------------------------------------------------------------------------------
export function renderItem(it) {
  const attrs = Object.entries(it.attrs).filter(([, v]) => v !== undefined && v !== null);
  return `- [${MARK[it.status]}] ${it.id} ${it.title}` + (attrs.length ? " — " + attrs.map(([k, v]) => `${k}: ${v}`).join(", ") : "");
}

export function serialize(p) {
  return (p.bom ? "﻿" : "") + p.lines.join(p.eol);
}

function stamp(d = new Date()) {
  const z = n => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())} ${z(d.getHours())}:${z(d.getMinutes())}`;
}

/** `갱신:` 줄을 지금 시각으로. 없으면 목표 줄(없으면 제목 줄) 아래에 넣는다. 둘 다 없으면 넣지 않는다. */
function touch(lines) {
  const first = lines.findIndex(l => /^## /.test(l));
  const head = first === -1 ? lines.length : first;
  const val = `갱신: ${stamp()}`;
  for (let i = 0; i < head; i++) if (/^갱신:/.test(lines[i])) { lines[i] = val; return; }
  let at = -1;
  for (let i = 0; i < head; i++) if (/^목표:/.test(lines[i])) { at = i; break; }
  if (at === -1) for (let i = 0; i < head; i++) if (/^# /.test(lines[i])) { at = i; break; }
  if (at !== -1) lines.splice(at + 1, 0, val);
}

const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** CHECKLIST.md.lock 을 잡고 fn 을 돌린다. 10분 넘은 잠금은 낡은 것으로 보고 치운다. */
export function withLock(file, fn) {
  const lock = file + ".lock";
  const wait = Number(process.env.JOURNAL_CHECKLIST_LOCK_WAIT_MS || 20000);
  const t0 = Date.now();
  for (;;) {
    try {
      const fd = fs.openSync(lock, "wx");
      try { fs.writeSync(fd, JSON.stringify({ pid: process.pid, host: os.hostname(), at: new Date().toISOString() })); } finally { fs.closeSync(fd); }
      break;
    } catch (e) {
      if (e.code !== "EEXIST" && e.code !== "EPERM" && e.code !== "EACCES") throw e;
      let st = null;
      try { st = fs.statSync(lock); } catch { continue; }          // 방금 풀렸다
      if (Date.now() - st.mtimeMs > STALE_MS) {
        // 옮겨서 지운다 — 동시에 낡았다고 본 쪽 중 하나만 옮기는 데 성공한다.
        const moved = `${lock}.stale-${process.pid}-${Math.random().toString(36).slice(2)}`;
        try { fs.renameSync(lock, moved); fs.rmSync(moved, { force: true }); } catch { /* 다른 쪽이 먼저 치웠다 */ }
        continue;
      }
      if (Date.now() - t0 > wait) throw new Error(`잠금을 얻지 못했다: ${lock} (다른 작업이 쓰는 중이거나 남은 잠금. 10분 지나면 낡은 잠금으로 본다)`);
      sleep(40 + Math.floor(Math.random() * 80));
    }
  }
  try { return fn(); } finally { try { fs.rmSync(lock, { force: true }); } catch { /* 지우지 못한 잠금은 10분 뒤 낡은 것이 된다 */ } }
}

/** 고유한 임시 이름에 쓰고 rename 으로 바꿔 끼운다. Windows 에서 잠깐 열린 파일 때문에 실패하면 다시 해 본다. */
export function atomicWrite(file, text) {
  const tmp = `${file}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`;
  fs.writeFileSync(tmp, text, "utf8");
  for (let i = 0; ; i++) {
    try { fs.renameSync(tmp, file); return; }
    catch (e) {
      if (i >= 40 || !["EPERM", "EBUSY", "EACCES"].includes(e.code)) { try { fs.rmSync(tmp, { force: true }); } catch {} throw e; }
      sleep(50);
    }
  }
}

/** 잠금 안에서 읽고(parse) fn(p) 으로 고치고 쓴다. fn 이 던지면 아무것도 쓰지 않는다. */
export function modify(file, fn) {
  return withLock(file, () => {
    const p = parseChecklist(fs.readFileSync(file, "utf8"));
    const result = fn(p);
    touch(p.lines);
    atomicWrite(file, serialize(p));
    return result;
  });
}

class Refuse extends Error {}

function splitId(id) {
  const m = String(id).match(/^([A-Z][A-Z0-9]*?)(\d+)(?:[a-z][a-z0-9]*)?$/);
  return m ? { prefix: m[1], num: m[2] } : null;
}

function nextId(p, prefix) {
  let max = 0, width = 2;
  for (const it of p.items) {
    const s = splitId(it.id);
    if (s && s.prefix === prefix) { max = Math.max(max, Number(s.num)); width = Math.max(width, s.num.length); }
  }
  return prefix + String(max + 1).padStart(width, "0");
}

function checkTitle(title) {
  if (!title || !title.trim()) throw new Refuse("제목이 비었다.");
  if (/[\r\n]/.test(title)) throw new Refuse("제목에 줄바꿈을 넣을 수 없다.");
  if (title.includes(" — ")) throw new Refuse("제목에 ' — ' 를 넣을 수 없다(속성 구분자).");
}

function checkAfter(p, after, self) {
  const ids = after.split("+").map(s => s.trim()).filter(Boolean);
  const known = new Set(p.items.map(it => it.id));
  const bad = ids.filter(id => !known.has(id) || id === self);
  if (bad.length) throw new Refuse(`after 에 없는 항목(또는 자기 자신): ${bad.join(", ")}`);
  return ids.join("+");
}

function validateKind(kind) {
  const list = KINDS.join("|");
  if (kind == null || !String(kind).trim()) throw new Refuse(`kind 가 필요하다 (--kind ${list})`);
  const normalized = String(kind).trim().toLowerCase();
  if (!KINDS.includes(normalized)) throw new Refuse(`kind 는 ${list} 중 하나: ${kind}`);
  return normalized;
}

export function addItem(p, section, title, { id, mode, after, kind } = {}) {
  kind = validateKind(kind);
  checkTitle(title);
  if (mode && !["parallel", "solo"].includes(mode)) throw new Refuse(`mode 는 parallel 또는 solo: ${mode}`);
  let newId;
  if (id && /^[A-Z][A-Z0-9]*\d+$/.test(id)) {
    if (p.items.some(it => it.id === id)) throw new Refuse(`이미 있는 id: ${id}`);
    newId = id;
  } else if (id) {
    if (!/^[A-Z][A-Z0-9]*$/.test(id) || /\d$/.test(id)) throw new Refuse(`id 꼴이 아니다: ${id} (예: E05 또는 접두사 E)`);
    newId = nextId(p, id);
  } else {
    const sec = p.sections.find(s => s.name === section);
    const last = sec && sec.items.length ? splitId(sec.items[sec.items.length - 1].id) : null;
    newId = nextId(p, last ? last.prefix : "T");
  }
  const attrs = { kind };
  if (mode) attrs.mode = mode;
  if (after) attrs.after = checkAfter(p, after, newId);
  const line = renderItem({ status: "todo", id: newId, title: title.trim(), attrs });
  const sec = p.sections.find(s => s.name === section);
  if (sec) {
    const at = sec.items.length ? sec.items[sec.items.length - 1].index + 1 : sec.index + 1;
    p.lines.splice(at, 0, line);
  } else {
    // 새 섹션은 끝에 붙인다. 마지막 빈 줄(파일 끝 줄바꿈)은 지킨다.
    let end = p.lines.length;
    while (end > 0 && p.lines[end - 1] === "") end--;
    const block = [...(end > 0 ? [""] : []), `## ${section}`, line];
    p.lines.splice(end, 0, ...block);
    if (p.lines[p.lines.length - 1] !== "") p.lines.push("");
  }
  return newId;
}

export function setStatus(p, id, status, { evidence, reason, force } = {}) {
  const it = p.items.find(x => x.id === id);
  if (!it) throw new Refuse(`항목이 없다: ${id}`);
  if (status === "done" && !force) {
    const a = analyze(p);
    const open = it.after.filter(x => a.byId.get(x)?.status !== "done");
    if (open.length) throw new Refuse(`${id} 의 선행 항목이 아직 완료가 아니다: ${open.join(", ")} (무시하려면 --force)`);
  }
  const attrs = { ...it.attrs };
  if (status !== "blocked") delete attrs.blocked;               // 막힘을 풀면 막힘 사유는 남기지 않는다
  if (evidence !== undefined) attrs.evidence = evidence;
  if (status === "blocked") attrs.blocked = reason !== undefined ? reason : (attrs.blocked || "사유 미기재");
  const next = { ...it, status, attrs };
  p.lines[it.index] = renderItem(next);
  return next;
}

// ---- triage (Jev) ---------------------------------------------------------------------------------
const here = path.dirname(fileURLToPath(import.meta.url));

function jevScript() {
  const cands = [
    path.resolve(here, "..", "..", "jev", "scripts", "jev.mjs"),
    path.join(os.homedir(), ".claude", "skills", "jev", "scripts", "jev.mjs"),
  ];
  return cands.find(f => fs.existsSync(f)) || null;
}

const NO_KEY = "키가 없다: TYPESAFE_API_KEY(Jev)·OPENAI_API_KEY(OpenAI Decisions) 둘 다 없다. 다른 키나 로그인된 CLI 로도 답을 받지 못했다";

/** jev.mjs choice 를 따로 띄운다. 결과는 { status, json, text }. */
function runJevCommand(script, instructions, options, state) {
  const args = [script, "choice", instructions, ...Object.entries(options).flatMap(([k, v]) => ["--option", `${k}=${v}`])];
  const r = spawnSync(process.execPath, args, { input: state, encoding: "utf8", timeout: 180000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 });
  if (r.error) return { failed: String(r.error.message || r.error) };
  let json = null;
  try { json = JSON.parse(r.stdout); } catch { /* 부른 쪽이 text 로 알린다 */ }
  return { status: r.status, json, text: r.stderr || r.stdout || "" };
}

/** jev.mjs 를 이 프로세스에 불러 묻는다. status 는 jev choice 의 종료 코드와 같은 뜻이다. */
async function askJev(script, instructions, options, state) {
  let jev;
  try { jev = await import(pathToFileURL(script).href); } catch (e) { return { status: 1, json: null, text: String(e?.message || e) }; }
  // 검사 순서도 jev choice 와 같다: 백엔드 이름 → 질문 → 키 → Decisions 질문 형식 → state.
  const usage = text => ({ status: 2, json: null, text });
  const noKey = status => ({ status, json: { ok: false, error: jev.noKeyMessage() }, text: "" });
  const forced = String(process.env.JEV_BACKEND || "").trim().toLowerCase();
  if (forced && !jev.BACKENDS.includes(forced)) return noKey(2);
  if (!instructions || instructions.startsWith("--")) return usage("지시문이 필요하다.");
  if (Object.keys(options).length < 2) return usage("choice 는 --option key=설명 이 둘 이상 필요하다.");
  const questions = { q: { type: "choice", instructions, criteria: options } }, backend = jev.backend();
  if (!backend) return noKey(3);
  if (backend === "decisions") {
    try { jev.toDecisionsQuestions(questions); } catch (e) { return usage(e.message); }
  }
  if (!String(state ?? "").trim()) return usage("state 가 비었다.");
  const json = await jev.ask({ state, questions });
  return { status: json.ok ? 0 : 1, json, text: "" };
}

const NO_SCRIPT = { unavailable: true, error: "jev.mjs 를 찾지 못했다 (plugins/jev 설치 또는 JOURNAL_JEV_CMD)" };

/** Jev 에 하나를 고르게 한다(백엔드는 jev.mjs 가 고른다: Jev 또는 OpenAI Decisions).
 *  결과: {choice, confidence, backend?, fallback?, notice?} | {unavailable, error} | {error}. */
export function jevChoice(instructions, options, state) {
  const script = process.env.JOURNAL_JEV_CMD || jevScript();
  if (!script || !fs.existsSync(script)) return NO_SCRIPT;
  return readChoice(runJevCommand(script, instructions, options, state), options);
}

/** jevChoice 와 같은 답의 Promise. JOURNAL_JEV_CMD 로 바꿔 끼운 명령이 없으면 프로세스를 띄우지 않는다. */
export async function jevChoiceAsync(instructions, options, state) {
  if (process.env.JOURNAL_JEV_CMD) return jevChoice(instructions, options, state);
  const script = jevScript();
  return script ? readChoice(await askJev(script, instructions, options, state), options) : NO_SCRIPT;
}

function readChoice({ failed, status, json: j, text }, options) {
  if (failed) return { error: failed };
  if (status === 3 || j?.degraded) return { unavailable: true, error: NO_KEY };
  if (j?.formatError) return { error: `jev 답 형식이 맞지 않는다: ${j.error}` };
  if (status !== 0 || !j || !j.ok) return { error: `jev exit ${status}: ${(j && j.error) || text.trim().slice(0, 300)}` };
  const a = j.answers && j.answers.q;
  if (!a || typeof a.choice !== "string" || typeof a.confidence !== "number" || !(a.choice in options)) {
    return { error: `jev 답 형식이 맞지 않는다: ${String(JSON.stringify(j.answers)).slice(0, 300)}` };
  }
  const out = { choice: a.choice, confidence: a.confidence };
  if (j.backend) out.backend = j.backend;
  if (j.fallback) out.fallback = j.fallback;
  if (j.notice) out.notice = j.notice;
  return out;
}

export const MIN_CONF = 0.5;
export const MODE_OPTIONS = { parallel: "다른 항목과 동시에 진행 가능", solo: "자원·파일·순서 충돌로 단독 진행" };

// triage·runChecklist 의 본체는 하나이고 Jev 에 물을 때만 질문(jevChoice 의 인자)을 yield 한다. 답을 동기로 줄지 기다려 줄지는 부르는 쪽이 정한다.
function answerSync(steps) {
  let step = steps.next();
  while (!step.done) step = steps.next(jevChoice(...step.value));
  return step.value;
}
async function answerAsync(steps) {
  let step = steps.next();
  while (!step.done) step = steps.next(await jevChoiceAsync(...step.value));
  return step.value;
}

export const triage = (file, ids, log) => answerSync(triageSteps(file, ids, log));

/** 판정을 모두 받은 뒤에만 쓴다. Jev 를 하나라도 못 부르면 아무것도 쓰지 않는다. */
function* triageSteps(file, ids, log) {
  const text = fs.readFileSync(file, "utf8");
  const p = parseChecklist(text);
  let targets;
  if (ids.length) {
    const missing = ids.filter(id => !p.items.some(it => it.id === id));
    if (missing.length) throw new Refuse(`항목이 없다: ${missing.join(", ")}`);
    targets = ids.map(id => p.items.find(it => it.id === id));
  } else {
    targets = p.items.filter(it => it.status === "todo" && !it.attrs.mode);
  }
  if (!targets.length) { log("triage 할 항목이 없다 (mode 가 없는 할 일 없음)."); return { code: 0, decided: [] }; }

  const whole = serialize(p).replace(/^﻿/, "");
  const decisions = [];
  for (const it of targets) {
    const state = `대상 항목: ${it.id} ${it.title}\n섹션: ${it.section || "(없음)"}\n\n전체 체크리스트:\n${whole}`;
    const mode = yield [
      `Checklist item ${it.id} ("${it.title}"): can it be worked on at the same time as the other items, or must it run alone because of shared resources, files or ordering conflicts?`,
      MODE_OPTIONS, state];
    if (mode.unavailable || mode.error) return jevFail(mode, log);
    const others = p.items.filter(x => x.id !== it.id);
    const opts = Object.fromEntries(others.map(x => [x.id, clip(x.title, 80)]));
    opts.none = "선행 항목 없음";
    const prereq = yield [
      `Checklist item ${it.id} ("${it.title}"): which listed item is the earliest prerequisite that must be finished before it can start? Choose none if it has no prerequisite.`,
      opts, state];
    if (prereq.unavailable || prereq.error) return jevFail(prereq, log);
    decisions.push({ id: it.id, mode, prereq });
  }

  const applied = [];
  if (decisions.some(d => d.mode.fallback || d.prereq.fallback)) log("Jev 크레딧 부족 → Decisions API 로 대신 판단");
  const notice = decisions.map(d => d.mode.notice || d.prereq.notice).find(Boolean);
  if (notice) log(notice);
  const fmt = c => c.confidence.toFixed(2);
  const anyWrite = decisions.some(d => d.mode.confidence >= MIN_CONF || (d.prereq.confidence >= MIN_CONF && d.prereq.choice !== "none"));
  const write = q => {
    for (const d of decisions) {
      const it = q.items.find(x => x.id === d.id);
      if (!it) { log(`${d.id}: 그사이 항목이 사라졌다 — 건너뜀`); continue; }
      const attrs = { ...it.attrs };
      const notes = [];
      if (d.mode.confidence >= MIN_CONF) {
        attrs.mode = d.mode.choice;
        attrs.jev = `${d.mode.choice} ${fmt(d.mode)}`;
        notes.push(`mode: ${d.mode.choice} (${fmt(d.mode)})`);
      } else notes.push(`mode Jev 판정 보류 (${d.mode.choice} ${fmt(d.mode)} < ${MIN_CONF})`);
      if (d.prereq.confidence >= MIN_CONF) {
        if (d.prereq.choice !== "none") {
          const cur = it.after.slice();
          if (!cur.includes(d.prereq.choice)) cur.push(d.prereq.choice);
          attrs.after = cur.join("+");
          notes.push(`after: ${d.prereq.choice} (${fmt(d.prereq)})`);
        } else notes.push(`선행 없음 (${fmt(d.prereq)})`);
      } else notes.push(`after Jev 판정 보류 (${d.prereq.choice} ${fmt(d.prereq)} < ${MIN_CONF})`);
      if (q.lines) q.lines[it.index] = renderItem({ ...it, attrs });
      applied.push(d.id);
      const via = d.mode.backend ? ` [${d.mode.backend}]` : "";
      log(`${d.id}: ${notes.join(" · ")}${via}`);
    }
  };
  if (anyWrite) modify(file, write);
  else write({ items: p.items, lines: null });
  return { code: 0, decided: applied };
}

function jevFail(r, log) {
  if (r.unavailable) log(`Jev 를 쓸 수 없다: ${r.error}. 체크리스트는 바꾸지 않았다. mode·after 는 직접 판단해 근거와 함께 적는다.`);
  else log(`Jev 호출 실패: ${r.error}. 체크리스트는 바꾸지 않았다.`);
  return { code: r.unavailable ? 3 : 1, decided: [] };
}

// ---- show -------------------------------------------------------------------------------------------
export function showText(text, all = false) {
  const p = parseChecklist(text);
  const a = analyze(p);
  const out = [];
  if (p.title) out.push(p.title);
  if (p.goal) out.push(`목표: ${p.goal}`);
  if (p.updated) out.push(`갱신: ${p.updated}`);
  out.push(`전체 ${a.total} · 완료 ${a.done.length} · 진행 중 ${a.doing.length} · 막힘 ${a.blocked.length} · 할 일 ${a.todo.length}`, "");
  const tail = it => {
    const attrs = Object.entries(it.attrs);
    return attrs.length ? " — " + attrs.map(([k, v]) => `${k}: ${v}`).join(", ") : "";
  };
  const groups = p.sections.map(s => ({ name: s.name, items: s.items }));
  const loose = p.items.filter(it => it.section === null);
  if (loose.length) groups.unshift({ name: "(섹션 없음)", items: loose });
  out.push("섹션별:");
  for (const g of groups) {
    const c = s => g.items.filter(it => it.status === s).length;
    out.push(`  ${g.name}  완료 ${c("done")}/${g.items.length} · 진행 중 ${c("doing")} · 막힘 ${c("blocked")} · 할 일 ${c("todo")}`);
    if (all) for (const it of g.items) out.push(`    [${MARK[it.status]}] ${it.id} ${it.title}${tail(it)}`);
  }
  const list = (label, items, fmt) => {
    out.push("", `${label} (${items.length}):`);
    if (!items.length) out.push("  없음");
    for (const it of items) out.push(`  ${it.id} ${it.title}${fmt(it)}`);
  };
  list("진행 중(이어서)", a.resume, it => (it.attrs.owner ? ` (${it.attrs.owner})` : ""));
  list("막힘", a.blocked, it => ` — ${it.attrs.blocked || "사유 미기재"}`);
  list("다음 실행 가능 (급한 순)", a.next, it => ` [${MODE_KO[it.attrs.mode] || "모드 미정"}] ${rankTag(it)}`);
  return out.join("\n");
}

// ---- CLI --------------------------------------------------------------------------------------------
const BOOL = new Set(["all", "force"]);

function parseArgs(argv) {
  const pos = [], flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const k = a.slice(2);
      if (BOOL.has(k)) flags[k] = true;
      else if (i + 1 < argv.length) flags[k] = argv[++i];
      else throw new Refuse(`--${k} 에 값이 필요하다.`);
    } else pos.push(a);
  }
  return { pos, flags };
}

const USAGE = [
  "명령: checklist show [--all]",
  "      checklist add \"<섹션>\" \"<제목>\" --kind <값> [--id X|E05] [--mode parallel|solo] [--after A+B]",
  "      checklist start|done|block|todo <id> [--evidence \"...\"] [--reason \"...\"] [--force]",
  "      checklist triage [<id>...]",
].join("\n");

/** journal.mjs checklist ... 의 본체. 종료 코드를 돌려준다: 0 성공, 1 거절·실패, 2 사용법, 3 Jev 없음. */
export const runChecklist = (argv, options) => answerSync(checklistSteps(argv, options));
/** 같은 일을 하고 종료 코드의 Promise 를 돌려준다. triage 가 프로세스를 띄우지 않는다. */
export const runChecklistAsync = (argv, options) => answerAsync(checklistSteps(argv, options));

function* checklistSteps(argv, { cwd = process.cwd(), log = s => console.log(s), err = s => console.error(s) } = {}) {
  const [sub, ...rest] = argv;
  const root = findGitRoot(cwd);
  const file = root ? path.join(root, "CHECKLIST.md") : null;
  try {
    const { pos, flags } = parseArgs(rest);
    if (!sub) { err(USAGE); return 2; }
    if (!file || !fs.existsSync(file)) {
      err(root ? `CHECKLIST.md 가 없다: ${file}` : `git 저장소가 아니다: ${cwd}`);
      return 1;
    }
    if (sub === "show") { log(showText(fs.readFileSync(file, "utf8"), Boolean(flags.all))); return 0; }
    if (sub === "add") {
      const [section, title] = pos;
      if (!section || !title) { err(USAGE); return 2; }
      validateKind(flags.kind);
      const id = modify(file, p => addItem(p, section, title, { id: flags.id, mode: flags.mode, after: flags.after, kind: flags.kind }));
      log(`추가: ${id} ${title.trim()} (${section})`);
      return 0;
    }
    const STATUS_CMD = { start: "doing", done: "done", block: "blocked", todo: "todo" };
    if (sub in STATUS_CMD) {
      const id = pos[0];
      if (!id) { err(USAGE); return 2; }
      const it = modify(file, p => setStatus(p, id, STATUS_CMD[sub], { evidence: flags.evidence, reason: flags.reason, force: flags.force }));
      const label = { todo: "할 일", doing: "진행 중", done: "완료", blocked: "막힘" }[it.status];
      log(`${id} → ${label}: ${renderItem(it)}`);
      return 0;
    }
    if (sub === "triage") return (yield* triageSteps(file, pos, log)).code;
    err(USAGE);
    return 2;
  } catch (e) {
    if (e instanceof Refuse) { err(`거절: ${e.message}`); return 1; }
    err(`실패: ${e.message || e}`);
    return 1;
  }
}
