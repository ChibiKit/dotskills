// node --test plugins/jev/tests/review-tier.test.mjs
// 검수 모델 판단(jev review-tier): 모델 표 한 곳, 규칙 표, 요청 파일 읽기, 승인 뒤 확인 판정, Jev noul 보조.
// 네트워크를 쓰지 않는다. Jev 호출은 127.0.0.1 가짜 서버(node:http)로 막고, 모든 자식 환경에서 진짜 키를 지운다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { tmp, jev, cleanEnv, fakeServer, runCli, reqFile, PLAIN, SAFE, decEnv, noulAnswer } from "./support/review-tier-env.mjs";
import { FAKE_TYPESAFE } from "./support/fake-keys.mjs";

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
    degraded: true, confidence_source: "degraded", fallback_reason: "no-backend",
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
      const env = cleanEnv({ TYPESAFE_API_KEY: FAKE_TYPESAFE, TYPESAFE_ENDPOINT: s.url + "/v1/systemone" });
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
