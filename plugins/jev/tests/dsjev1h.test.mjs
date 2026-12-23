// node --test plugins/jev/tests/dsjev1h.test.mjs
// dsjev1h: dsjev1f·dsjev1g 사후 검수(HOLD)가 재현한 결함을 같은 부류까지 닫는다. 각 부류마다 가짜 서버·가짜 git 저장소로 먼저 적색을 본다.
//   1 [A] 표기(표의 분류 칸·굵은 글씨)  2 과제 id(하이픈)  3 설정 한 칸의 오류가 나머지를 버림  4 git 변경 경로(저장소: 표기·한글 이름·이름 바꿈·갈라진 범위)
//   5 승인 단계의 확인 의무 보존(첫 판정 기록)  6 형식이 틀린 Jev 답  7 캐시(백엔드·엔드포인트·요청·SHA·만료·검증)  8 Rust 작업 요약(인자 단위)
//   9 --timeout-ms·--retries 범위  10 "삭제 없음" 같은 부정 문구
// 네트워크를 쓰지 않는다. 127.0.0.1 가짜 서버만 쓰고 자식 환경에서 진짜 키를 지운다.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

process.env.JEV_MODEL_AUTO_REFRESH = "0";   // 시험이 실제 공급자의 모델 목록을 조회하지 않게 한다
const here = path.dirname(fileURLToPath(import.meta.url));
const JEV = path.resolve(here, "..", "scripts", "jev.mjs");
const base = process.env.ACCEPT_TMP || os.tmpdir();
fs.mkdirSync(base, { recursive: true });
const tmp = fs.mkdtempSync(path.join(base, "jev-h-"));
after(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

const KEY_VARS = ["TYPESAFE_API_KEY", "TYPESAFE_ENDPOINT", "TYPESAFE_MODEL", "OPENAI_API_KEY", "DECISIONS_BASE_URL", "OPENAI_BASE_URL", "DECISIONS_MODEL",
  "OPENAI_ORG_ID", "OPENAI_PROJECT_ID", "JEV_BACKEND", "JEV_CACHE", "JEV_CREDIT_FALLBACK"];
for (const k of KEY_VARS) delete process.env[k];
let homeN = 0;
const newHome = () => {
  const h = path.join(tmp, `home-${++homeN}`);
  fs.mkdirSync(h, { recursive: true });
  fs.writeFileSync(path.join(h, "jev-model-cache.json"), JSON.stringify({
    updatedAt: "2026-12-06",
    agy: { high: "gemini-4-neon-high", xhigh: "gemini-4-neon-xhigh" },
    openai: { luna: "gpt-6-luna", sol: "gpt-6.2-sol", astra: "gpt-6.3-astra" },
  }));
  return h;
};
process.env.DOTSKILLS_HOME = newHome();
const jev = await import(pathToFileURL(JEV).href);

function cleanEnv(extra = {}) {
  const env = { ...process.env };
  for (const k of KEY_VARS) delete env[k];
  return { ...env, DOTSKILLS_HOME: newHome(), ...extra };
}
async function fakeServer(handler) {
  const reqs = [];
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", c => { raw += c; });
    req.on("end", () => {
      let body = null; try { body = JSON.parse(raw); } catch { /* 그대로 */ }
      reqs.push({ url: req.url, body });
      const out = handler({ body, n: reqs.length });
      res.writeHead(out.status ?? 200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(out.json));
    });
  });
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${server.address().port}`, reqs, close: () => new Promise(r => { server.closeAllConnections(); server.close(r); }) };
}
function runCli(args, env, cwd = tmp) {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [JEV, ...args], { env, cwd, windowsHide: true });
    let stdout = "", stderr = "";
    p.stdout.on("data", c => { stdout += c; });
    p.stderr.on("data", c => { stderr += c; });
    p.on("error", reject);
    p.on("close", status => { let json = null; try { json = JSON.parse(stdout); } catch { /* 아님 */ } resolve({ status, stdout, stderr, json }); });
    p.stdin.end("");
  });
}
// Jev 백엔드 가짜 답(noul + 선택적 confidence). Decisions 형식은 decNoul.
const jevNoul = (p, extra = {}) => ({ json: { model: "jev-latest", answers: { safety: { noul: p, confidence: 0.9, ...extra } }, usage: { input_tokens: 1, output_tokens: 0 } } });
const decNoul = p => ({ json: { model: "gpt-6-luna", answers: [{ type: "predicate", name: "safety", probability: p }], usage: { input_tokens: 5, output_tokens: 0, total_tokens: 5 } } });
const jevEnv = (url, extra = {}) => cleanEnv({ TYPESAFE_API_KEY: "ts-test-FAKETYPESAFEKEY0123456789", TYPESAFE_ENDPOINT: `${url}/v1/systemone`, ...extra });
const decEnv = (url, extra = {}) => cleanEnv({ OPENAI_API_KEY: "sk-test-FAKEOPENAIKEY0123456789", DECISIONS_BASE_URL: `${url}/v1/`, ...extra });
let n = 0;
function reqFile(title, body) {
  const f = path.join(tmp, `req-${++n}.txt`);
  fs.writeFileSync(f, `TAB: main\n${title}\n${body}\n→ 본문 첫 줄에 단독으로 APPROVE — x 또는 HOLD — x\n`, "utf8");
  return f;
}
function proj(obj, raw) {
  const d = fs.mkdtempSync(path.join(tmp, "proj-"));
  fs.mkdirSync(path.join(d, ".dotskills"));
  fs.writeFileSync(path.join(d, ".dotskills", "review-tier.json"), raw ?? JSON.stringify(obj));
  return d;
}
const NOKEY = () => cleanEnv();
const review = (f, args = [], env = NOKEY()) => runCli(["review-tier", f, "--no-jev", "--no-cache", ...args], env).then(r => r.json);

// ---- 1. [A] 표기 -------------------------------------------------------------------------------------------------------------
const PROMISE = "원본 복원과 장부 삭제를 지킨다";
test("[A] 줄은 목록·표·굵은 글씨·분류 칸 어디에 있어도 안전 약속으로 읽는다(xhigh 확인 유지)", async () => {
  const variants = [
    `| [A] | ${PROMISE} | 시험 |`,
    `- [A] ${PROMISE}`,
    `| 1 | [A] | ${PROMISE} | 시험 |`,
    `| 1 | A | ${PROMISE} | 시험 |`,
    `| 1 | **[A]** | ${PROMISE} | 시험 |`,
    `| 1 | **A** | ${PROMISE} | 시험 |`,
    `- **[A]** ${PROMISE}`,
    `1. **[A]** ${PROMISE}`,
    `| # | 분류 | 내용 |\n|---|---|---|\n| 1 | [A] | ${PROMISE} |`,
  ];
  for (const v of variants) {
    const f = reqFile("[검수 요청 71] mk1 — 문서 정리", v);
    const j = await review(f);
    assert.equal(j.confirmOnApprove, true, `xhigh 확인이 빠졌다: ${v}\n${JSON.stringify(j)}`);
    assert.match(j.basis, /a-lines/, v);
  }
});

