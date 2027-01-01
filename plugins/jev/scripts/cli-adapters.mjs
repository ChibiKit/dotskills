/**
 * cli-adapters — 4순위: 구독형 CLI 마다 "비대화형·무도구·무MCP·무훅·무세션 한 번 호출"을 만드는 표와, 설치된 CLI 찾기.
 * 플래그의 실측 근거는 references/backends.md 에 있다. 프롬프트는 명령줄에 남지 않게 모두 표준 입력으로 준다.
 */
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { liteModel } from "./lite-models.mjs";
import { JUDGE_SYSTEM, parseJudgeText } from "./llm-text.mjs";

const jsonLines = out => out.split(/\r?\n/).flatMap(line => { try { return [JSON.parse(line)]; } catch { return []; } });
const json = value => JSON.stringify(value);
const write = (dir, name, value) => { const file = path.join(dir, name); fs.writeFileSync(file, value); return file; };

// 없는 기능 이름을 끄라고 하면 codex 가 오류로 끝나 다음 CLI 로 넘어간다. 그래서 도구·훅·플러그인에 닿는 stable 기능만 적는다.
const CODEX_OFF = ["hooks", "shell_tool", "unified_exec", "apps", "plugins", "view_image", "image_generation", "multi_agent", "goals", "tool_suggest", "browser_use", "computer_use", "in_app_browser"];

