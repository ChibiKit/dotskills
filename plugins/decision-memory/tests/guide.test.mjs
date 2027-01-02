// node --test plugins/decision-memory/tests/guide.test.mjs
// dm7 계약: Codex·OpenCode(·Claude)가 같은 결정 기억 CLI 를 쓰도록 안내문을 만들고 AGENTS.md 에 표지 블록으로 넣는다.
// lib/guide.mjs (순수) + scripts/dm-guide.mjs (print · install · doctor).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

// 이 시험은 한국어 문구를 견준다. 기계의 언어에 기대지 않는다.
process.env.DOTSKILLS_LANG = "ko";

const here = path.dirname(fileURLToPath(import.meta.url));
const LIB = pathToFileURL(path.resolve(here, "..", "lib", "guide.mjs")).href;
const CLI = path.resolve(here, "..", "scripts", "dm-guide.mjs");
const DM = path.resolve(here, "..", "scripts", "dm.mjs");
const BASE = process.env.ACCEPT_TMP || os.tmpdir();
const mk = () => fs.mkdtempSync(path.join(BASE, "dm7-"));
const load = () => import(LIB);
const BEGIN = "<!-- decision-memory:begin -->";
const END = "<!-- decision-memory:end -->";
const bytes = (s) => Buffer.byteLength(s, "utf8");

const NOGIT = fs.mkdtempSync(path.join(process.env.ACCEPT_TMP || os.tmpdir(), "dm7-nogit-"));
function guide(args, extraEnv = {}) {
  const e = { ...process.env, DOTSKILLS_HOME: NOGIT, ...extraEnv };
  for (const [k, v] of Object.entries(extraEnv)) if (v === undefined) delete e[k];
  const r = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", env: e, cwd: NOGIT });
  let json = null;
  try { json = JSON.parse(r.stdout); } catch { /* */ }
  return { code: r.status, out: r.stdout, err: r.stderr, json };
}
function tokens(line) {
  const out = [];
  const re = /"([^"]*)"|(\S+)/g;
  let m;
  while ((m = re.exec(line))) out.push(m[1] ?? m[2]);
  return out;
}

test("내보내기: guideText·wrapBlock·applyBlock", async () => {
  const M = await load();
  for (const f of ["guideText", "wrapBlock", "applyBlock"]) assert.equal(typeof M[f], "function", f);
});

