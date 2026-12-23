// node --test plugins/jev/tests/review-tier.test.mjs
// 검수 모델 판단(jev review-tier): 모델 표 한 곳, 규칙 표, 요청 파일 읽기, 승인 뒤 확인 판정, Jev noul 보조.
// 네트워크를 쓰지 않는다. Jev 호출은 127.0.0.1 가짜 서버(node:http)로 막고, 모든 자식 환경에서 진짜 키를 지운다.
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
const tmp = fs.mkdtempSync(path.join(base, "jev-review-tier-"));
after(() => { fs.rmSync(tmp, { recursive: true, force: true }); });   // 시험이 만든 임시 폴더는 끝나면 지운다

const KEY_VARS = ["TYPESAFE_API_KEY", "TYPESAFE_ENDPOINT", "TYPESAFE_MODEL", "OPENAI_API_KEY", "DECISIONS_BASE_URL",
  "OPENAI_BASE_URL", "DECISIONS_MODEL", "OPENAI_ORG_ID", "OPENAI_PROJECT_ID", "JEV_BACKEND"];
for (const k of KEY_VARS) delete process.env[k];
const DS_HOME = path.join(tmp, "dotskills-home");
process.env.DOTSKILLS_HOME = DS_HOME;
fs.mkdirSync(DS_HOME, { recursive: true });
fs.writeFileSync(path.join(DS_HOME, "jev-model-cache.json"), JSON.stringify({
  updatedAt: "2026-12-06",
  agy: { high: "gemini-4-neon-high", xhigh: "gemini-4-neon-xhigh" },
  openai: { luna: "gpt-6-luna", sol: "gpt-6.2-sol", astra: "gpt-6.3-astra" },
}));

const jev = await import(pathToFileURL(JEV).href);

function cleanEnv(extra = {}) {
  const env = { ...process.env };
  for (const k of KEY_VARS) delete env[k];
  // 판정 캐시(dsjev1g)는 이 파일의 시험이 같은 요청서를 다른 가짜 응답으로 돌리는 것을 가리므로 끈다. 캐시 자체는 dsjev1g.test.mjs 가 시험한다.
  return { ...env, DOTSKILLS_HOME: DS_HOME, JEV_CACHE: "0", JEV_PLAN: "0", ...extra };
}

