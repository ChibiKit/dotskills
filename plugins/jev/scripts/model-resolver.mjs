/**
 * model-resolver — 세 공급자(Anthropic·OpenAI·Gemini 의 모델 목록 API, agy models)에서 최신 모델을 조회하고
 * 시각과 함께 캐시(~/.dotskills/jev-model-cache.json)한다.
 * 조회 실패 시 하드코딩 모델로 조용히 돌아가지 않고, 캐시가 있으면 stderr 경고 후 캐시를 쓰고
 * 캐시조차 없으면 오류를 던진다.
 *
 * 캐시의 시각은 둘이다.
 *   updatedAt      물어본 공급자가 모두 답한 마지막 시각. TTL 은 이것으로 잰다(실패를 신선한 것으로 치지 않는다).
 *   lastAttemptAt  성공·실패를 가리지 않은 마지막 시도 시각. 오프라인일 때 매 호출이 시간 제한만큼 늦어지지 않게 한다.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile, execFileSync } from "node:child_process";

export const DEFAULT_TTL_HOURS = 12;
export const DEFAULT_AUTO_TIMEOUT_MS = 3000;
/** 자동 갱신이 실패했거나 빠진 계열이 안 채워졌을 때 다시 시도하기까지의 간격. */
export const RETRY_AFTER_MS = 30 * 60 * 1000;

export function cacheFilePath() {
  if (process.env.JEV_MODEL_CACHE_FILE) return process.env.JEV_MODEL_CACHE_FILE;
  const home = process.env.DOTSKILLS_HOME || path.join(os.homedir(), ".dotskills");
  return path.join(home, "jev-model-cache.json");
}

function parseVer(v) {
  return String(v || "0").split(".").map(n => Number(n) || 0);
}

export function cmpVer(a, b) {
  const pa = parseVer(a), pb = parseVer(b);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d !== 0) return d;
  }
  return 0;
}

const AGY_TIER_RANK = { neon: 30, hydrogen: 20, carbon: 10, argon: 5 };

/** `agy models` 출력에서 effort 별 모델 slug 를 고른다. 계열(Neon 우선)이 먼저, 버전이 다음이다 — 새 세대의 하위 계열(Carbon 등)이 Neon 을 밀어내지 않는다. */
export function pickLatestAgyModels(stdout) {
  const found = {}; // effort -> { slug, ver, rank }
  for (const line of String(stdout || "").split(/\r?\n/)) {
    const m = /^\s*(gemini-(\d+(?:\.\d+)?)-([a-z0-9]+)-(low|medium|high|xhigh))\b/i.exec(line);
    if (!m) continue;
    const [, slug, ver, tier, effort] = m;
    const rank = AGY_TIER_RANK[tier.toLowerCase()] ?? 1;
    const prev = found[effort.toLowerCase()];
    if (!prev || rank > prev.rank || (rank === prev.rank && cmpVer(ver, prev.ver) > 0)) {
      found[effort.toLowerCase()] = { slug, ver, rank };
    }
  }
  if (!found.high && !found.xhigh) return null;
  return {
    high: found.high?.slug || found.xhigh?.slug,
    xhigh: found.xhigh?.slug || found.high?.slug,
  };
}

/**
 * Gemini API 의 모델 목록에서 최신 Neon 을 골라 agy slug(`<모델>-high|xhigh`)로 바꾼다.
 * API 이름에는 effort 접미사가 없고 agy 이름에는 있다. 미리보기·음성 같은 파생 이름은 agy slug 가 없으므로 뺀다.
 */
export function pickLatestGeminiModels(names) {
  let best = null;
  for (const raw of names || []) {
    const m = /^(?:models\/)?(gemini-(\d+(?:\.\d+)?)-neon)$/i.exec(String(raw || "").trim());
    if (m && (!best || cmpVer(m[2], best.ver) > 0)) best = { id: m[1], ver: m[2] };
  }
  return best && { high: `${best.id}-high`, xhigh: `${best.id}-xhigh` };
}

const agyVer = slug => /^gemini-(\d+(?:\.\d+)?)-/i.exec(String(slug || ""))?.[1] || "0";

