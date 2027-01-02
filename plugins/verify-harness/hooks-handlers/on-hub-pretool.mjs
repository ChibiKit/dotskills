#!/usr/bin/env node
/**
 * PreToolUse — 수정·커밋·위임이 허브의 이슈·명세·체크포인트·소유권과 맞는지 보고 아니면 막는다. 판정은 엔진(dotskills hub guard-check)이 한다.
 */
import fs from "node:fs";
import { pathToFileURL } from "node:url";
import { checkHubWorkflow, wantsHubCheck } from "../scripts/hub-workflow-guard.mjs";

/** OpenCode 다리가 프로세스를 띄우기 전에 묻는다. */
export const wants = (inp) => wantsHubCheck("PreToolUse", inp);

/** 막거나 알릴 때만 출력을 돌려준다. hook-bridge 는 이 함수를 직접 부른다. */
export async function handle(inp) {
  const answer = await checkHubWorkflow("PreToolUse", inp);
  if (!answer?.block) return null;
  return inp?.toolCall ? { decision: "deny", reason: answer.block }
    : { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: answer.block } };
}

const isMain = () => { try { return import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href; } catch { return false; } };
// 작업 흐름은 필수 가드라 DOTSKILLS_SKIP_HOOKS 에도 쉬지 않는다.
if (isMain()) {
  let input = null;
  try { input = JSON.parse(fs.readFileSync(0, "utf8")); } catch { /* 깨진 입력은 null 로 넘긴다. 허브 안이면 막는다. */ }
  const output = await handle(input);
  if (output) process.stdout.write(`${JSON.stringify(output)}\n`);
}
