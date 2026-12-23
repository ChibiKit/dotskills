// 모델 자동 갱신 시험. 127.0.0.1 가짜 서버와 주입한 fetch 만 쓰고 실제 공급자·agy·사용자 환경변수는 보지 않는다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  ensureFreshModelCache, pickLatestAgyModels, pickLatestClaudeFamilies, pickLatestGeminiModels, refreshModelCache, RETRY_AFTER_MS, staleReason,
} from "../scripts/model-resolver.mjs";

const JEV_CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "scripts", "jev.mjs");
const HOUR = 3600 * 1000;
const NOW = Date.parse("2026-12-19T12:00:00Z");

// 구버전과 신버전이 섞인 목록. 순서로 우연히 맞히지 않게 신버전을 가운데 둔다.
const LISTS = {
  openai: ["gpt-6-astra", "gpt-6.4-astra", "gpt-6.4-astra-healthcare", "gpt-6.3-astra", "gpt-5.6-luna", "gpt-6-luna", "gpt-6.2-sol", "gpt-6.1-sol"],
  claude: ["claude-opus-4-8", "claude-opus-5-5", "claude-opus-5-6", "claude-opus-5", "claude-opus-4-20250514", "claude-sonnet-4-6", "claude-sonnet-5-5", "claude-sonnet-5-6",
    "claude-haiku-5-5", "claude-haiku-4-5-20251001", "claude-fable-5", "claude-fable-5-2", "claude-fable-5-1"],
  gemini: ["models/gemini-3.8-flash", "models/gemini-3-neon", "models/gemini-4-neon", "models/gemini-4-carbon", "models/gemini-4-neon-preview-tts"],
};
const NEWEST = {
  openai: { astra: "gpt-6.4-astra", luna: "gpt-6-luna", sol: "gpt-6.2-sol" },
  claude: { opus: "claude-opus-5-6", sonnet: "claude-sonnet-5-6", haiku: "claude-haiku-5-5", fable: "claude-fable-5-2", top: "claude-fable-5-2" },
  agy: { high: "gemini-4-neon-high", xhigh: "gemini-4-neon-xhigh" },
};
const OLD = {
  updatedAt: "2026-12-01",
  agy: { high: "gemini-3-neon-high", xhigh: "gemini-3-neon-xhigh" },
  openai: { astra: "gpt-6-astra", luna: "gpt-5.6-luna", sol: "gpt-6.1-sol" },
  claude: { opus: "claude-opus-4-8", sonnet: "claude-sonnet-4-6", haiku: "claude-haiku-4-5", fable: "claude-fable-5", top: "claude-fable-5" },
};
const KEYS = { OPENAI_API_KEY: "ok-secret", ANTHROPIC_API_KEY: "an-secret", GEMINI_API_KEY: "ge-secret" };
const NO_KEYS = { OPENAI_API_KEY: "", ANTHROPIC_API_KEY: "", ANTHROPIC_API_KEY_1: "", GEMINI_API_KEY: "" };

const bodyFor = url => url.includes("anthropic") ? { data: LISTS.claude.map(id => ({ id })) }
  : url.includes("openai") ? { data: LISTS.openai.map(id => ({ id })) } : { models: LISTS.gemini.map(name => ({ name })) };
const okFetch = calls => async (url, init) => { calls?.push({ url, headers: init.headers }); return { ok: true, json: async () => bodyFor(url) }; };
const noAgy = () => { throw Object.assign(new Error("spawn agy ENOENT"), { code: "ENOENT" }); };
const families = ({ agy, openai, claude }) => ({ agy, openai, claude });

async function inTmp(fn, seed) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jev-refresh-"));
  const file = path.join(dir, "cache.json");
  if (seed) fs.writeFileSync(file, JSON.stringify(seed));
  const opts = { file, claudeHome: dir, userEnv: () => "", agyRunner: noAgy, now: NOW };
  try { return await fn({ dir, file, opts, read: () => JSON.parse(fs.readFileSync(file, "utf8")) }); }
  finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test("세 공급자 모두 구·신 버전이 섞인 목록에서 최신을 고르고 낡은 캐시를 바꾼다", () => inTmp(async ({ opts, read }) => {
  const calls = [];
  await refreshModelCache({ ...opts, env: KEYS, fetchFn: okFetch(calls) });
  assert.deepEqual(families(read()), NEWEST);
  assert.equal(read().updatedAt, new Date(NOW).toISOString());
  assert.equal(calls.length, 3);
  assert.ok(calls.every(c => !c.url.includes("secret")), "키를 URL 에 싣지 않는다");
}, OLD));