/** OpenAI /v1/models 목록에서 계열(luna·sol·astra)별 순수 기본 모델의 최고 버전을 고른다. */
export function pickLatestOpenAiFamilies(ids) {
  const out = {};
  for (const raw of ids || []) {
    const id = String(raw || "").trim();
    const m = /^gpt-(\d+(?:\.\d+)?)-(luna|sol|astra)(?:-(\d{4}-\d{2}-\d{2}))?$/i.exec(id);
    if (!m) continue;
    const ver = m[1], fam = m[2].toLowerCase(), dateTag = m[3] || "";
    const prev = out[fam];
    const newer =
      !prev ||
      cmpVer(ver, prev.ver) > 0 ||
      (cmpVer(ver, prev.ver) === 0 && dateTag === "" && prev.dateTag !== "") ||
      (cmpVer(ver, prev.ver) === 0 && dateTag > prev.dateTag);
    if (newer) {
      out[fam] = { id, ver, dateTag };
    }
  }
  const mapped = {};
  for (const [k, v] of Object.entries(out)) mapped[k] = v.id;
  return Object.keys(mapped).length ? mapped : null;
}

export const CLAUDE_FAMILY_RANK = { fable: 40, opus: 30, sonnet: 20, haiku: 10 };

/** Anthropic /v1/models 또는 로컬 사용 기록에서 Claude 계열별 최신 모델과 최상위(top) 모델을 고른다. */
export function pickLatestClaudeFamilies(ids) {
  const out = {};
  for (const raw of ids || []) {
    const id = String(raw || "").trim();
    const m = /^claude-(fable|opus|sonnet|haiku)-(\d{1,3}(?:[.-]\d{1,3})*)(?:-(\d{8}))?$/i.exec(id);   // 자릿수를 묶어 날짜(20250514)를 버전으로 읽지 않는다
    if (!m) continue;
    const fam = m[1].toLowerCase();
    const ver = m[2].replace(/-/g, ".");
    const dateTag = m[3] || "";
    const prev = out[fam];
    const newer =
      !prev ||
      cmpVer(ver, prev.ver) > 0 ||
      (cmpVer(ver, prev.ver) === 0 && dateTag === "" && prev.dateTag !== "") ||
      (cmpVer(ver, prev.ver) === 0 && dateTag > prev.dateTag);
    if (newer) {
      out[fam] = { id, ver, dateTag };
    }
  }
  return withClaudeTop(Object.fromEntries(Object.entries(out).map(([k, v]) => [k, v.id])));
}

/** 가진 계열 가운데 가장 높은 것을 top 으로 붙인다. 계열이 없으면 null. */
function withClaudeTop(families) {
  const top = Object.keys(CLAUDE_FAMILY_RANK).filter(k => families[k]).sort((a, b) => CLAUDE_FAMILY_RANK[b] - CLAUDE_FAMILY_RANK[a])[0];
  return top ? { ...families, top: families[top] } : null;
}

/** 로컬 Claude 설정(~/.claude/stats-cache.json, settings.json)에서 확인된 모델 ID 목록을 모은다. */
export function discoverLocalClaudeIds(home = os.homedir()) {
  const ids = [];
  if (process.env.JEV_CLAUDE_TOP_MODEL) ids.push(process.env.JEV_CLAUDE_TOP_MODEL.trim());
  try {
    const statsPath = path.join(home, ".claude", "stats-cache.json");
    if (fs.existsSync(statsPath)) {
      const stats = JSON.parse(fs.readFileSync(statsPath, "utf8"));
      if (stats?.modelUsage && typeof stats.modelUsage === "object") {
        ids.push(...Object.keys(stats.modelUsage));
      }
    }
  } catch { /* 무시 */ }
  try {
    const settingsPath = path.join(home, ".claude", "settings.json");
    if (fs.existsSync(settingsPath)) {
      const settings = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
      if (typeof settings?.model === "string" && settings.model.trim()) {
        ids.push(settings.model.trim().replace(/\[.*\]$/, ""));
      }
    }
  } catch { /* 무시 */ }
  return ids;
}

export function readModelCache(file = cacheFilePath()) {
  try {
    if (!fs.existsSync(file)) return null;
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    process.stderr.write(`[jev] 모델 캐시(${file}) 읽기 실패: ${e?.message || e}\n`);
    return null;
  }
}

