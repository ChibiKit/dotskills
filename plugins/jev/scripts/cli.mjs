/** cli — jev.mjs 명령줄의 본체. 명령마다 함수 하나이고, 결과를 찍은 뒤 정한 종료 코드로 끝낸다. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { ensureFreshModelCache, readModelCache, refreshModelCache } from "./model-resolver.mjs";
import { confidenceSource, LLM_BACKENDS } from "./backend.mjs";
import { ask, backend, BACKENDS, describe, forcedBackend, hasKey, mask, noKeyMessage, QuestionError, toDecisionsQuestions } from "./providers.mjs";
import { withRetryReason } from "./retry-prompt.mjs";
import { reviewTier } from "./review-tier.mjs";
import { extractTaskId, saveTierRecord } from "./tier-records.mjs";
import { readOutgoingFile, SecretFileError } from "./state-file.mjs";
import { tierTargets, unresolvedField } from "./tier-targets.mjs";
import { tier } from "./tier.mjs";
import { modelTtlHours } from "./tiers.mjs";

/** 값을 받는 옵션. 값 없이 끝나면 조용히 기본값으로 돌지 않고 사용법 오류로 끝낸다. */
const VALUE_FLAGS = ["timeout-ms", "retries", "state", "state-file", "questions", "option", "level", "reason", "root", "task", "task-id", "effort", "codex-model", "security-codex-model"];
const SWITCHES = ["refresh-models", "security-audit", "no-cache", "strict", "after-approve", "no-jev", "no-plan"];
const KNOWN_FLAGS = new Set([...VALUE_FLAGS, ...SWITCHES].map(name => "--" + name));

/** 값이 없거나 그 자리에 다른 옵션이 온 첫 옵션. 없으면 undefined. */
function flagWithoutValue(args) {
  for (let i = 0; i < args.length; i++) {
    if (!VALUE_FLAGS.some(name => args[i] === "--" + name)) continue;
    if (i + 1 >= args.length || KNOWN_FLAGS.has(args[i + 1])) return args[i];
    i++;
  }
  return undefined;
}

function flagAll(args, name) {
  const out = [];
  for (let i = 0; i < args.length; i++) if (args[i] === "--" + name && i + 1 < args.length) out.push(args[++i]);
  return out;
}

/** 밖으로 나갈 파일. 비밀 파일이면 아무것도 보내지 않고 exit 2 로 끝낸다. */
function readOutgoing(file) {
  try { return readOutgoingFile(file); } catch (e) {
    if (!(e instanceof SecretFileError)) throw e;
    console.error(e.message);
    process.exit(2);
  }
}

function readState(args) {
  const f = flagAll(args, "state-file")[0];
  if (f) return readOutgoing(f);
  const s = flagAll(args, "state")[0];
  if (s !== undefined) return s;
  if (process.stdin.isTTY) return "";
  return fs.readFileSync(0, "utf8");
}

/**
 * 결과를 내고 끝낸다. 파이프는 나눠 쓰이므로 다 나간 뒤에 나간다 — 바로 process.exit 하면 긴 답이 잘리고도 0 으로 끝난다.
 * 남은 핸들(끊지 못한 CLI 의 손자 프로세스 등)을 기다리지 않게 자연 종료에 맡기지 않는다.
 */
async function finish(text, code = 0) {
  process.exitCode = code;
  await new Promise(resolve => process.stdout.write(text, resolve));
  process.exit(code);
}
const finishJson = (value, code = 0, indent = 2) => finish(JSON.stringify(value, null, indent) + "\n", code);

function usage(msg) {
  if (msg) console.error(msg);
  console.error("명령: check [--refresh-models] | refresh-models | tier | review-tier <요청 파일> [--task id] [--root 폴더] [--after-approve] [--no-jev] [--no-cache] [--no-plan] | retry-prompt --reason \"사유\" | noul \"지시\" | choice \"지시\" --option k=설명 ... | score \"지시\" --level ... | ask --questions q.json");
  console.error("state: --state-file <경로> | --state \"문자열\" | stdin    선택: --timeout-ms <ms> --retries <n> --no-cache --strict(고른 백엔드가 안 되면 대체·강등 없이 실패)");
  console.error(`백엔드: Jev → OpenAI Decisions → 다른 API 키(${LLM_BACKENDS.join("·")}) → 로그인된 CLI → 강등 응답. JEV_BACKEND=${BACKENDS.join("|")} 로 강제`);
  process.exit(2);
}

