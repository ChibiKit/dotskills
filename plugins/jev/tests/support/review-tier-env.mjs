/** review-tier 시험들이 함께 쓰는 환경·가짜 서버·도우미. */
import "./isolate.mjs";
import test, { after } from "node:test";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { listen } from "./listen.mjs";
import { FAKE_OPENAI } from "./fake-keys.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const JEV = path.resolve(here, "..", "..", "scripts", "jev.mjs");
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
  const url = await listen(server);
  return { url, reqs, close: () => new Promise(r => { server.closeAllConnections(); server.close(r); }) };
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

const decEnv = url => cleanEnv({ OPENAI_API_KEY: FAKE_OPENAI, DECISIONS_BASE_URL: `${url}/v1/` });
const noulAnswer = p => ({ json: { model: "gpt-6-luna", answers: [{ type: "predicate", name: "safety", probability: p }], usage: { input_tokens: 5, output_tokens: 0, total_tokens: 5 } } });

export { base, tmp, jev, cleanEnv, fakeServer, runCli, reqFile, PLAIN, SAFE, decEnv, noulAnswer };
