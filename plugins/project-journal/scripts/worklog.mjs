#!/usr/bin/env node
/**
 * worklog — Claude Code · Codex · Antigravity(Agy) · OpenCode 가 함께 보는 공통 일간 업무일지.
 *
 * 저장 위치: ${DOTSKILLS_HOME:-~/.dotskills}/worklog/YYYY-MM-DD.md
 * - 내장 자동 메모리 대신 로컬 파일 기반 일지로 날짜별·도구 간 작업 이력을 잇는다.
 * - 프로젝트 내부 상세는 각 프로젝트의 JOURNAL.md / CHECKLIST.md / decision-memory 가 맡고,
 *   worklog 는 "어느 날 어떤 프로젝트와 도구에서 무엇을 했는가"를 한 파일로 모은다.
 *
 * 사용법:
 *   node worklog.mjs build [--date YYYY-MM-DD] [--days 1] [--roots <폴더,폴더>]
 *   node worklog.mjs recent [--days 3]
 *   node worklog.mjs append --text "..." [--agent claude|codex|agy|opencode|grok] [--cwd <dir>] [--date YYYY-MM-DD]
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { formatBotDisplay, readBotMeta } from "./journal.mjs";

const pad = n => String(n).padStart(2, "0");

export function localDateStr(d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** 훑을 폴더: 지금 저장소를 담은 폴더와, 이 PC 설정(state/local.json 의 worklogRoots)에 적은 것. */
export function defaultRoots(home = os.homedir(), cwd = process.cwd()) {
  const roots = [];
  for (let dir = path.resolve(cwd); path.dirname(dir) !== dir; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, ".git"))) { roots.push(path.dirname(dir)); break; }
  }
  try {
    const local = JSON.parse(fs.readFileSync(path.join(path.dirname(worklogDir(home)), "state", "local.json"), "utf8"));
    for (const root of local.worklogRoots ?? []) roots.push(root.startsWith("~/") ? path.join(home, root.slice(2)) : root);
  } catch { /* 설정이 없으면 지금 저장소만 본다 */ }
  return [...new Set(roots.map((root) => path.resolve(root)))];
}

export function worklogDir(home = os.homedir()) {
  const base = process.env.DOTSKILLS_HOME || path.join(home, ".dotskills");
  return path.join(base, "worklog");
}

function sameLocalDate(ms, targetDate) {
  return localDateStr(new Date(ms)) === targetDate;
}

function safeReaddir(dir, opts) {
  try { return fs.readdirSync(dir, opts); } catch { return []; }
}

function readTailLines(file, maxBytes = 8192) {
  try {
    const st = fs.statSync(file);
    const start = Math.max(0, st.size - maxBytes);
    const fd = fs.openSync(file, "r");
    try {
      const buf = Buffer.alloc(st.size - start);
      fs.readSync(fd, buf, 0, buf.length, start);
      return buf.toString("utf8").split(/\r?\n/);
    } finally {
      fs.closeSync(fd);
    }
  } catch { return []; }
}

function collectJournals(roots, targetDate) {
  const items = [];
  for (const r of roots) {
    if (!fs.existsSync(r)) continue;
    for (const e of safeReaddir(r, { withFileTypes: true })) {
      if (!e.isDirectory() || e.name.startsWith(".")) continue;
      const projDir = path.join(r, e.name);
      const jPath = path.join(projDir, "JOURNAL.md");
      try {
        const st = fs.statSync(jPath);
        if (!sameLocalDate(st.mtimeMs, targetDate)) continue;
        const lines = readTailLines(jPath, 4096)
          .map(l => l.trim())
          .filter(l => l && !l.startsWith("#") && !l.startsWith("---"))
          .slice(-4);
        items.push({ project: formatBotDisplay(projDir), path: projDir, lines });
      } catch { /* JOURNAL.md 없음 */ }
    }
  }
  return items;
}