test("[A] 가 문장 중간에 있거나 표 머리글에 A 가 있는 줄은 안전 약속이 아니다(과잉 올림 방지)", async () => {
  const notA = [
    `직전 HOLD 의 판정([A] 안전 범위)을 설명하면서 ${PROMISE}.`,
    `| 항목 | A | B |  ${PROMISE} |`,
    `비교 | A | B | ${PROMISE}`,
    `검수 기준([A]·[B])을 따르며 ${PROMISE}.`,
  ];
  for (const v of notA) {
    const f = reqFile("[검수 요청 72] mk2 — 문서 정리", v);
    const j = await review(f);
    assert.notEqual(j.basis, "a-lines", v);
    assert.doesNotMatch(String(j.basis), /a-lines/, v);
    assert.equal(j.confirmOnApprove, false, `과잉 올림: ${v}\n${JSON.stringify(j)}`);
  }
});

// ---- 2. 과제 id(하이픈) ----------------------------------------------------------------------------------------------------
test("과제 id 는 하이픈이 든 이름도 읽는다(publish-threat-model-01) — 옛 id 는 그대로", async () => {
  assert.equal(jev.parseReviewRequest("[검수 요청 1] publish-threat-model-01 — 문서\n본문").taskId, "publish-threat-model-01");
  assert.equal(jev.parseReviewRequest("[검수 요청 1121-0830] dotskills dsjev1g — 문서\n본문").taskId, "dsjev1g");
  assert.equal(jev.parseReviewRequest("[검수 요청 3] gemini-4-neon 검수 dsjev1g — 문서\n본문").taskId, "dsjev1g", "옛 꼴 id 가 먼저");
  assert.equal(jev.parseReviewRequest("[검수 요청 4] 그냥 문서 정리\n본문").taskId, null);
  const p = proj({ safetyTasks: ["^publish-threat-model"] });
  const f = reqFile("[검수 요청 73] publish-threat-model-01 — 문서 정리", "문서만 고쳤다.");
  const j = await review(f, ["--root", p]);
  assert.equal(j.taskId, "publish-threat-model-01");
  assert.equal(j.confirmOnApprove, true, JSON.stringify(j));
  assert.match(j.basis, /task/);
});