/** refresh-models 와 check --refresh-models 가 함께 쓰는 강제 갱신. 실패하면 이유를 적고 exit 1. */
async function forceRefreshModels() {
  try { return (await refreshModelCache()).cache; } catch (e) {
    console.error(e?.message || String(e));
    process.exit(1);
  }
}

/** 기록 실패는 경고만 한다. 판정 결과는 그대로 낸다. */
function saveRecord(args, record) {
  try { saveTierRecord({ cwd: flagAll(args, "root")[0] || process.cwd(), ...record }); } catch (e) {
    console.error(`[jev] tierRecord 저장 경고: ${e?.message || e}`);
  }
}

async function checkCommand(args) {
  const models = args.includes("--refresh-models") ? await forceRefreshModels() : null;
  const d = describe();
  const usable = d.backend !== null;
  const out = { key: usable && d.backend !== "cli", backend: d.backend, ...(d.cli ? { cli: d.cli } : {}), model: d.model, endpoint: d.endpoint, ...(["llm-self", "cli-self"].includes(confidenceSource(d.backend)) ? { confidence_source: confidenceSource(d.backend) } : {}) };
  if (!d.backend) out.error = noKeyMessage();
  if (models) out.models = models;
  return finishJson(out, usable ? 0 : 3, 0);
}

/** --timeout-ms 와 --retries. 범위를 벗어나면 사용법 오류다. */
function readCallOptions(args) {
  const callOpts = {};
  const tm = flagAll(args, "timeout-ms")[0];
  if (tm !== undefined) {
    // 상한 2147483647 은 setTimeout 이 받는 최댓값이다. 그 위는 Node 가 1ms 로 바꿔 버려 즉시 시간 초과가 된다.
    if (!/^\d+$/.test(tm) || Number(tm) <= 0 || Number(tm) > 2147483647) usage("--timeout-ms 는 1 이상 2147483647 이하의 정수여야 한다.");
    callOpts.timeoutMs = Number(tm);
  }
  const rt = flagAll(args, "retries")[0];
  if (rt !== undefined) {
    // 재시도는 지수 백오프(500ms·1s·2s…)라 큰 값은 사실상 멈춘 것과 같다. 10 번까지만 받는다.
    if (!/^\d+$/.test(rt) || Number(rt) > 10) usage("--retries 는 0 이상 10 이하의 정수여야 한다.");
    callOpts.retries = Number(rt);
  }
  if (args.includes("--no-cache")) callOpts.useCache = false;
  return callOpts;
}

