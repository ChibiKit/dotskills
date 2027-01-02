/**
 * 엔진의 답을 얻지 못했을 때의 안내 한 줄과, 그 줄이 가리킬 허브. 어댑터(hub-workflow-guard.mjs)와 훅 다리(hook-bridge.mjs)가 함께 쓴다.
 * 꼴은 엔진과 같은 `[hub-workflow-guard/{code}] {reason} | {command} | {url}` 이다.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** 허브의 데이터베이스. 프로젝트의 루트 기준. */
export const HUB = path.join(".dotskills", "hub.sqlite");
// engine/src/hub/settings.rs 의 기본 포트와 같다.
const DEFAULT_PORT = 4317;

export const PATHS = ["file_path", "filePath", "path", "target_file", "notebook_path", "target_notebook", "TargetFile", "Path"];
export const EDITS = /^(?:edit|write|multiedit|notebookedit|apply_patch|patch|write_file|edit_file|write_to_file|replace_file_content|multi_replace_file_content|search_replace|hashline_edit|strreplace|editnotebook)$/i;
const PATCHED = /^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+?)\s*$/gm;

/** 안내가 정해진 한 줄인가. 포트까지 열 수 있는 주소여야 한다. */
export const isLine = (text) => portOf(Number(/^\[hub-workflow-guard\/[A-Z_]+\] \S.* \| \S.* \| http:\/\/127\.0\.0\.1:([1-9]\d{0,4})\/#\/\S*$/.exec(text)?.[1])) !== undefined;

/** 허브가 있는가. ENOENT 만 없는 것이다. 볼 수 없으면 있다고 보고, 엔진이 읽지 못한다고 알린다. */
function hasHub(dir) {
  try { fs.statSync(path.join(dir, HUB)); return true; } catch (error) { return error.code !== "ENOENT"; }
}

export const within = (dir, file) => { const rel = path.relative(dir, file); return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel)); };

/** `from` 에서 올라가며 허브를 찾는다. `until` 이나 저장소의 맨 위를 넘지 않는다. */
export function hubAbove(from, until) {
  for (let dir = path.resolve(from); ; dir = path.dirname(dir)) {
    if (hasHub(dir)) return dir;
    if (dir === until || (!until && fs.existsSync(path.join(dir, ".git"))) || path.dirname(dir) === dir) return null;
  }
}

/** 편집 도구가 적은 파일들. */
function filesOf({ name, input }) {
  if (!EDITS.test(name)) return [];
  const items = input && typeof input === "object" ? [input, ...[input.edits, input.Edits].filter(Array.isArray).flat()] : [input];
  return items.flatMap((item) => (typeof item === "string" ? [item] : PATHS.map((key) => item?.[key]).concat(["command", "patch", "patchText", "input"].map((key) => item?.[key]))))
    .filter((text) => typeof text === "string" && text.trim()).flatMap((text) => (text.includes("*** ") ? [...text.matchAll(PATCHED)].map(([, file]) => file) : [text]));
}

/**
 * 안내가 가리킬 허브. 고치던 파일이 모두 `root` 밖이고 다른 허브 프로젝트의 것이면 그쪽이며, 세션의 포트는 그곳의 것이 아니다.
 * shortcut: 셸이 고치는 파일은 엔진만 알아 세션의 허브로 잇는다. 셸도 가려야 하면 엔진의 판별을 따로 부르게 한다.
 */
export function linkOf(calls, cwd, { root, port }) {
  const files = calls.every(({ name }) => EDITS.test(name)) ? calls.flatMap(filesOf).map((file) => path.resolve(cwd, file)) : [];
  const other = files.some((file) => within(root, file)) ? null : files.map((file) => hubAbove(path.dirname(file))).find(Boolean);
  return other ? { root: other } : { root, port };
}

/** 사용자가 끈 훅은 엔진이 고장 나도 막지 않는다. 뜻은 engine/src/hub/workflow/config.rs 와 같다. */
export function switchedOff() {
  try { return JSON.parse(fs.readFileSync(path.join(dotHome(), "py-allow.json"), "utf8")).hubWorkflowGuard?.enabled === false; } catch { return false; }
}
export const dotHome = () => process.env.DOTSKILLS_HOME || path.join(os.homedir(), ".dotskills");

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