// ---- 3. 설정 한 칸의 오류가 나머지를 버리지 않는다 ---------------------------------------------------------------------------------
test("loadReviewConfig: 잘못된 칸만 기본값으로 돌리고 나머지 유효한 설정은 지킨다", () => {
  let d = proj({ ambiguous: "hihg", safetyTasks: ["^zz"], safetyPaths: ["secret-dir"], ignorePaths: ["^docs/"], repos: { "a/b": "E:/x" } });
  let c = jev.loadReviewConfig(d);
  assert.equal(c.ambiguous, "high"); assert.match(c.error, /ambiguous/);
  assert.equal(c.tasks.length, 1); assert.equal(c.safety.length, 1); assert.equal(c.ignore.length, 1); assert.deepEqual(c.repos, { "a/b": "E:/x" });
  d = proj({ ambiguous: 3, safetyPaths: ["secret-dir"] });
  c = jev.loadReviewConfig(d);
  assert.equal(c.ambiguous, "high"); assert.equal(c.safety.length, 1); assert.match(c.error, /ambiguous/);
  d = proj({ repos: ["x"], safetyTasks: ["^zz"], ambiguous: "confirm" });
  c = jev.loadReviewConfig(d);
  assert.deepEqual(c.repos, {}); assert.equal(c.tasks.length, 1); assert.equal(c.ambiguous, "confirm"); assert.match(c.error, /repos/);
  // 한 칸(배열) 안의 나쁜 항목은 그 항목만 버린다.
  d = proj({ safetyPaths: ["good-one", "(", "", 5, "also-good"] });
  c = jev.loadReviewConfig(d);
  assert.equal(c.safety.length, 2); assert.match(c.error, /safetyPaths/);
  d = proj({ safetyTasks: "^notarray", ignorePaths: ["^docs/"] });
  c = jev.loadReviewConfig(d);
  assert.equal(c.tasks.length, 0); assert.equal(c.ignore.length, 1); assert.match(c.error, /safetyTasks/);
  // 깨진 JSON·객체 아님은 종전대로 통째 기본값 + error
  assert.match(jev.loadReviewConfig(proj(null, "{nope")).error, /review-tier\.json/);
  assert.match(jev.loadReviewConfig(proj([1])).error, /객체/);
  assert.equal(jev.loadReviewConfig(proj({})).error, undefined);
});

test("review-tier: 잘못된 ambiguous 와 유효한 safetyTasks 를 함께 넣어도 xhigh 확인이 유지된다", async () => {
  const p = proj({ ambiguous: "hihg", safetyTasks: ["^zz"] });
  const f = reqFile("[검수 요청 74] zz1 — 문서 정리", "문서만 고쳤다.");
  const j = await review(f, ["--root", p]);
  assert.equal(j.confirmOnApprove, true, JSON.stringify(j));
  assert.match(j.note, /ambiguous/);
});

// ---- 4. git 변경 경로 ------------------------------------------------------------------------------------------------------
function git(dir, ...args) {
  const r = spawnSync("git", ["-C", dir, "-c", "user.email=t@t", "-c", "user.name=t", "-c", "commit.gpgsign=false", "-c", "core.autocrlf=false", ...args], { encoding: "utf8" });
  assert.equal(r.status, 0, args.join(" ") + r.stderr);
  return r.stdout.trim();
}
function write(dir, rel, text) { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text); }
function newRepo(files) {
  const dir = fs.mkdtempSync(path.join(tmp, "repo-"));
  git(dir, "init", "-q", "-b", "main");
  write(dir, "README.md", "x\n");
  for (const [rel, text] of Object.entries(files || {})) write(dir, rel, text);
  git(dir, "add", "-A"); git(dir, "commit", "-q", "-m", "base");
  return dir;
}
const commit = (dir, msg = "c") => { git(dir, "add", "-A"); git(dir, "commit", "-q", "-m", msg); return git(dir, "rev-parse", "HEAD"); };
const FSAFE = "crates/acmeapp-fsafe/src/lib.rs";