async function fakeServer(handler) {
  const reqs = [];
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", c => { raw += c; });
    req.on("end", () => {
      let body = null;
      try { body = JSON.parse(raw); } catch { /* 그대로 */ }
      reqs.push({ method: req.method, url: req.url, body });
      const out = handler({ body });
      res.writeHead(out.status ?? 200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(out.json));
    });
  });
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${server.address().port}`, reqs, close: () => new Promise(r => { server.closeAllConnections(); server.close(r); }) };
}

function runCli(args, env) {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [JEV, ...args], { env, cwd: tmp, windowsHide: true });
    let stdout = "", stderr = "";
    p.stdout.on("data", c => { stdout += c; });
    p.stderr.on("data", c => { stderr += c; });
    p.on("error", reject);
    p.on("close", status => {
      let json = null;
      try { json = JSON.parse(stdout); } catch { /* 출력이 JSON 이 아닐 수 있다 */ }
      resolve({ status, stdout, stderr, json });
    });
    p.stdin.end("");
  });
}

let n = 0;
function reqFile(title, body) {
  const f = path.join(tmp, `req-${++n}.txt`);
  fs.writeFileSync(f, `TAB: main\n${title}\n${body}\n→ 본문 첫 줄에 단독으로 APPROVE — x 또는 HOLD — x\n`, "utf8");
  return f;
}

const PLAIN = reqFile("[검수 요청 1121-0030] dotskills dsjev1 — 문서와 표 정리", "스킬 문서에 표를 더하고 설명 문장을 다듬었습니다. 시험 통과.");
const SAFE = reqFile("[검수 요청 1120-1700] fsafe1b 계약 6회차 — 게임 폴더 쓰기 경계", "게임 폴더에 파일을 쓰기 전에 경로 탈출을 막고 실패하면 원본을 복원합니다.");

// ---- 모델 표 -----------------------------------------------------------------------------

test("REVIEW_MAP: 모델 표는 한 곳, Neon high 가 기본이고 xhigh 는 확인 판정용, Carbon 은 없다", () => {
  assert.deepEqual(jev.REVIEW_TIERS, ["high", "xhigh"]);
  assert.equal(jev.REVIEW_DEFAULT, "high");
  assert.deepEqual(jev.REVIEW_MAP.high, { family: "gemini-neon", effort: "high", use: "기본 검수" });
  assert.deepEqual(jev.REVIEW_MAP.xhigh, { family: "gemini-neon", effort: "xhigh", use: "안전 경계 과제의 승인 확인 판정" });
  assert.deepEqual(Object.keys(jev.REVIEW_MAP), ["high", "xhigh"]);
  assert.ok(!JSON.stringify(jev.REVIEW_MAP).toLowerCase().includes("carbon"));
});

test("reviewerCommand: agy --model <slug> -p, 프롬프트는 마지막 인자, 자식 환경에서 뺄 키가 함께 나온다", () => {
  const c = jev.reviewerCommand("high");
  assert.deepEqual(c, { command: "agy", args: ["--model", "gemini-4-neon-high", "-p"], promptPosition: "last", childEnvRemove: ["GEMINI_API_KEY", "GOOGLE_API_KEY"] });
  assert.equal(jev.reviewerCommand("xhigh").args[1], "gemini-4-neon-xhigh");
  assert.throws(() => jev.reviewerCommand("carbon"), /검수 등급/);
});

test("reviewerEnv: GEMINI_API_KEY·GOOGLE_API_KEY 를 뺀 사본이고 원본은 그대로, 나머지 값은 유지", () => {
  const src = { GEMINI_API_KEY: "g", GOOGLE_API_KEY: "o", PATH: "p", HOME: "h" };
  const out = jev.reviewerEnv(src);
  assert.deepEqual(out, { PATH: "p", HOME: "h" });
  assert.equal(src.GEMINI_API_KEY, "g");
  assert.deepEqual(jev.reviewerEnv({}), {});
});

test("reviewerEnv: 대소문자를 가리지 않는다(Windows 환경 변수는 대소문자 무시) — gemini_api_key·Google_Api_Key 도 빠진다", () => {
  const src = { gemini_api_key: "a", Google_Api_Key: "b", GEMINI_API_KEY: "c", google_API_key: "d", PATH: "p", Gemini_Model: "m", GOOGLE_API_KEY_FILE: "f" };
  assert.deepEqual(jev.reviewerEnv(src), { PATH: "p", Gemini_Model: "m", GOOGLE_API_KEY_FILE: "f" });
  assert.equal(jev.isBlockedEnvKey("gemini_api_key"), true);
  assert.equal(jev.isBlockedEnvKey("GOOGLE_API_KEY_FILE"), false, "이름이 같을 때만 막는다(접두사만 같으면 아니다)");
  // 실제 spawn 환경에도 안 간다: 자식이 본 키 이름 중 차단 대상이 없어야 한다.
  const r = spawnSync(process.execPath, ["-e", "console.log(Object.keys(process.env).filter(k => /^(GEMINI|GOOGLE)_API_KEY$/i.test(k)).length)"],
    { env: jev.reviewerEnv({ ...process.env, gemini_api_key: "x", Google_Api_Key: "y" }), encoding: "utf8" });
  assert.equal(r.stdout.trim(), "0");
});

// ---- 요청 파일 읽기 -----------------------------------------------------------------------

test("parseReviewRequest: 머리말·제목·본문과 과제 id(글자·숫자가 섞인 첫 낱말)", () => {
  const a = jev.parseReviewRequest("TAB: main\n[검수 요청 1121-0030] dotskills dsjev1 — 제목\n본문 한 줄\n둘째 줄");
  assert.deepEqual(a, { taskId: "dsjev1", title: "[검수 요청 1121-0030] dotskills dsjev1 — 제목", body: "본문 한 줄\n둘째 줄" });
  assert.equal(jev.parseReviewRequest("TAB: rust\n[계약 검수 요청 1120-1940] rsun2b 계약 6회차 — x\nb").taskId, "rsun2b");
  assert.equal(jev.parseReviewRequest("﻿TAB: main\n[검수 요청 1] appcore1eb — x\nb").taskId, "appcore1eb");
  assert.equal(jev.parseReviewRequest("그냥 글\n둘째").taskId, null);
  assert.equal(jev.parseReviewRequest("").title, "");
});

// ---- 규칙 표 -------------------------------------------------------------------------------

test("SAFETY_RULES: 안전 경계 일곱 부류(원본 손상·경로 탈출·권한 우회·민감정보 노출)가 각각 걸리고, 문서 정리 글은 걸리지 않는다", () => {
  const cases = {
    "game-folder-write": "게임 폴더에 번역 파일을 쓴다",
    "apply-restore": "실패하면 원래대로 롤백한다",
    ledger: "복원 장부를 갱신한다",
    "path-escape": "경로 탈출을 막는다",
    delete: "임시 폴더를 삭제한다",
    "permission-bypass": "승인 우회로 착지하는 경로를 막는다",
    "secret-exposure": "로그에 API 키가 노출되지 않게 한다",
  };
  for (const [id, text] of Object.entries(cases)) {
    const r = jev.safetyByRules(text);
    assert.ok(r.safety && r.matched.includes(id), `${id}: ${JSON.stringify(r)}`);
  }
  assert.ok(jev.safetyByRules("Write files into the game folder atomically").matched.includes("game-folder-write"));
  assert.ok(jev.safetyByRules("junction and symlink escape").matched.includes("path-escape"));
  assert.ok(jev.safetyByRules("an auth bypass lets any caller skip the permission check").matched.includes("permission-bypass"));
  assert.ok(jev.safetyByRules("the token is leaked and credentials are printed").matched.includes("secret-exposure"));
  assert.ok(jev.safetyByRules("비밀값과 개인정보를 출력한다").matched.includes("secret-exposure"));
  assert.deepEqual(jev.safetyByRules("스킬 문서에 표를 더하고 설명을 다듬었습니다."), { safety: false, matched: [] });
});

// ---- CLI: 키 없이(규칙 표만) -----------------------------------------------------------------

test("CLI 키 없음: 안전 경계 아님 → high, 확인 판정 없음. 항상 exit 0 이고 모양이 고정이다", async () => {
  const r = await runCli(["review-tier", PLAIN], cleanEnv());
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(r.json, {
    taskId: "dsjev1", safety: false, source: "none", basis: "body-none", matched: [], pathsSource: "text",
    model: "gemini-4-neon-high", tier: "high", confirmOnApprove: false, plan: { first: "gemini-4-neon-high", confirm: null },
    reason: "안전 경계 아님 — 기본 gemini-4-neon-high 로 검수",
    cli: { command: "agy", args: ["--model", "gemini-4-neon-high", "-p"], promptPosition: "last", childEnvRemove: ["GEMINI_API_KEY", "GOOGLE_API_KEY"] },
  });
});

test("CLI 안전 경계: 첫 검수는 high, 승인 시 xhigh 확인 판정이 필요하다고 알린다", async () => {
  const r = await runCli(["review-tier", SAFE], cleanEnv());
  assert.equal(r.status, 0);
  const j = r.json;
  assert.equal(j.taskId, "fsafe1b");
  assert.equal(j.safety, true);
  assert.equal(j.source, "rule");
  assert.ok(j.matched.includes("game-folder-write") && j.matched.includes("path-escape"));
  assert.equal(j.model, "gemini-4-neon-high");
  assert.equal(j.confirmOnApprove, true);
  assert.equal(j.confirmModel, "gemini-4-neon-xhigh");
  assert.match(j.reason, /APPROVE/);
});

test("CLI --after-approve: 안전 경계면 xhigh 확인 판정, 아니면 확인 불필요(model null)", async () => {
  const s = (await runCli(["review-tier", SAFE, "--after-approve"], cleanEnv())).json;
  assert.equal(s.model, "gemini-4-neon-xhigh");
  assert.equal(s.tier, "xhigh");
  assert.equal(s.confirmOnApprove, false);
  assert.deepEqual(s.cli.args, ["--model", "gemini-4-neon-xhigh", "-p"]);
  const p = (await runCli(["review-tier", PLAIN, "--after-approve"], cleanEnv())).json;
  assert.equal(p.model, null);
  assert.equal(p.tier, null);
  assert.equal(p.cli, null);
  assert.equal(p.confirmOnApprove, false);
  assert.match(p.reason, /불필요/);
});

test("CLI --task 는 제목에서 뽑은 id 를 덮어쓴다", async () => {
  const j = (await runCli(["review-tier", PLAIN, "--task", "zz9"], cleanEnv())).json;
  assert.equal(j.taskId, "zz9");
});

test("CLI 사용법 오류는 exit 2: 파일 인자 없음·없는 파일·빈 파일", async () => {
  const empty = path.join(tmp, "empty.txt");
  fs.writeFileSync(empty, "  \n");
  for (const args of [["review-tier"], ["review-tier", path.join(tmp, "nope.txt")], ["review-tier", empty]]) {
    const r = await runCli(args, cleanEnv());
    assert.equal(r.status, 2, args.join(" ") + r.stderr);
  }
});

// ---- 판정 근거: [A] 줄·변경 경로가 먼저, 본문 낱말만으로는 올리지 않는다 ---------------------------------------

// appcore1eb 꼴: 오류 코드 envelope 한 줄 변경. "이유 설명" 줄에 복원·장부 낱말이 있지만 [A] 줄과 경로는 안전과 무관하다.
const ENVELOPE_BODY = [
  "변경: crates/acmeapp-core/src/ops.rs 의 execute 에서 checked_envelope 인자를 true 로 바꿨습니다.",
  "이유: 앞 회차 복원 장부 관련 지적과 충돌이 나서 한 줄만 고쳤습니다(복원 경로 자체는 안 건드림).",
  "- [A] ops.rs execute 의 한 줄 변경이 충돌 해결 범위를 넘는 동작 변경이 아닌지.",
  "- [A] 입력 처리 순서와 종료 코드가 그대로인지.",
].join("\n");

test("extractReviewSignals: [A] 줄과 경로 토큰만 뽑고, 드라이브 경로·주소·잡음 문장은 경로로 세지 않는다", () => {
  const s = jev.extractReviewSignals([
    "- [A] 게임 폴더에 쓰는 경로",
    "| 지적 | A 안전 | 규칙 |",
    "참고: E:/acmeapp/tmp/restore/reply.txt 와 https://github.com/a/restore/b/c",
    "변경: crates/acmeapp-fsafe/src/lib.rs, plugins/jev/scripts/jev.mjs.",
    "그냥 설명 문장 (a/b 비율).",
  ].join("\n"));
  assert.equal(s.aLines.length, 2);
  assert.ok(s.paths.includes("crates/acmeapp-fsafe/src/lib.rs") && s.paths.includes("plugins/jev/scripts/jev.mjs"));
  assert.ok(!s.paths.some(p => /tmp\/restore|github\.com/.test(p)), JSON.stringify(s.paths));
});

test("정형 요청(경로·[A] 줄이 있음): 본문 설명 낱말만으로는 안전 경계가 아니다 — weak 로만 알린다", async () => {
  const f = reqFile("[검수 요청 1121-0020] appcore1eb impl9 — 오류 코드 envelope", ENVELOPE_BODY);
  const j = (await runCli(["review-tier", f], cleanEnv())).json;
  assert.equal(j.safety, false);
  assert.equal(j.basis, "structured-none");
  assert.equal(j.confirmOnApprove, false);
  assert.ok(j.weak.includes("apply-restore") && j.weak.includes("ledger"), JSON.stringify(j));
});

test("[A] 줄에 안전 규칙이 걸리면 안전 경계다(근거 a-lines)", async () => {
  const body = "변경: crates/acmeapp-core/src/ops.rs\n- [A] 적용이 실패하면 게임 폴더를 원래대로 복원하는지.\n- [A] 경로 탈출을 막는지.";
  const j = (await runCli(["review-tier", reqFile("[검수 요청 1] rtrait9 — 적용", body)], cleanEnv())).json;
  assert.equal(j.safety, true);
  assert.equal(j.basis, "a-lines");
  assert.ok(j.matched.includes("apply-restore") && j.matched.includes("path-escape"));
});

test("변경 경로가 안전 경로(acmeapp-fsafe 등)면 [A] 줄이 평범해도 안전 경계다(근거 paths)", async () => {
  const body = "변경: crates/acmeapp-fsafe/src/lib.rs, crates/acmeapp-core/src/ops.rs\n- [A] 함수 이름이 바뀌어도 동작이 같은지.";
  const j = (await runCli(["review-tier", reqFile("[검수 요청 2] fsafe9 — 리팩터", body)], cleanEnv())).json;
  assert.equal(j.safety, true);
  assert.equal(j.basis, "paths");
  assert.deepEqual(j.matched, ["path:safe-write"]);
});

test("제목(과제 요약)에 안전 규칙이 걸리면 [A] 줄·경로가 없어도 안전 경계다(근거 title) — 옛 형식 요청의 적용·복원 과제", async () => {
  const body = "변경: .dualtrack/rtrait9/spec.md\n- [A] 명세 문장이 시험과 맞는지.";
  const j = (await runCli(["review-tier", reqFile("[검수 요청 4] rtrait9 — Artemis 적용·복원 고침", body)], cleanEnv())).json;
  assert.equal(j.safety, true);
  assert.equal(j.basis, "title");
  assert.deepEqual(j.matched, ["apply-restore"]);
});

test("프로젝트 설정 safetyTasks: 과제 id 가 정규식에 맞으면 안전 경계다(근거 task), 맞지 않으면 아니다", async () => {
  const proj = fs.mkdtempSync(path.join(tmp, "proj-"));
  fs.mkdirSync(path.join(proj, ".dotskills"));
  fs.writeFileSync(path.join(proj, ".dotskills", "review-tier.json"), JSON.stringify({ safetyTasks: ["^fsafe"] }));
  const body = "변경: .dualtrack/fsafe1/spec.md\n- [A] 명세 문장이 시험과 맞는지.";
  const yes = (await runCli(["review-tier", reqFile("[검수 요청 5] fsafe1 — 보충 확인", body), "--root", proj], cleanEnv())).json;
  assert.equal(yes.safety, true);
  assert.equal(yes.basis, "task");
  assert.deepEqual(yes.matched, ["task:config"]);
  const no = (await runCli(["review-tier", reqFile("[검수 요청 6] docs1 — 보충 확인", body), "--root", proj], cleanEnv())).json;
  assert.equal(no.safety, false);
  const noCfg = (await runCli(["review-tier", reqFile("[검수 요청 7] fsafe1 — 보충 확인", body)], cleanEnv())).json;
  assert.equal(noCfg.safety, false, "설정이 없으면 이름만으로는 올리지 않는다");
});

test("프로젝트 설정(.dotskills/review-tier.json): safetyPaths 로 경로를 더하고 ignorePaths 로 뺀다. 깨진 설정은 기본 표만 쓰고 알린다", async () => {
  const proj = fs.mkdtempSync(path.join(tmp, "proj-"));
  fs.mkdirSync(path.join(proj, ".dotskills"));
  const body = "변경: crates/acmeapp-state/src/db.rs, plugins/decision-memory/tests/backup.test.mjs\n- [A] 동작이 같은지.";
  const f = reqFile("[검수 요청 3] st1 — 상태", body);
  const none = (await runCli(["review-tier", f, "--root", proj], cleanEnv())).json;
  assert.deepEqual(none.matched, ["path:ledger-backup"], "설정이 없으면 기본 표만(backup 경로)");
  fs.writeFileSync(path.join(proj, ".dotskills", "review-tier.json"), JSON.stringify({ safetyPaths: ["acmeapp-state/"], ignorePaths: ["backup\\.test"] }));
  const cfg = (await runCli(["review-tier", f, "--root", proj], cleanEnv())).json;
  assert.deepEqual(cfg.matched, ["path:config"], "ignorePaths 가 backup 경로를 빼고 safetyPaths 가 state 를 더한다");
  fs.writeFileSync(path.join(proj, ".dotskills", "review-tier.json"), "{broken");
  const bad = (await runCli(["review-tier", f, "--root", proj], cleanEnv())).json;
  assert.deepEqual(bad.matched, ["path:ledger-backup"]);
  assert.match(bad.note, /프로젝트 설정을 못 읽어/);
});

// ---- Jev noul 보조 -----------------------------------------------------------------------------

const decEnv = url => cleanEnv({ OPENAI_API_KEY: "sk-test-FAKEOPENAIKEY0123456789", DECISIONS_BASE_URL: `${url}/v1/` });
const noulAnswer = p => ({ json: { model: "gpt-6-luna", answers: [{ type: "predicate", name: "safety", probability: p }], usage: { input_tokens: 5, output_tokens: 0, total_tokens: 5 } } });

test("규칙에 안 걸린 요청만 Jev 에 noul 로 한 번 묻고, 0.7 이상이면 안전 경계로 본다", async () => {
  const s = await fakeServer(() => noulAnswer(0.92));
  try {
    const j = (await runCli(["review-tier", PLAIN], decEnv(s.url))).json;
    assert.equal(s.reqs.length, 1);
    assert.equal(s.reqs[0].body.questions[0].type, "predicate");
    assert.equal(s.reqs[0].body.questions[0].name, "safety");
    assert.match(s.reqs[0].body.input, /dsjev1/);
    assert.equal(j.safety, true);
    assert.equal(j.source, "jev");
    assert.deepEqual(j.matched, ["jev-noul"]);
    assert.equal(j.confirmOnApprove, true);
  } finally { await s.close(); }
});

test("Jev 확률이 낮거나 애매하면 올리지 않고(애매하면 사실을 적는다), 규칙에 걸린 요청은 Jev 를 부르지 않는다", async () => {
  const lo = await fakeServer(() => noulAnswer(0.1));
  const mid = await fakeServer(() => noulAnswer(0.5));
  const unused = await fakeServer(() => noulAnswer(0.0));
  try {
    const a = (await runCli(["review-tier", PLAIN], decEnv(lo.url))).json;
    assert.equal(a.safety, false); assert.equal(a.source, "jev"); assert.equal(a.note, undefined);
    const b = (await runCli(["review-tier", PLAIN], decEnv(mid.url))).json;
    assert.equal(b.safety, false); assert.equal(b.source, "jev"); assert.match(b.note, /애매/);
    const c = (await runCli(["review-tier", SAFE], decEnv(unused.url))).json;
    assert.equal(c.source, "rule");
    assert.equal(unused.reqs.length, 0, "규칙에 걸리면 모델에 묻지 않는다");
  } finally { await lo.close(); await mid.close(); await unused.close(); }
});

test("Jev 호출이 실패하면 규칙 표만 쓰고(source fallback) 그 이유를 적는다. --no-jev 는 아예 부르지 않는다", async () => {
  const bad = await fakeServer(() => ({ status: 400, json: { error: { message: "bad request" } } }));
  try {
    const f = (await runCli(["review-tier", PLAIN], decEnv(bad.url))).json;
    assert.equal(f.safety, false);
    assert.equal(f.source, "fallback");
    assert.match(f.note, /규칙 표만/);
    assert.equal(f.model, "gemini-4-neon-high");
    const before = bad.reqs.length;
    const n = (await runCli(["review-tier", PLAIN, "--no-jev"], decEnv(bad.url))).json;
    assert.equal(n.source, "none");
    assert.equal(bad.reqs.length, before, "--no-jev 는 서버를 부르지 않는다");
  } finally { await bad.close(); }
});

// ---- 믿지 않는 서버 응답: 확률은 0~1 유한수일 때만 유효 ---------------------------------------------------------

test("normalizeDecisionAnswer: 범위 밖·비숫자 확률은 답 형식 오류(null), 정상 값은 그대로", () => {
  for (const bad of [-0.5, 1.5, "0.9", null, Infinity, undefined]) {
    assert.equal(jev.normalizeDecisionAnswer({ type: "predicate", probability: bad }), null, String(bad));
  }
  assert.equal(jev.normalizeDecisionAnswer({ type: "choice", choice: "a", confidence: 1.2, probabilities: [{ value: "a", probability: 0.5 }] }), null);
  assert.equal(jev.normalizeDecisionAnswer({ type: "choice", choice: "a", confidence: 0.9, probabilities: [{ value: "a", probability: 2 }] }), null);
  assert.equal(jev.normalizeDecisionAnswer({ type: "score", score: 1, confidence: -1, probabilities: [] }), null);
  assert.equal(jev.normalizeDecisionAnswer(null), null);
  assert.deepEqual(jev.normalizeDecisionAnswer({ type: "predicate", probability: 0.25 }), { noul: 0.25, confidence: 0.75, confidence_source: "derived" });
  assert.equal(jev.normalizeDecisionAnswer({ type: "choice", choice: "a", confidence: 0.9, probabilities: [{ value: "a", probability: 0.9 }] }).choice, "a");
});

test("Decisions 가 범위 밖 확률(-0.5·1.5·문자열)을 주면 답 형식 오류로 보고 규칙 표만 쓴다(source fallback, 안전 경계로 올리지 않는다)", async () => {
  for (const p of [-0.5, 1.5, "0.9"]) {
    const s = await fakeServer(() => noulAnswer(p));
    try {
      const j = (await runCli(["review-tier", PLAIN], decEnv(s.url))).json;
      assert.equal(j.safety, false, String(p));
      assert.equal(j.source, "fallback", String(p));
      assert.match(j.note, /규칙 표만/, String(p));
      assert.equal(j.confirmOnApprove, false);
    } finally { await s.close(); }
  }
});

test("Jev(TypeSafe) 백엔드가 범위 밖·비숫자 noul 을 줘도 같다(reviewTier 가 직접 확인한다)", async () => {
  for (const noul of [1.5, -0.5, "0.9", null]) {
    const s = await fakeServer(() => ({ json: { model: "jev-latest", answers: { safety: { noul, confidence: 0.9 } }, usage: { input_tokens: 1, output_tokens: 0 } } }));
    try {
      const env = cleanEnv({ TYPESAFE_API_KEY: "ts-test-FAKETYPESAFEKEY0123456789", TYPESAFE_ENDPOINT: s.url + "/v1/systemone" });
      const j = (await runCli(["review-tier", PLAIN], env)).json;
      assert.equal(j.backend ?? "jev", "jev");
      assert.equal(j.safety, false, String(noul));
      assert.equal(j.source, "fallback", String(noul));
      assert.match(j.note, /0~1|규칙 표만/, String(noul));
    } finally { await s.close(); }
  }
});

test("정형 요청이면 Jev 에는 본문 전체가 아니라 [A] 줄과 경로 요약만 보낸다", async () => {
  const s = await fakeServer(() => noulAnswer(0.1));
  try {
    const f = reqFile("[검수 요청 1121-0020] appcore1eb impl9 — 오류 코드 envelope", ENVELOPE_BODY);
    await runCli(["review-tier", f], decEnv(s.url));
    assert.equal(s.reqs.length, 1);
    const sent = s.reqs[0].body.input;
    assert.match(sent, /\[A\] ops\.rs execute/);
    assert.match(sent, /crates\/acmeapp-core\/src\/ops\.rs/);
    assert.ok(!sent.includes("복원 장부"), "이유 설명 줄은 보내지 않는다");
  } finally { await s.close(); }
});

// ---- 크레딧 알림 -----------------------------------------------------------------------------------------------

test("Jev 크레딧 부족으로 Decisions 가 대신 답하면 review-tier 도 notice 를 stderr 와 출력에 남긴다", async () => {
  const jevServer = await fakeServer(() => ({ status: 402, json: { error: { message: "insufficient credits" } } }));
  const dec = await fakeServer(() => noulAnswer(0.1));
  try {
    const env = cleanEnv({ TYPESAFE_API_KEY: "ts-test-FAKETYPESAFEKEY0123456789", TYPESAFE_ENDPOINT: jevServer.url + "/v1/systemone",
      OPENAI_API_KEY: "sk-test-FAKEOPENAIKEY0123456789", DECISIONS_BASE_URL: dec.url + "/v1/" });
    const r = await runCli(["review-tier", PLAIN], env);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stderr, /충전/);
    assert.match(r.json.notice, /충전/);
    assert.equal(r.json.source, "jev");
  } finally { await jevServer.close(); await dec.close(); }
});

// ---- dsjev1c: 정형 조건·경로 토큰·safetyTasks 전 분기·응답 형식·설정 형식 ----------------------------------------------

test("extractReviewSignals: a/b·0/1·Windows/Linux·owner/repo 같은 슬래시 어구는 경로가 아니고, 역슬래시 경로는 슬래시로 정규화해 뽑는다", () => {
  const s = jev.extractReviewSignals("비율 a/b, 0/1, Windows/Linux, owner/repo 와 crates\\acmeapp-fsafe\\src\\lib.rs 그리고 docs/readme.md");
  assert.deepEqual(s.paths.sort(), ["crates/acmeapp-fsafe/src/lib.rs", "docs/readme.md"]);
});

test("[A] 줄이 없으면 경로·슬래시 어구가 있어도 정형이 아니다 — 본문 규칙 표가 그대로 걸리고 Jev 에도 본문이 간다", async () => {
  const body = "Windows/Linux 둘 다 돈다. docs/readme.md 도 고쳤다. 게임 폴더에 파일을 쓰기 전에 경로 탈출을 막는다.";
  const j = (await runCli(["review-tier", reqFile("[검수 요청 8] mix1 — 정리", body)], cleanEnv())).json;
  assert.equal(j.safety, true);
  assert.equal(j.basis, "body");
  const s = await fakeServer(() => noulAnswer(0.1));
  try {
    const plain = reqFile("[검수 요청 9] mix2 — 정리", "Windows/Linux 둘 다 돈다. docs/readme.md 도 고쳤다. 문서 문장을 다듬었다.");
    const r = (await runCli(["review-tier", plain], decEnv(s.url))).json;
    assert.equal(r.safety, false);
    assert.equal(s.reqs.length, 1);
    assert.match(s.reqs[0].body.input, /문서 문장을 다듬었다/, "[A] 줄이 없으면 본문 전체가 Jev 로 간다");
  } finally { await s.close(); }
});

test("역슬래시 안전 경로(crates\\acmeapp-fsafe\\src\\lib.rs)도 안전 경로 표에 걸린다", async () => {
  const body = "변경: crates\\acmeapp-fsafe\\src\\lib.rs\n- [A] 동작이 같은지.";
  const j = (await runCli(["review-tier", reqFile("[검수 요청 10] fsx — 리팩터", body)], cleanEnv())).json;
  assert.equal(j.safety, true);
  assert.deepEqual(j.matched, ["path:safe-write"]);
});

test("safetyTasks 는 비정형 분기와 --task 덮어쓰기에서도 적용된다", async () => {
  const proj = fs.mkdtempSync(path.join(tmp, "proj-"));
  fs.mkdirSync(path.join(proj, ".dotskills"));
  fs.writeFileSync(path.join(proj, ".dotskills", "review-tier.json"), JSON.stringify({ safetyTasks: ["^fsafe"] }));
  const f = reqFile("[검수 요청 11] docs9 — 문서만", "문서 문장을 다듬었다.");   // [A] 줄·경로·안전 낱말 없음(비정형)
  const a = (await runCli(["review-tier", f, "--root", proj], cleanEnv())).json;
  assert.equal(a.safety, false);
  const b = (await runCli(["review-tier", f, "--root", proj, "--task", "fsafe7"], cleanEnv())).json;
  assert.equal(b.safety, true);
  assert.deepEqual(b.matched, ["task:config"]);
  assert.equal(b.basis, "task");
  const c = (await runCli(["review-tier", reqFile("[검수 요청 12] fsafe2 — 문서만", "문서 문장을 다듬었다."), "--root", proj], cleanEnv())).json;
  assert.equal(c.safety, true, "제목에서 뽑은 id 로도 비정형 분기에서 적용");
});

test("normalizeDecisionAnswer: 비배열 probabilities(객체·문자열·숫자)는 예외 없이 답 형식 오류(null)다", () => {
  for (const bad of [{}, "x", 7, true]) {
    for (const type of ["choice", "score"]) {
      assert.equal(jev.normalizeDecisionAnswer({ type, choice: "a", score: 1, confidence: 0.9, probabilities: bad }), null, type + JSON.stringify(bad));
    }
  }
  assert.ok(jev.normalizeDecisionAnswer({ type: "choice", choice: "a", confidence: 0.9 }), "probabilities 가 없으면 허용");
});

test("Decisions 서버가 probabilities 를 객체로 주어도 choice 호출이 예외 없이 ok:false(exit 1)로 끝난다", async () => {
  const s = await fakeServer(() => ({ json: { model: "gpt-6-luna", answers: [{ type: "choice", name: "q", choice: "a", confidence: 0.9, probabilities: { a: 1 } }], usage: {} } }));
  try {
    const r = await runCli(["choice", "고르시오", "--option", "a=가", "--option", "b=나", "--state", "x"], decEnv(s.url));
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.equal(r.json.ok, false);
    assert.match(r.json.error, /형식/);
  } finally { await s.close(); }
});

test("loadReviewConfig: 비객체 JSON·비문자열 원소·빈 문자열·잘못된 정규식은 기본 표만 쓰고 error 로 알린다(빈 정규식이 기본 안전 경로를 무력화하지 못한다)", async () => {
  const proj = fs.mkdtempSync(path.join(tmp, "proj-"));
  fs.mkdirSync(path.join(proj, ".dotskills"));
  const cfg = path.join(proj, ".dotskills", "review-tier.json");
  const body = "변경: crates/acmeapp-fsafe/src/lib.rs\n- [A] 동작이 같은지.";
  const f = reqFile("[검수 요청 13] fsc — 리팩터", body);
  const cases = { 배열: "[]", 숫자: "7", 널: "null", 비문자열: '{"safetyPaths":[1]}', 빈문자열: '{"ignorePaths":[""]}', 공백만: '{"safetyTasks":["  "]}',
    비배열: '{"safetyPaths":"abc"}', 잘못된정규식: '{"safetyPaths":["(["]}' };
  for (const [name, text] of Object.entries(cases)) {
    fs.writeFileSync(cfg, text);
    const j = (await runCli(["review-tier", f, "--root", proj], cleanEnv())).json;
    assert.match(j.note, /프로젝트 설정을 못 읽어/, name);
    assert.deepEqual(j.matched, ["path:safe-write"], name + ": 기본 안전 경로 표는 그대로");
  }
  const direct = jev.loadReviewConfig(proj);
  assert.ok(direct.error);
  fs.writeFileSync(cfg, '{"safetyPaths":["x"]}');
  assert.equal(jev.loadReviewConfig(proj).error, undefined);
});

// ---- dsjev1d: [A] 앵커, 제목 직접 근거, 애매 구간 fail-closed, 비객체 응답 ----------------------------------------

test("본문 문장 속 [A]·A 부류 언급은 [A] 줄이 아니다: 정형이 되지 않고 본문 규칙이 그대로 걸린다", async () => {
  const body = "직전 HOLD([A] 0·[B] 1)을 반영했다. 검수 기준([A]·[B]·[C])을 따랐고 A 부류 없음이다. 게임 폴더에 파일을 쓰기 전에 경로 탈출을 막는다.";
  assert.equal(jev.extractReviewSignals(body).aLines.length, 0);
  const j = (await runCli(["review-tier", reqFile("[검수 요청 20] refx1 — 재검수", body)], cleanEnv())).json;
  assert.equal(j.basis, "body");
  assert.equal(j.safety, true);
  assert.ok(j.matched.includes("game-folder-write") && j.matched.includes("path-escape"));
});

test("줄 머리 [A] 항목은 여전히 [A] 줄이다", () => {
  for (const l of ["- [A] 적용 실패 시 복원하는지", "1. [A] 경로", "| [A] 셀 |", "[A] 머리", "| A 안전 | 규칙 |"]) {
    assert.equal(jev.extractReviewSignals(l).aLines.length, 1, l);
  }
});

test("제목의 복원·장부·삭제는 정형·비정형 모두 직접 근거다: 모호로 강등하지 않고 안전 경계", async () => {
  const f1 = reqFile("[검수 요청 21] tit1 — 적용·복원 장부 정리", "문서 문장을 다듬었다.");
  const j = (await runCli(["review-tier", f1], cleanEnv())).json;
  assert.equal(j.safety, true);
  assert.equal(j.basis, "body");
  assert.ok(j.matched.includes("apply-restore") && j.matched.includes("ledger"), JSON.stringify(j));
  assert.equal(j.source, "rule");
});

test("명확히 낮은 답(0.3 이하)만 일반 낱말을 weak 로 내린다", async () => {
  const f = reqFile("[검수 요청 23] amb4 — 정리", "임시 폴더를 삭제하는 코드를 고쳤다.");
  const low = await fakeServer(() => noulAnswer(0.2));
  try {
    const j = (await runCli(["review-tier", f], decEnv(low.url))).json;
    assert.equal(j.safety, false);
    assert.deepEqual(j.weak, ["delete"]);
  } finally { await low.close(); }
});

test("200 OK 인데 본문이 객체가 아니면(null·배열·숫자) 예외 없이 답 형식 오류(ok:false)다", async () => {
  for (const json of [null, [1], 7]) {
    const s = await fakeServer(() => ({ json }));
    try {
      const r = await runCli(["choice", "고르시오", "--option", "a=가", "--option", "b=나", "--state", "x"], decEnv(s.url));
      assert.equal(r.status, 1, JSON.stringify(json) + r.stdout + r.stderr);
      assert.equal(r.json.ok, false);
      assert.doesNotMatch(r.stderr, /TypeError/);
      assert.equal(s.reqs.length, 1, "형식 오류는 재시도하지 않는다");
    } finally { await s.close(); }
  }
});

test("Jev(TypeSafe) 200 OK 비객체 응답도 review-tier 를 exit 0 으로 끝낸다(규칙 표로 돌아감)", async () => {
  const s = await fakeServer(() => ({ json: null }));
  try {
    const env = cleanEnv({ TYPESAFE_API_KEY: "ts-test-FAKETYPESAFEKEY0123456789", TYPESAFE_ENDPOINT: s.url + "/v1/systemone" });
    const r = await runCli(["review-tier", PLAIN], env);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.json.source, "fallback");
  } finally { await s.close(); }
});

test("불릿 속 [A] 참조(- 직전 HOLD([A] 0·[B] 1))는 [A] 줄이 아니다", () => {
  assert.equal(jev.extractReviewSignals("- 직전 HOLD([A] 0·[B] 1) 을 반영했다").aLines.length, 0);
  assert.equal(jev.extractReviewSignals("- [A] 실제 점검 항목").aLines.length, 1);
});

test("TypeSafe 200 OK 비객체 응답은 재시도하지 않고 한 번에 답 형식 오류로 끝난다", async () => {
  const s = await fakeServer(() => ({ json: null }));
  try {
    const env = cleanEnv({ TYPESAFE_API_KEY: "ts-test-FAKETYPESAFEKEY0123456789", TYPESAFE_ENDPOINT: s.url + "/v1/systemone" });
    const r = await runCli(["choice", "고르시오", "--option", "a=가", "--option", "b=나", "--state", "x"], env);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.equal(r.json.ok, false);
    assert.equal(s.reqs.length, 1, "형식 오류는 재시도하지 않는다");
  } finally { await s.close(); }
});

// ---- dsjev1e: 커밋 범위의 실제 변경 경로(git)가 요청서 글보다 우선 --------------------------------------------------

function git(dir, ...args) {
  const r = spawnSync("git", ["-C", dir, "-c", "user.email=t@t", "-c", "user.name=t", "-c", "commit.gpgsign=false", ...args], { encoding: "utf8" });
  assert.equal(r.status, 0, args.join(" ") + r.stderr);
  return r.stdout.trim();
}
/** 가짜 저장소: base 커밋 뒤 head 커밋이 files 를 바꾼다. {dir, base, head}. */
function fakeRepo(files) {
  const dir = fs.mkdtempSync(path.join(tmp, "repo-"));
  git(dir, "init", "-q");
  fs.writeFileSync(path.join(dir, "README.md"), "x\n");
  git(dir, "add", "-A"); git(dir, "commit", "-q", "-m", "base");
  const base = git(dir, "rev-parse", "HEAD");
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  }
  git(dir, "add", "-A"); git(dir, "commit", "-q", "-m", "head");
  return { dir, base, head: git(dir, "rev-parse", "HEAD") };
}
const rangeBody = (repoName, r) => `저장소 ${repoName}, 브랜치 x, 커밋 범위 ${r.base}..${r.head}\n변경: 문서만 고쳤습니다.\n시험 통과.`;

test("extractCommitRange: BASE..HEAD 와 저장소 이름을 찾고, 범위가 없으면 null", () => {
  const r = jev.extractCommitRange("저장소 acmeapp/acmeapp, 커밋 범위 3a00f15..751b18b0767b70dff01df34e723005acd10535e6");
  assert.deepEqual(r, { base: "3a00f15", head: "751b18b0767b70dff01df34e723005acd10535e6", repo: "acmeapp/acmeapp" });
  assert.equal(jev.extractCommitRange("범위 없음 a..b"), null, "7자 미만 해시는 범위가 아니다");
  assert.equal(jev.extractCommitRange("그냥 글"), null);
  assert.equal(jev.extractCommitRange("compare/f69c96b...4b79bfd").head, "4b79bfd");
});

test("요청서 글에 안전 경로가 없어도 커밋 범위의 실제 변경 파일이 safetyPaths 에 걸리면 안전 경계다(fsafe1c)", async () => {
  const r = fakeRepo({ "crates/acmeapp-fsafe/src/lib.rs": "pub fn f() {}\n", "docs/readme.md": "x\n" });
  const proj = fs.mkdtempSync(path.join(tmp, "proj-"));
  fs.mkdirSync(path.join(proj, ".dotskills"));
  fs.writeFileSync(path.join(proj, ".dotskills", "review-tier.json"), JSON.stringify({ repos: { "acmeapp/acmeapp": r.dir } }));
  const f = reqFile("[검수 요청 30] fsafe1c — 이름 정리", rangeBody("acmeapp/acmeapp", r));
  const j = (await runCli(["review-tier", f, "--root", proj], cleanEnv())).json;
  assert.equal(j.safety, true, JSON.stringify(j));
  assert.equal(j.pathsSource, "git");
  assert.equal(j.changedFiles, 2);
  assert.deepEqual(j.matched, ["path:safe-write"]);
  assert.equal(j.confirmOnApprove, true);
});

test("요청서 글에 적힌 경로보다 git 변경 경로가 우선한다: 글이 안전 경로를 말해도 실제 변경이 아니면 아니다", async () => {
  const r = fakeRepo({ "docs/guide.md": "x\n" });
  const body = rangeBody("a/b", r) + "\n변경: crates/acmeapp-fsafe/src/lib.rs (글에만 있음)";
  const j = (await runCli(["review-tier", reqFile("[검수 요청 31] doc1 — 문서", body), "--root", r.dir], cleanEnv())).json;
  assert.equal(j.pathsSource, "git");
  assert.equal(j.safety, false);
});

test("설정 repos 가 없어도 --root 가 그 저장소이면 쓴다(커밋이 실제로 있어야 한다)", async () => {
  const r = fakeRepo({ "crates/acmeapp-fsafe/src/x.rs": "1\n" });
  const j = (await runCli(["review-tier", reqFile("[검수 요청 32] fsafe1d — 정리", rangeBody("any/repo", r)), "--root", r.dir], cleanEnv())).json;
  assert.equal(j.safety, true);
  assert.equal(j.pathsSource, "git");
});

test("git 으로 확인 못 하면(없는 커밋·다른 저장소·없는 폴더) 요청서 글로 돌아가고 note 로 알린다", async () => {
  const other = fakeRepo({ "docs/a.md": "x\n" });
  const bogus = { base: "deadbee", head: "cafef00" };
  const f = reqFile("[검수 요청 33] fb1 — 정리", rangeBody("x/y", bogus) + "\n변경: crates/acmeapp-fsafe/src/lib.rs");
  const a = (await runCli(["review-tier", f, "--root", other.dir], cleanEnv())).json;
  assert.equal(a.pathsSource, "text");
  assert.match(a.note, /커밋 범위를 git 으로 확인하지 못해/);
  assert.equal(a.safety, true, "글에 적힌 안전 경로는 그대로 쓴다");
  const nodir = fs.mkdtempSync(path.join(tmp, "nogit-"));
  const b = (await runCli(["review-tier", reqFile("[검수 요청 34] fb2 — 정리", rangeBody("x/y", other)), "--root", nodir], cleanEnv())).json;
  assert.equal(b.pathsSource, "text");
  assert.match(b.note, /git 으로 확인하지 못해/);
});

test("커밋 범위가 없으면 지금처럼 요청서 글만 본다(pathsSource text)", async () => {
  const j = (await runCli(["review-tier", reqFile("[검수 요청 35] nr1 — 문서", "변경: docs/a.md")], cleanEnv())).json;
  assert.equal(j.pathsSource, "text");
  assert.equal(j.changedFiles, undefined);
});

test("설정 repos 형식이 틀리면 기본 표만 쓰고 note 로 알린다", async () => {
  const proj = fs.mkdtempSync(path.join(tmp, "proj-"));
  fs.mkdirSync(path.join(proj, ".dotskills"));
  for (const bad of ['{"repos":[]}', '{"repos":{"a/b":""}}', '{"repos":{"a/b":5}}', '{"repos":"x"}']) {
    fs.writeFileSync(path.join(proj, ".dotskills", "review-tier.json"), bad);
    const j = (await runCli(["review-tier", PLAIN, "--root", proj], cleanEnv())).json;
    assert.match(j.note, /프로젝트 설정을 못 읽어/, bad);
  }
});

// ---- dsjev1f: 애매한 검수는 high 만(기본), 설정 ambiguous=confirm 이면 보수적으로 xhigh 확인 -----------------------

function configProj(obj) {
  const proj = fs.mkdtempSync(path.join(tmp, "proj-"));
  fs.mkdirSync(path.join(proj, ".dotskills"));
  fs.writeFileSync(path.join(proj, ".dotskills", "review-tier.json"), typeof obj === "string" ? obj : JSON.stringify(obj));
  return proj;
}
const GENERIC = () => reqFile("[검수 요청 40] amb9 — 정리", "임시 폴더를 삭제하는 코드를 고쳤다.");

test("애매(일반 낱말만 걸림, Jev 없음): 기본은 high 검수만이고 xhigh 확인이 없다 — ambiguous:true 와 weak 로 알린다", async () => {
  const j = (await runCli(["review-tier", GENERIC()], cleanEnv())).json;
  assert.equal(j.safety, false);
  assert.equal(j.ambiguous, true);
  assert.equal(j.confirmOnApprove, false);
  assert.equal(j.basis, "body-generic");
  assert.deepEqual(j.weak, ["delete"]);
  assert.match(j.note, /high 검수만/);
  const after = (await runCli(["review-tier", GENERIC(), "--after-approve"], cleanEnv())).json;
  assert.equal(after.model, null, "확인 판정 없음");
});

test("설정 ambiguous=confirm 이면 애매 요청을 보수적으로 안전 경계로 올린다(이전 동작)", async () => {
  const proj = configProj({ ambiguous: "confirm" });
  const j = (await runCli(["review-tier", GENERIC(), "--root", proj], cleanEnv())).json;
  assert.equal(j.safety, true);
  assert.equal(j.confirmOnApprove, true);
  assert.deepEqual(j.matched, ["delete"]);
  assert.equal(j.ambiguous, undefined);
  assert.match(j.note, /ambiguous=confirm/);
});

test("애매 요청에서 Jev: 0.3 이하는 명확히 아님(ambiguous 표시 없음), 0.7 이상은 안전 경계, 0.3~0.7·실패는 애매(high 만)", async () => {
  const f = GENERIC();
  const lo = await fakeServer(() => noulAnswer(0.2));
  const hi = await fakeServer(() => noulAnswer(0.95));
  const mid = await fakeServer(() => noulAnswer(0.5));
  const bad = await fakeServer(() => ({ status: 400, json: { error: { message: "bad" } } }));
  try {
    const a = (await runCli(["review-tier", f], decEnv(lo.url))).json;
    assert.equal(a.safety, false); assert.equal(a.ambiguous, undefined); assert.deepEqual(a.weak, ["delete"]);
    const b = (await runCli(["review-tier", f], decEnv(hi.url))).json;
    assert.equal(b.safety, true); assert.deepEqual(b.matched, ["jev-noul"]);
    const c = (await runCli(["review-tier", f], decEnv(mid.url))).json;
    assert.equal(c.safety, false); assert.equal(c.ambiguous, true); assert.equal(c.confirmOnApprove, false);
    const d = (await runCli(["review-tier", f], decEnv(bad.url))).json;
    assert.equal(d.safety, false); assert.equal(d.ambiguous, true);
    const proj = configProj({ ambiguous: "confirm" });
    const e = (await runCli(["review-tier", f, "--root", proj], decEnv(mid.url))).json;
    assert.equal(e.safety, true, "confirm 설정이면 애매 구간도 올린다");
    const g = (await runCli(["review-tier", f, "--root", proj], decEnv(lo.url))).json;
    assert.equal(g.safety, false, "confirm 이어도 0.3 이하는 명확히 아님");
  } finally { await lo.close(); await hi.close(); await mid.close(); await bad.close(); }
});

test("규칙에 아무것도 안 걸린 요청이 Jev 0.3~0.7 이어도 올리지 않고, note 는 사실대로(올림이라 쓰지 않는다)", async () => {
  const mid = await fakeServer(() => noulAnswer(0.5));
  try {
    const j = (await runCli(["review-tier", PLAIN], decEnv(mid.url))).json;
    assert.equal(j.safety, false);
    assert.equal(j.ambiguous, undefined);
    assert.doesNotMatch(j.note || "", /올림/);
    assert.match(j.note, /올리지 않음/);
  } finally { await mid.close(); }
});

test("애매 정책이어도 실제 안전 근거(경로·[A] 줄·강한 규칙·제목·safetyTasks)는 그대로 xhigh 확인이다", async () => {
  const strong = (await runCli(["review-tier", reqFile("[검수 요청 41] st9 — 정리", "게임 폴더에 파일을 쓰기 전에 경로 탈출을 막는다. 임시 폴더를 삭제한다.")], cleanEnv())).json;
  assert.equal(strong.safety, true);
  assert.equal(strong.confirmOnApprove, true);
  const title = (await runCli(["review-tier", reqFile("[검수 요청 42] st8 — 적용·복원 정리", "문서 문장을 다듬었다.")], cleanEnv())).json;
  assert.equal(title.safety, true);
  const aline = (await runCli(["review-tier", reqFile("[검수 요청 43] st7 — 정리", "- [A] 임시 폴더를 삭제해도 원본이 보존되는지.")], cleanEnv())).json;
  assert.equal(aline.safety, true);
  // 경로(요청서 글의 경로 토큰)와 프로젝트 safetyTasks 도 같은 xhigh 확인이다(제목이 다섯 근거를 적었으므로 다섯을 모두 단언한다).
  const path5 = (await runCli(["review-tier", reqFile("[검수 요청 44] st6 — 정리", "변경: crates/acmeapp-fsafe/src/lib.rs 의 문서 주석.")], cleanEnv())).json;
  assert.equal(path5.safety, true);
  assert.equal(path5.confirmOnApprove, true);
  const tproj = configProj({ safetyTasks: ["^st5$"] });
  const task5 = (await runCli(["review-tier", reqFile("[검수 요청 45] st5 — 정리", "문서 문장을 다듬었다."), "--root", tproj], cleanEnv())).json;
  assert.equal(task5.safety, true);
  assert.equal(task5.confirmOnApprove, true);
});

test("path-escape: 평범한 상대 경로(../../tools/x.py)는 경로 탈출이 아니고, 경로 탈출·링크 낱말은 그대로 잡는다", () => {
  assert.equal(jev.safetyByRules("python ../../tools/ci/worker_preload.py -- npm test").safety, false);
  assert.equal(jev.safetyByRules("번들 카탈로그 경로를 packages/core/.../bundled.json 으로").safety, false);
  assert.ok(jev.safetyByRules("path traversal with ../ is blocked").matched.includes("path-escape"));
  assert.ok(jev.safetyByRules("경로 탈출을 막는다").matched.includes("path-escape"));
  assert.ok(jev.safetyByRules("junction 과 symlink 를 따라가지 않는다").matched.includes("path-escape"));
});

test("설정 ambiguous 형식: high·confirm 만 받고 그 밖은 기본 표(high)로 쓰며 note 로 알린다", async () => {
  for (const bad of ['{"ambiguous":"yes"}', '{"ambiguous":1}', '{"ambiguous":null}']) {
    const proj = configProj(bad);
    const j = (await runCli(["review-tier", GENERIC(), "--root", proj], cleanEnv())).json;
    assert.match(j.note, /프로젝트 설정을 못 읽어/, bad);
    assert.equal(j.safety, false, "기본은 high 만");
  }
  assert.equal(jev.loadReviewConfig(configProj({ ambiguous: "high" })).ambiguous, "high");
  assert.equal(jev.loadReviewConfig(configProj({})).ambiguous, "high");
  assert.equal(jev.loadReviewConfig(configProj({ ambiguous: "confirm" })).ambiguous, "confirm");
});
