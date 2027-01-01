// node --test plugins/jev/tests/ladder-api.test.mjs
// 3순위(다른 공급자의 API 키)와 5순위(강등), 그리고 --strict·JEV_BACKEND·캐시. 127.0.0.1 가짜 서버만 쓴다.
import { ENVELOPE, FAKE_KEY, fakeServer, ladder, noul, providerEnv } from "./support/ladder-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const IDS = Object.keys(ENVELOPE);
const GOOD = JSON.stringify({ q0: { noul: 0.9, confidence: 0.8 } });
const PATHS = { anthropic: "/v1/messages", gemini: "/interactions", xai: "/responses", "openai-compatible": "/chat/completions" };
const MODELS = { anthropic: "claude-haiku-5-5", gemini: "gemini-3.5-flash-lite", xai: "grok-4.20-0309-non-reasoning", "openai-compatible": "local-small" };
const SCHEMA = {
  anthropic: b => b.output_config.format.schema, gemini: b => b.response_format.schema,
  xai: b => b.text.format.schema, "openai-compatible": b => b.response_format.json_schema.schema,
};
const serve = async (t, handler) => { const s = await fakeServer(handler); t.after(() => s.close()); return s; };

for (const id of IDS) {
  test(`3순위 ${id}: 최경량 모델을 한 번 부르고 Jev 모양으로 답한다`, async t => {
    const s = await serve(t, () => ({ json: ENVELOPE[id](GOOD) }));
    const f = ladder(providerEnv(id, s.url)), r = await f.jev([...noul, "--no-cache"]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(s.reqs.length, 1);
    const [req] = s.reqs;
    assert.equal(req.url, PATHS[id]);
    assert.ok(Object.values(req.headers).some(v => String(v).includes(FAKE_KEY)));
    assert.equal(req.body.model, MODELS[id]);
    const schema = SCHEMA[id](req.body);
    assert.deepEqual(schema.required, ["q0"]);
    assert.equal(schema.additionalProperties, false);
    assert.deepEqual(schema.properties.q0.required, ["noul", "confidence"]);
    assert.doesNotMatch(JSON.stringify(req.body), /"(?:tools|minimum|maximum)"/);
    assert.equal(r.json.ok, true);
    assert.equal(r.json.backend, id);
    assert.equal(r.json.model, MODELS[id]);
    assert.equal(r.json.confidence_source, "llm-self");
    assert.deepEqual(r.json.answers, { q: { noul: 0.9, confidence: 0.8, confidence_source: "llm-self" } });
  });

  test(`3순위 ${id}: HTTP 오류·형식 오류면 다시 부르지 않고 강등하며, 오류 글에 키가 없다`, async t => {
    for (const reply of [{ status: 500, json: { error: `bad key ${FAKE_KEY}` } }, { json: ENVELOPE[id]("모르겠다") }, { json: ENVELOPE[id](JSON.stringify({ q0: { noul: 7, confidence: 0.8 } })) }, { json: {} }]) {
      const s = await serve(t, () => reply), f = ladder(providerEnv(id, s.url)), r = await f.jev(noul);
      assert.equal(s.reqs.length, 1);
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.json.ok, false);
      assert.equal(r.json.degraded, true);
      assert.equal(r.json.fallback_reason, "all-backends-failed");
      assert.equal(r.json.attempts[0].backend, id);
      assert.ok(!(r.stdout + r.stderr).includes(FAKE_KEY));
      const strict = await f.jev([...noul, "--strict"]);
      assert.equal(strict.status, 1);
      assert.ok(!strict.json.degraded);
    }
  });
}

test("3순위: choice·score 도 정규화하고, 질문 이름과 state 의 비밀은 그대로 나가지 않는다", async t => {
  const s = await serve(t, () => ({ json: ENVELOPE.anthropic(JSON.stringify({ q0: { choice: "b", confidence: 0.6 }, q1: { score: 2, confidence: 0.7 } })) }));
  const f = ladder(providerEnv("anthropic", s.url)), q = path.join(f.home, "q.json");
  fs.writeFileSync(q, JSON.stringify({ kind: { type: "choice", instructions: "which", criteria: { a: "A", b: "B" } }, size: { type: "score", instructions: "how", criteria: ["0", "1", "2"] } }));
  const r = await f.jev(["ask", "--questions", q, "--state", `password=${"hunter2hunter2"}`]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.json.answers.kind.choice, "b");
  assert.equal(r.json.answers.size.score, 2);
  assert.doesNotMatch(JSON.stringify(s.reqs[0].body), /hunter2/);
  assert.deepEqual(SCHEMA.anthropic(s.reqs[0].body).properties.q0.properties.choice.enum, ["a", "b"]);
});