async function tierCommand(args, callOpts, strict) {
  const state = readState(args);
  const securityAudit = args.includes("--security-audit");
  const codexModelFlag = flagAll(args, "codex-model")[0] || flagAll(args, "security-codex-model")[0];
  if (!state.trim() && !securityAudit) usage("state(명세)가 비었다.");
  // 판정과 나란히 갱신한다 — 호출한 훅의 제한 시간을 갱신이 따로 쓰지 않는다. 판정(Decisions)이 쓸 모델조차 없을 때만 먼저 기다린다.
  const refreshing = ensureFreshModelCache({ ttlHours: modelTtlHours });
  if (!readModelCache()?.openai) await refreshing;
  let r;
  try {
    r = await tier(state, { ...callOpts, securityAudit, strict, degrade: !strict && !forcedBackend() });
  } catch (e) {
    console.error(e?.message || String(e));
    process.exit(1);
  }
  if (codexModelFlag && r.tier !== "security-audit") {
    usage("--codex-model / --security-codex-model 은 --security-audit (또는 tier: security-audit) 에서만 사용할 수 있습니다.");
  }
  if (r.notice) console.error(r.notice);
  await refreshing;
  if (r.tier === null) {
    // 등급을 정하지 못했다. 기록을 남기지 않아 난이도 가드는 호스트가 등급을 적을 때까지 그대로 막는다.
    console.error(r.guidance);
    return finishJson(r);
  }
  const targets = tierTargets(r.tier, { effort: flagAll(args, "effort")[0] || process.env.JEV_SECURITY_AUDIT_EFFORT, codexModel: codexModelFlag });
  if (targets.error) {
    if (targets.showUsage) usage(targets.error);
    console.error(targets.error);
    process.exit(2);
  }
  const { codex, claude, agy, unresolved } = targets;
  for (const { error } of unresolved) console.error(error);
  const taskId = flagAll(args, "task")[0] || flagAll(args, "task-id")[0] || extractTaskId(state);
  // 배정이 비면 기록하지 않는다. 기록은 난이도 가드가 실행을 허락하는 근거라, 모델을 모르는 채로 남기면 어떤 모델이든 통과한다.
  if (taskId && codex) {
    saveRecord(args, {
      taskId,
      kind: "tier",
      tier: r.tier,
      model: codex.model,
      effort: codex.effort,
      claudeModel: claude?.model || null,
      claudeEffort: claude?.effort || null,
      agyModel: agy?.model || null,
      source: r.source,
      reason: r.warning || r.limited || r.capped || r.source,
    });
  }
  return finishJson({ ...r, codex, claude, ...(agy ? { agy } : {}), ...unresolvedField(unresolved), ...(taskId ? { taskId } : {}) });
}

async function refreshModelsCommand() {
  const cache = await forceRefreshModels();
  try {
    const dotHome = process.env.DOTSKILLS_HOME || path.join(os.homedir(), ".dotskills");
    const candidates = [
      path.join(dotHome, "hooks", "opencode-models-sync.mjs"),
      path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "scripts", "lib", "opencode-models-sync.mjs"),
    ];
    const syncMod = candidates.find((p) => fs.existsSync(p));
    if (syncMod) {
      const mod = await import(pathToFileURL(syncMod).href);
      if (typeof mod.syncOpenCodeProviderModels === "function") {
        await mod.syncOpenCodeProviderModels();
      }
    }
  } catch { /* opencode 동기화는 fail-open */ }
  return finishJson(cache);
}

async function reviewTierCommand(args, callOpts, strict) {
  // 검수 요청 파일을 읽어 검수 모델(Gemini 4 Neon)을 정한다. 키가 없어도 답한다(규칙 표만 쓴다).
  const file = args[1] && !args[1].startsWith("--") ? args[1] : null;
  if (!file) usage("검수 요청 파일 경로가 필요하다: review-tier <요청 파일> [--task <id>] [--root 프로젝트] [--after-approve] [--no-jev] [--no-cache] [--retries n] [--timeout-ms ms]");
  let text;
  try { text = readOutgoing(file); } catch (e) { usage(`요청 파일을 읽지 못했다: ${e.message}`); }
  if (!text.trim()) usage("요청 파일이 비었다.");
  let r;
  try { r = await reviewTier(text, { strict, taskId: flagAll(args, "task")[0], afterApprove: args.includes("--after-approve"), securityAudit: args.includes("--security-audit"), useJev: !args.includes("--no-jev"), useCache: !args.includes("--no-cache"), usePlan: !args.includes("--no-plan") && String(process.env.JEV_PLAN ?? "").trim() !== "0", callOpts, root: flagAll(args, "root")[0] }); }
  catch (e) { console.error(e?.message || String(e)); process.exit(1); }
  if (r.notice) console.error(r.notice);   // Jev 크레딧 부족으로 Decisions 가 대신 답했다 — 다른 명령과 같이 충전 알림을 낸다
  const revTaskId = r.taskId || flagAll(args, "task")[0] || extractTaskId(text);
  for (const { error } of r.unresolved_targets ?? []) console.error(error);
  if (revTaskId && !r.unresolved_targets) saveRecord(args, { taskId: revTaskId, kind: "review-tier", tier: r.tier, model: r.model, effort: r.tier, source: r.source, reason: r.reason });
  return finishJson(r);
}