function collectClaudeSessions(home, targetDate) {
  const base = path.join(home, ".claude", "projects");
  const out = [];
  for (const dir of safeReaddir(base, { withFileTypes: true })) {
    if (!dir.isDirectory()) continue;
    const fullDir = path.join(base, dir.name);
    for (const f of safeReaddir(fullDir, { withFileTypes: true })) {
      if (!f.isFile() || !f.name.endsWith(".jsonl")) continue;
      const fp = path.join(fullDir, f.name);
      try {
        const st = fs.statSync(fp);
        if (!sameLocalDate(st.mtimeMs, targetDate)) continue;
        const t = new Date(st.mtimeMs);
        out.push({ time: `${pad(t.getHours())}:${pad(t.getMinutes())}`, project: dir.name, session: f.name.replace(/\.jsonl$/, "") });
      } catch { /* 무시 */ }
    }
  }
  return out.sort((a, b) => a.time.localeCompare(b.time)).slice(0, 20);
}

function collectCodexSessions(home, targetDate) {
  const [y, m, d] = targetDate.split("-");
  const dir = path.join(home, ".codex", "sessions", y, m, d);
  const out = [];
  for (const f of safeReaddir(dir, { withFileTypes: true })) {
    if (!f.isFile() || !f.name.endsWith(".jsonl")) continue;
    const fp = path.join(dir, f.name);
    try {
      const st = fs.statSync(fp);
      const t = new Date(st.mtimeMs);
      out.push({ time: `${pad(t.getHours())}:${pad(t.getMinutes())}`, file: f.name });
    } catch { /* 무시 */ }
  }
  return out.sort((a, b) => a.time.localeCompare(b.time)).slice(0, 20);
}

function collectAgySessions(home, targetDate) {
  const base = path.join(home, ".gemini", "antigravity-cli", "brain");
  const out = [];
  for (const dir of safeReaddir(base, { withFileTypes: true })) {
    if (!dir.isDirectory() || dir.name.startsWith(".")) continue;
    const full = path.join(base, dir.name);
    try {
      const st = fs.statSync(full);
      if (!sameLocalDate(st.mtimeMs, targetDate)) continue;
      const t = new Date(st.mtimeMs);
      out.push({ time: `${pad(t.getHours())}:${pad(t.getMinutes())}`, id: dir.name.slice(0, 8) });
    } catch { /* 무시 */ }
  }
  return out.sort((a, b) => a.time.localeCompare(b.time)).slice(0, 20);
}

function extractManualSection(existingText) {
  const marker = "## 수동 기록";
  const idx = existingText.indexOf(marker);
  if (idx === -1) return "";
  return existingText.slice(idx + marker.length).trim();
}

export function buildWorklog({ date = localDateStr(), home = os.homedir(), roots = null } = {}) {
  const dir = worklogDir(home);
  fs.mkdirSync(dir, { recursive: true });
  const outFile = path.join(dir, `${date}.md`);

  const prev = fs.existsSync(outFile) ? fs.readFileSync(outFile, "utf8") : "";
  const manual = extractManualSection(prev);

  const scanRoots = roots ?? defaultRoots(home);
  const journals = collectJournals(scanRoots, date);
  const claude = collectClaudeSessions(home, date);
  const codex = collectCodexSessions(home, date);
  const agy = collectAgySessions(home, date);

  const lines = [
    `# 일간 업무일지 — ${date}`,
    "",
    `- 갱신 시각: ${new Date().toISOString()}`,
    "",
    "## 프로젝트별 JOURNAL 갱신",
  ];
  if (journals.length) {
    for (const j of journals) {
      lines.push(`- **${j.project}** (\`${j.path}\`)`);
      for (const l of j.lines) lines.push(`  - ${l.slice(0, 180)}`);
    }
  } else {
    lines.push("- (오늘 갱신된 JOURNAL.md 없음)");
  }

  lines.push("", "## 에이전트 세션 활동");
  lines.push(`- Claude Code: ${claude.length ? claude.map(c => `${c.time} ${c.project}`).join(", ") : "없음"}`);
  lines.push(`- Codex: ${codex.length ? codex.map(c => `${c.time} ${c.file}`).join(", ") : "없음"}`);
  lines.push(`- Antigravity(Agy): ${agy.length ? agy.map(a => `${a.time} ${a.id}`).join(", ") : "없음"}`);

  lines.push("", "## 수동 기록");
  if (manual) lines.push(manual);
  else lines.push("- (에이전트/사용자가 남긴 메모 없음)");
  lines.push("");

  fs.writeFileSync(outFile, lines.join("\n"), "utf8");
  return outFile;
}

