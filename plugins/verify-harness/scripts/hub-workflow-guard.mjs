/**
 * hub-workflow-guard 의 어댑터. 판정은 하지 않는다. 도구 호출을 `dotskills hub guard-check --json` 에 넘기고 거절을 돌려준다.
 *
 * 허브(`.dotskills/hub.sqlite`)가 없는 프로젝트에서는 엔진을 띄우지 않는다.
 * 대상이 정해진 뒤에 엔진이 없거나 답하지 못하면 통과가 아니라 거절이다. 통과시키면 검사가 빠진 줄 모른다.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { turnWork } from "./hub-turn-work.mjs";

// 훅의 상한(hooks.json 의 5초)보다 먼저 끝나 이유를 말할 수 있어야 한다.
const ENGINE_TIMEOUT_MS = 3_500;
const HUB = path.join(".dotskills", "hub.sqlite");
const PATHS = ["file_path", "filePath", "path", "target_file", "notebook_path", "target_notebook", "TargetFile", "Path"];
const PATCHES = ["patch", "patchText", "input"];
/** 엔진이 보는 칸. 파일 내용처럼 나머지는 넘기지 않는다. */
const KEPT = [...PATHS, "command", "cmd", "CommandLine", "prompt", "message", "task", "description", "issueId", "issue_id", "hubIssue"];
const EDITS = /^(?:edit|write|multiedit|notebookedit|apply_patch|patch|write_file|edit_file|write_to_file|replace_file_content|multi_replace_file_content|search_replace|hashline_edit|strreplace|editnotebook)$/i;
const OTHERS = /^(?:bash|powershell|shell|shell_command|exec_command|local_shell|run_command|run_terminal_command|run_terminal_cmd|agent|task|spawn_agent|subagent|spawn_subagent|invoke_subagent)$/i;

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const filled = (value) => (typeof value === "string" && value.trim() ? value : undefined);

/** 허브가 있는가. 볼 수 없으면 있다고 본다. 엔진이 읽지 못한다고 알린다. */
function hasHub(dir) {
  try { fs.statSync(path.join(dir, HUB)); return true; } catch (error) { return !["ENOENT", "ENOTDIR"].includes(error.code); }
}

const within = (dir, file) => { const rel = path.relative(dir, file); return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel)); };

/** `from` 에서 올라가며 허브를 찾는다. `until` 이나 저장소의 맨 위를 넘지 않는다. */
function hubAbove(from, until) {
  for (let dir = path.resolve(from); ; dir = path.dirname(dir)) {
    if (hasHub(dir)) return dir;
    if (dir === until || (!until && fs.existsSync(path.join(dir, ".git"))) || path.dirname(dir) === dir) return null;
  }
}

/** 도구 이름과 입력. Antigravity 에 직접 등록한 훅은 toolCall 로 받는다. */
function callOf(inp) {
  const call = isObject(inp.toolCall) ? { name: inp.toolCall.name, input: inp.toolCall.args } : { name: inp.tool_name ?? inp.tool, input: inp.tool_input ?? inp.input };
  return { name: String(call.name ?? "").trim(), input: call.input };
}

/** 패치는 어느 파일인지 적힌 머리줄만 남긴다. */
const heads = (patch) => patch.split(/\r?\n/).filter((line) => line.startsWith("*** ")).join("\n");

function slim({ name, input }) {
  const isPatch = /^(?:apply_patch|patch)$/i.test(name);
  if (typeof input === "string") return { input: isPatch ? heads(input) : input };
  if (!isObject(input)) return {};
  const out = Object.fromEntries(KEPT.filter((key) => input[key] != null).map((key) => [key, input[key]]));
  if (isPatch) for (const key of ["command", ...PATCHES]) if (typeof input[key] === "string") out[key] = heads(input[key]);
  const edits = [input.edits, input.Edits].find(Array.isArray);
  if (edits) out.edits = edits.filter(isObject).map((edit) => Object.fromEntries(PATHS.filter((key) => edit[key] != null).map((key) => [key, edit[key]])));
  return out;
}

const gated = ({ name }) => EDITS.test(name) || OTHERS.test(name);

/** 이 호출을 볼 허브 프로젝트. 없으면 null. */
function rootOf(cwd, call) {
  const project = filled(process.env.CLAUDE_PROJECT_DIR), home = project && within(path.resolve(project), cwd) ? path.resolve(project) : undefined;
  const found = hubAbove(cwd, home);
  if (found) return found;
  // shortcut: 허브 없는 곳에서 연 세션은 편집 도구가 적은 파일만 따라간다. 셸이 다른 허브 프로젝트를 고치는 일이 잦으면 셸도 엔진에 넘긴다.
  const file = call && EDITS.test(call.name) && isObject(call.input) && PATHS.map((key) => filled(call.input[key])).find(Boolean);
  return file && path.isAbsolute(file) && !within(home ?? cwd, file) ? hubAbove(path.dirname(file)) : null;
}