test("순서: Jev → Decisions → anthropic → gemini → xai → openai-compatible → cli, 앞이 실패하면 다음 칸이 답한다", async t => {
  const bad = await serve(t, () => ({ status: 503, json: {} })), good = await serve(t, () => ({ json: ENVELOPE.xai(GOOD) }));
  const keys = { ...providerEnv("openai-compatible", good.url), ...providerEnv("xai", good.url), ...providerEnv("gemini", bad.url), ...providerEnv("anthropic", bad.url) };
  const f = ladder({ clis: ["claude"], ...keys }), r = await f.jev(noul);
  assert.equal(r.json.backend, "xai", r.stdout);
  assert.deepEqual(r.json.attempts.map(a => a.backend), ["anthropic", "gemini"]);
  assert.equal(f.asked().length, 0);
  const order = [];
  const left = { TYPESAFE_API_KEY: FAKE_KEY, OPENAI_API_KEY: FAKE_KEY, ...keys };
  for (;;) {
    const c = (await ladder({ clis: ["claude"], ...left }).jev(["check"])).json;
    order.push(c.backend);
    if (c.backend === "cli") break;
    delete left[{ jev: "TYPESAFE_API_KEY", decisions: "OPENAI_API_KEY", anthropic: "ANTHROPIC_API_KEY", gemini: "GEMINI_API_KEY", xai: "XAI_API_KEY", "openai-compatible": "JEV_COMPAT_API_KEY" }[c.backend]];
  }
  assert.deepEqual(order, ["jev", "decisions", "anthropic", "gemini", "xai", "openai-compatible", "cli"]);
});

test("1·2순위의 일반 실패는 전처럼 그대로 보이고 3·4순위로 넘어가지 않는다", async t => {
  const bad = await serve(t, () => ({ status: 500, json: { error: "x" } })), other = await serve(t, () => ({ json: ENVELOPE.anthropic(GOOD) }));
  for (const keys of [{ TYPESAFE_API_KEY: FAKE_KEY, TYPESAFE_ENDPOINT: bad.url }, { OPENAI_API_KEY: FAKE_KEY, DECISIONS_BASE_URL: bad.url }]) {
    const f = ladder({ clis: ["claude"], ...providerEnv("anthropic", other.url), ...keys }), r = await f.jev([...noul, "--retries", "0"]);
    assert.equal(r.status, 1);
    assert.equal(r.json.ok, false);
    assert.ok(!r.json.degraded && !r.json.confidence_source);
    assert.equal(f.asked().length, 0);
  }
  assert.equal(other.reqs.length, 0);
});

test("JEV_BACKEND 로 강제하면 그것만 쓰고, 없거나 실패하면 강등하지 않고 실패한다", async t => {
  const good = await serve(t, () => ({ json: ENVELOPE.gemini(GOOD) })), bad = await serve(t, () => ({ status: 500, json: {} }));
  const both = { ...providerEnv("anthropic", bad.url), ...providerEnv("gemini", good.url) };
  const r = await ladder({ ...both, JEV_BACKEND: "gemini" }).jev(noul);
  assert.equal(r.json.backend, "gemini");
  const failed = await ladder({ clis: ["claude"], ...both, JEV_BACKEND: "anthropic" }).jev(noul);
  assert.equal(failed.status, 1);
  assert.ok(!failed.json.degraded);
  for (const name of ["jev", "decisions", "xai", "openai-compatible", "cli"]) {
    for (const args of [noul, ["check"]]) {
      const none = await ladder({ ...both, JEV_BACKEND: name }).jev(args);
      assert.equal(none.status, 3, `${name} ${args[0]} ${none.stdout}`);
      assert.match(none.json.error, new RegExp(`JEV_BACKEND=${name}`));
    }
    const tier = await ladder({ ...both, JEV_BACKEND: name }).jev(["tier", "--state", "x"]);
    assert.equal(tier.status, 1, name);
    assert.match(tier.stderr, /난이도 판정 실패/);
  }
  assert.equal((await ladder({ ...both, JEV_BACKEND: "nope" }).jev(noul)).status, 2);
});

test("5순위: 답을 지어내지 않고 질문·이유·안내를 돌려준다. --strict 는 exit 3", async () => {
  const r = await ladder().jev(noul);
  assert.equal(r.status, 0);
  const { error, guidance, ms, ...rest } = r.json;
  assert.ok(error && guidance && Number.isFinite(ms));
  assert.deepEqual(rest, { ok: false, degraded: true, backend: null, source: "degraded", confidence_source: "degraded", fallback_reason: "no-backend", answers: {}, host_judgment_required: true, questions: { q: { type: "noul", instructions: noul[1] } } });
  assert.equal((await ladder().jev([...noul, "--strict"])).status, 3);
});

