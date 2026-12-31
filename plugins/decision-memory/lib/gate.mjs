/** 도구 호출에 걸린 결정·정정을 고른다. 막는 등급은 세션에 한 번만 짧게 막고, 나머지는 막지 않고 알린다. */
import { gradedRecords } from './grade.mjs';
import { DM } from './hook.mjs';
import { recordKey, renderRelated } from './related.mjs';
import { inScope, unitsOf, wideNames } from './scope.mjs';

const SHOWN_BLOCKS = 3, LISTED_BLOCKS = 20, SHOWN_ADVICE = 5, TEXT_CHARS = 160;

/** 스코프에 걸린 기록. 캐시 없이 DB 를 바로 읽으므로 추가·수정·삭제·승격이 다음 호출에 곧바로 보인다. */
export function scopedRecords(store, cwd, target) {
  const units = unitsOf(target, cwd), wide = wideNames(cwd);
  // 막는 등급이라 해도 걸리지 않을 기록은 등급을 매기지 않는다.
  return gradedRecords(store, record => inScope({ ...record, tier: 'block' }, units, wide)).filter(record => inScope(record, units, wide)).map(record => ({ ...record, key: recordKey(record) }));
}

const clip = text => {
  const chars = [...text.replace(/\s+/g, ' ').trim()];
  return chars.length > TEXT_CHARS ? `${chars.slice(0, TEXT_CHARS - 1).join('')}…` : chars.join('');
};

/** 3~5줄. 넘치는 기록은 마지막 줄에 번호로, 그것도 넘치면 건수로만 알린다. */
function denial(blocks, cwd) {
  const rest = blocks.length - SHOWN_BLOCKS, listed = blocks.slice(0, LISTED_BLOCKS);
  const more = rest > 0 ? ` 나머지 ${rest}건은 막지 않고 차례로 알립니다. 찾기: node "${DM}" search "<질의>" --cwd "${cwd}"` : '';
  return [
    `이 호출에 걸린 치명 결정·정정 ${blocks.length}건을 먼저 확인하십시오. 같은 기록으로는 이 세션에서 다시 막지 않습니다.`,
    ...blocks.slice(0, SHOWN_BLOCKS).map(({ kind, id, why, text }) => `- ${kind === 'correction' ? '정정' : '결정'} #${id} [${why}] ${clip(text)}`),
    `어긋나지 않으면 그대로 다시 실행하십시오. 전문: node "${DM}" show ${listed.map(({ kind, id }) => `${kind}:${id}`).join(' ')} --cwd "${cwd}"${more}`,
  ].join('\n');
}

/**
 * denied: 이 세션(부모 포함)이 이미 한 번 막힌 기록. seen: 문맥에 이미 넣은 기록. canDeny 가 거짓이면 모두 알리기만 한다.
 * @returns {{ kind: 'pass' } | { kind: 'deny', reason: string, denied: string[], shown: string[] } | { kind: 'advise', text: string, shown: string[] }}
 */
export function decide(records, { denied, seen, cwd, canDeny }) {
  const keys = list => list.map(({ key }) => key);
  const blocks = canDeny ? records.filter(({ tier, key }) => tier === 'block' && !denied.has(key)) : [];
  // 걸린 것을 모두 막은 것으로 적는다. 일부만 적으면 다시 실행할 때 나머지로 또 막는다.
  if (blocks.length) return { kind: 'deny', reason: denial(blocks, cwd), denied: keys(blocks), shown: keys(blocks.slice(0, SHOWN_BLOCKS)) };
  // 한 번에 다 싣지 못한 것은 다음에 걸리는 호출에 싣는다.
  const advice = records.filter(({ key }) => !seen.has(key)).sort((a, b) => (b.tier === 'block') - (a.tier === 'block')).slice(0, SHOWN_ADVICE);
  return advice.length ? { kind: 'advise', text: renderRelated(advice), shown: keys(advice) } : { kind: 'pass' };
}
