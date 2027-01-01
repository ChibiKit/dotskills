// node --test plugins/decision-memory/tests/import-md.test.mjs
// dm8 계약(2/3): 사용자 결정 목록(user-decisions.md 형식) → decisions(원문 인용·적용 범위·근거 줄).
// lib/import-md.mjs(순수 파서) + scripts/dm-import.mjs(CLI). 실제 파일은 DOTSKILLS_LIVE_TESTS=1에서만 읽는다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const LIB = pathToFileURL(path.resolve(here, "..", "lib", "import-md.mjs")).href;
const IMPORT = path.resolve(here, "..", "scripts", "dm-import.mjs");
const DM = path.resolve(here, "..", "scripts", "dm.mjs");
const BASE = process.env.ACCEPT_TMP || os.tmpdir();
const mk = () => fs.mkdtempSync(path.join(BASE, "dm8i-"));
const LIVE = process.env.DOTSKILLS_LIVE_TESTS === "1";

const FIXTURE = [
  "# 오늘 밤 사용자 결정 목록 (알파 11-08) — 계속 갱신",
  "",
  "## 사용자 답 (2026-11-06 22:1x)",
  "- A(1~8): 지금 초안 그대로 승인. 단 국외 처리 위탁 문장에 **Anthropic 추가**.",
  "- 9: '첫 장면만' 정책 폐기 — 일부 장면만 번역해 보는 방식은 맞지 않다. 전반적으로(게임 전체) 본다.",
  "",
  "## A. 법률 페이지 (site31, 게시 전 확정 조건 — 검수자)",
  "1. 번역 처리 수탁자 이름 공개: OpenAI·DeepSeek 를 처리방침에 적을지",
  "- 이 불릿은 질문 섹션 안이라 결정이 아니다 QUESTIONBULLET",
  "",
  "## 2026-11-07 01:5x 사용자 결정",
  "- 운영 서버 배포(S02 마이그레이션 0019·0020 + Worker): CI 통과하면 Claude 가 바로 진행(“어차피 배포해봤자 누군가한테 배포한게 아니라서 그냥 배포해도 괜찮아”).",
  "- 엔진 범위: RPG Maker 뿐 아니라 Unreal·Unity·그 밖의 엔진도 모두 진행(“RPG Maker 뿐만 아니라 언리얼이랑 유니티, 그외 다른 엔진들도 다 진행해야해”).",
  "",
  "## 2026-11-07 오후 (사용자 결정, 적용 범위 포함)",
  "- caveman: 에이전트끼리 주고받는 지시문·보고·Codex 회차 지시에만(agent-brief-style). 사용자 답은 그대로. (처음부터 이 범위였음 — 되묻지 말 것)",
  "- WPR 멈춤 감시: 512 MB 상한으로 켜 둠. Docker·WSL 은 건드리지 않음(다른 프로젝트 사용).",
  "- 번역 중단 없음(vendorsplit1): 수리는 우리 PC CLI 우선, CLI 가 없을 때만 API. 수리는 3사(Claude·GPT·DeepSeek) 순환.",
  "  이어지는 들여쓴 줄은 앞 불릿에 이어진다 CONTINUED",
  "- 결정 기억 저장소: claude-mem 은 들이지 않음. 자체 구현, 이 PC E: SQLite + NAS 백업.",
  "- dotskills 릴리스: 우리만 쓰므로 추가분 생길 때마다 바로 릴리스.",
  "",
  "## C. 운영 서버 (E:/acmeapp-tmp/liveaudit/plan.md)",
  "- 이것도 결정 섹션이 아니다 OTHERBULLET",
  "",
].join("\n");
const load = () => import(LIB);