export function writeModelCache(data, file = cacheFilePath()) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // 여러 세션이 함께 갱신해도 반쯤 쓴 파일을 읽지 않도록 임시 파일에 쓰고 바꿔 끼운다.
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", "utf8");
    fs.renameSync(tmp, file);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
  return file;
}

/** Windows 사용자 환경변수(HKCU). setx 로 넣은 뒤 다시 뜨지 않은 프로세스에는 안 보이는 키를 읽는다. */
function readWinUserEnv(name) {
  if (process.platform !== "win32") return "";
  try {
    const out = execFileSync("reg.exe", ["query", "HKCU\\Environment", "/v", name],
      { encoding: "utf8", timeout: 1000, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
    return /\sREG_(?:EXPAND_)?SZ\s+(.+)/.exec(out)?.[1]?.trim() || "";
  } catch { return ""; }
}

/** 앞 이름부터 키를 찾는다. 변수가 아예 없을 때만 사용자 환경변수를 본다 — 빈 문자열은 "쓰지 않음"이라는 뜻으로 지킨다. */
function apiKey(env, userEnv, ...names) {
  for (const name of names) {
    const value = (env[name] === undefined ? userEnv(name) : env[name])?.trim();
    if (value) return value;
  }
  return "";
}

/** ms 안에 안 끝나면 실패로 친다. signal 을 무시하는 작업도 기다리지 않는다. */
async function withDeadline(ms, work) {
  let timer;
  const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`시간 초과(${ms}ms)`)), ms); });
  try { return await Promise.race([work(AbortSignal.timeout(ms)), late]); } finally { clearTimeout(timer); }
}

function runAgyModels({ timeoutMs }) {
  return new Promise((resolve, reject) => {
    const child = execFile("agy", ["models"], { encoding: "utf8", timeout: timeoutMs, windowsHide: true },
      (err, stdout) => err ? reject(err) : resolve(stdout));
    child.stdin?.end();
  });
}

/**
 * 세 공급자를 나란히 조회해 캐시를 갱신한다. 한 공급자가 실패하면 그 공급자의 기존 값만 유지한다.
 * auto: tier 앞의 자동 갱신. 전체가 timeoutMs 안에 끝나야 하므로 느린 `agy models`(실측 약 3.7초)는 Gemini API 로 못 얻었을 때만 남은 시간으로 부른다.
 */
