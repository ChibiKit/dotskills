/** ladder-env — 3·4·5순위 시험들이 함께 쓰는 환경: 가짜 공급자 서버, 가짜 CLI, 격리된 홈. */
import "./isolate.mjs";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { cleanEnv, fakeServer, JEV, runCli, tmp } from "./decisions-env.mjs";

const FAKE = fileURLToPath(new URL("./fake-cli.mjs", import.meta.url));
export const FAKE_KEY = ["zz", "FAKE", "LADDERKEY0123456789"].join("-");
let n = 0;

/** 시험마다 새 홈. clis 에 적은 CLI 만 설치된 것으로 보인다. answer 는 모델이 낼 {q0: …}, cleanup 은 세션 정리가 걸릴 시간과 종료 코드 {ms, code}. */
export function ladder({ clis = [], answer = { q0: { noul: 0.9, confidence: 0.8 } }, mode = {}, cleanup = {}, ...extra } = {}) {
  const home = path.join(tmp, `ladder-${++n}`), log = path.join(home, "cli.log");
  fs.mkdirSync(home, { recursive: true });
  fs.copyFileSync(path.join(process.env.DOTSKILLS_HOME, "jev-model-cache.json"), path.join(home, "jev-model-cache.json"));
  const env = cleanEnv({
    DOTSKILLS_HOME: home, JEV_MODEL_AUTO_REFRESH: "0", JEV_NO_CLI_FALLBACK: clis.length ? "" : "1", PATH: "", Path: "", LOCALAPPDATA: home,
    FAKE_CLI_LOG: log, FAKE_CLI_ANSWER: JSON.stringify(answer), FAKE_CLI_MODE: JSON.stringify(mode), FAKE_CLI_CLEANUP: JSON.stringify(cleanup), FAKE_CLI_JEV: JEV,
    ...Object.fromEntries(clis.map(name => [`JEV_CLI_BIN_${name.toUpperCase()}`, FAKE])), JEV_LITE_MODEL_CLI_OPENCODE: "anthropic/claude-haiku-5-5", ...extra,
  });
  for (const key of ["CLAUDECODE", "CODEX_THREAD_ID", "CODEX_SANDBOX", "CODEX_CI", "GEMINI_CLI", "OPENCODE", "GROK_AGENT", "GROK_SESSION_ID", "GROK_HOOK_EVENT"]) if (!(key in extra)) delete env[key];
  const calls = () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n").map(line => JSON.parse(line)) : []);
  return { home, env, calls, asked: () => calls().filter(c => !c.cleanup), jev: (args, input) => runCli(args, env, input) };
}

/** 공급자마다의 응답 봉투에 답을 담는다. */
export const ENVELOPE = {
  anthropic: text => ({ stop_reason: "end_turn", content: [{ type: "text", text }], usage: { input_tokens: 9 } }),
  gemini: text => ({ steps: [{ type: "thought" }, { type: "model_output", content: [{ type: "text", text }] }], usage: { total_tokens: 9 } }),
  xai: text => ({ output: [{ type: "reasoning" }, { type: "message", content: [{ type: "output_text", text }] }], usage: { input_tokens: 9 } }),
  "openai-compatible": text => ({ choices: [{ message: { content: text } }], usage: { prompt_tokens: 9 } }),
};

/** 그 공급자의 키와 주소를 가짜 서버로 돌린 환경변수. */
export const providerEnv = (id, url) => ({
  anthropic: { ANTHROPIC_API_KEY: FAKE_KEY, ANTHROPIC_BASE_URL: url },
  gemini: { GEMINI_API_KEY: FAKE_KEY, GEMINI_BASE_URL: url },
  xai: { XAI_API_KEY: FAKE_KEY, XAI_BASE_URL: url },
  "openai-compatible": { JEV_COMPAT_API_KEY: FAKE_KEY, JEV_COMPAT_BASE_URL: url, JEV_LITE_MODEL_OPENAI_COMPATIBLE: "local-small" },
}[id]);

export const noul = ["noul", "The change touches money", "--state", "결제 금액을 바꾼다"];
export { fakeServer };
