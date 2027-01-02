/**
 * mode — 결정 기억 훅을 엔진(rust)과 JS 다리(js) 가운데 어느 쪽이 처리할지 바꾼다. `dotskills hook-mode` 가 부른다.
 *
 * 등록된 명령 글만 바꾸고 자리·matcher·시간 상한은 그대로 둔다. 우리 등록과 자리·이벤트·호스트·경로·인자가 모두 같은 명령만 바꾸고, 하나라도 다르면 사용자의 것으로 보고 두 방향 모두 건드리지 않는다. 두 꼴은 서로에게서 만들 수 있어 옛 명령을 따로 적어 두지 않는다.
 * 되돌릴 때는 <DOTSKILLS_HOME>/state/hook-engine 부터 적는다. 옛 등록을 들고 있는 세션의 엔진도 그 파일을 보고 곧바로 JS 로 넘긴다.
 * 결정 기억만 옮긴다. 다른 플러그인의 가드는 언제나 JS 로 돈다.
 * Claude 의 세션 시작은 바꾸지 않는다. 다른 플러그인의 글을 받으려고 엔진이 node 를 또 띄우므로 지금보다 느리다. 그 플러그인들도 엔진으로 옮기면 바꾼다.
 * Codex 의 등록은 바꾸지 않는다. 명령 글이 바뀌면 훅 신뢰가 풀려, 되돌린 뒤에도 다시 신뢰하기 전까지 훅이 꺼진다.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { dotskillsHome, pathKey } from "../../dotskills-config.mjs";
import { t } from "../cli-i18n.mjs";
import { asciiIfNeeded, discoverAgyConfigDirs, grokHooksFile, hostJson, readJsonOrEmpty, writeTextAtomic } from "../hook-files.mjs";
import { findCommand } from "../machine.mjs";
import { openCodeFolder } from "../plugin-hooks-install.mjs";

/** 이 답을 내지 못하는 옛 엔진은 `hook` 에 종료 코드 2 를 낸다. 호스트는 그것을 거부로 읽으므로 등록하면 안 된다. */
const CONTRACT = "dotskills-hook 1";
export const HOOK_ENGINES = ["js", "rust"];
/** 호스트마다 엔진으로 옮기는 이벤트. */
const MOVED = { claude: ["PreToolUse"], grok: ["SessionStart", "PreToolUse", "PostToolUse"], antigravity: ["SessionStart", "PreToolUse", "PreInvocation"] };
const slash = (file) => file.replaceAll("\\", "/");
const same = (a, b) => (process.platform === "win32" ? slash(a).toLowerCase() === slash(b).toLowerCase() : a === b);
/** PowerShell 은 따옴표로 시작하는 줄을 명령이 아니라 문자열로 읽으므로 첫 글자는 따옴표 밖에 둔다. */
const shellPath = (file) => (/^[\p{L}\p{N}_:./~-]+$/u.test(file) ? file : file.replace(/^([A-Za-z]:|\/)(.*)$/, '$1"$2"'));

const places = (options) => {
  const dot = slash(dotskillsHome(options)), plugin = `${dot}/decision-memory`;
  return { engine: `${dot}/bin/dotskills${process.platform === "win32" ? ".exe" : ""}`, bridge: `${dot}/hooks/hook-bridge.mjs`, pretool: `${plugin}/hooks-handlers/on-pretool.mjs`, hooks: `${plugin}/hooks/hooks.json`, mode: path.join(dot, "state", "hook-engine") };
};

/** 설치기가 적는 JS 명령이면 { event, host, target }. */
function movable(command, { bridge, pretool, hooks }) {
  const [, script, host, event, target] = /^node "([^"]+)"(?: (\w+) (\w+) "([^"]+)")?$/.exec(command) ?? [];
  if (!script) return null;
  if (!host) return same(script, pretool) ? { event: "PreToolUse", host: "claude", target: hooks } : null;
  // Claude 의 도구 훅은 다리를 거치지 않는다.
  return host !== "claude" && same(script, bridge) && MOVED[host]?.includes(event) && same(target, hooks) ? { event, host, target } : null;
}