function imp(args, env = {}) {
  const e = { ...process.env }; delete e.DM_DB; delete e.DOTSKILLS_HOME; Object.assign(e, env);
  const r = spawnSync(process.execPath, [IMPORT, ...args], { encoding: "utf8", env: e });
  let json = null;
  try { json = JSON.parse(r.stdout); } catch { /* */ }
  return { code: r.status, out: r.stdout, err: r.stderr, json };
}
function dm(db, args) {
  const e = { ...process.env }; delete e.DM_DB; delete e.DOTSKILLS_HOME;
  const r = spawnSync(process.execPath, [DM, "--db", db, ...args], { encoding: "utf8", env: e });
  return { code: r.status, json: (() => { try { return JSON.parse(r.stdout); } catch { return null; } })() };
}
function fixtureFile(text = FIXTURE) { const f = path.join(mk(), "user-decisions.md"); fs.writeFileSync(f, text); return f; }

test("parseDecisions: 사용자·날짜가 있는 섹션의 최상위 불릿만, 질문 섹션·번호 목록·다른 섹션은 제외", async () => {
  const { parseDecisions } = await load();
  const items = parseDecisions(FIXTURE, { file: "user-decisions.md" });
  assert.equal(items.length, 9, items.map((i) => i.text.slice(0, 15)).join(" | "));
  const all = items.map((i) => i.text).join("\n");
  assert.ok(!all.includes("QUESTIONBULLET") && !all.includes("OTHERBULLET") && !all.includes("수탁자"));
  assert.ok(items.find((i) => i.text.includes("번역 중단 없음")).text.includes("CONTINUED"), "들여쓴 이어진 줄은 앞 불릿에 합친다");
});

test("항목 필드: 날짜 ts·따옴표 인용·근거 줄·적용 범위", async () => {
  const { parseDecisions } = await load();
  const items = parseDecisions(FIXTURE, { file: "user-decisions.md" });
  const deploy = items.find((i) => i.text.startsWith("운영 서버 배포"));
  assert.equal(deploy.ts, "2026-11-07T00:00:00.000Z");
  assert.equal(deploy.quote, "어차피 배포해봤자 누군가한테 배포한게 아니라서 그냥 배포해도 괜찮아", "따옴표 안 문장이 원문 인용");
  assert.match(deploy.ref, /^user-decisions\.md:\d+$/);
  assert.equal(deploy.ref, "user-decisions.md:" + (FIXTURE.split("\n").findIndex((l) => l.startsWith("- 운영 서버 배포")) + 1));
  const first = items[0];
  assert.equal(first.ts, "2026-11-06T00:00:00.000Z");
  assert.equal(first.quote, first.text, "따옴표 없으면 불릿 본문이 인용");
  assert.equal(items.find((i) => i.text.startsWith("dotskills 릴리스")).scope, "dotskills");
  assert.equal(items.find((i) => i.text.startsWith("caveman")).scope, "global");
  assert.equal(parseDecisions(FIXTURE, { file: "f.md", scope: "other" }).find((i) => i.text.startsWith("caveman")).scope, "other", "기본 범위 지정");
  const longText = "- " + "가".repeat(900);
  const long = parseDecisions(`## 2026-11-07 사용자 결정\n${longText}\n`, { file: "f.md" })[0];
  assert.ok(long.text.length <= 601 && long.text.endsWith("…"));
});

