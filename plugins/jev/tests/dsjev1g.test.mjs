// node --test plugins/jev/tests/dsjev1g.test.mjs
// dsjev1g: 외부 검사자가 재현한 결함 다섯 중 jev 쪽 넷(판정 기록과 실제 동작의 일치, 판정 재사용 캐시, --retries 준수, Rust 작업 요약).
// 네트워크를 쓰지 않는다. 127.0.0.1 가짜 서버(429·고정 noul)만 쓰고 자식 환경에서 진짜 키를 지운다.
import "./support/isolate.mjs";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { listen } from "./support/listen.mjs";
import { FAKE_OPENAI, FAKE_TYPESAFE } from "./support/fake-keys.mjs";

process.env.JEV_MODEL_AUTO_REFRESH = "0";   // 시험이 실제 공급자의 모델 목록을 조회하지 않게 한다
const here = path.dirname(fileURLToPath(import.meta.url));
const JEV = path.resolve(here, "..", "scripts", "jev.mjs");
const base = process.env.ACCEPT_TMP || os.tmpdir();
fs.mkdirSync(base, { recursive: true });
const tmp = fs.mkdtempSync(path.join(base, "jev-g-"));
after(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

const KEY_VARS = ["TYPESAFE_API_KEY", "TYPESAFE_ENDPOINT", "TYPESAFE_MODEL", "OPENAI_API_KEY", "DECISIONS_BASE_URL", "OPENAI_BASE_URL", "DECISIONS_MODEL",
  "OPENAI_ORG_ID", "OPENAI_PROJECT_ID", "JEV_BACKEND", "JEV_CACHE"];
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
  return { ...env, DOTSKILLS_HOME: DS_HOME, JEV_PLAN: "0", ...extra };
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
  const url = await listen(server);
  return { url, reqs, close: () => new Promise(r => { server.closeAllConnections(); server.close(r); }) };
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
const noul = p => ({ json: { model: "gpt-6-luna", answers: [{ type: "predicate", name: "safety", probability: p }], usage: { input_tokens: 5, output_tokens: 0, total_tokens: 5 } } });
const decEnv = (url, extra = {}) => cleanEnv({ OPENAI_API_KEY: FAKE_OPENAI, DECISIONS_BASE_URL: `${url}/v1/`, ...extra });
const jevEnv = (url, extra = {}) => cleanEnv({ TYPESAFE_API_KEY: FAKE_TYPESAFE, TYPESAFE_ENDPOINT: `${url}/v1/systemone`, ...extra });
let n = 0;
function reqFile(title, body) {
  const f = path.join(tmp, `req-${++n}.txt`);
  fs.writeFileSync(f, `TAB: main\n${title}\n${body}\n→ 본문 첫 줄에 단독으로 APPROVE — x 또는 HOLD — x\n`, "utf8");
  return f;
}
function proj(obj) {
  const d = fs.mkdtempSync(path.join(tmp, "proj-"));
  fs.mkdirSync(path.join(d, ".dotskills"));
  fs.writeFileSync(path.join(d, ".dotskills", "review-tier.json"), JSON.stringify(obj));
  return d;
}

// ---- 1. 판정 이유와 실제 실행 모델이 같은 기록에서 늘 일치 ------------------------------------------------------------

/** 한 판정 결과 안의 약속: 확인 모델 유무·reason·note·plan 이 서로 어긋나지 않는다. */
function assertConsistent(j, label) {
  const hasConfirm = Boolean(j.confirmModel);
  assert.equal(j.confirmOnApprove, hasConfirm, `${label}: confirmOnApprove ⇔ confirmModel ${JSON.stringify(j)}`);
  assert.equal(j.safety, j.confirmOnApprove || j.model === "gemini-4-neon-xhigh", `${label}: safety 와 확인 계획이 같다`);
  assert.ok(j.plan && typeof j.plan === "object", `${label}: 같은 기록에 실행 계획(plan)이 있다`);
  assert.equal(j.plan.first, j.model, `${label}: plan.first 는 실제 첫 검수 모델`);
  assert.equal(j.plan.confirm, hasConfirm ? j.confirmModel : null, `${label}: plan.confirm 은 실제 확인 모델`);
  const mentionsXhigh = /xhigh|확인 판정/.test(j.reason || "");
  assert.equal(mentionsXhigh, hasConfirm || j.model === "gemini-4-neon-xhigh", `${label}: reason 이 xhigh 확인을 말하면 실제로 확인이 계획돼 있다(그 반대도) — ${j.reason}`);
  if (/올림/.test(j.note || "") && !/올리지/.test(j.note || "")) assert.equal(j.safety, true, `${label}: note 가 '올림'이라고 하면 실제로 올라가 있다 — ${j.note}`);
  if (/올리지 않음|high 검수만/.test(j.note || "")) assert.equal(j.safety, false, `${label}: note 가 '올리지 않음'이라 하면 실제로 안 올라갔다 — ${j.note}`);
}

test("가짜 Jev 0.5 고정: 일반 낱말 요청·비정형 '장부' 요청 모두 note·reason·확인 모델·plan 이 일치한다(기본 정책: 둘 다 high 만)", async () => {
  const mid = await fakeServer(() => noul(0.5));
  try {
    const generic = reqFile("[검수 요청 1] g1 — 정리", "임시 폴더를 삭제하는 코드를 고쳤다.");
    const ledger = reqFile("[검수 요청 2] g2 — 정리", "문서 문장을 고치고 장부 설명을 한 줄 더했다.");
    const plain = reqFile("[검수 요청 3] g3 — 정리", "문서 문장을 다듬었다.");
    for (const [name, f] of [["generic", generic], ["ledger", ledger], ["plain", plain]]) {
      const j = (await runCli(["review-tier", f, "--no-cache"], decEnv(mid.url))).json;
      assertConsistent(j, name);
      assert.equal(j.safety, false, `${name}: 기본 정책에서 xhigh 를 지정하지 않는다`);
      const a = (await runCli(["review-tier", f, "--after-approve", "--no-cache"], decEnv(mid.url))).json;
      assert.equal(a.model, null, `${name}: 승인 뒤에도 확인 없음`);
      assert.equal(a.plan.first, null);
    }
  } finally { await mid.close(); }
});

test("설정 ambiguous=confirm 이면 같은 0.5 에서 일반·'장부' 요청이 모두 xhigh 확인으로 올라가고 기록이 일치한다(둘 사이 불일치 없음)", async () => {
  const mid = await fakeServer(() => noul(0.5));
  try {
    const p = proj({ ambiguous: "confirm" });
    for (const body of ["임시 폴더를 삭제하는 코드를 고쳤다.", "문서 문장을 고치고 장부 설명을 한 줄 더했다."]) {
      const f = reqFile("[검수 요청 4] g4 — 정리", body);
      const j = (await runCli(["review-tier", f, "--root", p, "--no-cache"], decEnv(mid.url))).json;
      assertConsistent(j, body);
      assert.equal(j.safety, true, body);
      assert.equal(j.confirmModel, "gemini-4-neon-xhigh");
      assert.match(j.note, /올림/);
      const a = (await runCli(["review-tier", f, "--root", p, "--after-approve", "--no-cache"], decEnv(mid.url))).json;
      assert.equal(a.model, "gemini-4-neon-xhigh");
      assert.equal(a.plan.first, "gemini-4-neon-xhigh");
    }
  } finally { await mid.close(); }
});

test("판정 기록 일관성 행렬: 규칙·제목·[A] 줄·경로·safetyTasks·Jev 높음/낮음/실패 어느 경우에도 기록이 일치한다", async () => {
  const hi = await fakeServer(() => noul(0.95));
  const lo = await fakeServer(() => noul(0.1));
  const bad = await fakeServer(() => ({ status: 400, json: { error: { message: "x" } } }));
  try {
    const p = proj({ safetyTasks: ["^zz"], ambiguous: "high" });
    const cases = [
      ["strong", "게임 폴더에 파일을 쓰기 전에 경로 탈출을 막는다."],
      ["a-line", "- [A] 임시 폴더를 삭제해도 원본이 보존되는지."],
      ["generic", "임시 폴더를 삭제하는 코드를 고쳤다."],
      ["plain", "문서 문장을 다듬었다."],
    ];
    for (const srv of [hi, lo, bad]) {
      for (const [name, body] of cases) {
        const f = reqFile("[검수 요청 5] mx1 — 정리", body);
        const j = (await runCli(["review-tier", f, "--root", p, "--no-cache"], decEnv(srv.url))).json;
        assertConsistent(j, `${name}`);
      }
    }
    const task = reqFile("[검수 요청 6] zz1 — 정리", "문서 문장을 다듬었다.");
    assertConsistent((await runCli(["review-tier", task, "--root", p, "--no-cache"], decEnv(lo.url))).json, "task");
  } finally { await hi.close(); await lo.close(); await bad.close(); }
});

// ---- 2. 같은 요청의 재판정은 Jev 에 다시 묻지 않는다(요청 내용 해시 캐시) -------------------------------------------------

test("같은 요청을 승인 뒤(--after-approve) 다시 판정해도 Jev 에는 한 번만 묻는다", async () => {
  const s = await fakeServer(() => noul(0.5));
  try {
    const f = reqFile("[검수 요청 7] c1 — 정리", "임시 폴더를 삭제하는 코드를 고쳤다.");
    const first = (await runCli(["review-tier", f], decEnv(s.url))).json;
    const after = (await runCli(["review-tier", f, "--after-approve"], decEnv(s.url))).json;
    assert.equal(s.reqs.length, 1, "두 번째 판정은 캐시를 쓴다");
    assert.equal(first.ambiguous, true);
    assert.equal(after.model, null);
    assert.equal(after.jevCached, true, "캐시를 썼다는 사실이 기록에 남는다");
    assert.equal(first.jevCached, undefined);
  } finally { await s.close(); }
});

test("캐시 키는 요청 내용이다: 내용이 바뀌면 다시 묻고, --no-cache 와 JEV_CACHE=0 은 캐시를 쓰지 않으며, 실패한 호출은 저장하지 않는다", async () => {
  const s = await fakeServer(({ n }) => (n === 1 ? { status: 400, json: { error: { message: "bad" } } } : noul(0.1)));
  try {
    const f = reqFile("[검수 요청 8] c2 — 정리", "임시 폴더를 삭제하는 코드를 고쳤다.");
    await runCli(["review-tier", f], decEnv(s.url));              // 실패(400) — 저장하지 않는다
    await runCli(["review-tier", f], decEnv(s.url));              // 다시 묻는다(성공, 저장)
    assert.equal(s.reqs.length, 2, "실패는 캐시하지 않는다");
    await runCli(["review-tier", f], decEnv(s.url));              // 캐시
    assert.equal(s.reqs.length, 2);
    const g = reqFile("[검수 요청 8] c2 — 정리", "임시 폴더를 삭제하는 코드를 조금 다르게 고쳤다.");
    await runCli(["review-tier", g], decEnv(s.url));              // 내용이 다름
    assert.equal(s.reqs.length, 3);
    await runCli(["review-tier", f, "--no-cache"], decEnv(s.url));
    assert.equal(s.reqs.length, 4, "--no-cache");
    await runCli(["review-tier", f], decEnv(s.url, { JEV_CACHE: "0" }));
    assert.equal(s.reqs.length, 5, "JEV_CACHE=0");
  } finally { await s.close(); }
});

// ---- 3. --retries 를 지킨다 -----------------------------------------------------------------------------------------------

test("--retries 0 이면 429 에서 tier·review-tier 모두 요청을 한 번만 보낸다(Jev·Decisions 두 백엔드)", async () => {
  for (const mk of [decEnv, jevEnv]) {
    const s = await fakeServer(() => ({ status: 429, json: { error: { message: "rate limited" } } }));
    try {
      const spec = path.join(tmp, "spec.md");
      fs.writeFileSync(spec, "task: small docs fix\n");
      const t = await runCli(["tier", "--state-file", spec, "--retries", "0"], mk(s.url));
      assert.equal(t.status, 1, t.stderr);
      assert.equal(s.reqs.length, 1, `tier(${mk.name}): ${s.reqs.length}번 보냈다`);
      const f = reqFile("[검수 요청 9] r1 — 정리", "임시 폴더를 삭제하는 코드를 고쳤다.");
      const before = s.reqs.length;
      const r = await runCli(["review-tier", f, "--retries", "0", "--no-cache"], mk(s.url));
      assert.equal(r.status, 0, r.stderr);
      assert.equal(s.reqs.length - before, 1, `review-tier(${mk.name}): ${s.reqs.length - before}번 보냈다`);
    } finally { await s.close(); }
  }
});

test("--retries 1 이면 429 에서 정확히 두 번(처음 + 재시도 한 번)만 보낸다", async () => {
  const s = await fakeServer(() => ({ status: 429, json: { error: { message: "rate limited" } } }));
  try {
    const spec = path.join(tmp, "spec2.md");
    fs.writeFileSync(spec, "task: small docs fix\n");
    await runCli(["tier", "--state-file", spec, "--retries", "1"], decEnv(s.url));
    assert.equal(s.reqs.length, 2);
  } finally { await s.close(); }
});

// ---- 5. Rust 작업의 구현 등급 요약 --------------------------------------------------------------------------------------------

const RUST_GATE = "E:/tools/my-gatecheck/bin/my-gate-base.exe fx1 && cargo clippy --offline --manifest-path crates/acmeapp-unity/Cargo.toml --all-targets -- -D warnings && "
  + "cargo test --offline --no-fail-fast --manifest-path crates/acmeapp-unity/Cargo.toml && cargo test --release --offline --manifest-path crates/acmeapp-unity/Cargo.toml --test contract_tt_object o03 -- --ignored && "
  + "git diff --quiet 13e3d2a -- crates/acmeapp-unity/Cargo.toml crates/acmeapp-unity/src/lib.rs crates/acmeapp-unity/tests && "
  + "E:/tools/my-gatecheck/bin/my-allowed-paths.exe 13e3d2a crates/acmeapp-unity/src/typetree/ crates/acmeapp-unity/src/object.rs crates/acmeapp-unity/MODULE_MAP.md MODULE_MAP.md .dualtrack/fx1/";

test("buildTierBrief: Rust 게이트(my-allowed-paths·cargo test)에서 변경 파일과 시험을 읽는다(0개로 나오지 않는다)", () => {
  const b = jev.buildTierBrief({ id: "fx1", title: "unity typetree", gate: RUST_GATE }, "spec");
  assert.match(b, /change files \(2\): crates\/acmeapp-unity\/src\/typetree\/, crates\/acmeapp-unity\/src\/object\.rs/, b);
  assert.match(b, /acceptance tests \(2\): .*contract_tt_object/, b);
  assert.match(b, /acmeapp-unity/, "cargo test 가 크레이트 이름으로 보인다");
  assert.doesNotMatch(b, /\(0\)/, b);
});

test("buildTierBrief: check 가 있으면 check 에서(Rust), .rs 시험 경로도 읽고, 옛 Python 형식은 그대로 읽는다", () => {
  const check = "cargo test --offline --manifest-path crates/acmeapp-core/Cargo.toml --test contract_a --test contract_b && cargo test --offline --manifest-path crates/x/Cargo.toml";
  const b = jev.buildTierBrief({ id: "fx2", title: "t", gate: RUST_GATE, check }, "spec");
  assert.match(b, /contract_a/);
  assert.match(b, /contract_b/);
  const rs = jev.buildTierBrief({ id: "fx3", title: "t", gate: "cargo test && ls crates/acmeapp-core/tests/contract_z.rs" }, "");
  assert.match(rs, /contract_z\.rs/);
  const py = jev.buildTierBrief({ id: "p1", title: "t", gate: "python .dualtrack/allowed_paths.py base a.py b.py && pytest tests/test_x.py -q" }, "");
  assert.match(py, /change files \(2\): a\.py, b\.py/);
  assert.match(py, /acceptance tests \(1\): test_x\.py/);
});
