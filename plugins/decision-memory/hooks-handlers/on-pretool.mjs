// 편집·위임·셸 명령 전에: 그 대상에 걸린 결정·정정만 싣는다. 치명·보안·파괴·반복 위반은 세션에 한 번 짧게 막고, 나머지는 막지 않는다.
// 환경변수 값을 그대로 찍는 명령은 기록과 상관없이 언제나 막는다.
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { dumpsEnv, GUIDANCE } from '../lib/env-dump.mjs';
import { context, defineHook, isText, readState, withStore, writeState } from '../lib/hook.mjs';
import { callTarget } from '../lib/tool-gate.mjs';

/** 디스크를 보지 않고 답한다. OpenCode 는 이것이 거짓이면 프로세스를 띄우지 않는다. */
export const wants = input => callTarget(input.tool_name, input.tool_input) !== null || dumpsEnv(input.tool_name, input.tool_input);

const deny = reason => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } });

async function gate({ input, cwd, session, agent }, target) {
  // 대상이 아닌 호출이 많아 나머지 모듈은 필요할 때만 읽는다.
  const [{ decide, scopedRecords }, { withReceipt }] = await Promise.all([import('../lib/gate.mjs'), import('../lib/receipts.mjs')]);
  const records = await withStore(cwd, store => scopedRecords(store, cwd, target));
  if (!records?.length) return null;
  const own = session && agent ? `${session}.${agent}` : session;
  const parents = session && agent ? [session] : [input.parent_session_ids ?? []].flat().filter(isText);
  const judge = (denied, state) => decide(records, { denied, seen: new Set(state.seen), cwd, canDeny: own !== null });
  // 세션을 모르면 한 번 막았다는 것을 적을 수 없어 끝없이 막게 된다. 막지 않고 알리기만 한다.
  // 영수증을 적지 못하면 예외로 끝나 막지 않는다. 적지 못한 채 막으면 같은 기록으로 끝없이 막는다.
  const answer = !own ? judge(new Set(), { seen: [] }) : withReceipt(cwd, own, parents, denied => {
    const state = readState(own), found = judge(denied, state);
    if (found.kind !== 'pass') writeState(own, { ...state, seen: [...state.seen, ...found.shown] });
    return found;
  });
  if (answer.kind === 'pass') return null;
  return answer.kind === 'deny' ? deny(answer.reason) : context('PreToolUse', [answer.text]);
}

// 표준 입력은 아래에서 읽으므로 url 을 주지 않는다.
const decisions = defineHook('', async call => {
  const target = callTarget(call.input.tool_name, call.input.tool_input);
  if (!target) return null;
  try { return await gate(call, target); } catch (error) {
    console.error(`경고: 결정·정정을 확인하지 못하고 지나갑니다: ${error.code ?? error.message}`);
    return null;
  }
});

/** defineHook 이 거르는 작업자도 셸을 쓰므로 먼저 본다. 쉬라는 표시와 Grok 이 대신 돌린 Claude 등록은 defineHook 과 같이 비킨다. */
function printsSecrets(input) {
  const { DOTSKILLS_SKIP_HOOKS, GROK_HOOK_EVENT, DOTSKILLS_HOOK_BRIDGE } = process.env;
  if (DOTSKILLS_SKIP_HOOKS === '1' || (GROK_HOOK_EVENT && !DOTSKILLS_HOOK_BRIDGE) || input?.source === 'poll_event') return false;
  try { return dumpsEnv(input?.tool_name, input?.tool_input); } catch { return false; }
}

export const handle = async (input, options) => (printsSecrets(input) ? deny(GUIDANCE) : decisions(input, options));

const isMain = () => { try { return import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href; } catch { return false; } };
if (isMain()) {
  let input = null;
  try { input = JSON.parse(fs.readFileSync(0, 'utf8')); } catch { /* 읽지 못하면 지나간다. */ }
  const output = await handle(input, { args: process.argv.slice(2) });
  if (output) process.stdout.write(JSON.stringify(output));
}
