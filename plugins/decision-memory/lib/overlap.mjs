/** 두 글이 같은 일을 말하는지 낱말로 어림한다. 확정 판정이 아니라 "확인 필요" 후보를 고르는 데만 쓴다. */
const words = text => [...new Set((String(text ?? '').toLowerCase().match(/[\p{L}\p{N}_]{2,}/gu) ?? []).filter(word => !/^\d+$/.test(word)))];

/** 겹친 낱말 수. 짧은 쪽을 기준으로 겹침이 적으면 0. 한국어 조사가 붙은 말도 잡도록 부분 일치로 센다. */
export function overlap(a, b) {
  const [short, long] = [words(a), words(b)].sort((x, y) => x.length - y.length);
  const hay = long.join(' ');
  const shared = short.filter(word => hay.includes(word) || long.some(other => word.startsWith(other))).length;
  return shared >= 2 && shared / short.length >= 0.4 ? shared : 0;
}

/** items 가운데 text 와 많이 겹치는 순서로 limit 개. */
export function mostOverlapping(text, items, textOf, limit = 3) {
  return items.map(item => ({ item, score: overlap(text, textOf(item)) })).filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score).slice(0, limit).map(({ item }) => item);
}
