/** decisions 시험들이 함께 쓰는 환경·가짜 서버·도우미. */
import "./isolate.mjs";
import test from "node:test";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { listen } from "./listen.mjs";
import { FAKE_OPENAI, FAKE_TYPESAFE } from "./fake-keys.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const JEV = path.resolve(here, "..", "..", "scripts", "jev.mjs");
const base = process.env.ACCEPT_TMP || os.tmpdir();
fs.mkdirSync(base, { recursive: true });
const tmp = fs.mkdtempSync(path.join(base, "jev-decisions-"));

const KEY_VARS = ["TYPESAFE_API_KEY", "TYPESAFE_ENDPOINT", "TYPESAFE_MODEL", "OPENAI_API_KEY", "DECISIONS_BASE_URL",
  "OPENAI_BASE_URL", "DECISIONS_MODEL", "OPENAI_ORG_ID", "OPENAI_PROJECT_ID", "JEV_BACKEND"];
for (const k of KEY_VARS) delete process.env[k];   // 이 프로세스에서 import 하는 jev.mjs 도 진짜 키를 못 본다
// 크레딧 상태 파일은 진짜 홈이 아니라 임시 DOTSKILLS_HOME 에 쓴다.
const DS_HOME = path.join(tmp, "dotskills-home");
process.env.DOTSKILLS_HOME = DS_HOME;
// 아래 캐시는 날짜가 굳어 있어 며칠 뒤면 낡은 것이 된다. 그때 실제 공급자에게 모델 목록을 묻지 않게 한다.
process.env.JEV_MODEL_AUTO_REFRESH = "0";
fs.mkdirSync(DS_HOME, { recursive: true });
fs.writeFileSync(path.join(DS_HOME, "jev-model-cache.json"), JSON.stringify({
  updatedAt: "2026-12-06",
  agy: { high: "gemini-4-neon-high", xhigh: "gemini-4-neon-xhigh" },
  openai: { luna: "gpt-6-luna", sol: "gpt-6.2-sol", astra: "gpt-6.3-astra" },
}));
const CREDIT_FILE = path.join(DS_HOME, "state", "jev-credit.json");

function cleanEnv(extra = {}) {
  const env = { ...process.env };
  for (const k of KEY_VARS) delete env[k];
  return { ...env, DOTSKILLS_HOME: DS_HOME, JEV_CREDIT_FALLBACK: "", ...extra };
}

/** 가짜 HTTP 서버. handler(req, body) → {status, json} | {hang:true}. 요청은 reqs 에 쌓인다. */
async function fakeServer(handler) {
  const reqs = [];
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", c => { raw += c; });
    req.on("end", () => {
      let body = null;
      try { body = JSON.parse(raw); } catch { /* 그대로 둔다 */ }
      const rec = { method: req.method, url: req.url, headers: req.headers, body };
      reqs.push(rec);
      const out = handler(rec);
      if (out.hang) return;   // 응답하지 않는다 → 시간 초과
      res.writeHead(out.status ?? 200, { "Content-Type": "application/json" });
      res.end(typeof out.json === "string" ? out.json : JSON.stringify(out.json));
    });
  });
  const url = await listen(server);
  return { url, reqs, close: () => new Promise(r => { server.closeAllConnections(); server.close(r); }) };
}

/** 프로세스가 닫히기를 기다려 [종료 코드, 신호] 를 준다. 상한을 넘기면 끝내고 실패한다. */
async function closed(p, ms = 60_000) {
  try { return await once(p, "close", { signal: AbortSignal.timeout(ms) }); }
  catch (e) {
    if (e.name !== "AbortError") throw e;
    p.kill("SIGKILL");
    for (const pipe of p.stdio) pipe?.destroy();   // 자식이 출력을 쥐고 있어도 시험 프로세스를 붙잡지 않는다
    throw new Error(`${ms}ms 안에 닫히지 않았다`, { cause: e });
  }
}

/** jev.mjs CLI 를 비동기로 돌린다(서버가 같은 이벤트 루프에서 응답해야 하므로 spawnSync 를 쓰지 않는다). ms 안에 끝나지 않으면 끝내고 실패한다. */
async function runCli(args, env, input = "", ms = undefined) {
  const p = spawn(process.execPath, [JEV, ...args], { env, cwd: tmp, windowsHide: true });
  let stdout = "", stderr = "", json = null;
  p.stdout.on("data", c => { stdout += c; });
  p.stderr.on("data", c => { stderr += c; });
  p.stdin.end(input);
  const [status] = await closed(p, ms);
  try { json = JSON.parse(stdout); } catch { /* 출력이 JSON 이 아닐 수 있다 */ }
  return { status, stdout, stderr, json };
}

const USAGE = { input_tokens: 42, input_tokens_details: { cached_tokens: 7, cache_write_tokens: 0 }, output_tokens: 0,
  output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 42 };
const decisionsOk = answers => ({ json: { model: "gpt-6-luna", answers, usage: USAGE } });
const decEnv = (url, extra = {}) => cleanEnv({ OPENAI_API_KEY: FAKE_OPENAI, DECISIONS_BASE_URL: `${url}/v1/`, ...extra });
const jevEnv = (url, extra = {}) => cleanEnv({ TYPESAFE_API_KEY: FAKE_TYPESAFE, TYPESAFE_ENDPOINT: `${url}/v1/systemone`, ...extra });

const DEC_ANSWER = [{ type: "predicate", name: "q", probability: 0.25 }];
/** Jev 서버 응답을 정해 두고 두 서버를 띄운다. */
async function pair(jevReply, decReply = () => decisionsOk(DEC_ANSWER)) {
  const jev = await fakeServer(jevReply);
  const dec = await fakeServer(decReply);
  const env = (extra = {}) => ({ ...jevEnv(jev.url), OPENAI_API_KEY: FAKE_OPENAI, DECISIONS_BASE_URL: dec.url, ...extra });
  return { jev, dec, env, close: async () => { await jev.close(); await dec.close(); } };
}
const noulArgs = (...more) => ["noul", "x", "--state", "s", "--retries", "0", ...more];

test.after(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

export { JEV, base, tmp, FAKE_OPENAI, FAKE_TYPESAFE, KEY_VARS, CREDIT_FILE, cleanEnv, closed, fakeServer, runCli, USAGE, decisionsOk, decEnv, jevEnv, pair, noulArgs };