/**
 * 엔진을 부르는 명령. 엔진 파일이 없을 때 원래 명령이 돌도록 `||` 로 잇는다.
 * shortcut: Windows PowerShell 5.1 은 `||` 를 읽지 못한다. Grok·Antigravity 가 Windows 에서 어느 셸을 쓸지 알 수 없어 잇지 않으며, 그때 엔진이 없으면 막지 않고 지나간다. 호스트가 셸을 정할 수 있게 되면 잇는다.
 */
function toRust(command, at, place, { platform, env }) {
  const call = movable(command, at);
  if (call?.host !== place.host || call.event !== place.event) return command;
  const line = `${shellPath(at.engine)} hook ${call.event} --host ${call.host} --target "${call.target}"`;
  const chains = platform !== "win32" || (call.host === "claude" && Boolean(env.CLAUDE_CODE_GIT_BASH_PATH || findCommand("git", { env })));
  return chains ? `${line} || ${command}` : line;
}

/** toRust 가 만든 명령만 되돌린다. `||` 뒤에 원래 명령이 있으면 그것을 그대로 쓴다. */
function toJs(command, at, place) {
  const prefix = `${shellPath(at.engine)} hook `;
  if (!same(command.slice(0, prefix.length), prefix)) return command;
  const [, event, host, target, original] = /^(\w+) --host (\w+) --target "([^"]+)"(?: \|\| (.+))?$/.exec(command.slice(prefix.length)) ?? [];
  if (host !== place.host || event !== place.event || !MOVED[host].includes(event) || !same(target, at.hooks)) return command;
  const js = original ?? (host === "claude" ? `node "${at.pretool}"` : `node "${at.bridge}" ${host} ${event} "${target}"`), call = movable(js, at);
  return call?.host === host && call.event === event ? js : command;
}

/** 훅 목록 { 이벤트: 묶음들 } 의 명령을 change 로 바꾸고 바꾼 수를 돌려준다. */
function rewrite(events, host, change) {
  let count = 0;
  for (const [event, list] of Object.entries(events ?? {})) for (const entry of Array.isArray(list) ? list : []) for (const hook of Array.isArray(entry?.hooks) ? entry.hooks : [entry]) {
    if (hook?.type !== "command" || typeof hook.command !== "string") continue;
    const next = change(hook.command, { host, event });
    if (next !== hook.command) { hook.command = next; count++; }
  }
  return count;
}

const JSON_STRING = /"(?:[^"\\]|\\.)*"/g;

/**
 * before 에서 value 와 다른 글만 바꾼 JSON. 사용자의 들여쓰기와 표기를 남긴다. 그렇게 맞출 수 없으면(겹친 칸 이름 등) 새로 적는다.
 * 숫자로 된 칸 이름은 읽을 때 앞으로 옮겨진다. 그래서 글마다 적힌 차례를 이름표로 붙여 읽고 값의 자리와 맞춘다.
 */
function patched(file, before, value) {
  const literals = [], nth = (tag) => Number(tag.slice(1));
  const shape = JSON.parse(before.replace(JSON_STRING, (literal) => `"s${literals.push(literal) - 1}"`));
  const put = (node, now) => {
    if (typeof node === "string") { if (typeof now === "string" && JSON.parse(literals[nth(node)]) !== now) literals[nth(node)] = JSON.stringify(now); }
    else if (node && typeof node === "object") for (const [key, item] of Object.entries(node)) put(item, now?.[Array.isArray(node) ? key : JSON.parse(literals[nth(key)])]);
  };
  put(shape, value);
  let at = 0;
  const after = before.replace(JSON_STRING, () => literals[at++]);
  return isDeepStrictEqual(JSON.parse(after), value) ? asciiIfNeeded(file, after) : hostJson(file, value);
}

/** 우리 등록이 있는 파일과, 그 안에서 우리가 적는 훅 목록의 자리. */
const hookFiles = ({ env, home }) => [
  { host: "claude", file: path.join(env.CLAUDE_HOME ? path.resolve(env.CLAUDE_HOME) : path.join(home, ".claude"), "settings.json"), eventsOf: (value) => value.hooks },
  { host: "grok", file: grokHooksFile({ env, home }), eventsOf: (value) => value.hooks },
  ...discoverAgyConfigDirs({ env, home }).map((dir) => ({ host: "antigravity", file: path.join(dir, "hooks.json"), eventsOf: (value) => value[openCodeFolder("decision-memory")] })),
];