test("캐시: 같은 입력은 다시 묻지 않고, --no-cache·JEV_CACHE=0·만료·다른 입력은 다시 묻는다", async t => {
  const s = await serve(t, () => ({ json: ENVELOPE.anthropic(GOOD) })), keys = providerEnv("anthropic", s.url), f = ladder(keys);
  const dir = path.join(f.home, "state", "jev-ask-cache");
  const count = async (args, env = {}) => { const before = s.reqs.length; Object.assign(f.env, env); const r = await f.jev(args); for (const k of Object.keys(env)) delete f.env[k]; assert.equal(r.status, 0, r.stdout); return [s.reqs.length - before, r.json]; };
  assert.equal((await count(noul))[0], 1);
  const [again, cached] = await count(noul);
  assert.equal(again, 0);
  assert.equal(cached.cached, true);
  assert.equal(cached.confidence_source, "llm-self");
  assert.deepEqual(cached.answers.q, { noul: 0.9, confidence: 0.8, confidence_source: "llm-self" });
  assert.equal((await count(["noul", noul[1], "--state", `${noul[3]}\r\n`]))[0], 0, "줄바꿈만 다르면 같은 입력이다");
  assert.equal((await count([...noul, "--no-cache"]))[0], 1);
  assert.equal((await count(noul, { JEV_CACHE: "0" }))[0], 1);
  assert.equal((await count(noul, { JEV_LITE_MODEL_ANTHROPIC: "other" }))[0], 1, "모델이 다르면 다른 입력이다");
  assert.equal((await count(["noul", noul[1], "--state", "다른 글"]))[0], 1);
  const text = fs.readdirSync(dir).map(name => fs.readFileSync(path.join(dir, name), "utf8")).join("");
  assert.ok(!text.includes("결제") && !text.includes(FAKE_KEY), "원문과 키를 저장하지 않는다");
  for (const name of fs.readdirSync(dir)) { const file = path.join(dir, name), j = JSON.parse(fs.readFileSync(file, "utf8")); fs.writeFileSync(file, JSON.stringify({ ...j, at: j.at - 25 * 3600e3 })); }
  assert.equal((await count(noul))[0], 1, "하루가 지나면 다시 묻는다");
  for (const name of fs.readdirSync(dir)) fs.writeFileSync(path.join(dir, name), '{"at":1,"raw":');
  assert.equal((await count(noul))[0], 1, "깨진 파일은 없는 것으로 본다");
  for (const state of ["a", "b", "c", "d"]) await count(["noul", "x", "--state", state], { JEV_ASK_CACHE_MAX: "2" });
  assert.equal(fs.readdirSync(dir).length, 2, "개수 상한을 지킨다");
});

test("캐시: 답에 덧붙은 글은 저장하지 않는다", async t => {
  const s = await serve(t, () => ({ json: ENVELOPE.anthropic(JSON.stringify({ q0: { noul: 0.9, confidence: 0.8, comment: "sample echo" }, note: "sample echo" })) }));
  const f = ladder(providerEnv("anthropic", s.url)), dir = path.join(f.home, "state", "jev-ask-cache");
  assert.equal((await f.jev(noul)).json.ok, true);
  const [name, ...rest] = fs.readdirSync(dir);
  assert.equal(rest.length, 0);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, name), "utf8")).raw, { q0: { noul: 0.9, confidence: 0.8 } });
  assert.equal((await f.jev(noul)).json.cached, true);
});

test("파일 가드: 비밀 파일은 보내기 전에 막고, 본문의 키는 가린 뒤 알린다", async t => {
  const s = await serve(t, () => ({ json: ENVELOPE.anthropic(GOOD) })), f = ladder(providerEnv("anthropic", s.url));
  const put = (name, body) => { const file = path.join(f.home, name); fs.writeFileSync(file, body); return file; };
  const ask = file => f.jev(["noul", "색이 파랗다", "--no-cache", "--state-file", file]);
  for (const name of [".env", ".env.local", ".envbackup", ".envrc", ".ENV_old", "prod.env", ".ENV", "server.pem", "tls.key", "credentials", "credentials.json"]) {
    const file = put(name, "COLOR=blue\n");
    for (const r of [await ask(file), await f.jev(["tier", "--state-file", file]), await f.jev(["review-tier", file]), await f.jev(["ask", "--questions", file, "--state", "x"])]) {
      assert.equal(r.status, 2, name + r.stdout);
      assert.match(r.stderr, /비밀 파일/);
    }
  }
  assert.equal(s.reqs.length, 0, "막은 파일은 한 번도 나가지 않는다");
  const token = ["github", "pat", "A1b2C3d4E5f6G7h8I9j0"].join("_"), warned = await ask(put("notes.txt", `COLOR=blue ${token}`));
  assert.equal(warned.status, 0, warned.stderr);
  assert.match(warned.stderr, /가리고/);
  assert.ok(!warned.stderr.includes(token) && !JSON.stringify(s.reqs[0].body).includes(token));
  const q = put("q.json", JSON.stringify({ q: { type: "noul", instructions: `color ${token}` } })), viaQuestions = await f.jev(["ask", "--questions", q, "--state", "x", "--no-cache"]);
  assert.match(viaQuestions.stderr, /가리고/);
  assert.ok(!JSON.stringify(s.reqs.at(-1).body).includes(token), "질문 파일의 키도 가린다");
  for (const name of ["environment.txt", "keyboard.md", "env.md"]) {
    const r = await ask(put(name, "COLOR=blue\n"));
    assert.deepEqual([r.status, r.stderr], [0, ""], name);
  }
});
