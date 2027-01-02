/**
 * 엔진의 답을 얻지 못했을 때의 안내 한 줄. 어댑터(hub-workflow-guard.mjs)와 훅 다리(hook-bridge.mjs)가 함께 쓴다.
 * 꼴은 엔진과 같은 `[hub-workflow-guard/{code}] {reason} | {command} | {url}` 이다.
 */
import fs from "node:fs";
import path from "node:path";

/** 허브의 데이터베이스. 프로젝트의 루트 기준. */
export const HUB = path.join(".dotskills", "hub.sqlite");
// engine/src/hub/settings.rs 의 기본 포트와 같다.
const DEFAULT_PORT = 4317;

/** 주소에 쓸 수 있는 포트. 아니면 undefined. */
export const portOf = (value) => (Number.isInteger(value) && value > 0 && value < 65_536 ? value : undefined);

/** 허브 옆의 설정 파일에 적힌 포트. `hub` 객체가 있으면 그 안만 본다. */
function configured(root) {
  try {
    const value = JSON.parse(fs.readFileSync(path.join(root, path.dirname(HUB), "hub.config.json"), "utf8")), { hub } = value;
    return portOf((hub && typeof hub === "object" && !Array.isArray(hub) ? hub : value).port);
  } catch { return undefined; }
}

/** 화면의 matchLocale 과 같은 규칙. */
function localeOf(host) {
  for (const tag of [host, process.env.LC_ALL, process.env.LC_MESSAGES, process.env.LANG]) {
    const [language, ...rest] = String(tag ?? "").split(/[.@]/)[0].toLowerCase().replaceAll("_", "-").split("-");
    if (language === "zh") return rest.includes("hant") || (!rest.includes("hans") && rest.some((part) => ["tw", "hk", "mo"].includes(part))) ? "zh-TW" : "zh-CN";
    if (["en", "ko", "ja", "es", "fr", "de"].includes(language)) return language;
  }
  return "en";
}

/**
 * @param {"unreadable"|"timeout"|"malformed"} kind
 * @param {{ root?: string, port?: number, locale?: string }} about port 는 이 프로젝트의 세션이 알려 준 것. 없으면 환경변수 → 설정 파일 → 기본값이다
 */
export function failureLine(kind, { root, port, locale } = {}) {
  const texts = JSON.parse(fs.readFileSync(new URL("./hub-workflow-messages.json", import.meta.url), "utf8"))[localeOf(locale)];
  const env = (process.env.DOTSKILLS_HUB_PORT ?? "").trim(), at = portOf(port) ?? (/^\d+$/.test(env) ? portOf(Number(env)) : undefined) ?? (root && configured(root)) ?? DEFAULT_PORT;
  const vars = { code: kind.toUpperCase(), reason: texts[kind], command: "dotskills doctor", url: `http://127.0.0.1:${at}/#/board` };
  return texts.line.replace(/\{(\w+)\}/g, (_, name) => vars[name] ?? "");
}