test("목록 순서를 뒤집어도 고른 결과가 같고, 날짜 접미사를 버전으로 읽지 않는다", () => {
  assert.deepEqual(pickLatestClaudeFamilies([...LISTS.claude].reverse()), NEWEST.claude);
  assert.equal(pickLatestClaudeFamilies(["claude-opus-4-20250514", "claude-opus-4-8"]).opus, "claude-opus-4-8");
  assert.deepEqual(pickLatestGeminiModels([...LISTS.gemini].reverse()), NEWEST.agy);
  assert.equal(pickLatestGeminiModels(["models/gemini-5-neon", "models/gemini-4.5-neon"]).xhigh, "gemini-5-neon-xhigh");
  assert.equal(pickLatestGeminiModels(["models/gemini-5-flash"]), null);
  assert.equal(pickLatestAgyModels("gemini-5-carbon-high\ngemini-4-neon-high\n").high, "gemini-4-neon-high", "새 세대 Carbon 이 Neon 을 밀어내지 않는다");
});

test("ANTHROPIC_API_KEY 가 없으면 _1 을 쓰고, 프로세스에 없는 키는 사용자 환경변수에서 읽되 빈 문자열은 '쓰지 않음'으로 지킨다", () => inTmp(async ({ opts }) => {
  const keyOf = async (env, userEnv = () => "") => {
    const calls = [];
    await refreshModelCache({ ...opts, env: { OPENAI_API_KEY: "", GEMINI_API_KEY: "", ...env }, userEnv, fetchFn: okFetch(calls) });
    return calls.map(c => c.headers["x-api-key"]);
  };
  assert.deepEqual(await keyOf({ ANTHROPIC_API_KEY: "main", ANTHROPIC_API_KEY_1: "second" }), ["main"]);
  assert.deepEqual(await keyOf({ ANTHROPIC_API_KEY_1: "second" }), ["second"]);
  assert.deepEqual(await keyOf({}, n => n === "ANTHROPIC_API_KEY_1" ? "from-user-env" : ""), ["from-user-env"]);
  assert.deepEqual(await keyOf({ ANTHROPIC_API_KEY: "", ANTHROPIC_API_KEY_1: "" }, () => "must-not-be-used"), []);
}, OLD));

test("agy 가 답하면 agy 가 아는 모델만 쓰고, API 가 앞서 있으면 경고한다", () => inTmp(async ({ opts }) => {
  const res = await refreshModelCache({ ...opts, env: KEYS, fetchFn: okFetch(), agyRunner: () => "gemini-3-neon-high x\ngemini-3-neon-xhigh x\n" });
  assert.equal(res.cache.agy.high, "gemini-3-neon-high");
  assert.ok(res.warnings.some(w => w.includes("gemini-4-neon-high")));
}, OLD));

for (const [name, env, fetchFn] of [
  ["네트워크 오류", KEYS, async (url, init) => { throw new Error(`connect ECONNREFUSED ${Object.values(init.headers).join()}`); }],
  ["HTTP 401", KEYS, async () => ({ ok: false, status: 401 })],
  ["형식이 깨진 응답", KEYS, async () => ({ ok: true, json: async () => ({ data: "x", models: null }) })],
  ["JSON 이 아닌 응답", KEYS, async () => ({ ok: true, json: async () => JSON.parse("<html>") })],
  ["빈 목록", KEYS, async () => ({ ok: true, json: async () => ({ data: [], models: [] }) })],
  ["끝나지 않는 응답", KEYS, () => new Promise(() => {})],
  ["키 없음", NO_KEYS, async () => { throw new Error("부르면 안 된다"); }],
]) {
  test(`실패해도 던지지 않고 캐시의 모델을 그대로 둔다: ${name}`, () => inTmp(async ({ opts, read }) => {
    const started = Date.now();
    await ensureFreshModelCache({ ...opts, env, fetchFn, timeoutMs: 200 });
    assert.ok(Date.now() - started < 2000, "시간 제한을 지킨다");
    assert.deepEqual(families(read()), families(OLD));
  }, OLD));
}