export function appendWorklog({ text, agent = "agent", cwd = process.cwd(), date = localDateStr(), home = os.homedir() }) {
  const dir = worklogDir(home);
  const outFile = path.join(dir, `${date}.md`);
  if (!fs.existsSync(outFile)) buildWorklog({ date, home });
  const cur = fs.readFileSync(outFile, "utf8");
  const now = new Date();
  const stamp = `${pad(now.getHours())}:${pad(now.getMinutes())}`;
  const resolved = path.resolve(cwd);
  const meta = readBotMeta(resolved);
  const proj = meta ? `bot:${meta.name ? `${meta.name} (${meta.dirName})` : meta.dirName}` : path.basename(resolved);
  const entry = `- [${stamp}] (${agent} · ${proj}) ${String(text || "").trim()}`;
  const cleaned = cur.replace(/\n- \(에이전트\/사용자가 남긴 메모 없음\)\s*$/, "\n");
  fs.writeFileSync(outFile, cleaned.trimEnd() + "\n" + entry + "\n", "utf8");
  return outFile;
}

export function readRecentWorklogs({ days = 3, home = os.homedir() } = {}) {
  const dir = worklogDir(home);
  const files = safeReaddir(dir, { withFileTypes: true })
    .filter(e => e.isFile() && /^\d{4}-\d{2}-\d{2}\.md$/.test(e.name))
    .map(e => e.name)
    .sort()
    .slice(-days);
  return files.map(name => ({ name, content: fs.readFileSync(path.join(dir, name), "utf8") }));
}

/**
 * 각 에이전트(Claude Code · Codex · Antigravity · OpenCode)의 내장 메모리 설정을 점검하고,
 * fix=true 이면 켜져 있는 설정을 끈다. 설정 파일이 없으면 아무것도 만들지 않고 통과한다.
 */