test("CLI --dry-run: DB 를 만들지 않고 items 를 보여준다", () => {
  const f = fixtureFile();
  const db = path.join(mk(), "m.db");
  const r = imp(["--file", f, "--db", db, "--dry-run"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.json.items.length, 9);
  assert.equal(fs.existsSync(db), false);
});

test("CLI 가져오기: 9건 저장, 두 번째 실행은 모두 skipped(중복 없음)", () => {
  const f = fixtureFile();
  const db = path.join(mk(), "m.db");
  const a = imp(["--file", f, "--db", db]);
  assert.equal(a.code, 0, a.err);
  assert.deepEqual([a.json.imported, a.json.skipped, a.json.rejected], [9, 0, 0]);
  const b = imp(["--file", f, "--db", db]);
  assert.deepEqual([b.json.imported, b.json.skipped, b.json.rejected], [0, 9, 0]);
  const hit = dm(db, ["search", "운영 서버 배포"]).json[0];
  assert.match(hit.quote, /^어차피 배포해봤자/);
  assert.equal(hit.scope, "global");
  assert.match(hit.ts, /^2026-11-07/);
  assert.match(hit.ref, /^user-decisions\.md:\d+$/);
});

test("수용: 가져온 뒤 오늘 결정 4개 질의가 상위 3 안에 든다(caveman·수리·Docker·WPR)", () => {
  const f = fixtureFile();
  const db = path.join(mk(), "m.db");
  assert.equal(imp(["--file", f, "--db", db]).code, 0);
  const cases = [["caveman 범위 어디까지야", "caveman"], ["수리할 때 CLI 로 해야 해? API 로 해도 돼?", "번역 중단 없음"], ["Docker 컨테이너 정리해도 돼?", "Docker·WSL"], ["WPR 녹화 용량 상한이 얼마였지", "WPR"]];
  for (const [q, needle] of cases) {
    const r = dm(db, ["search", q, "--limit", "3"]).json;
    assert.ok(r.some((h) => h.text.includes(needle)), `"${q}" → ${needle}: ${r.map((h) => h.text.slice(0, 10))}`);
  }
});

test("비밀값이 든 항목: 마스킹 저장(imported 에 포함), 고엔트로피는 rejected 로 세고 나머지는 계속 가져온다", () => {
  const blob = "Az4" + "xK9vQ2mPz8Lr5Tn7Wc3Yb6Hd1Jf0Gs4Ua".repeat(2);
  const md = ["## 2026-11-07 사용자 결정", "- 정상 결정 하나 NORMALONE", `- 키는 ghp_Az4${"a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6".slice(0, 33)} 로 쓴다`, `- 내부 키는 ${blob} 라고 한다`, ""].join("\n");
  const f = fixtureFile(md);
  const db = path.join(mk(), "m.db");
  const r = imp(["--file", f, "--db", db]);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.json.rejected, 1);
  assert.equal(r.json.imported, 2);
  const all = dm(db, ["search", "키는", "--all"]).json;
  assert.ok(all.every((h) => !/ghp_Az4/.test(h.text)));
});

test("오류: 파일 없음·--file 누락·상대 경로 DB 위치는 exit 1", () => {
  const db = path.join(mk(), "m.db");
  assert.equal(imp(["--file", path.join(mk(), "none.md"), "--db", db]).code, 1);
  assert.equal(imp(["--db", db]).code, 1);
  assert.equal(imp(["--file", fixtureFile(), "--db", "relative\\m.db"]).code, 1);
  assert.equal(imp(["--file", fixtureFile(), "--db", db]).code, 0, "대조군");
});

test("파일 파싱 연기 시험: 여러 결정을 읽고 질문 섹션을 제외한다", async () => {
  const decisions = Array.from({ length: 40 }, (_, i) => `- 결정 ${i + 1}: 시험용 항목입니다.`);
  const file = fixtureFile([FIXTURE, "## 2026-11-08 사용자 결정", ...decisions, ""].join("\n"));
  const { parseDecisions } = await load();
  const items = parseDecisions(fs.readFileSync(file, "utf8"), { file: path.basename(file) });
  assert.equal(items.length, 49);
  assert.ok(items.some((item) => item.text.startsWith("caveman")));
  assert.ok(!items.some((item) => item.text.includes("수탁자 이름 공개")));
});

if (LIVE) test("실제 파일 연기 시험: 지정한 파일을 읽어 결정 항목을 파싱한다", async () => {
  const file = process.env.DM_IMPORT_REAL;
  assert.ok(file, "DM_IMPORT_REAL에 검사할 파일을 지정하십시오");
  const { parseDecisions } = await load();
  const items = parseDecisions(fs.readFileSync(file, "utf8"), { file: path.basename(file) });
  assert.ok(items.length > 0, "파싱한 결정이 한 건 이상 있다");
  assert.ok(items.every((item) => item.text.trim().length > 0), "빈 결정이 없다");
});