test("실패는 updatedAt 을 새로 찍지 않고, 재시도 간격 동안은 다시 조회하지 않는다", () => inTmp(async ({ opts, read }) => {
  let calls = 0;
  const down = async (url, init) => { calls++; throw new Error(`down ${Object.values(init.headers).join()}`); };
  const res = await refreshModelCache({ ...opts, env: KEYS, fetchFn: down });
  assert.ok(res.warnings.length && res.warnings.every(w => !w.includes("secret")), "오류 글에 키가 없다");
  assert.equal(read().updatedAt, OLD.updatedAt);
  calls = 0;
  assert.equal((await ensureFreshModelCache({ ...opts, env: KEYS, fetchFn: down, now: NOW + 1000 })).reason, "backoff");
  assert.equal(calls, 0);
  const later = await ensureFreshModelCache({ ...opts, env: KEYS, fetchFn: okFetch(), now: NOW + RETRY_AFTER_MS });
  assert.deepEqual(later, { refreshed: true, reason: "expired" });
  assert.deepEqual(families(read()), NEWEST);
}, OLD));

test("한 공급자만 실패하면 나머지는 갱신하고 그 공급자는 기존 값을 쓴다", () => inTmp(async ({ opts, dir, read }) => {
  // 로컬 사용 기록의 옛 모델이 캐시의 새 모델을 덮으면 안 된다
  fs.mkdirSync(path.join(dir, ".claude"));
  fs.writeFileSync(path.join(dir, ".claude", "stats-cache.json"), JSON.stringify({ modelUsage: { "claude-opus-4-6": {}, "claude-sonnet-5": {} } }));
  await refreshModelCache({ ...opts, env: KEYS, fetchFn: async (url, i) => { if (url.includes("anthropic")) throw new Error("down"); return okFetch()(url, i); } });
  assert.deepEqual(read().openai, NEWEST.openai);
  assert.equal(read().claude.opus, "claude-opus-4-8");
  assert.equal(read().claude.sonnet, "claude-sonnet-5", "로컬 기록이 더 새로우면 쓴다");
}, OLD));

test("만료·누락 판정: TTL 은 환경변수 → 설정 → 기본 순이고, 신선하면 조회하지 않는다", () => inTmp(async ({ opts, file }) => {
  const at = h => ({ ...NEWEST, updatedAt: new Date(NOW - h * HOUR).toISOString() });
  assert.equal(staleReason(null), "missing-cache");
  assert.equal(staleReason({ ...at(0), claude: { opus: "claude-opus-5-6" } }, { now: NOW }), "missing-family");
  assert.equal(staleReason({ ...at(0), updatedAt: undefined }, { now: NOW }), "expired");
  assert.equal(staleReason(at(11.9), { now: NOW }), null);
  assert.equal(staleReason(at(12), { now: NOW }), "expired");
  const run = async (age, env, ttlHours) => {
    fs.writeFileSync(file, JSON.stringify(at(age)));
    return (await ensureFreshModelCache({ ...opts, ttlHours, env: { ...KEYS, ...env }, fetchFn: okFetch() })).reason;
  };
  assert.equal(await run(13, {}), "expired");
  assert.equal(await run(13, {}, 24), "fresh");
  assert.equal(await run(13, { JEV_MODEL_TTL_HOURS: "6" }, 24), "expired");
  assert.equal(await run(13, { JEV_MODEL_TTL_HOURS: "abc" }, 24), "fresh");
  assert.equal(await run(99, { JEV_MODEL_AUTO_REFRESH: "0" }), "disabled");
}));

// ---- 실제 CLI ----------------------------------------------------------------