/** 엔진에 보낼 요청과 허브의 루트. 볼 것이 없으면 null. */
function requestOf(event, inp) {
  if (!isObject(inp) || process.env.GUARD_OFF === "1") return null;
  const cwd = path.resolve(filled(inp.cwd) ?? filled(inp.workspaceRoot) ?? filled(inp.workspacePaths?.[0]) ?? process.cwd());
  const call = event === "PreToolUse" ? callOf(inp) : null;
  if (call && !gated(call)) return null;
  const root = rootOf(cwd, call);
  if (!root) return null;
  const work = call ? null : turnWork(inp)?.filter(gated);
  if (!call && !work?.length) return null; // 이력을 주지 않는 호스트는 무엇을 했는지 알 수 없다.
  const { DOTSKILLS_HUB_AGENT: agent, DOTSKILLS_HUB_ROLE: role } = process.env;
  const request = {
    event, projectRoot: root, cwd,
    sessionId: filled(inp.session_id) ?? filled(inp.sessionId) ?? filled(inp.conversationId),
    agent: filled(agent), role: filled(role)?.trim().toLowerCase(), locale: filled(inp.locale),
    ...(call ? { toolName: call.name, toolInput: slim(call) }
      : { work: work.map((item) => ({ toolName: item.name, toolInput: slim(item) })), ...(typeof inp.stop_hook_active === "boolean" && { stopHookActive: inp.stop_hook_active }) }),
  };
  return { root, request };
}

const dotHome = () => process.env.DOTSKILLS_HOME || path.join(os.homedir(), ".dotskills");

/** 엔진을 한 번 부른다. 끝나지 않으면 timeout, 띄우지 못하면 error. */
function askEngine(root, request) {
  const bin = process.env.DOTSKILLS_BIN || path.join(dotHome(), "bin", process.platform === "win32" ? "dotskills.exe" : "dotskills");
  const args = ["hub", "guard-check", "--json", "--root", root], script = /\.[cm]?js$/i.test(bin);
  return new Promise((resolve) => {
    const child = spawn(script ? process.execPath : bin, script ? [bin, ...args] : args, { stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
    let stdout = "";
    const timer = setTimeout(() => { child.kill(); resolve({ timeout: true }); }, ENGINE_TIMEOUT_MS);
    const finish = (result) => { clearTimeout(timer); resolve(result); };
    child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
    child.stdin.on("error", () => {});
    child.on("error", () => finish({}));
    child.on("close", (code) => finish({ code, stdout }));
    child.stdin.end(JSON.stringify(request));
  });
}

/** 화면의 matchLocale 과 같은 규칙. 엔진이 답하지 못할 때의 안내에만 쓴다. */
function localeOf(host) {
  for (const tag of [host, process.env.LC_ALL, process.env.LC_MESSAGES, process.env.LANG]) {
    const [language, ...rest] = String(tag ?? "").split(/[.@]/)[0].toLowerCase().replaceAll("_", "-").split("-");
    if (language === "zh") return rest.includes("hant") || (!rest.includes("hans") && rest.some((part) => ["tw", "hk", "mo"].includes(part))) ? "zh-TW" : "zh-CN";
    if (["en", "ko", "ja", "es", "fr", "de"].includes(language)) return language;
  }
  return "en";
}

/** 엔진 없이 적는 한 줄. */
function failure(kind, host) {
  const texts = JSON.parse(fs.readFileSync(new URL("./hub-workflow-messages.json", import.meta.url), "utf8"))[localeOf(host)];
  const vars = { code: kind.toUpperCase(), reason: texts[kind], command: "dotskills doctor", url: "dotskills hub serve --open" };
  return texts.line.replace(/\{(\w+)\}/g, (_, name) => vars[name] ?? "");
}

/** 사용자가 끈 훅은 엔진이 고장 나도 막지 않는다. 뜻은 engine/src/hub/workflow/config.rs 와 같다. */
function switchedOff() {
  try { return JSON.parse(fs.readFileSync(path.join(dotHome(), "py-allow.json"), "utf8")).hubWorkflowGuard?.enabled === false; } catch { return false; }
}

/** 볼 것이 있는 호출인가. OpenCode 는 아니면 프로세스를 띄우지 않는다. */
export function wantsHubCheck(event, inp) {
  try { return requestOf(event, inp) !== null; } catch { return true; }
}

/**
 * @param {"PreToolUse"|"Stop"} event
 * @returns {Promise<{ block?: string, warn?: string } | null>} 통과면 null
 */
export async function checkHubWorkflow(event, inp) {
  const fail = (kind) => (inp?.stop_hook_active === true || switchedOff() ? null : { block: failure(kind, inp?.locale) });
  let target;
  try { target = requestOf(event, inp); } catch { return fail("malformed"); }
  if (!target) return null;
  const { code, stdout, timeout } = await askEngine(target.root, target.request);
  if (timeout) return fail("timeout");
  if (code === 0 && !stdout.trim()) return null;
  let answer;
  try { answer = JSON.parse(stdout); } catch { return fail("unreadable"); }
  const message = filled(answer?.vars?.message);
  if (code === 0 && answer?.decision === "allow") return null;
  if (code === 0 && answer?.decision === "warn" && message) return { warn: message };
  return code === 2 && answer?.decision === "deny" && message ? { block: message } : fail("unreadable");
}
