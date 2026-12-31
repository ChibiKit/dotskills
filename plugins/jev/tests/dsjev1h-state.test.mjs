// node --test plugins/jev/tests/dsjev1h-state.test.mjs
// 승인 단계의 확인 의무·형식이 틀린 답·캐시·인자 범위·부정 문구.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { base, newHome, jev, cleanEnv, fakeServer, runCli, jevNoul, decNoul, jevEnv, reqFile, proj, NOKEY, review } from "./support/dsjev1h-env.mjs";
import { FAKE_OPENAI, FAKE_TYPESAFE } from "./support/fake-keys.mjs";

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
  const env = () => cleanEnv({ DOTSKILLS_HOME: home, TYPESAFE_API_KEY: FAKE_TYPESAFE, TYPESAFE_ENDPOINT: `${jevSrv.url}/v1/systemone`,
    OPENAI_API_KEY: FAKE_OPENAI, DECISIONS_BASE_URL: `${decSrv.url}/v1/` });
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
  b = jev.buildTierBrief({ id: "d", title: "t", gate: `"${["E:", "tools", "gk", "bin", "my-allowed-paths.exe"].join("/")}" abc123 crates/a/src/x.rs "crates/b c/src/y.rs" MODULE_MAP.md && cargo test -p a --test t1` }, "");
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
