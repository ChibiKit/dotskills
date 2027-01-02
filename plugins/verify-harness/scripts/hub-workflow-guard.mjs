/**
 * hub-workflow-guard 의 어댑터. 판정은 하지 않는다. 도구 호출을 `dotskills hub guard-check --json` 에 넘기고 거절을 돌려준다.
 *
 * 허브(`.dotskills/hub.sqlite`)가 없는 프로젝트에서는 엔진을 띄우지 않는다.
 * 대상이 정해진 뒤에 엔진이 없거나 답하지 못하면 통과가 아니라 거절이다. 통과시키면 검사가 빠진 줄 모른다.
 */
import { spawn } from "node:child_process";
import path from "node:path";
import { EDITS, PATHS, dotHome, failureLine, hubAbove, isLine, linkOf, portOf, switchedOff, within } from "./hub-fallback.mjs";
import { turnWork } from "./hub-turn-work.mjs";

// 훅의 상한(hooks.json 의 5초)보다 먼저 끝나 이유를 말할 수 있어야 한다.
const ENGINE_TIMEOUT_MS = 3_500;
const PATCHES = ["patch", "patchText", "input"];
/** 엔진이 보는 칸. 파일 내용처럼 나머지는 넘기지 않는다. */
const KEPT = [...PATHS, "command", "cmd", "CommandLine", "prompt", "message", "task", "description", "issueId", "issue_id", "hubIssue"];
const OTHERS = /^(?:bash|powershell|shell|shell_command|exec_command|local_shell|run_command|run_terminal_command|run_terminal_cmd|agent|task|spawn_agent|subagent|spawn_subagent|invoke_subagent)$/i;

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const filled = (value) => (typeof value === "string" && value.trim() ? value : undefined);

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

/** 이 호출을 볼 허브 프로젝트와, 그것이 세션의 프로젝트인지(own). 없으면 null. */
function rootOf(cwd, call) {
  const project = filled(process.env.CLAUDE_PROJECT_DIR), home = project && within(path.resolve(project), cwd) ? path.resolve(project) : undefined;
  const found = hubAbove(cwd, home);
  if (found) return { root: found, own: !project || (home !== undefined && path.relative(home, found) === "") };
  // shortcut: 허브 없는 곳에서 연 세션은 편집 도구가 적은 파일만 따라간다. 셸이 다른 허브 프로젝트를 고치는 일이 잦으면 셸도 엔진에 넘긴다.
  const file = call && EDITS.test(call.name) && isObject(call.input) && PATHS.map((key) => filled(call.input[key])).find(Boolean);
  const other = file && path.isAbsolute(file) && !within(home ?? cwd, file) ? hubAbove(path.dirname(file)) : null;
  return other && { root: other, own: false };
}

/** 엔진에 보낼 요청과 허브의 루트, 답을 얻지 못했을 때 안내가 가리킬 곳(link). 볼 것이 없으면 null. */
function requestOf(event, inp) {
  if (!isObject(inp) || process.env.GUARD_OFF === "1") return null;
  const cwd = path.resolve(filled(inp.cwd) ?? filled(inp.workspaceRoot) ?? filled(inp.workspacePaths?.[0]) ?? process.cwd());
  const call = event === "PreToolUse" ? callOf(inp) : null;
  if (call && !gated(call)) return null;
  const project = rootOf(cwd, call);
  if (!project) return null;
  const { root, own } = project;
  const work = call ? null : turnWork(inp)?.filter(gated);
  if (!call && !work?.length) return null; // 이력을 주지 않는 호스트는 무엇을 했는지 알 수 없다.
  const { DOTSKILLS_HUB_AGENT: agent, DOTSKILLS_HUB_ROLE: role } = process.env;
  const request = {
    event, projectRoot: root, cwd,
    sessionId: filled(inp.session_id) ?? filled(inp.sessionId) ?? filled(inp.conversationId),
    issueId: inp.issueId ?? inp.issue_id, // 틀린 것도 그대로 넘긴다. 여기서 빼면 엔진이 다른 후보로 내려간다.
    agent: filled(agent), role: filled(role)?.trim().toLowerCase(), locale: filled(inp.locale),
    port: own ? portOf(inp.port) : undefined, // 세션이 띄운 허브의 포트. 다른 프로젝트의 주소로 쓰지 않는다.
    ...(call ? { toolName: call.name, toolInput: slim(call) }
      : { work: work.map((item) => ({ toolName: item.name, toolInput: slim(item) })), ...(typeof inp.stop_hook_active === "boolean" && { stopHookActive: inp.stop_hook_active }) }),
  };
  return { root, request, link: linkOf(call ? [call] : work, cwd, { root, port: request.port }) };
}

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

/** 볼 것이 있는 호출인가. OpenCode 는 아니면 프로세스를 띄우지 않는다. */
export function wantsHubCheck(event, inp) {
  try { return requestOf(event, inp) !== null; } catch { return true; }
}

/** 입력이 깨졌다. 이 프로세스의 폴더나 호스트가 알려 준 프로젝트에 허브가 있을 때만 그 루트. */
function rootWithoutInput() {
  if (process.env.GUARD_OFF === "1") return undefined;
  return [process.cwd(), filled(process.env.CLAUDE_PROJECT_DIR)].filter(Boolean).map((dir) => rootOf(path.resolve(dir), null)?.root).find(Boolean);
}

/**
 * @param {"PreToolUse"|"Stop"} event
 * @param {unknown} inp 훅의 입력. 객체가 아니면 읽지 못한 것이다
 * @returns {Promise<{ block?: string, warn?: string } | null>} 통과면 null
 */
export async function checkHubWorkflow(event, inp) {
  // 입력을 읽다가 멈췄으면 어느 프로젝트인지 몰라 세션이 준 포트를 그대로 쓴다.
  let link = { port: inp?.port }, target;
  const fail = (kind) => (inp?.stop_hook_active === true || switchedOff() ? null : { block: failureLine(kind, { ...link, locale: inp?.locale }) });
  if (!isObject(inp)) {
    link = { root: rootWithoutInput() };
    return link.root ? fail("malformed") : null;
  }
  try { target = requestOf(event, inp); } catch { return fail("malformed"); }
  if (!target) return null;
  ({ link } = target);
  const { code, stdout, timeout } = await askEngine(target.root, target.request);
  if (timeout) return fail("timeout");
  if (code === 0 && !stdout.trim()) return null;
  let answer;
  try { answer = JSON.parse(stdout); } catch { return fail("unreadable"); }
  const message = answer?.vars?.message, shaped = typeof message === "string" && isLine(message);
  if (code === 0 && answer?.decision === "allow") return null;
  if (code === 0 && answer?.decision === "warn" && shaped) return { warn: message };
  return code === 2 && answer?.decision === "deny" && shaped ? { block: message } : fail("unreadable");
}