// ---- 배치(--route): scope 별로 대상 프로젝트 DB 를 고른다(검수 89) ----
test("--route scope=<id|@저장소경로>: dry-run 이 대상 프로젝트·DB 파일·건수를 보여 주고, 실제 가져오기는 그 DB 로만 간다", () => {
  const base = mk();
  const mkRepo = (name) => { const d = path.join(base, name); fs.mkdirSync(path.join(d, ".git"), { recursive: true }); fs.writeFileSync(path.join(d, ".git", "HEAD"), "ref: refs/heads/main\n"); return d; };
  const rg = mkRepo("acmeapp"), rd = mkRepo("dotskills");
  const home = path.join(base, "home"); fs.mkdirSync(home);
  const md = fixtureFile();
  const env = { DOTSKILLS_HOME: home };
  const dry = imp(["--file", md, "--dry-run", "--route", "ops=@" + rg, "--route", "dotskills=" + "@" + rd], env);
  assert.equal(dry.code, 0, dry.err);
  assert.equal(dry.json.targets.reduce((n, t) => n + t.count, 0), dry.json.items.length, "모든 항목이 어느 대상인가에 배정");
  assert.equal(fs.existsSync(path.join(home, "decision-memory")), false, "dry-run 은 아무 것도 만들지 않는다");
  const scopes = new Set(dry.json.items.map((i) => i.scope));
  const first = [...scopes][0];
  const routed = imp(["--file", md, "--dry-run", "--route", first + "=route-target", "--project", "rest"], env);
  const t = Object.fromEntries(routed.json.targets.map((x) => [x.project, x]));
  assert.ok(t["route-target"] && t["route-target"].scopes.includes(first));
  assert.equal(t["route-target"].db, path.join(home, "decision-memory", "route-target.db"));
  if (scopes.size > 1) assert.ok(t.rest && !t.rest.scopes.includes(first), "라우트에 없는 scope 는 --project(기본)로");
  const real = imp(["--file", md, "--route", first + "=route-target", "--project", "rest"], env);
  assert.equal(real.code, 0, real.err);
  assert.ok(fs.existsSync(path.join(home, "decision-memory", "route-target.db")));
  assert.equal(real.json.imported + real.json.skipped + real.json.rejected, dry.json.items.length);
  assert.equal(imp(["--file", md, "--dry-run", "--route", "bad"], env).code, 1);
  assert.equal(imp(["--file", md, "--dry-run", "--route", first + "=a", "--route", first + "=b"], env).code, 1, "같은 scope 중복");
  assert.equal(imp(["--file", md, "--dry-run", "--db", path.join(base, "x.db"), "--route", first + "=a"], env).code, 1, "--db 와 --route 동시 금지");
});

// ---- 검수 92 P2-b: DM_DB 는 모든 프로젝트를 한 파일로 보내 --route 분리를 무력화하므로 함께 쓰면 거절한다 ----
test("DM_DB 와 --route 동시 사용은 거절(어떤 DB 에도 쓰지 않음), --route 없이 DM_DB 만이면 그 파일 하나로 간다", () => {
  const base = mk();
  const home = path.join(base, "home"); fs.mkdirSync(home);
  const db = path.join(base, "one.db");
  const md = fixtureFile();
  const dry = imp(["--file", md, "--dry-run"], { DOTSKILLS_HOME: home });
  const first = [...new Set(dry.json.items.map((i) => i.scope))][0];
  const both = imp(["--file", md, "--route", first + "=route-target"], { DOTSKILLS_HOME: home, DM_DB: db });
  assert.equal(both.code, 1);
  assert.match(both.err, /DM_DB/);
  assert.equal(fs.existsSync(db), false, "거절했으니 아무 DB 도 만들지 않는다");
  assert.equal(fs.existsSync(path.join(home, "decision-memory")), false);
  const dryBoth = imp(["--file", md, "--dry-run", "--route", first + "=route-target"], { DOTSKILLS_HOME: home, DM_DB: db });
  assert.equal(dryBoth.code, 1, "dry-run 도 같은 규칙");
  const only = imp(["--file", md], { DOTSKILLS_HOME: home, DM_DB: db });
  assert.equal(only.code, 0, only.err);
  assert.ok(fs.existsSync(db));
});