test("커밋 범위의 저장소 표기는 '저장소 X' 와 '저장소: X' 둘 다 설정의 repos 로 잇는다", async () => {
  const dir = newRepo({});
  const base0 = git(dir, "rev-parse", "HEAD");
  write(dir, FSAFE, "pub fn f() {}\n");
  const head = commit(dir);
  const p = proj({ repos: { "astra/proj": dir.replace(/\\/g, "/") } });
  for (const form of ["저장소 astra/proj", "저장소: astra/proj", "저장소：astra/proj", "저장소 : astra/proj"]) {
    const f = reqFile("[검수 요청 75] gr1 — 문서 정리", `${form}, 브랜치 x, 커밋 범위 ${base0}..${head}\n변경: 문서만.`);
    const j = await review(f, ["--root", p]);
    assert.equal(j.pathsSource, "git", `${form}: ${JSON.stringify(j)}`);
    assert.equal(j.confirmOnApprove, true, form);
  }
});

test("git 변경 경로: 한글 이름(인용 경로)·이름 바꿈 앞뒤·갈라진 BASE...HEAD 의 변경도 놓치지 않는다", async () => {
  // 한글 이름
  let dir = newRepo({});
  let b = git(dir, "rev-parse", "HEAD");
  write(dir, "crates/acmeapp-oodle/src/한글.rs", "x\n");
  let h = commit(dir);
  let p = proj({ safetyPaths: ["acmeapp-oodle/src/한글\\.rs$"], repos: {} });
  let f = reqFile("[검수 요청 76] gk1 — 문서 정리", `저장소 a/b, 커밋 범위 ${b}..${h}\n문서만.`);
  let j = await review(f, ["--root", p, "--no-cache"]);
  assert.equal(j.pathsSource, "text", "저장소 매핑이 없으면 root 를 쓴다 — 아래에서 root 를 저장소로 둔다");
  p = proj({ safetyPaths: ["acmeapp-oodle/src/한글\\.rs$"], repos: { "a/b": dir.replace(/\\/g, "/") } });
  j = await review(f, ["--root", p]);
  assert.equal(j.pathsSource, "git");
  assert.equal(j.confirmOnApprove, true, `한글 경로: ${JSON.stringify(j)}`);
  // 이름 바꿈: 안전 경로 → 일반 경로. 앞 이름도 변경 경로다.
  dir = newRepo({ [FSAFE]: "pub fn f() {}\n" });
  b = git(dir, "rev-parse", "HEAD");
  fs.mkdirSync(path.join(dir, "crates/other/src"), { recursive: true });
  git(dir, "mv", FSAFE, "crates/other/src/lib.rs");
  h = commit(dir, "rename");
  p = proj({ repos: { "a/b": dir.replace(/\\/g, "/") } });
  f = reqFile("[검수 요청 77] rn1 — 문서 정리", `저장소 a/b, 커밋 범위 ${b}..${h}\n문서만.`);
  j = await review(f, ["--root", p]);
  assert.equal(j.pathsSource, "git");
  assert.equal(j.confirmOnApprove, true, `이름 바꿈: ${JSON.stringify(j)}`);
  // 갈라진 브랜치: 두 쪽이 같은 내용으로 fsafe 파일을 바꿨다. 끝점끼리 비교하면 차이가 없어 빠진다.
  dir = newRepo({ [FSAFE]: "old\n" });
  const mid = git(dir, "rev-parse", "HEAD");
  git(dir, "checkout", "-q", "-b", "side");
  write(dir, FSAFE, "new\n");
  const side = commit(dir, "side");
  git(dir, "checkout", "-q", "main");
  write(dir, FSAFE, "new\n");
  const mainTip = commit(dir, "main");
  assert.notEqual(side, mainTip);
  p = proj({ repos: { "a/b": dir.replace(/\\/g, "/") } });
  for (const op of ["...", ".."]) {
    f = reqFile("[검수 요청 78] dv1 — 문서 정리", `저장소 a/b, 커밋 범위 ${mainTip}${op}${side}\n문서만.`);
    j = await review(f, ["--root", p]);
    assert.equal(j.pathsSource, "git", op);
    assert.equal(j.confirmOnApprove, true, `갈라진 범위 ${op}: ${JSON.stringify(j)}`);
  }
  assert.ok(mid);
});