async function withCli(handler, seed, fn) {
  const hits = [];
  const server = http.createServer((req, res) => { hits.push(req.url); handler(req, res); });
  // fetch 는 6000·5060 같은 금지 포트를 거부하는데, 동적 포트 범위가 1024 부터인 PC 에서는 listen(0) 이 그 포트를 줄 수 있다.
  let url;
  for (;;) {
    await new Promise(r => server.listen(0, "127.0.0.1", r));
    url = `http://127.0.0.1:${server.address().port}`;
    if (await fetch(url, { signal: AbortSignal.timeout(100) }).then(() => true, e => !/bad port/.test(e?.cause?.message))) break;
    await new Promise(r => server.close(r));
  }
  hits.length = 0;
  try {
    await inTmp(async ({ dir, file, read }) => {
      const env = {
        ...process.env, ...KEYS, DOTSKILLS_HOME: dir, JEV_MODEL_CACHE_FILE: file, HOME: dir, USERPROFILE: dir,
        PATH: path.dirname(process.execPath), Path: undefined, TYPESAFE_API_KEY: "", JEV_BACKEND: "", JEV_MODEL_AUTO_REFRESH: "", JEV_MODELS_FILE: undefined,
        JEV_CLAUDE_TOP_MODEL: "", JEV_MODEL_TTL_HOURS: "", JEV_MODEL_REFRESH_TIMEOUT_MS: "500",
        OPENAI_BASE_URL: `${url}/openai/v1`, ANTHROPIC_BASE_URL: `${url}/anthropic`, GEMINI_BASE_URL: `${url}/gemini/v1beta`,
      };
      delete env.JEV_MODELS_FILE; delete env.Path; delete env.JEV_BACKEND;
      const run = args => new Promise(resolve => {
        const child = spawn(process.execPath, [JEV_CLI, ...args], { env, stdio: ["ignore", "pipe", "pipe"] });
        let out = "", err = "";
        child.stdout.on("data", d => { out += d; });
        child.stderr.on("data", d => { err += d; });
        child.on("close", code => resolve({ code, out, err }));
      });
      await fn({ run, hits, read });
    }, seed);
  } finally {
    server.closeAllConnections();
    await new Promise(r => server.close(r));
  }
}
const serveLists = (req, res) => res.setHeader("content-type", "application/json").end(JSON.stringify(bodyFor(req.url)));
const TIER = ["tier", "--state", "tier: heavy\n기능 추가"];

test("CLI: 만료된 캐시로 tier 를 부르면 갱신된 최신 모델이 바로 나오고 다음 호출은 조회하지 않는다", () => withCli(serveLists, OLD, async ({ run, hits, read }) => {
  const r = await run(TIER);
  assert.equal(r.code, 0, r.err);
  assert.equal(JSON.parse(r.out).codex.model, "gpt-6.4-astra");
  assert.equal(JSON.parse(r.out).claude.model, "claude-opus-5-6");
  assert.deepEqual(families(read()), NEWEST);
  assert.deepEqual(hits.map(u => u.split("?")[0]).sort(), ["/anthropic/v1/models", "/gemini/v1beta/models", "/openai/v1/models"]);
  await run(TIER);
  assert.equal(hits.length, 3);
}));

test("CLI: 서버가 답하지 않아도 tier 는 기존 캐시로 exit 0 이다", () => withCli(() => {}, OLD, async ({ run, read }) => {
  const r = await run(TIER);
  assert.equal(r.code, 0, r.err);
  assert.equal(JSON.parse(r.out).codex.model, "gpt-6-astra");
  assert.deepEqual(families(read()), families(OLD));
  assert.ok(!/secret/.test(r.out + r.err));
}));

test("CLI: refresh-models 와 check --refresh-models 는 신선한 캐시도 다시 조회한다", () =>
  withCli(serveLists, { ...OLD, updatedAt: new Date().toISOString(), lastAttemptAt: new Date().toISOString() }, async ({ run, hits }) => {
    const r = await run(["refresh-models"]);
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(families(JSON.parse(r.out)), NEWEST, r.err);
    const c = await run(["check", "--refresh-models"]);
    assert.equal(c.code, 0, c.err);
    assert.deepEqual(families(JSON.parse(c.out).models), NEWEST);
    assert.equal(hits.length, 6);
  }));

test("CLI: 캐시가 없고 조회도 실패하면 refresh-models 는 이유를 적고 exit 1 이다", () =>
  withCli((req, res) => { res.statusCode = 500; res.end(); }, null, async ({ run }) => {
    const r = await run(["refresh-models"]);
    assert.equal(r.code, 1);
    assert.match(r.err, /^\[jev\] .*캐시도 없습니다/m);
  }));
