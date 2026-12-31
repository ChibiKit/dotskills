// 편집·위임·셸 명령 전에: 그 대상에 걸린 결정·정정만 싣는다. 치명·보안·파괴·반복 위반은 세션에 한 번 짧게 막고, 나머지는 막지 않는다.
import { context, defineHook, isText, readState, withStore, writeState } from '../lib/hook.mjs';
import { callTarget } from '../lib/tool-gate.mjs';

/** 디스크를 보지 않고 답한다. OpenCode 는 이것이 거짓이면 프로세스를 띄우지 않는다. */
export const wants = input => callTarget(input.tool_name, input.tool_input) !== null;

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
  return answer.kind === 'deny'
    ? { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: answer.reason } }
    : context('PreToolUse', [answer.text]);
}

export const handle = defineHook(import.meta.url, async call => {
  const target = callTarget(call.input.tool_name, call.input.tool_input);
  if (!target) return null;
  try { return await gate(call, target); } catch (error) {
    console.error(`경고: 결정·정정을 확인하지 못하고 지나갑니다: ${error.code ?? error.message}`);
    return null;
  }
});