// ---- 5. 승인 단계의 확인 의무 ------------------------------------------------------------------------------------------------
test("첫 판정이 정한 xhigh 확인은 승인 단계에서 키가 없거나 --no-jev 이거나 Jev 가 실패해도 사라지지 않는다", async () => {
  const s = await fakeServer(() => jevNoul(0.95));
  const home = newHome();
  const f = reqFile("[검수 요청 79] pl1 — 문서 정리", "임시 폴더를 정리하는 코드를 고쳤다. 커밋 범위 aaaaaaa..bbbbbbb");
  try {
    const first = (await runCli(["review-tier", f, "--no-cache"], jevEnv(s.url, { DOTSKILLS_HOME: home }))).json;
    assert.equal(first.confirmOnApprove, true, JSON.stringify(first));
    assert.equal(first.source, "jev");
    // 승인 뒤: 키 없음
    const a1 = (await runCli(["review-tier", f, "--after-approve"], cleanEnv({ DOTSKILLS_HOME: home }))).json;
    assert.equal(a1.model, "gemini-4-neon-xhigh", `키 없음: ${JSON.stringify(a1)}`);
    assert.equal(a1.tier, "xhigh");
    // 승인 뒤: --no-jev
    const a2 = (await runCli(["review-tier", f, "--after-approve", "--no-jev"], jevEnv(s.url, { DOTSKILLS_HOME: home }))).json;
    assert.equal(a2.model, "gemini-4-neon-xhigh", `--no-jev: ${JSON.stringify(a2)}`);
    // 승인 뒤: Jev 가 400 으로 실패
    const bad = await fakeServer(() => ({ status: 400, json: { error: { message: "bad" } } }));
    try {
      const a3 = (await runCli(["review-tier", f, "--after-approve", "--no-cache", "--retries", "0"], jevEnv(bad.url, { DOTSKILLS_HOME: home }))).json;
      assert.equal(a3.model, "gemini-4-neon-xhigh", `400: ${JSON.stringify(a3)}`);
    } finally { await bad.close(); }
    // 다른 요청(범위가 다름)에는 이어받지 않는다.
    const g = reqFile("[검수 요청 79] pl1 — 문서 정리", "임시 폴더를 정리하는 코드를 고쳤다. 커밋 범위 ccccccc..ddddddd");
    const a4 = (await runCli(["review-tier", g, "--after-approve"], cleanEnv({ DOTSKILLS_HOME: home }))).json;
    assert.equal(a4.model, null, `다른 요청: ${JSON.stringify(a4)}`);
  } finally { await s.close(); }
});

test("첫 판정이 안전 경계가 아니면 승인 단계도 확인 없음(계획이 없는 요청과 같다)", async () => {
  const s = await fakeServer(() => jevNoul(0.05));
  const home = newHome();
  const f = reqFile("[검수 요청 80] pl2 — 문서 정리", "임시 폴더를 정리하는 코드를 고쳤다.");
  try {
    const first = (await runCli(["review-tier", f, "--no-cache"], jevEnv(s.url, { DOTSKILLS_HOME: home }))).json;
    assert.equal(first.confirmOnApprove, false);
    const a = (await runCli(["review-tier", f, "--after-approve"], cleanEnv({ DOTSKILLS_HOME: home }))).json;
    assert.equal(a.model, null, JSON.stringify(a));
  } finally { await s.close(); }
});

