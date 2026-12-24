/**
 * humanizer-ko 스킬을 다섯 호스트의 스킬 디렉터리로 배치한다.
 *
 * humanizer-ko 는 외부 출처(IsaacEryn/humanizer-ko, MIT · 원저작 blader/humanizer)를
 * 경량 온디맨드 2모드로 재구성한 독립 스킬이다. 저장소 `skills/humanizer-ko/` 가 단일
 * 원본이다. 실제 배치 로직은 공용 엔진 `standalone-skill-install.mjs` 에 있고
 * (task-observer 와 공유), 이 모듈은 skillName 만 넘기는 얇은 래퍼다. 다섯 호스트:
 *
 *   - Claude Code  : ~/.claude/skills/humanizer-ko
 *   - Codex        : ~/.codex/skills/humanizer-ko
 *   - Antigravity  : <AGY/ANTIGRAVITY/GEMINI_CONFIG_DIR|~/.gemini/config>/skills/humanizer-ko
 *   - OpenCode     : ~/.config/opencode/skills/humanizer-ko
 *   - Grok CLI     : <GROK_HOME|~/.grok>/skills/humanizer-ko
 */

import { installStandaloneSkill } from "./standalone-skill-install.mjs";

/**
 * @param {{root:string, home?:string, env?:NodeJS.ProcessEnv, dry?:boolean}} opts
 * @returns {{ok:boolean, notes:string[], targets:{host:string,dest:string,written:number,removed:number}[]}}
 */
export function installHumanizerKoSkill(opts = {}) {
  return installStandaloneSkill({ ...opts, skillName: "humanizer-ko" });
}