/** 엔진이 훅을 아는지 묻는다. */
const speaksHook = (engine) => spawnSync(engine, ["hook", "--contract"], { encoding: "utf8", timeout: 10_000, windowsHide: true }).stdout?.trim() === CONTRACT;

/** `dotskills hook-mode` 로 적어 둔 값. 정한 적이 없으면 js 다. */
export function savedEngine(options = {}) {
  try { return fs.readFileSync(places({ env: process.env, home: os.homedir(), ...options }).mode, "utf8").trim() === "rust" ? "rust" : "js"; } catch { return "js"; }
}

function saveMode(at, mode) {
  fs.mkdirSync(path.dirname(at.mode), { recursive: true });
  fs.writeFileSync(at.mode, `${mode}\n`);
}

/**
 * 결정 훅을 엔진으로 돌리는 중이면, 설치기가 그 등록을 JS 꼴로 읽고 엔진 꼴로 쓰게 하는 변환기. js 면 null.
 * 설정을 JS 로 한 번 되돌려 쓰지 않으므로 설치하는 동안에도 훅이 끊기지 않는다(host-config-patch.mjs 가 쓴다).
 */
export function engineCodec({ env = process.env, home = os.homedir(), platform = process.platform, probe = speaksHook } = {}) {
  if (savedEngine({ env, home }) !== "rust") return null;
  const at = places({ env, home }), hosts = hookFiles({ env, home }), byKey = new Map(hosts.map((item) => [pathKey(item.file), item]));
  const edit = (file, value, change) => { const { host, eventsOf } = byKey.get(pathKey(file)); return rewrite(eventsOf(value), host, change); };
  return {
    files: hosts.map((item) => item.file),
    covers: (file) => byKey.has(pathKey(file)),
    decode: (file, value) => edit(file, value, (command, place) => toJs(command, at, place)),
    encode: (file, value) => edit(file, value, (command, place) => toRust(command, at, place, { platform, env })),
    /** 이번에 놓은 엔진이 훅을 처리하는지 묻는다. */
    ready: () => probe(at.engine),
    fallBack() { saveMode(at, "js"); return t("hookMode.staysJs", { reason: t("hookMode.cannotHandle", { file: at.engine }) }); },
  };
}

/**
 * 훅을 처리할 쪽을 바꾼다. rust 로 바꿀 때는 엔진을 먼저 확인하고, 하나라도 읽지 못하는 설정이 있으면 아무것도 쓰지 않는다.
 * js 로 되돌릴 때는 읽지 못하는 파일이 있어도 나머지를 되돌리고 problems 로 알린다.
 * @returns {{changed:{file:string, count:number}[], problems:string[]}}
 */
export function setHookEngine(mode, { env = process.env, home = os.homedir(), platform = process.platform, probe = speaksHook } = {}) {
  const at = places({ env, home }), back = mode === "js", problems = [], plans = [];
  if (!back && !probe(at.engine)) throw new Error(t("hookMode.noEngine", { file: at.engine }));
  for (const { host, file, eventsOf } of hookFiles({ env, home })) {
    const value = readJsonOrEmpty(file);
    if (!value) { problems.push(t("doctor.badJson", { file })); continue; }
    const count = rewrite(eventsOf(value), host, (command, place) => (back ? toJs(command, at, place) : toRust(command, at, place, { platform, env })));
    if (count) plans.push({ file, value, count });
  }
  if (!back && problems.length) throw new Error(`${problems.join("\n")}\n${t("hookMode.unchanged")}`);
  saveMode(at, mode);
  const changed = [];
  for (const { file, value, count } of plans) try { writeTextAtomic(file, patched(file, fs.readFileSync(file, "utf8"), value)); changed.push({ file, count }); } catch (error) { problems.push(`${file}: ${error.message}`); }
  return { changed, problems };
}
