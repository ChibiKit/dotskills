import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { buildWorklog, appendWorklog, readRecentWorklogs, checkAgentMemory, localDateStr } from "../scripts/worklog.mjs";
import { findRoot, paths as journalPaths, contextBlock } from "../scripts/journal.mjs";

test("worklog build·append·recent 가 수동 기록을 보존하며 동작한다", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pj-worklog-"));
  const prevHome = process.env.DOTSKILLS_HOME;
  process.env.DOTSKILLS_HOME = path.join(tmp, ".dotskills");
  try {
    const fakeDev = path.join(tmp, "dev");
    const proj = path.join(fakeDev, "demo-proj");
    fs.mkdirSync(proj, { recursive: true });
    fs.writeFileSync(path.join(proj, "JOURNAL.md"), "# JOURNAL\n- 테스트 검증 완료\n", "utf8");

    const today = localDateStr();
    const out = buildWorklog({ date: today, home: tmp, roots: [fakeDev] });
    assert.ok(fs.existsSync(out));
    const txt1 = fs.readFileSync(out, "utf8");
    assert.ok(txt1.includes("demo-proj"));
    assert.ok(txt1.includes("테스트 검증 완료"));

    appendWorklog({ text: "크로스 에이전트 인수인계 메모", agent: "codex", cwd: proj, date: today, home: tmp });
    buildWorklog({ date: today, home: tmp, roots: [fakeDev] });
    const txt2 = fs.readFileSync(out, "utf8");
    assert.ok(txt2.includes("크로스 에이전트 인수인계 메모"), "재빌드 후에도 수동 기록이 남아야 한다");

    const rec = readRecentWorklogs({ days: 2, home: tmp });
    assert.equal(rec.length, 1);
  } finally {
    if (prevHome === undefined) delete process.env.DOTSKILLS_HOME;
    else process.env.DOTSKILLS_HOME = prevHome;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("checkAgentMemory 가 켜진 에이전트 메모리를 감지하고 --fix 로 끈다", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pj-mem-"));
  try {
    fs.mkdirSync(path.join(tmp, ".claude"), { recursive: true });
    fs.writeFileSync(path.join(tmp, ".claude", "settings.json"), JSON.stringify({ model: "sonnet" }), "utf8");
    fs.mkdirSync(path.join(tmp, ".codex"), { recursive: true });
    fs.writeFileSync(path.join(tmp, ".codex", "config.toml"), '[plugins."memory-engineering@claude-code-skills"]\nenabled = true\n', "utf8");
    fs.mkdirSync(path.join(tmp, ".gemini", "antigravity-cli"), { recursive: true });
    fs.writeFileSync(path.join(tmp, ".gemini", "antigravity-cli", "settings.json"), JSON.stringify({ autoMemory: true }), "utf8");
    fs.mkdirSync(path.join(tmp, ".config", "opencode"), { recursive: true });
    fs.writeFileSync(path.join(tmp, ".config", "opencode", "opencode.json"), JSON.stringify({ plugin: ["foo", "bar-memory"] }), "utf8");

    const before = checkAgentMemory({ home: tmp, fix: false });
    assert.ok(before.every(r => r.status === "enabled"), "초기에는 전부 enabled 로 감지되어야 한다");

    const fixed = checkAgentMemory({ home: tmp, fix: true });
    assert.ok(fixed.every(r => r.status === "disabled"), "fix 후 전부 disabled 로 전환되어야 한다");

    const after = checkAgentMemory({ home: tmp, fix: false });
    assert.ok(after.every(r => r.status === "off"), "재점검 시 전부 off 여야 한다");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("bot.json 이 있는 Orca 봇 홈은 독립 저널 루트로 분리되고 init·context·worklog 에 봇 이름이 구분 표시된다", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pj-bot-"));
  const prevHome = process.env.DOTSKILLS_HOME;
  process.env.DOTSKILLS_HOME = path.join(tmp, ".dotskills");
  const journalCli = path.resolve("plugins", "project-journal", "scripts", "journal.mjs");
  try {
    // 상위 홈에는 .claude 가 있어도 bot.json 이 있는 하위 봇 디렉터리가 독립 루트가 되어야 한다
    fs.mkdirSync(path.join(tmp, ".claude"), { recursive: true });
    const botsRoot = path.join(tmp, ".orca", "bots");
    // 봇 폴더는 기본으로 훑지 않는다. 이 PC 설정(state/local.json)이 가리킬 때만 모은다.
    fs.mkdirSync(path.join(tmp, ".dotskills", "state"), { recursive: true });
    fs.writeFileSync(path.join(tmp, ".dotskills", "state", "local.json"), JSON.stringify({ worklogRoots: ["~/.orca/bots"] }));
    const bot3 = path.join(botsRoot, "bot-3");
    const botBad = path.join(botsRoot, "bot-bad");
    const botEmpty = path.join(botsRoot, "bot-empty");
    fs.mkdirSync(path.join(bot3, "subdir"), { recursive: true });
    fs.mkdirSync(botBad, { recursive: true });
    fs.mkdirSync(botEmpty, { recursive: true });

    fs.writeFileSync(path.join(bot3, "bot.json"), JSON.stringify({ id: "88", name: "기능 검토" }), "utf8");
    fs.writeFileSync(path.join(botBad, "bot.json"), "{ invalid json", "utf8");
    fs.writeFileSync(path.join(botEmpty, "bot.json"), JSON.stringify({ id: "99", name: "  " }), "utf8");

    assert.equal(path.resolve(findRoot(path.join(bot3, "subdir"))), path.resolve(bot3));
    assert.equal(path.resolve(findRoot(botBad)), path.resolve(botBad));

    // init 시 봇 이름 + 폴더명 헤더 생성 확인
    const initRes = spawnSync(process.execPath, [journalCli, "init"], { cwd: bot3, encoding: "utf8" });
    assert.equal(initRes.status, 0, initRes.stderr);
    const jText = fs.readFileSync(path.join(bot3, "JOURNAL.md"), "utf8");
    assert.ok(jText.startsWith("# JOURNAL — 기능 검토 (bot-3)\n"), jText.slice(0, 60));

    // 깨진 bot.json 은 폴더명으로 폴백
    const initBad = spawnSync(process.execPath, [journalCli, "init"], { cwd: botBad, encoding: "utf8" });
    assert.equal(initBad.status, 0);
    assert.ok(fs.readFileSync(path.join(botBad, "JOURNAL.md"), "utf8").startsWith("# JOURNAL — bot-bad\n"));

    // 빈 name 도 폴더명으로 폴백
    const initEmpty = spawnSync(process.execPath, [journalCli, "init"], { cwd: botEmpty, encoding: "utf8" });
    assert.equal(initEmpty.status, 0);
    assert.ok(fs.readFileSync(path.join(botEmpty, "JOURNAL.md"), "utf8").startsWith("# JOURNAL — bot-empty\n"));

    // context 출력에 [기능 검토 (bot-3)] 표시 확인
    fs.appendFileSync(path.join(bot3, "JOURNAL.md"), "\n## 확정\n- **봇 독립 저널 검증** · 단위 테스트 · 2026-12-08\n", "utf8");
    const ctx = contextBlock(journalPaths(bot3));
    assert.ok(ctx.startsWith(`[project-journal] [기능 검토 (bot-3)] ${path.join(bot3, "JOURNAL.md")}`), ctx.slice(0, 120));

    // worklog append 및 build 집계 확인
    const today = localDateStr();
    const wlFile = appendWorklog({ text: "봇 저널 분리 구현", agent: "agy", cwd: bot3, date: today, home: tmp });
    appendWorklog({ text: "폴백 봇 메모", agent: "claude", cwd: botBad, date: today, home: tmp });
    buildWorklog({ date: today, home: tmp });
    const wlText = fs.readFileSync(wlFile, "utf8");
    assert.ok(wlText.includes("(agy · bot:기능 검토 (bot-3)) 봇 저널 분리 구현"), wlText);
    assert.ok(wlText.includes("(claude · bot:bot-bad) 폴백 봇 메모"), wlText);
    assert.ok(wlText.includes("**기능 검토 (bot-3)**"), wlText);
    assert.ok(wlText.includes("**bot-bad**"), wlText);
  } finally {
    if (prevHome === undefined) delete process.env.DOTSKILLS_HOME;
    else process.env.DOTSKILLS_HOME = prevHome;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
