// 턴을 마칠 때: 결정·정정을 말했는데 DB 에 새 기록이 없거나 이번 턴에 충돌이 생겼으면 이어서 처리하게 한다. 한 발화에 2번까지만 막는다.
import { checkDecisions, conflictKeys, renderConflicts } from '../lib/conflicts.mjs';
import { DM, readState, defineHook, withStore, writeState } from '../lib/hook.mjs';
import { recordingReason } from '../lib/signals.mjs';

const MAX_BLOCKS = 2;

export const handle = defineHook(import.meta.url, async ({ cwd, session, agent }) => {
  if (!session || agent) return null;
  const state = readState(session), { turn } = state;
  if (!turn || turn.blocked >= MAX_BLOCKS) return null;
  const now = await withStore(cwd, store => ({ ids: store.lastIds(), checked: checkDecisions(store, cwd) }))
    ?? { ids: { decision: 0, correction: 0 }, checked: { conflicts: [], invalid: [] } };
  const added = kind => now.ids[kind] > turn.marks[kind];
  const recorded = added('correction') || (turn.signal === 'decision' && added('decision'));
  const isNew = item => !turn.conflicts.includes(conflictKeys({ conflicts: [item], invalid: [] })[0]);
  const reasons = [
    turn.signal && !recorded ? recordingReason(turn.signal, DM, cwd) : '',
    renderConflicts({ conflicts: now.checked.conflicts.filter(isNew), invalid: now.checked.invalid.filter(isNew) }, { maxItems: 3, maxBytes: 400 }),
  ].filter(Boolean);
  // 횟수를 적지 못하면 예외로 끝나 막지 않는다. 적지 못한 채 막으면 끝없이 이어질 수 있다.
  writeState(session, { ...state, turn: { ...turn, blocked: turn.blocked + (reasons.length ? 1 : 0), continuing: reasons.length > 0 } });
  return reasons.length ? { decision: 'block', reason: reasons.join('\n\n') } : null;
});
