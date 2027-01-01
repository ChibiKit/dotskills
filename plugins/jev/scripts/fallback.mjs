/** fallback — 3·4·5순위를 차례로 시도하는 사다리. */
import { backend, confidenceSource, forcedBackend, LLM_BACKENDS, noKeyMessage } from "./backend.mjs";
import { askCacheEnabled, askCacheKey, readAskCache, writeAskCache } from "./ask-cache.mjs";
import { availableClis } from "./cli-adapters.mjs";
import { callCli } from "./cli-run.mjs";
import { callLlmApi, llmReady, llmTarget } from "./llm-api.mjs";
import { buildJudgeRequest, normalizeJudgeAnswers } from "./llm-schema.mjs";

const envMs = (name, fallback) => { const v = process.env[name]?.trim(); return v && /^[1-9]\d{0,8}$/.test(v) ? Number(v) : fallback; };

/** 답들이 거친 모든 칸(실패한 attempts 와 마지막 답)의 세션 정리 경고를 한 줄로 잇는다. 없으면 빈 객체라 그대로 펼쳐 넣는다. */
export function cleanupWarnings(...responses) {
  const found = responses.flatMap(r => [...(r?.attempts ?? []), r]).map(r => r?.cleanupWarning).filter(Boolean);
  return found.length ? { cleanupWarning: found.join("; ") } : {};
}

/** 5순위. 답을 지어내지 않는다: ok 는 false 이고, 부른 에이전트가 스스로 판단하도록 질문과 이유를 돌려준다. */
export function degradedAnswer({ questions, attempts = [], ms = 0 }) {
  return {
    ok: false, degraded: true, backend: null, source: "degraded", confidence_source: "degraded",
    fallback_reason: attempts.length ? "all-backends-failed" : "no-backend",
    error: attempts.length ? `쓸 수 있는 백엔드가 모두 실패했다: ${attempts.map(a => `${a.backend}(${a.error})`).join("; ")}` : noKeyMessage(),
    answers: {}, host_judgment_required: true, questions,
    guidance: "판단 모델의 답이 없다. 호스트 에이전트가 직접 판단하고, 되돌리기 어려운 쪽·안전 경계는 보수적으로 정한다.",
    ...(attempts.length ? { attempts } : {}), ms,
  };
}

/** 사다리의 칸들. limit 이 참이면(강제·--strict) 고른 백엔드 하나만 쓰고, strict 면 CLI 도 첫 번째 하나만 쓴다. */
function rungs(limit, strict) {
  const first = backend(), pick = id => !limit || id === first;
  const api = LLM_BACKENDS.filter(id => pick(id) && llmReady(id)).map(id => ({ target: llmTarget(id), call: o => callLlmApi(id, o) }));
  const clis = pick("cli") ? availableClis() : [];
  const cli = clis.map(c => ({ target: { backend: "cli", cli: c.name, model: c.model, endpoint: `cli:${c.name}` }, call: o => callCli(c, o) }));
  return [...api, ...(strict ? cli.slice(0, 1) : cli)];
}

/** 3순위 → 4순위 → 5순위. 질문 형식이 틀리면 QuestionError 를 던진다. */
export async function askLadder({ state, questions, timeoutMs, useCache = true }, { strict = false } = {}) {
  const t0 = Date.now(), limit = strict || Boolean(forcedBackend());
  const { list, schema, prompt } = buildJudgeRequest(questions, state);
  const cacheOn = useCache && askCacheEnabled(), attempts = [];
  // CLI 여럿이 차례로 멈춰도 전체가 한 번의 상한 안에 끝나게 남은 시간을 나눠 쓴다.
  let cliLeft = timeoutMs ?? envMs("JEV_CLI_TIMEOUT_MS", 60_000);
  for (const { target, call } of rungs(limit, strict)) {
    const source = confidenceSource(target.backend);
    const key = cacheOn && askCacheKey(target, list, state);
    const done = (answers, more) => ({ ok: true, ...target, answers, confidence_source: source, ...more, ...(attempts.length ? { attempts } : {}), ms: Date.now() - t0 });
    const cached = key && readAskCache(key, list, source);
    if (cached) return done(cached, { cached: true });
    const isCli = target.backend === "cli", started = Date.now();
    if (isCli && cliLeft <= 0) break;
    const r = await call({ prompt, schema, timeoutMs: isCli ? cliLeft : timeoutMs ?? envMs("JEV_LLM_TIMEOUT_MS", 30_000) });
    if (isCli) cliLeft -= Date.now() - started;
    const warning = r.cleanupWarning ? { cleanupWarning: r.cleanupWarning } : {};
    const { answers, missing } = r.raw ? normalizeJudgeAnswers(list, r.raw, source) : {};
    if (answers) {
      if (key) writeAskCache(key, list, r.raw);
      return done(answers, { ...(r.usage ? { usage: r.usage } : {}), ...warning });
    }
    const error = r.error || `답 형식이 틀렸다: ${missing.join(", ")}`;
    attempts.push({ backend: target.cli ? `cli:${target.cli}` : target.backend, model: target.model, error: r.cleanupWarning ? `${error} (${r.cleanupWarning})` : error, ...warning });
  }
  const ms = Date.now() - t0;
  if (!limit) return degradedAnswer({ questions, attempts, ms });
  return { ok: false, backend: backend(), error: attempts.map(a => `${a.backend}: ${a.error}`).join("; ") || noKeyMessage(), attempts, ms };
}