/** opencode 는 공급자/모델을 함께 적어야 한다. 정해 준 모델이 없으면 로그인한 공급자(키 이름만 읽는다)의 최경량 모델을 쓴다. */
function opencodeModel() {
  const set = liteModel("cli-opencode");
  if (set) return set;
  let auth = {};
  try { auth = JSON.parse(fs.readFileSync(path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share"), "opencode", "auth.json"), "utf8")) ?? {}; } catch { /* 로그인한 적이 없다 */ }
  const pick = [["anthropic", "anthropic", "anthropic"], ["openai", "openai", "cli-codex"], ["google", "google", "gemini"], ["xai", "xai", "xai"]].find(([login]) => auth[login]);
  return pick ? `${pick[1]}/${liteModel(pick[2])}` : null;
}

/**
 * host: 지금 이 CLI 안에서 돌고 있음을 알리는 환경변수. call({model, schema, dir}) → {args, env}. read(stdout) → 답 객체 또는 null.
 * installed: PATH 에 없을 때 찾아볼 설치 경로. cleanup: 세션 저장을 끄는 플래그가 없는 CLI 가 남긴 세션을 지우는 인자.
 */
export const CLI_ADAPTERS = {
  claude: {
    host: ["CLAUDECODE"],
    call: ({ model, schema }) => ({ args: ["-p", "--model", model, "--effort", "low", "--safe-mode", "--tools", "", "--strict-mcp-config", "--setting-sources", "",
      "--disable-slash-commands", "--no-session-persistence", "--system-prompt", JUDGE_SYSTEM, "--output-format", "json", "--json-schema", json(schema)] }),
    read: out => { const j = parseJudgeText(out); return !j || j.is_error ? null : j.structured_output ?? parseJudgeText(j.result); },
  },
  codex: {
    host: ["CODEX_THREAD_ID", "CODEX_SANDBOX", "CODEX_CI"],
    call: ({ model, schema, dir }) => ({ args: ["exec", "--ephemeral", "--ignore-user-config", "--ignore-rules", "--skip-git-repo-check", "-s", "read-only", "--effort", "low",
      "--web-search", "disabled", "--no-subagents", ...CODEX_OFF.flatMap(name => ["--disable", name]), "-m", model, "--output-schema", write(dir, "schema.json", json(schema)), "--json", "-"] }),
    read: out => parseJudgeText(jsonLines(out).filter(e => e?.type === "item.completed" && e.item?.type === "agent_message").at(-1)?.item.text),
  },
  gemini: {
    host: ["GEMINI_CLI"],
    call: ({ model, dir }) => ({
      args: ["-m", model, "-o", "json", "--approval-mode", "plan", "--skip-trust", "-e", "none", "--allowed-mcp-server-names", "none",
        "--admin-policy", write(dir, "deny.toml", '[[rule]]\ntoolName = "*"\ndecision = "deny"\npriority = 999\n'), "-p", "Answer the JSON request above."],
      env: { GEMINI_CLI_SYSTEM_SETTINGS_PATH: write(dir, "settings.json", json({ tools: { core: [] }, hooksConfig: { enabled: false }, skills: { enabled: false } })) },
    }),
    read: out => { const j = parseJudgeText(out); return !j || j.error ? null : parseJudgeText(j.response); },
    cleanup: () => ["--skip-trust", "--delete-session", "1"],   // 작업 폴더가 이번 호출만의 것이라 첫 세션이 곧 이 세션이다
  },
  opencode: {
    host: ["OPENCODE"],
    // 윈도우 데스크톱 앱은 CLI 를 여기 두고 PATH 에는 넣지 않는다.
    installed: () => localAppData() && path.join(localAppData(), "Programs", "ai.opencode.desktop", "opencode-cli.exe"),
    model: opencodeModel,
    call: ({ model, dir }) => ({
      args: ["run", "--format", "json", "--title", "jev", "-m", model],
      // 설정 폴더를 빈 곳으로 돌려 사용자의 MCP·플러그인·에이전트를 읽지 않는다. 로그인 정보는 XDG_DATA_HOME 쪽이라 그대로 쓴다.
      env: { XDG_CONFIG_HOME: dir, OPENCODE_DB: ":memory:", OPENCODE_PERMISSION: json({ "*": "deny" }), OPENCODE_CONFIG_CONTENT: json({ tools: { "*": false }, share: "disabled" }),
        OPENCODE_PURE: "1", OPENCODE_DISABLE_PROJECT_CONFIG: "1", OPENCODE_DISABLE_CLAUDE_CODE: "1", OPENCODE_DISABLE_EXTERNAL_SKILLS: "1", OPENCODE_DISABLE_AUTOUPDATE: "1" },
    }),
    read: out => { const events = jsonLines(out); return events.some(e => e?.type === "error") ? null : parseJudgeText(events.filter(e => e?.type === "text").map(e => e.part?.text ?? "").join("")); },
  },
  grok: {
    host: ["GROK_AGENT", "GROK_SESSION_ID", "GROK_HOOK_EVENT"],
    call: ({ model, schema, session }) => ({
      // 빈 --tools 는 무시되고 도구가 모두 남는다(1.0.116 실측). 하나만 허용하고 그 하나를 다시 빼야 도구가 사라진다.
      args: ["-p", "-", "-s", session, "-m", model, "--effort", "low", "--tools", "todo_write", "--disallowed-tools", "todo_write,search_tool,use_tool", "--deny", "*",
        "--disable-web-search", "--no-subagents", "--no-memory", "--no-plan", "--max-turns", "1", "--permission-mode", "dontAsk", "--system-prompt", JUDGE_SYSTEM,
        "--output-format", "json", "--json-schema", json(schema)],
      env: Object.fromEntries(["CLAUDE", "CURSOR"].flatMap(v => ["MCPS", "HOOKS", "SKILLS", "RULES", "AGENTS"].map(k => [`GROK_${v}_${k}_ENABLED`, "false"]))),
    }),
    read: out => { const j = parseJudgeText(out); return !j || j.is_error ? null : j.structured_output ?? parseJudgeText(j.result); },
    cleanup: session => ["sessions", "delete", session],
  },
};

/** 윈도우의 사용자별 프로그램 폴더. 환경변수가 없거나 절대 경로가 아니면 null. */
const localAppData = () => { const dir = process.platform === "win32" && process.env.LOCALAPPDATA?.trim(); return dir && path.isAbsolute(dir) ? dir : null; };

const isFile = file => { try { return fs.statSync(file).isFile(); } catch { return false; } };

/** 셸 없이 띄울 {file, args}. npm 의 .cmd(%~dp0)나 %LOCALAPPDATA% 를 쓰는 래퍼는 안에 적힌 실행 대상으로 바꾼다 — 셸을 거치면 인자의 따옴표와 & 가 해석된다. */
function launcher(file) {
  let target = file;
  if (/\.(?:cmd|bat)$/i.test(file)) {
    const found = [...fs.readFileSync(file, "utf8").matchAll(/%(dp0%|~dp0|LOCALAPPDATA%)[\\/]?([^"\r\n%]*?\.(?:[cm]?js|exe))(?=["\s%]|$)/gi)].find(m => !/(?:^|[\\/])node\.exe$/i.test(m[2]));
    const base = found && (/^LOCALAPPDATA/i.test(found[1]) ? localAppData() : path.dirname(file));
    target = base && path.resolve(base, found[2].replace(/[\\/]+/g, path.sep));
    if (!target || !isFile(target)) return null;
  }
  return /\.[cm]?js$/i.test(target) ? { file: process.execPath, args: [target] } : { file: target, args: [] };
}

function findCli(name) {
  const set = process.env[`JEV_CLI_BIN_${name.toUpperCase()}`]?.trim();
  if (set) {
    const file = path.resolve(set);   // 실행은 빈 임시 폴더에서 하므로, 찾은 자리를 여기서 절대 경로로 굳힌다
    return isFile(file) ? launcher(file) : null;
  }
  const suffixes = process.platform === "win32" ? [".exe", ".cmd"] : [""];
  for (const dir of (process.env.PATH || "").split(path.delimiter).filter(d => path.isAbsolute(d))) {
    for (const suffix of suffixes) {
      const file = path.join(dir, name + suffix);
      if (isFile(file)) { const found = launcher(file); if (found) return found; }
    }
  }
  const installed = CLI_ADAPTERS[name].installed?.();
  return installed && isFile(installed) ? launcher(installed) : null;
}

export const cliDisabled = () => process.env.JEV_NO_CLI_FALLBACK?.trim() === "1";
export const pinnedCli = () => process.env.JEV_CLI?.trim().toLowerCase() || null;

/** 쓸 수 있는 CLI 를 부를 순서대로: JEV_CLI 로 정한 것만, 아니면 지금 돌고 있는 호스트 먼저. 로그인 여부는 불러 봐야 안다. */
export function availableClis() {
  if (cliDisabled()) return [];
  const pin = pinnedCli(), isHost = name => CLI_ADAPTERS[name].host.some(key => process.env[key]);
  const names = Object.keys(CLI_ADAPTERS).filter(name => !pin || name === pin).sort((a, b) => isHost(b) - isHost(a));
  return names.flatMap(name => {
    const launch = findCli(name), model = launch && (CLI_ADAPTERS[name].model ?? (() => liteModel(`cli-${name}`)))();
    return model ? [{ name, model, launch }] : [];
  });
}

export const newSession = () => randomUUID();