// ---- 6. 형식이 틀린 Jev 답 ---------------------------------------------------------------------------------------------------
test("Jev 답의 confidence 가 범위 밖이면 형식 오류다 — 낮은 noul 로 받아 confirm 정책을 건너뛰지 않는다(저장도 안 함)", async () => {
  const s = await fakeServer(() => jevNoul(0.2, { confidence: 2 }));
  const p = proj({ ambiguous: "confirm" });
  const f = reqFile("[검수 요청 81] ma1 — 문서", "임시 폴더를 삭제하는 코드를 고쳤다.");
  const home = newHome();
  try {
    for (let i = 0; i < 2; i++) {
      const j = (await runCli(["review-tier", f, "--root", p], jevEnv(s.url, { DOTSKILLS_HOME: home }))).json;
      assert.equal(j.source, "rule", JSON.stringify(j));   // 형식 오류 → fallback 으로 confirm 정책이 적용돼 rule 로 올라간다
      assert.equal(j.confirmOnApprove, true, JSON.stringify(j));
      assert.match(j.note, /형식 오류/);
      assert.equal(j.jevCached, undefined);
    }
    assert.equal(s.reqs.length, 2, "형식 오류 답은 저장되지 않아 다시 묻는다");
  } finally { await s.close(); }
});

// ---- 7. 캐시 -----------------------------------------------------------------------------------------------------------------
test("캐시: 같은 모델 이름이라도 다른 엔드포인트의 답을 재사용하지 않는다", async () => {
  const lo = await fakeServer(() => jevNoul(0.1));
  const hi = await fakeServer(() => jevNoul(0.95));
  const home = newHome();
  const f = reqFile("[검수 요청 82] ca1 — 문서", "임시 폴더를 삭제하는 코드를 고쳤다.");
  try {
    const a = (await runCli(["review-tier", f], jevEnv(lo.url, { DOTSKILLS_HOME: home }))).json;
    assert.equal(a.confirmOnApprove, false);
    const b = (await runCli(["review-tier", f], jevEnv(hi.url, { DOTSKILLS_HOME: home }))).json;
    assert.equal(hi.reqs.length, 1, "다른 서버에는 다시 묻는다");
    assert.equal(b.confirmOnApprove, true, JSON.stringify(b));
    // 같은 서버에는 다시 묻지 않는다(캐시는 그대로 동작).
    const c = (await runCli(["review-tier", f], jevEnv(hi.url, { DOTSKILLS_HOME: home }))).json;
    assert.equal(hi.reqs.length, 1);
    assert.equal(c.jevCached, true);
  } finally { await lo.close(); await hi.close(); }
});

test("캐시: Jev 크레딧 부족으로 Decisions 가 대신 답한 것은 Jev 답으로 저장하지 않는다", async () => {
  let jevOk = false;
  const jevSrv = await fakeServer(() => jevOk ? jevNoul(0.95) : { status: 402, json: { error: { message: "payment required" } } });
  const decSrv = await fakeServer(() => decNoul(0.05));
  const home = newHome();
  const f = reqFile("[검수 요청 83] ca2 — 문서", "임시 폴더를 삭제하는 코드를 고쳤다.");
  const env = () => cleanEnv({ DOTSKILLS_HOME: home, TYPESAFE_API_KEY: "ts-test-FAKETYPESAFEKEY0123456789", TYPESAFE_ENDPOINT: `${jevSrv.url}/v1/systemone`,
    OPENAI_API_KEY: "sk-test-FAKEOPENAIKEY0123456789", DECISIONS_BASE_URL: `${decSrv.url}/v1/` });
  try {
    const a = (await runCli(["review-tier", f], env())).json;
    assert.ok(a.notice, "대체 알림이 있다: " + JSON.stringify(a));
    assert.equal(a.confirmOnApprove, false);
    jevOk = true;   // Jev 복구
    const b = (await runCli(["review-tier", f], env())).json;
    assert.equal(b.confirmOnApprove, true, `Jev 복구 뒤 확인을 생략했다: ${JSON.stringify(b)}`);
    assert.equal(b.jevCached, undefined);
    assert.equal(b.notice, undefined);
  } finally { await jevSrv.close(); await decSrv.close(); }
});

