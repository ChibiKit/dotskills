/**
 * task-observer 스킬을 다섯 호스트의 스킬 디렉터리로 배치한다.
 *
 * task-observer 는 외부 출처(One Skill to Rule Them All, CC BY 4.0)를 경량 재작성한
 * 독립 스킬이다. plugins/ 의 수집·배치 MAP 으로 홈에서 되들이지 않고(collect 대상 아님),
 * 저장소 `skills/task-observer/` 가 단일 원본이다. 실제 배치 로직은 공용 엔진
 * `standalone-skill-install.mjs` 에 있고(humanizer-ko 와 공유), 이 모듈은 skillName 만
 * 넘기는 얇은 래퍼다. 다섯 호스트:
 *
 *   - Claude Code  : ~/.claude/skills/task-observer
 *   - Codex        : ~/.codex/skills/task-observer
 *   - Antigravity  : <AGY/ANTIGRAVITY/GEMINI_CONFIG_DIR|~/.gemini/config>/skills/task-observer
 *   - OpenCode     : ~/.config/opencode/skills/task-observer
 *   - Grok CLI     : <GROK_HOME|~/.grok>/skills/task-observer
 */

import { installStandaloneSkill } from "./standalone-skill-install.mjs";

/**
 * @param {{root:string, home?:string, env?:NodeJS.ProcessEnv, dry?:boolean}} opts
 * @returns {{ok:boolean, notes:string[], targets:{host:string,dest:string,written:number,removed:number}[]}}
 */
export function installTaskObserverSkill(opts = {}) {
  return installStandaloneSkill({ ...opts, skillName: "task-observer" });
}