export function checkAgentMemory({ home = os.homedir(), fix = false } = {}) {
  const results = [];

  // 1) Claude Code: ~/.claude/settings.json -> autoMemoryEnabled: false
  const claudeSettings = path.join(home, ".claude", "settings.json");
  if (fs.existsSync(claudeSettings)) {
    try {
      const data = JSON.parse(fs.readFileSync(claudeSettings, "utf8"));
      const enabled = data.autoMemoryEnabled !== false;
      if (enabled && fix) {
        data.autoMemoryEnabled = false;
        fs.writeFileSync(claudeSettings, JSON.stringify(data, null, 2) + "\n", "utf8");
        results.push({ agent: "claude", status: "disabled", file: claudeSettings });
      } else {
        results.push({ agent: "claude", status: enabled ? "enabled" : "off", file: claudeSettings });
      }
    } catch { /* 파싱 실패는 건드리지 않음 */ }
  }

  // 2) Codex: ~/.codex/config.toml -> memory 플러그인/플래그 확인
  const codexCfg = path.join(home, ".codex", "config.toml");
  if (fs.existsSync(codexCfg)) {
    try {
      let text = fs.readFileSync(codexCfg, "utf8");
      const re = /(\[plugins\."memory-[^"]+"\]\s*\r?\n\s*enabled\s*=\s*)true\b/gi;
      const hasOn = re.test(text);
      if (hasOn && fix) {
        text = text.replace(/(\[plugins\."memory-[^"]+"\]\s*\r?\n\s*enabled\s*=\s*)true\b/gi, "$1false");
        fs.writeFileSync(codexCfg, text, "utf8");
        results.push({ agent: "codex", status: "disabled", file: codexCfg });
      } else {
        results.push({ agent: "codex", status: hasOn ? "enabled" : "off", file: codexCfg });
      }
    } catch { /* 무시 */ }
  }

  // 3) Antigravity(Agy): ~/.gemini/antigravity-cli/settings.json -> memory* 켜짐 키 확인
  const agyCfg = path.join(home, ".gemini", "antigravity-cli", "settings.json");
  if (fs.existsSync(agyCfg)) {
    try {
      const data = JSON.parse(fs.readFileSync(agyCfg, "utf8"));
      const onKeys = Object.keys(data).filter(k => /memory/i.test(k) && data[k] === true);
      if (onKeys.length && fix) {
        for (const k of onKeys) data[k] = false;
        fs.writeFileSync(agyCfg, JSON.stringify(data, null, 2) + "\n", "utf8");
        results.push({ agent: "agy", status: "disabled", keys: onKeys, file: agyCfg });
      } else {
        results.push({ agent: "agy", status: onKeys.length ? "enabled" : "off", keys: onKeys, file: agyCfg });
      }
    } catch { /* 무시 */ }
  }

  // 4) OpenCode: ~/.config/opencode/opencode.json -> memory 플러그인 등록 여부 확인
  const ocCfg = path.join(home, ".config", "opencode", "opencode.json");
  if (fs.existsSync(ocCfg)) {
    try {
      const data = JSON.parse(fs.readFileSync(ocCfg, "utf8"));
      const list = Array.isArray(data.plugin) ? data.plugin : [];
      const memPlugins = list.filter(p => typeof p === "string" && /memory/i.test(p) && !/decision-memory/i.test(p));
      if (memPlugins.length && fix) {
        data.plugin = list.filter(p => !memPlugins.includes(p));
        fs.writeFileSync(ocCfg, JSON.stringify(data, null, 2) + "\n", "utf8");
        results.push({ agent: "opencode", status: "disabled", removed: memPlugins, file: ocCfg });
      } else {
        results.push({ agent: "opencode", status: memPlugins.length ? "enabled" : "off", plugins: memPlugins, file: ocCfg });
      }
    } catch { /* 무시 */ }
  }

  return results;
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  const args = process.argv.slice(2);
  const cmd = args[0] && !args[0].startsWith("-") ? args[0] : "build";
  const opt = (flag, def = null) => {
    const i = args.indexOf(flag);
    return i !== -1 && args[i + 1] ? args[i + 1] : def;
  };
  if (cmd === "build") {
    const days = Math.max(1, Math.min(30, Number(opt("--days", "1")) || 1));
    const dateOpt = opt("--date", null);
    const roots = opt("--roots")?.split(",").map(s => s.trim()).filter(Boolean);
    const written = [];
    if (dateOpt) {
      written.push(buildWorklog({ date: dateOpt, roots }));
    } else {
      for (let i = days - 1; i >= 0; i--) {
        const d = new Date(Date.now() - i * 86_400_000);
        written.push(buildWorklog({ date: localDateStr(d), roots }));
      }
    }
    console.log(written.join("\n"));
  } else if (cmd === "append") {
    const text = opt("--text", "");
    if (!text) { console.error("--text 가 필요합니다."); process.exit(2); }
    const out = appendWorklog({
      text,
      agent: opt("--agent", "agent"),
      cwd: opt("--cwd", process.cwd()),
      date: opt("--date", localDateStr()),
    });
    console.log(out);
  } else if (cmd === "recent") {
    const days = Math.max(1, Math.min(14, Number(opt("--days", "3")) || 3));
    const list = readRecentWorklogs({ days });
    if (!list.length) console.log("(아직 작성된 일간 업무일지가 없습니다)");
    else console.log(list.map(x => x.content.trim()).join("\n\n---\n\n"));
  } else if (cmd === "check-memory") {
    const fix = args.includes("--fix");
    const res = checkAgentMemory({ fix });
    for (const r of res) console.log(`${r.agent}: ${r.status} (${r.file})`);
    if (!fix && res.some(r => r.status === "enabled")) process.exitCode = 1;
  } else {
    console.error("사용법: worklog.mjs <build|recent|append|check-memory>");
    process.exit(2);
  }
}
