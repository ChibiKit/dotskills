/** dsjev1h 시험들이 함께 쓰는 환경·가짜 서버·도우미. */
import "./isolate.mjs";
import test, { after } from "node:test";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { listen } from "./listen.mjs";
import { FAKE_OPENAI, FAKE_TYPESAFE } from "./fake-keys.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const JEV = path.resolve(here, "..", "..", "scripts", "jev.mjs");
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
// Jev 백엔드 가짜 답(noul + 선택적 confidence). Decisions 형식은 decNoul.
const jevNoul = (p, extra = {}) => ({ json: { model: "jev-latest", answers: { safety: { noul: p, confidence: 0.9, ...extra } }, usage: { input_tokens: 1, output_tokens: 0 } } });
const decNoul = p => ({ json: { model: "gpt-6-luna", answers: [{ type: "predicate", name: "safety", probability: p }], usage: { input_tokens: 5, output_tokens: 0, total_tokens: 5 } } });
const jevEnv = (url, extra = {}) => cleanEnv({ TYPESAFE_API_KEY: FAKE_TYPESAFE, TYPESAFE_ENDPOINT: `${url}/v1/systemone`, ...extra });
const decEnv = (url, extra = {}) => cleanEnv({ OPENAI_API_KEY: FAKE_OPENAI, DECISIONS_BASE_URL: `${url}/v1/`, ...extra });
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

export { base, tmp, newHome, jev, cleanEnv, fakeServer, runCli, jevNoul, decNoul, jevEnv, reqFile, proj, NOKEY, review };