test("guideText: 세 에이전트 모두 CLI 경로·기록 명령 8종·--quote·비밀값 주의를 담고 1500바이트 이하", async () => {
  const { guideText } = await load();
  const cli = "E:\\work\\dotskills\\plugins\\decision-memory\\scripts\\dm.mjs";
  for (const agent of ["claude", "codex", "opencode"]) {
    const t = guideText({ agent, cliPath: cli });
    assert.ok(t.includes(cli), `${agent}: CLI 절대 경로`);
    for (const c of ["add decision", "add correction", "add verification", "add failure", "add pending", "close", "supersede", "search", "list-pending"]) assert.ok(t.includes(c), `${agent}: ${c}`);
    assert.ok(t.includes("--quote"));
    assert.match(t, /비밀|키|토큰/, `${agent}: 비밀값 주의`);
    assert.match(t, /거부|다시/, `${agent}: 거부되면 다시 쓰기`);
    assert.ok(bytes(t) <= 1500, `${agent}: ${bytes(t)}B`);
    assert.ok(!/https?:\/\//.test(t));
    assert.ok(/[가-힣]/.test(t));
  }
  assert.throws(() => guideText({ agent: "gemini", cliPath: cli }), /agent|에이전트/);
});

test("에이전트별 차이: codex 는 작업자 모드 안내·DOTSKILLS_HOME, opencode 는 자동 주입 안내, claude 는 Stop 훅 안내", async () => {
  const { guideText } = await load();
  const cli = "E:\\x\\dm.mjs";
  const codex = guideText({ agent: "codex", cliPath: cli });
  assert.match(codex, /작업자/);
  assert.match(codex, /DOTSKILLS_HOME|DM_DB/);
  assert.match(codex, /search/);
  const oc = guideText({ agent: "opencode", cliPath: cli });
  assert.match(oc, /자동/);
  const cl = guideText({ agent: "claude", cliPath: cli });
  assert.match(cl, /Stop|막/);
});

test("안내문의 add decision 명령 틀이 실제 CLI 에서 그대로 동작한다(<결정>·<원문>·<범위> 치환)", async () => {
  const { guideText } = await load();
  const t = guideText({ agent: "codex", cliPath: DM });
  const line = t.split("\n").find((l) => l.includes("add decision"));
  assert.ok(line, "add decision 줄 없음");
  assert.ok(line.includes("<결정>") && line.includes("<원문>") && line.includes("<범위>"), line);
  const cmd = line.replace(/^[\s\-*`]+/, "").replace(/`\s*$/, "").replace("<결정>", "안내문 시험용 결정").replace("<원문>", "시험 원문").replace("<범위>", "acmeapp");
  const tk = tokens(cmd);
  assert.equal(tk[0], "node");
  const db = path.join(mk(), "m.db");
  const r = spawnSync(process.execPath, [...tk.slice(1, 2), "--db", db, ...tk.slice(2)], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr + " / " + cmd);
  assert.equal(JSON.parse(r.stdout).kind, "decision");
});

test("wrapBlock/applyBlock: 표지 블록을 추가하고, 다시 하면 제자리 교체(멱등), 표지 밖 내용은 바이트 그대로", async () => {
  const { wrapBlock, applyBlock } = await load();
  const w = wrapBlock("본문 한 줄");
  assert.ok(w.startsWith(BEGIN) && w.trimEnd().endsWith(END));
  const base = "# 규칙\n\n- 기존 규칙 하나\n\n끝줄 없음";
  const once = applyBlock(base, "첫 번째 안내");
  assert.ok(once.startsWith(base), "기존 내용 앞부분 보존");
  assert.ok(once.includes("첫 번째 안내"));
  assert.equal(applyBlock(once, "첫 번째 안내"), once, "멱등");
  const twice = applyBlock(once, "두 번째 안내");
  assert.ok(twice.includes("두 번째 안내") && !twice.includes("첫 번째 안내"));
  assert.equal((twice.match(/decision-memory:begin/g) || []).length, 1);
  assert.ok(twice.slice(0, twice.indexOf(BEGIN)).startsWith(base), "블록 앞의 기존 내용 보존");
  const withTail = "앞 내용\n" + w + "\n뒤 내용 보존\n";
  assert.ok(applyBlock(withTail, "교체됨").endsWith("\n뒤 내용 보존\n"));
  assert.ok(applyBlock(withTail, "교체됨").startsWith("앞 내용\n"));
  assert.equal(applyBlock("", "x").includes(BEGIN), true);
});

test("CRLF 파일이면 블록도 CRLF 로 넣는다(줄바꿈이 섞이지 않는다)", async () => {
  const { applyBlock } = await load();
  const out = applyBlock("# 규칙\r\n\r\n- 하나\r\n", "안내 첫줄\n안내 둘째줄");
  assert.ok(!/(?<!\r)\n/.test(out), "LF 단독 줄바꿈이 섞임");
  assert.ok(out.includes("안내 둘째줄"));
});

test("dm-guide print: 표지 포함 블록을 stdout 에 낸다", () => {
  const r = guide(["print", "--agent", "codex", "--cli", DM]);
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.startsWith(BEGIN) && r.out.trimEnd().endsWith(END));
  assert.ok(r.out.includes(DM));
  assert.equal(guide(["print", "--agent", "gemini"]).code, 1);
  assert.equal(guide(["print"]).code, 1, "--agent 필수");
});

test("dm-guide install: 새 파일 생성·기존 파일 보존·두 번째 실행은 바이트 동일·--cli 가 바뀌면 제자리 갱신", () => {
  const dir = mk();
  const f = path.join(dir, "AGENTS.md");
  const original = "# Codex 규칙\n\n- 기존 규칙\n";
  fs.writeFileSync(f, original);
  const a = guide(["install", "--agent", "codex", "--cli", "E:\\one\\dm.mjs", "--file", f]);
  assert.equal(a.code, 0, a.err);
  const s1 = fs.readFileSync(f, "utf8");
  assert.ok(s1.startsWith(original) && s1.includes("E:\\one\\dm.mjs"));
  assert.equal(a.json.changed, true);
  const b = guide(["install", "--agent", "codex", "--cli", "E:\\one\\dm.mjs", "--file", f]);
  assert.equal(b.code, 0);
  assert.equal(b.json.changed, false);
  assert.equal(fs.readFileSync(f, "utf8"), s1);
  const c = guide(["install", "--agent", "codex", "--cli", "E:\\two\\dm.mjs", "--file", f]);
  assert.equal(c.code, 0);
  const s2 = fs.readFileSync(f, "utf8");
  assert.ok(s2.includes("E:\\two\\dm.mjs") && !s2.includes("E:\\one\\dm.mjs"));
  assert.ok(s2.startsWith(original));
  const fresh = path.join(dir, "new", "AGENTS.md");
  assert.equal(guide(["install", "--agent", "codex", "--cli", DM, "--file", fresh]).code, 0);
  assert.ok(fs.readFileSync(fresh, "utf8").includes(BEGIN));
});

test("dm-guide install 거부: 이 PC 설정이 막은 위치·--file 없음·알 수 없는 에이전트·--file 이 폴더면 exit 1, 파일을 만들지 않는다", () => {
  const dir = mk();
  const home = mk(), denied = path.join(dir, "denied");
  fs.mkdirSync(path.join(home, "state"));
  fs.writeFileSync(path.join(home, "state", "local.json"), JSON.stringify({ backupDenyRoots: [denied] }));
  const r1 = guide(["install", "--agent", "codex", "--cli", DM, "--file", path.join(denied, "AGENTS.md")], { DOTSKILLS_HOME: home });
  assert.equal(r1.code, 1);
  assert.equal(fs.existsSync(denied), false);
  assert.equal(guide(["install", "--agent", "codex", "--cli", DM]).code, 1);
  assert.equal(guide(["install", "--agent", "gemini", "--cli", DM, "--file", path.join(dir, "A.md")]).code, 1);
  assert.equal(fs.existsSync(path.join(dir, "A.md")), false);
  assert.equal(guide(["install", "--agent", "codex", "--cli", DM, "--file", dir]).code, 1);
  assert.equal(guide(["install", "--agent", "codex", "--cli", DM, "--file", path.join(dir, "ok.md")]).code, 0, "대조군");
});

test("doctor: 세 에이전트가 같은 DB·같은 CLI 로 풀린다(DM_DB 지정), 파일 존재 여부 표시", () => {
  const dir = mk();
  const db = path.join(dir, "m.db");
  const env = { DM_DB: db, DM_CLI: DM, DOTSKILLS_HOME: undefined };
  const results = ["claude", "codex", "opencode"].map((a) => guide(["doctor", "--agent", a], env));
  for (const r of results) { assert.equal(r.code, 0, r.err); assert.equal(r.json.ok, true); }
  assert.equal(new Set(results.map((r) => r.json.db)).size, 1);
  assert.equal(new Set(results.map((r) => r.json.cli)).size, 1);
  assert.equal(results[0].json.db, db);
  assert.equal(results[0].json.dbExists, false);
  spawnSync(process.execPath, [DM, "--db", db, "add", "decision", "--text", "x"]);
  assert.equal(guide(["doctor", "--agent", "codex"], env).json.dbExists, true);
});

test("doctor: DOTSKILLS_HOME 만 있어도 풀리고, 위치 미지정은 홈 기본값·C: 허용, 상대 경로·CLI 부재는 ok:false exit 1", () => {
  const home = mk();
  const ok = guide(["doctor", "--agent", "codex"], { DOTSKILLS_HOME: home, DM_DB: undefined, DM_CLI: undefined });
  assert.equal(ok.code, 0, ok.err);
  assert.equal(ok.json.db, path.join(home, "decision-memory", "default.db"));
  assert.equal(ok.json.cli, DM, "CLI 기본값은 이 플러그인의 scripts/dm.mjs");
  const none = guide(["doctor", "--agent", "codex"], { DOTSKILLS_HOME: undefined, DM_DB: undefined, DM_CLI: undefined, HOME: home, USERPROFILE: home });
  assert.equal(none.code, 0, none.err);
  assert.equal(none.json.db, path.join(home, ".dotskills", "decision-memory", "default.db"), "위치 미지정이면 홈 기본값");
  const onC = guide(["doctor", "--agent", "codex"], { DM_DB: process.platform === "win32" ? "C:\\x\\m.db" : "/x/m.db", DM_CLI: DM });
  assert.equal(onC.code, 0, "C: 도 거부하지 않는다(doctor 는 파일을 만들지 않는다)");
  const rel = guide(["doctor", "--agent", "codex"], { DM_DB: "relative\\m.db", DM_CLI: DM });
  assert.equal(rel.code, 1);
  const noCli = guide(["doctor", "--agent", "codex"], { DM_DB: path.join(home, "m.db"), DM_CLI: path.join(home, "missing.mjs") });
  assert.equal(noCli.code, 1);
  assert.match(noCli.json.error, /CLI/);
});

test("정적: lib/guide.mjs·scripts/dm-guide.mjs 에 네트워크 호출이 없다", () => {
  for (const f of [path.resolve(here, "..", "lib", "guide.mjs"), CLI]) {
    assert.ok(fs.existsSync(f), `${f} 없음`);
    assert.ok(!/\bfetch\s*\(|https?:\/\/|node:(http|https|net|tls|dgram|dns)\b|\.connect\s*\(/.test(fs.readFileSync(f, "utf8")), path.basename(f));
  }
});
