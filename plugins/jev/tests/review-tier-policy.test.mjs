// node --test plugins/jev/tests/review-tier-policy.test.mjs
// 정형 조건·git 변경 경로·애매 요청 정책. 네트워크를 쓰지 않는다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { base, tmp, jev, cleanEnv, fakeServer, runCli, reqFile, PLAIN, decEnv, noulAnswer } from "./support/review-tier-env.mjs";
import { FAKE_OPENAI, FAKE_TYPESAFE } from "./support/fake-keys.mjs";

// ---- 크레딧 알림 -----------------------------------------------------------------------------------------------

test("Jev 크레딧 부족으로 Decisions 가 대신 답하면 review-tier 도 notice 를 stderr 와 출력에 남긴다", async () => {
  const jevServer = await fakeServer(() => ({ status: 402, json: { error: { message: "insufficient credits" } } }));
  const dec = await fakeServer(() => noulAnswer(0.1));
  try {
    const env = cleanEnv({ TYPESAFE_API_KEY: FAKE_TYPESAFE, TYPESAFE_ENDPOINT: jevServer.url + "/v1/systemone",
      OPENAI_API_KEY: FAKE_OPENAI, DECISIONS_BASE_URL: dec.url + "/v1/" });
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
    const env = cleanEnv({ TYPESAFE_API_KEY: FAKE_TYPESAFE, TYPESAFE_ENDPOINT: s.url + "/v1/systemone" });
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
    const env = cleanEnv({ TYPESAFE_API_KEY: FAKE_TYPESAFE, TYPESAFE_ENDPOINT: s.url + "/v1/systemone" });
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
