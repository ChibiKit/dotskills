// 매 프롬프트: 관련된 결정과 새로 생긴 충돌을 싣고, 이 발화의 신호와 기록 기준점을 남겨 on-stop 이 기록 여부를 DB 로 확인하게 한다.
import { checkDecisions, conflictKeys, renderConflicts } from '../lib/conflicts.mjs';
import { context, hash, isText, readState, defineHook, withStore, writeState } from '../lib/hook.mjs';
import { recordKey, relatedRecords, renderRelated } from '../lib/related.mjs';
import { isAutomatic, signalOf, userText } from '../lib/signals.mjs';

export const handle = defineHook(import.meta.url, async ({ input, cwd, session, agent }) => {
  const { prompt } = input;
  if (!isText(prompt) || isAutomatic(prompt)) return null;
  const found = await withStore(cwd, store => {
    const checked = checkDecisions(store, cwd);
    return { marks: store.lastIds(), records: relatedRecords(store, prompt), keys: conflictKeys(checked), conflicts: renderConflicts(checked, { maxItems: 3, maxBytes: 400 }) };
  }) ?? { marks: { decision: 0, correction: 0 }, records: [], keys: [], conflicts: '' };
  const state = session ? readState(session) : { seen: [], turn: null };
  const fresh = found.records.filter(record => !state.seen.includes(recordKey(record)));
  const conflicts = state.seen.includes(hash(found.conflicts)) ? '' : found.conflicts;
  if (session && !agent) {
    state.seen.push(...fresh.map(recordKey), ...(conflicts ? [hash(conflicts)] : []));
    // on-stop 이 막아 이어지는 중이면 같은 발화가 다시 온다(Antigravity). 새 턴으로 세면 막은 횟수가 처음부터 다시 시작된다.
    const resumed = state.turn?.continuing && state.turn.prompt === hash(prompt);
    if (!resumed) state.turn = { prompt: hash(prompt), signal: signalOf(userText(prompt)), marks: found.marks, conflicts: found.keys, blocked: 0, continuing: false };
    writeState(session, state);
  }
  return context('UserPromptSubmit', [renderRelated(fresh), conflicts]);
});