export async function refreshModelCache({
  agyRunner = runAgyModels,
  fetchFn = globalThis.fetch,
  file = cacheFilePath(),
  claudeIds = null,
  claudeHome = os.homedir(),
  env = process.env,
  userEnv = readWinUserEnv,
  auto = false,
  timeoutMs = auto ? DEFAULT_AUTO_TIMEOUT_MS : 10000,
  now = Date.now(),
} = {}) {
  const prev = readModelCache(file) || {};
  const warnings = [];
  let failed = false, answered = false;
  const deadline = Date.now() + timeoutMs;

  /** 목록 API 하나를 조회한다. 키가 없거나 실패하면 null. 키는 헤더로만 보내고 오류 글에서 지운다. */
  const list = async (label, key, url, headers, pick) => {
    if (!key || typeof fetchFn !== "function") return null;
    try {
      const body = await withDeadline(timeoutMs, async signal => {
        const r = await fetchFn(url, { headers, signal, redirect: "error" });   // x-api-key 류 헤더는 리다이렉트 때 다른 호스트로 따라간다
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      });
      const ids = pick(body);
      if (!Array.isArray(ids)) throw new Error("응답 형식이 맞지 않습니다");
      answered = true;
      return ids;
    } catch (e) {
      failed = true;
      warnings.push(`${label} 모델 목록 조회 실패: ${String(e?.message || e).split(key).join("***")}`);
      return null;
    }
  };
  const base = (name, fallback) => (env[name]?.trim() || fallback).replace(/\/+$/, "");

  const fetchOpenAi = () => {
    const key = apiKey(env, userEnv, "OPENAI_API_KEY");
    return list("OpenAI", key, `${base("OPENAI_BASE_URL", "https://api.openai.com/v1")}/models`,
      { Authorization: `Bearer ${key}` }, j => j?.data?.map(x => x?.id));
  };
  const fetchClaude = () => {
    const key = apiKey(env, userEnv, "ANTHROPIC_API_KEY", "ANTHROPIC_API_KEY_1");
    const root = base("ANTHROPIC_BASE_URL", "https://api.anthropic.com").replace(/\/v1$/, "");   // 공식 SDK 는 /v1 없이 쓴다. 둘 다 받는다
    return list("Anthropic", key, `${root}/v1/models?limit=1000`,
      { "x-api-key": key, "anthropic-version": "2023-06-01" }, j => j?.data?.map(x => x?.id));
  };
  const fetchAgy = async () => {
    const key = apiKey(env, userEnv, "GEMINI_API_KEY");
    const viaApi = list("Gemini", key, `${base("GEMINI_BASE_URL", "https://generativelanguage.googleapis.com/v1beta")}/models?pageSize=1000`,
      { "x-goog-api-key": key }, j => j?.models?.map(x => x?.name)).then(pickLatestGeminiModels);
    const viaCli = async ms => {
      try {
        const picked = pickLatestAgyModels(await withDeadline(ms, () => agyRunner({ timeoutMs: ms })));
        if (!picked) throw new Error("출력에서 지원 모델을 찾지 못했습니다");
        answered = true;
        return picked;
      } catch (e) {
        if (e?.code !== "ENOENT") failed = true;   // 설치하지 않은 것은 실패가 아니다
        warnings.push(`agy models 조회 실패: ${e?.message || e}`);
        return null;
      }
    };
    if (auto) {
      const picked = await viaApi, left = deadline - Date.now();
      return picked || (left > 0 ? viaCli(left) : null);
    }
    const [api, cli] = await Promise.all([viaApi, viaCli(Math.max(timeoutMs, 15000))]);
    // 모델을 실제로 실행하는 것은 agy 다. API 가 앞서 있어도 agy 가 아직 모르는 이름은 쓰지 않는다.
    if (api && cli && cmpVer(agyVer(api.high), agyVer(cli.high)) > 0) {
      warnings.push(`Gemini API 에는 더 새 모델(${api.high})이 있지만 agy 가 아직 지원하지 않아 ${cli.high} 를 씁니다`);
    }
    return cli || api;
  };

  const [openaiIds, anthropicIds, agy] = await Promise.all([fetchOpenAi(), fetchClaude(), fetchAgy()]);
  const openai = pickLatestOpenAiFamilies(openaiIds);

  // Anthropic API 가 답하지 않았으면 기존 캐시도 후보에 넣는다. 로컬 사용 기록의 옛 모델이 캐시의 새 모델을 덮지 않게 한다.
  let claude = null;
  const hasPrev = Boolean(prev.agy || prev.openai || prev.claude);
  if (answered || hasPrev || Array.isArray(claudeIds)) {
    claude = pickLatestClaudeFamilies([
      ...(anthropicIds || Object.values(prev.claude || {})), ...(claudeIds || []), ...discoverLocalClaudeIds(claudeHome),
    ]);
  }

  // 응답에 없는 계열은 기존 값을 남긴다.
  const merge = (old, fresh) => old || fresh ? { ...old, ...fresh } : null;
  const mergedClaude = merge(prev.claude, claude);
  const stamp = new Date(now).toISOString();
  const next = {
    updatedAt: (answered && !failed) || !hasPrev ? stamp : prev.updatedAt,
    lastAttemptAt: stamp,
    agy: merge(prev.agy, agy),
    openai: merge(prev.openai, openai),
    claude: mergedClaude && (withClaudeTop(mergedClaude) || mergedClaude),
  };
  if (!next.agy && !next.openai && !next.claude) {
    throw new Error(`[jev] 모델 목록 조회에 실패했고 캐시도 없습니다: ${warnings.join("; ")}`);
  }
  for (const w of warnings) process.stderr.write(`[jev] ${w}${failed && hasPrev ? ` — 실패한 공급자는 마지막 캐시(${prev.updatedAt || "?"})를 유지합니다.` : ""}\n`);
  writeModelCache(next, file);
  return { cache: next, warnings };
}

const CACHE_FAMILIES = { agy: ["high", "xhigh"], openai: ["luna", "sol", "astra"], claude: ["fable", "opus", "sonnet", "haiku"] };

