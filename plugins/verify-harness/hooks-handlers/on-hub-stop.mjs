#!/usr/bin/env node
/**
 * Stop — 이번 턴에 수정·커밋·위임했으면 체크포인트가 지금 작업과 같은지 본다. 어긋나면 한 번만 막고, 다시 왔을 때는 알리기만 한다.
 */
import fs from "node:fs";
import { pathToFileURL } from "node:url";
import { checkHubWorkflow, wantsHubCheck } from "../scripts/hub-workflow-guard.mjs";

/** OpenCode 다리가 프로세스를 띄우기 전에 묻는다. */
export const wants = (inp) => wantsHubCheck("Stop", inp);

/** 막거나 알릴 때만 출력을 돌려준다. hook-bridge 는 이 함수를 직접 부른다. */
export async function handle(inp) {
  const answer = await checkHubWorkflow("Stop", inp);
  if (answer?.block) return { decision: "block", reason: answer.block };
  return answer?.warn ? { systemMessage: answer.warn } : null;
}

const isMain = () => { try { return import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href; } catch { return false; } };
if (isMain() && process.env.DOTSKILLS_SKIP_HOOKS !== "1") {
  let input = null;
  try { input = JSON.parse(fs.readFileSync(0, "utf8")); } catch { /* 어느 프로젝트인지 모르면 막을 대상도 없다. */ }
  const output = input && await handle(input);
  if (output) process.stdout.write(`${JSON.stringify(output)}\n`);
}