function retryPromptCommand(args) {
  // 하위 에이전트(Claude Code Agent·OpenCode subagent)에 같은 지시를 다시 맡길 때 쓴다: 지시문 첫 줄에 재시도 사유 줄을 붙여 내보낸다.
  // 엔진 사다리는 첫 줄의 사유 줄이 있을 때만 오른다(사유 없는 반복은 오르지 않는다).
  const reason = flagAll(args, "reason")[0];
  if (!reason || !reason.trim()) usage("--reason \"왜 다시 맡기는지\" 가 필요하다.");
  const prompt = readState(args);
  if (!prompt.trim()) usage("지시문이 비었다(--state-file 또는 stdin).");
  return finish(withRetryReason(prompt, reason));
}

/** ask·noul·choice·score 의 질문 객체. 모르는 명령이면 사용법 오류다. */
function readQuestions(cmd, args) {
  let questions;
  if (cmd === "ask") {
    const q = flagAll(args, "questions")[0];
    if (!q) usage("--questions 가 필요하다.");
    questions = JSON.parse(readOutgoing(q), (_, value) => (typeof value === "string" ? mask(value) : value));   // state 와 달리 ask() 가 가리지 않는다
  } else if (cmd === "noul" || cmd === "choice" || cmd === "score") {
    const instructions = args[1];
    if (!instructions || instructions.startsWith("--")) usage("지시문이 필요하다.");
    const q = { type: cmd, instructions };
    if (cmd === "choice") {
      const opts = flagAll(args, "option");
      if (opts.length < 2) usage("choice 는 --option key=설명 이 둘 이상 필요하다.");
      q.criteria = Object.fromEntries(opts.map(o => {
        const i = o.indexOf("=");
        return i === -1 ? [o, null] : [o.slice(0, i), o.slice(i + 1)];
      }));
    }
    if (cmd === "score") {
      q.criteria = flagAll(args, "level");
      if (q.criteria.length < 2) usage("score 는 --level 이 둘 이상 필요하다.");
    }
    questions = { q };
  } else {
    usage(`모르는 명령: ${cmd}`);
  }
  return questions;
}

async function askCommand(cmd, args, callOpts, forced, strict) {
  const questions = readQuestions(cmd, args);
  const b = backend();
  if (!b && (forced || strict)) {
    const hint = forced
      ? ""
      : " TYPESAFE_API_KEY(Jev, https://console.typesafe.ai/keys) 나 OPENAI_API_KEY(OpenAI Decisions) 중 하나를 환경변수로 둬라.";
    return finishJson({ ok: false, backend: null, error: noKeyMessage() + "." + hint }, 3, 0);
  }
  if (b !== "jev") {
    try { toDecisionsQuestions(questions); }
    catch (e) { if (e instanceof QuestionError) usage(e.message); throw e; }
  }
  const state = readState(args);
  if (!state.trim()) usage("state 가 비었다.");
  const r = await ask({ state, questions, ...callOpts }, { strict });
  if (r.notice) console.error(r.notice);
  return finishJson(r, r.ok || r.degraded ? 0 : 1);   // 강등 응답은 ok:false 이지만 호스트가 이어서 판단할 정상 출력이다
}

export async function main(args = process.argv.slice(2)) {
  const cmd = args[0];
  if (!cmd) usage();
  const incomplete = flagWithoutValue(args);
  if (incomplete) usage(`${incomplete} 에 값이 없다.`);

  const forced = forcedBackend();
  if (forced && !BACKENDS.includes(forced)) {
    return finishJson({ ok: false, backend: null, error: noKeyMessage() }, 2, 0);
  }

  if (cmd === "check") return checkCommand(args);
  const callOpts = readCallOptions(args), strict = args.includes("--strict");
  if (cmd === "tier") return tierCommand(args, callOpts, strict);
  if (cmd === "refresh-models") return refreshModelsCommand();
  if (cmd === "review-tier") return reviewTierCommand(args, callOpts, strict);
  if (cmd === "retry-prompt") return retryPromptCommand(args);
  return askCommand(cmd, args, callOpts, forced, strict);
}