/** 캐시를 다시 조회해야 하는 이유: "missing-cache" | "missing-family" | "expired". 쓸 만하면 null. */
export function staleReason(cache, { ttlHours = DEFAULT_TTL_HOURS, now = Date.now() } = {}) {
  if (!cache || typeof cache !== "object") return "missing-cache";
  for (const [provider, families] of Object.entries(CACHE_FAMILIES)) {
    if (families.some(f => !cache[provider]?.[f])) return "missing-family";
  }
  const age = now - Date.parse(cache.updatedAt);
  return age >= 0 && age < ttlHours * 3600 * 1000 ? null : "expired";   // 시각이 없거나 미래면 만료로 본다
}

const positive = (...values) => values.map(v => (typeof v === "string" && !v.trim() ? NaN : Number(v))).find(n => Number.isFinite(n) && n > 0);

/**
 * tier 앞에서 부르는 자동 갱신. 절대 던지지 않는다 — 실패하면 기존 캐시로 이어 간다.
 * 환경변수: JEV_MODEL_TTL_HOURS, JEV_MODEL_REFRESH_TIMEOUT_MS(상한 10000), JEV_MODEL_AUTO_REFRESH=0(끔). 환경변수가 ttlHours 인자(설정 파일)보다 앞선다.
 */
export async function ensureFreshModelCache({ ttlHours, timeoutMs, now = Date.now(), env = process.env, file = cacheFilePath(), ...opts } = {}) {
  if (env.JEV_MODEL_AUTO_REFRESH?.trim() === "0") return { refreshed: false, reason: "disabled" };
  const cache = readModelCache(file);
  const reason = staleReason(cache, { ttlHours: positive(env.JEV_MODEL_TTL_HOURS, ttlHours, DEFAULT_TTL_HOURS), now });
  if (!reason) return { refreshed: false, reason: "fresh" };
  const sinceAttempt = now - Date.parse(cache?.lastAttemptAt);
  if (sinceAttempt >= 0 && sinceAttempt < RETRY_AFTER_MS) return { refreshed: false, reason: "backoff" };
  try {
    await refreshModelCache({
      ...opts, env, file, now, auto: true,
      timeoutMs: Math.min(10000, positive(env.JEV_MODEL_REFRESH_TIMEOUT_MS, timeoutMs, DEFAULT_AUTO_TIMEOUT_MS)),
    });
    return { refreshed: true, reason };
  } catch (e) {
    process.stderr.write(`[jev] 모델 자동 갱신을 건너뜁니다: ${e?.message || e}\n`);
    return { refreshed: false, reason: "failed" };
  }
}

/** 캐시에서 특정 공급자/계열의 최신 모델명을 반환한다. 갱신은 ensureFreshModelCache 가 맡는다. */
export function resolveCachedModel(provider, key) {
  const val = readModelCache()?.[provider]?.[key];
  if (val) return val;
  throw new Error(`[jev] ${provider}.${key} 최신 모델 캐시가 없습니다. 'node jev.mjs refresh-models' 로 먼저 모델 목록을 조회하거나 환경변수/설정 파일로 지정하십시오.`);
}

/** Claude 계열/최상위(top) 모델을 환경변수·캐시·로컬 Claude 기록·CLI 별칭 순으로 해석한다. */
export function resolveClaudeModel(family = "top", { allowAliasFallback = true, home = os.homedir() } = {}) {
  const fam = String(family || "top").toLowerCase();
  if (fam === "top" && process.env.JEV_CLAUDE_TOP_MODEL) {
    return process.env.JEV_CLAUDE_TOP_MODEL.trim();
  }
  const cache = readModelCache();
  if (cache?.claude?.[fam]) return cache.claude[fam];
  const local = pickLatestClaudeFamilies(discoverLocalClaudeIds(home));
  if (local?.[fam]) return local[fam];
  if (allowAliasFallback) {
    if (fam === "top") return "fable";
    if (["haiku", "sonnet", "opus", "fable"].includes(fam)) return fam;
  }
  throw new Error(`[jev] claude.${fam} 최신 모델 캐시가 없습니다. 'node jev.mjs refresh-models' 또는 JEV_CLAUDE_TOP_MODEL 을 설정하십시오.`);
}