test("캐시: 정형 요청은 검수 대상 SHA(요청 본문)가 바뀌면 재사용하지 않는다", async () => {
  let p = 0.1;
  const s = await fakeServer(() => jevNoul(p));
  const home = newHome();
  const body = sha => `저장소 x/y, 커밋 범위 aaaaaaa..${sha}\n- [A] 표기를 맞춘다\n변경: docs/a.md`;
  try {
    const f1 = reqFile("[검수 요청 84] ca3 — 문서 정리", body("bbbbbbb"));
    const a = (await runCli(["review-tier", f1], jevEnv(s.url, { DOTSKILLS_HOME: home }))).json;
    assert.equal(a.confirmOnApprove, false);
    p = 0.95;
    const f2 = reqFile("[검수 요청 84] ca3 — 문서 정리", body("ccccccc"));
    const b = (await runCli(["review-tier", f2], jevEnv(s.url, { DOTSKILLS_HOME: home }))).json;
    assert.equal(s.reqs.length, 2, "SHA 가 다르면 다시 묻는다");
    assert.equal(b.confirmOnApprove, true, JSON.stringify(b));
  } finally { await s.close(); }
});

test("캐시: 미래 시각·형식이 틀린 항목은 받아들이지 않는다", async () => {
  const s = await fakeServer(() => jevNoul(0.1));
  const home = newHome();
  const f = reqFile("[검수 요청 85] ca4 — 문서", "임시 폴더를 삭제하는 코드를 고쳤다.");
  try {
    const first = await runCli(["review-tier", f], jevEnv(s.url, { DOTSKILLS_HOME: home }));
    assert.equal(s.reqs.length, 1, first.stdout + first.stderr);
    const dir = path.join(home, "state", "review-tier-cache");
    const files = fs.readdirSync(dir).filter(x => x.endsWith(".json"));
    assert.equal(files.length, 1);
    const file = path.join(dir, files[0]);
    const saved = JSON.parse(fs.readFileSync(file, "utf8"));
    // 정상 캐시는 쓴다
    await runCli(["review-tier", f], jevEnv(s.url, { DOTSKILLS_HOME: home }));
    assert.equal(s.reqs.length, 1);
    for (const mut of [{ at: Date.now() + 3 * 24 * 3600 * 1000 }, { noul: 2 }, { confidence: 2 }, { backend: "decisions" }]) {
      fs.writeFileSync(file, JSON.stringify({ ...saved, ...mut }));
      const before = s.reqs.length;
      await runCli(["review-tier", f], jevEnv(s.url, { DOTSKILLS_HOME: home }));
      assert.equal(s.reqs.length, before + 1, `받아들이면 안 된다: ${JSON.stringify(mut)}`);
      fs.writeFileSync(file, JSON.stringify(saved));
    }
  } finally { await s.close(); }
});

// ---- 8. Rust 작업 요약(인자 단위) ------------------------------------------------------------------------------------------------
const lineOf = (b, label) => (b.split("\n").find(l => l.startsWith(label)) || "");
test("buildTierBrief: 하이픈 시험 이름·같은 이름 시험의 크레이트 구분·-p/--package·따옴표 경로를 읽는다", () => {
  let b = jev.buildTierBrief({ id: "a", title: "t", gate: "cargo test --offline --manifest-path crates/a/Cargo.toml --test contract-data && my-allowed-paths.exe abc crates/a/src/x.rs" }, "");
  assert.match(lineOf(b, "acceptance tests"), /\(1\): .*contract-data/, b);
  b = jev.buildTierBrief({ id: "b", title: "t", gate: "cargo test --manifest-path crates/core/Cargo.toml --test contract && cargo test --manifest-path crates/jobs/Cargo.toml --test contract" }, "");
  assert.match(lineOf(b, "acceptance tests"), /\(2\):/, `같은 이름 시험이 합쳐졌다: ${b}`);
  b = jev.buildTierBrief({ id: "c", title: "t", gate: "cargo test -p core && cargo test --package jobs && cargo test --package=more -- --nocapture" }, "");
  const t = lineOf(b, "acceptance tests");
  assert.match(t, /\(3\):/, b);
  assert.match(t, /core/); assert.match(t, /jobs/); assert.match(t, /more/);
  assert.doesNotMatch(t, /workspace/);
  b = jev.buildTierBrief({ id: "d", title: "t", gate: "\"E:/tools/gk/bin/my-allowed-paths.exe\" abc123 crates/a/src/x.rs \"crates/b c/src/y.rs\" MODULE_MAP.md && cargo test -p a --test t1" }, "");
  assert.match(lineOf(b, "change files"), /\(2\): crates\/a\/src\/x\.rs, crates\/b c\/src\/y\.rs/, b);
  assert.match(lineOf(b, "acceptance tests"), /\(1\):/);
  b = jev.buildTierBrief({ id: "e", title: "t", gate: "python .dualtrack/allowed_paths.py base a.py b.py && pytest tests/test_x.py -q" }, "");
  assert.match(lineOf(b, "change files"), /\(2\): a\.py, b\.py/);
  assert.match(lineOf(b, "acceptance tests"), /\(1\): test_x\.py/);
});

