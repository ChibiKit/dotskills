// node --test plugins/jev/tests/dsjev1h.test.mjs
// dsjev1h: dsjev1f·dsjev1g 사후 검수(HOLD)가 재현한 결함을 같은 부류까지 닫는다. 각 부류마다 가짜 서버·가짜 git 저장소로 먼저 적색을 본다.
//   1 [A] 표기(표의 분류 칸·굵은 글씨)  2 과제 id(하이픈)  3 설정 한 칸의 오류가 나머지를 버림  4 git 변경 경로(저장소: 표기·한글 이름·이름 바꿈·갈라진 범위)
//   5 승인 단계의 확인 의무 보존(첫 판정 기록)  6 형식이 틀린 Jev 답  7 캐시(백엔드·엔드포인트·요청·SHA·만료·검증)  8 Rust 작업 요약(인자 단위)
//   9 --timeout-ms·--retries 범위  10 "삭제 없음" 같은 부정 문구
// 네트워크를 쓰지 않는다. 127.0.0.1 가짜 서버만 쓰고 자식 환경에서 진짜 키를 지운다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { base, tmp, jev, reqFile, proj, review } from "./support/dsjev1h-env.mjs";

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
