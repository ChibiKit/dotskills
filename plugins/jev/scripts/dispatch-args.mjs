/** dispatch-args — 작업을 띄우는 명령줄에서 모델·effort 를 읽고, 산정 기록과 견준다. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export function readInheritedClaudeModel(home = os.homedir()) {
  if (process.env.CLAUDE_MODEL) return process.env.CLAUDE_MODEL.trim();
  try {
    const p = path.join(home, ".claude", "settings.json");
    if (fs.existsSync(p)) {
      const j = JSON.parse(fs.readFileSync(p, "utf8"));
      if (typeof j.model === "string" && j.model.trim()) return j.model.trim();
    }
  } catch { /* 무시 */ }
  return null;
}

export function readInheritedCodexDefaults(home = os.homedir()) {
  const out = { model: null, effort: null };
  try {
    const p = path.join(home, ".codex", "config.toml");
    if (!fs.existsSync(p)) return out;
    const txt = fs.readFileSync(p, "utf8");
    const m = /^\s*model\s*=\s*"([^"]+)"/m.exec(txt);
    if (m) out.model = m[1];
    const e = /^\s*model_reasoning_effort\s*=\s*"([^"]+)"/m.exec(txt);
    if (e) out.effort = e[1];
  } catch { /* 무시 */ }
  return out;
}

const CLAUDE_RANK = { fable: 40, opus: 30, sonnet: 20, haiku: 10 };

function parseClaudeRankAndVer(name) {
  const s = String(name || "").toLowerCase();
  const m = /\b(?:claude-)?(fable|opus|sonnet|haiku)(?:-(\d+(?:[.-]\d+)*))?/.exec(s);
  if (!m) return null;
  const rank = CLAUDE_RANK[m[1]] ?? 0;
  const ver = m[2] ? m[2].replace(/-/g, ".").split(".").map(n => Number(n) || 0) : null;
  return { rank, ver };
}

function cmpVerArr(a, b) {
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const d = (a[i] || 0) - (b[i] || 0);
    if (d !== 0) return d;
  }
  return 0;
}

export function modelMatches(actual, expected) {
  if (!expected) return true;
  if (!actual) return false;
  // "opus[1m]" 의 대괄호는 컨텍스트 크기 표시라 모델 비교에서 뺀다.
  const a = String(actual).toLowerCase().replace(/\[[^\]]*\]$/, "");
  const e = String(expected).toLowerCase().replace(/\[[^\]]*\]$/, "");
  if (!a) return false;
  if (a === e || a.includes(e) || e.includes(a)) return true;
  // 산정 등급 이상 상위 Claude 모델(예: opus → claude-fable-5-2, 또는 같은 계열 상위 버전)은 허용한다.
  const ca = parseClaudeRankAndVer(a);
  const ce = parseClaudeRankAndVer(e);
  if (ca && ce) {
    if (ca.rank > ce.rank) return true;
    if (ca.rank === ce.rank && ca.ver && ce.ver && cmpVerArr(ca.ver, ce.ver) >= 0) return true;
  }
  return false;
}

export function isDispatchCommand(cmd) {
  const s = String(cmd || "");
  return (
    /\bcodex\s+exec\b/i.test(s) ||
    /\borca\s+orchestration\s+worker-start\b/i.test(s) ||
    /\b(?:dual-track|dt)\s+start\b/i.test(s)
  );
}

/** 명령줄을 셸처럼 낱말로 나눈다(따옴표·역슬래시 처리). 따옴표가 닫히지 않으면 closed 가 false 다. */
export function shellWords(cmd) {
  const words = [];
  let word = null, quote = "";
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i];
    if (quote) {
      if (c === quote) quote = "";
      else if (c === "\\" && quote === '"' && /["\\]/.test(cmd[i + 1] ?? "")) word += cmd[++i];
      else word += c;
    } else if (c === '"' || c === "'") {
      quote = c;
      word ??= "";
    } else if (/\s/.test(c)) {
      if (word !== null) words.push(word);
      word = null;
    } else if (c === "\\" && /["'\\\s]/.test(cmd[i + 1] ?? "")) {
      const next = cmd[++i];
      if (next !== "\n") word = (word ?? "") + next;   // 역슬래시 줄바꿈은 줄 잇기다
    } else word = (word ?? "") + c;
  }
  if (word !== null) words.push(word);
  return { words, closed: !quote };
}

/** 낱말 목록에서 옵션 값을 모두 찾는다("--x v" 와 "--x=v"). 값이 없으면 빈 문자열이다. */
export function optionValues(words, name) {
  return words.flatMap((w, i) => w === name ? [words[i + 1] ?? ""] : w.startsWith(`${name}=`) ? [w.slice(name.length + 1)] : []);
}

export function parseShellModelArgs(cmd) {
  const s = String(cmd || "");
  const m = /(?:^|\s)(?:--model|-m)(?:=|\s+)["']?([^\s"']+)["']?/.exec(s);
  const e = /(?:^|\s)(?:--effort|model_reasoning_effort)(?:=|\s+)["']?([^\s"']+)["']?/.exec(s);
  const a = /(?:^|\s)--agent(?:=|\s+)["']?([^\s"']+)["']?/.exec(s);
  return { model: m ? m[1] : null, effort: e ? e[1] : null, agent: a ? a[1].toLowerCase() : null };
}

const EFFORT_RANK = { low: 1, medium: 2, high: 3, xhigh: 4, max: 5 };

export function effortMatches(actual, expected, tier) {
  if (!expected || !actual) return true;
  const a = String(actual).trim().toLowerCase();
  const e = String(expected).trim().toLowerCase();
  if (a === e) return true;
  // 보안검수(security-audit)는 기본 high 이상(xhigh/max) 명시 상향을 허용한다.
  if (tier === "security-audit" && EFFORT_RANK[a] && EFFORT_RANK[e]) {
    return EFFORT_RANK[a] >= EFFORT_RANK[e];
  }
  return false;
}