// ---- 9. 인자 범위 ----------------------------------------------------------------------------------------------------------------
test("--timeout-ms 와 --retries 는 지원 범위를 벗어나면 거절한다", async () => {
  for (const [flag, v] of [["--timeout-ms", "2147483648"], ["--timeout-ms", "99999999999"], ["--retries", "11"], ["--retries", "1000000"]]) {
    const r = await runCli(["tier", "--state", "x", flag, v], NOKEY());
    assert.equal(r.status, 2, `${flag} ${v}: ${r.stdout}${r.stderr}`);
  }
  const ok = await runCli(["tier", "--state", "tier: standard\nx", "--timeout-ms", "2147483647", "--retries", "10"], NOKEY());
  assert.equal(ok.status, 0, ok.stderr);
});

// ---- 11. 재시도 사유 줄을 만드는 쪽(호출 쪽 연결) ------------------------------------------------------------------------------
test("retry-prompt: 지시문 맨 앞에 재시도 사유 한 줄만 붙이고 나머지 지시는 그대로 둔다(엔진 첫 줄 규칙과 같은 꼴)", async () => {
  const orig = "Rename one variable.\n```\nretry-reason: 예시\n```\n";
  assert.equal(jev.retryReasonLine("시험 실패"), "재시도 사유: 시험 실패");
  assert.equal(jev.retryReasonLine("줄1\n줄2\r\n  줄3"), "재시도 사유: 줄1 줄2 줄3", "여러 줄은 한 줄로");
  assert.equal(jev.retryReasonLine("   "), null);
  assert.equal(jev.retryReasonLine("x".repeat(500)).length, "재시도 사유: ".length + 200);
  assert.equal(jev.withRetryReason(orig, "시험 실패"), `재시도 사유: 시험 실패\n${orig}`);
  assert.throws(() => jev.withRetryReason(orig, ""), /비어/);
  const r = await runCli(["retry-prompt", "--reason", "gate 실패", "--state", orig], NOKEY());
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, `재시도 사유: gate 실패\n${orig}`);
  assert.equal((await runCli(["retry-prompt", "--state", orig], NOKEY())).status, 2);
  assert.equal((await runCli(["retry-prompt", "--reason", "  ", "--state", orig], NOKEY())).status, 2);
  assert.equal((await runCli(["retry-prompt", "--reason", "x", "--state", " "], NOKEY())).status, 2);
});

// ---- 10. 부정 문구 ---------------------------------------------------------------------------------------------------------------
test("'삭제 없음'·'복원하지 않는다' 같은 부정 문구만으로는 일반 낱말 매치로 올리지 않는다(실제 약속은 그대로)", async () => {
  const neg = ["삭제 없음. 변경 없음.", "이번 변경에는 삭제가 없다.", "파일을 삭제하지 않는다.", "삭제 없이 문서만 고쳤다.", "복원하지 않고 문서만 고쳤다.", "no deletion, no restore."];
  for (const v of neg) {
    const j = await review(reqFile("[검수 요청 86] ng1 — 문서", v));
    assert.equal(j.ambiguous, undefined, `부정 문구가 매치됐다: ${v} ${JSON.stringify(j)}`);
    assert.equal(j.confirmOnApprove, false, v);
  }
  const pos = ["임시 폴더를 삭제하는 코드를 고쳤다.", "복원 로직을 고쳤다.", "삭제 없이 복원한다."];
  for (const v of pos) {
    const j = await review(reqFile("[검수 요청 87] ng2 — 문서", v));
    assert.equal(j.ambiguous, true, `실제 낱말이 빠졌다: ${v} ${JSON.stringify(j)}`);
  }
  // [A] 줄의 장부·원본 약속은 부정 문구가 옆에 있어도 유지된다.
  const j = await review(reqFile("[검수 요청 88] ng3 — 문서", "- [A] 장부에 기록하고 삭제 없음을 확인한다"));
  assert.equal(j.confirmOnApprove, true, JSON.stringify(j));
});
