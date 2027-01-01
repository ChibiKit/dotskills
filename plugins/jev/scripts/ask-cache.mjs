/** ask-cache — 같은 질문을 LLM·CLI(3·4순위)에 다시 보내지 않게 하는 로컬 캐시. 답만 저장하고 state 원문은 저장하지 않는다. */
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { normalizeJudgeAnswers } from "./llm-schema.mjs";

const number = (name, fallback) => { const v = process.env[name]?.trim(); return v && /^\d+$/.test(v) ? Number(v) : fallback; };
const ttlMs = () => number("JEV_ASK_CACHE_TTL_MS", 24 * 60 * 60 * 1000);
const maxEntries = () => number("JEV_ASK_CACHE_MAX", 200);
const folder = () => path.join(process.env.DOTSKILLS_HOME || path.join(os.homedir(), ".dotskills"), "state", "jev-ask-cache");

export const askCacheEnabled = () => process.env.JEV_CACHE?.trim() !== "0" && ttlMs() > 0 && maxEntries() > 0;

/** 줄바꿈·앞뒤 공백·선택지 순서만 다른 요청은 같은 요청이다. 백엔드·모델·주소가 다르면 다른 요청이다. */
export function askCacheKey(target, list, state) {
  const norm = s => String(s ?? "").replace(/\r\n/g, "\n").trim();
  const questions = list.map(q => ({ ...q, instructions: norm(q.instructions), ...(q.choices ? { choices: [...q.choices].sort((a, b) => (a.value < b.value ? -1 : 1)) } : {}) }));
  return createHash("sha256").update(JSON.stringify([1, target.backend, target.model, target.endpoint, questions, norm(state)])).digest("hex").slice(0, 40);
}

/** 저장한 답도 믿지 않는 입력이다. 지금 질문에 맞는 꼴이 아니면 없는 것으로 본다. */
export function readAskCache(key, list, source) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(folder(), `${key}.json`), "utf8")), age = Date.now() - j.at;
    return age >= 0 && age < ttlMs() ? normalizeJudgeAnswers(list, j.raw, source).answers ?? null : null;
  } catch { return null; }
}

/** 질문마다 정해진 답 칸(choice·score·noul 과 confidence)만 저장한다. 모델이 덧붙인 글은 state 를 되풀이한 것일 수 있다. */
export function writeAskCache(key, list, raw) {
  try {
    const { answers } = normalizeJudgeAnswers(list, raw);
    const dir = folder(), file = path.join(dir, `${key}.json`), tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify({ at: Date.now(), raw: Object.fromEntries(list.map((q, i) => [`q${i}`, answers[q.name]])) }));
    fs.renameSync(tmp, file);
    const entries = fs.readdirSync(dir).map(name => ({ file: path.join(dir, name), at: fs.statSync(path.join(dir, name)).mtimeMs })).sort((a, b) => b.at - a.at);
    for (const old of entries.slice(maxEntries())) fs.rmSync(old.file, { force: true });
  } catch { /* 캐시 실패가 판단을 막지 않는다 */ }
}
