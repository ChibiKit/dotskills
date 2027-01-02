/**
 * hostless-env — 시험이 실제 호스트 폴더를 건드리지 않도록 그 위치를 가리키는 환경변수를 뺀 사본.
 * 시험을 띄운 호스트의 표시도 뺀다. 남으면 호스트 자동 판정 시험이 띄운 곳에 따라 달라진다.
 * 시험은 한국어 글을 견주므로 출력 언어도 한국어로 정한다. 다른 언어를 보는 시험은 DOTSKILLS_LANG 을 덮어쓴다.
 * 임시 HOME 만 바꾸면 CODEX_HOME 같은 변수가 남아 설치 시험이 진짜 hooks.json 을 고친다.
 */
import os from "node:os";
import path from "node:path";
import { pathKey } from "../dotskills-config.mjs";

const HOST_DIR_VARS = ["CLAUDE_HOME", "CLAUDE_CONFIG_DIR", "CODEX_HOME", "AGY_CONFIG_DIR", "ANTIGRAVITY_CONFIG_DIR", "GEMINI_CONFIG_DIR", "OPENCODE_CONFIG_DIR", "GROK_HOME"];
const HOST_VARS = [...HOST_DIR_VARS, "DOTSKILLS_HOME", "DM_NAS_DIR", "DM_DB",
  "CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "CODEX_THREAD_ID", "CODEX_SANDBOX", "CODEX_CI", "CODEX_MANAGED_BY_NPM", "CODEX_MANAGED_PACKAGE_ROOT",
  "GROK_HOOK_EVENT", "GROK_HOOK_NAME", "GROK_SESSION_ID", "GROK_WORKSPACE_ROOT", "DOTSKILLS_HOOK_BRIDGE", "DOTSKILLS_SKIP_HOOKS"];

export function hostlessEnv(env = process.env) {
  return { ...Object.fromEntries(Object.entries(env).filter(([key]) => !HOST_VARS.includes(key.toUpperCase()))), DOTSKILLS_LANG: "ko" };
}

function accountHomeDir() {
  // 계정 정보가 없는 환경(임의 UID 컨테이너)에서는 HOME 말고 비교할 홈이 없다.
  try { return os.userInfo().homedir; } catch { return null; }
}

/** 이 홈이 로그인한 계정의 진짜 홈인지. 시험용 임시 홈이면 false 다. */
export function isAccountHome(home, accountHome = accountHomeDir()) {
  return !accountHome || pathKey(accountHome) === pathKey(home);
}

/**
 * HOME 을 계정의 홈이 아닌 곳으로 돌려 실행했으면, 그 홈 밖을 가리키는 호스트 폴더 변수를 env 에서 뺀다.
 * 남겨 두면 임시 홈에 설치한다면서 진짜 호스트 설정을 고친다. 계정의 홈에서 돌 때는 어디를 가리키든 그대로 쓴다.
 * process.env 를 고치므로 자식 프로세스에도 적용된다.
 * @returns {string[]} 뺀 변수 이름
 */
export function confineHostEnv({ env = process.env, home = os.homedir(), accountHome = accountHomeDir() } = {}) {
  if (isAccountHome(home, accountHome)) return [];
  const base = pathKey(home);
  const outside = (dir) => { const rel = path.relative(base, pathKey(dir)); return rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel); };
  const dropped = HOST_DIR_VARS.filter((name) => env[name] && outside(env[name]));
  for (const name of dropped) delete env[name];
  if (dropped.length) console.error(`홈이 ${home} 로 바뀌어 있어, 그 밖을 가리키는 환경변수를 쓰지 않습니다: ${dropped.join(", ")}`);
  return dropped;
}
