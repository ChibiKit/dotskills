/** 결정·정정의 등급. block 은 스코프에 걸리면 세션에 한 번 막고, advise 는 막지 않고 알리기만 한다. */
import { t } from './messages.mjs';

export const GRADES = ['normal', 'critical', 'security', 'destructive'];
const REPEAT_DAYS = 30;
// 등급을 적지 않은 기록에만 쓴다. 사람이 적은 등급(normal 포함)이 언제나 이긴다.
const INFERRED = [
  ['security', /비밀\s*(?:키|값|번호|정보)|시크릿|(?:API|개인|비공개)\s*키|자격\s*증명|크리덴셜|취약점|유출|보안|\b(?:secrets?|credentials?|passwords?|private keys?|api keys?|vulnerabilit(?:y|ies)|security)\b/i],
  ['destructive', /\brm\s+-\w*[rf]|--force\b|\bforce[- ]push|강제\s*푸시|reset\s+--hard|\bdrop\s+(?:table|database)|\btruncate\b|(?:데이터|기록|DB|파일|폴더|백업)\S*\s*(?:삭제|손실|지우|초기화)|영구\s*삭제|파괴|\b(?:destructive|irreversible|data loss)\b/i],
];
const SAYS_REPEAT = /반복\s*위반|재차\s*위반|\brepeat(?:ed)? violation/i;

/** 견줄 낱말. 한글은 조사와 어미가 붙으므로 앞 두 글자만 본다. */
const stemsOf = text => new Set((text.toLowerCase().match(/[\p{L}\p{N}_]{2,}/gu) ?? []).filter(word => !/^\d+$/.test(word)).map(word => (/^[가-힣]/.test(word) ? word.slice(0, 2) : word)));

/** 최근 정정(대체된 것 포함)의 번호 → 낱말, 낱말 → 그 낱말을 쓴 번호들. 모든 쌍을 견주지 않으려고 낱말로 찾는다. */
function indexOf(corrections) {
  const stems = new Map(corrections.map(({ id, text }) => [id, stemsOf(text)])), users = new Map();
  for (const [id, own] of stems) for (const stem of own) { const ids = users.get(stem); if (ids) ids.push(id); else users.set(stem, [id]); }
  return { stems, users };
}

/** 최근에 같은 일을 또 고쳐 말했으면 반복 위반으로 본다. 낱말이 셋 이상, 짧은 쪽의 60% 이상 겹치면 같은 일이다. */
function isRepeat({ id, text }, { stems, users }) {
  const own = stems.get(id);
  if (!own) return false;
  if (SAYS_REPEAT.test(text)) return true;
  const shared = new Map();
  for (const stem of own) for (const other of users.get(stem)) {
    if (other === id) continue;
    const count = (shared.get(other) ?? 0) + 1;
    if (count >= 3 && count / Math.min(own.size, stems.get(other).size) >= 0.6) return true;
    shared.set(other, count);
  }
  return false;
}

/** why 는 훅이 쓰는 한국어 이름이고, 다른 언어는 level 로 찾는다. */
const block = level => ({ tier: 'block', level, why: t(`grade.${level}`, {}, 'ko') });

/** @returns {{ tier: 'block', level: string, why: string } | { tier: 'advise' }} */
function tierOf(record, recent) {
  const grade = record.grade ?? INFERRED.find(([, pattern]) => pattern.test(record.text))?.[0];
  if (grade && grade !== 'normal') return block(grade);
  // 사람이 normal 이라고 적은 정정은 반복으로 올리지 않는다.
  return !grade && record.kind === 'correction' && isRepeat(record, recent()) ? block('repeat') : { tier: 'advise' };
}

/**
 * 활성 결정·정정에 등급을 매긴 목록. SessionStart 의 목록과 PreToolUse 의 관문이 같은 판정을 쓴다.
 * 최근 30일의 정정은 반복을 따질 기록이 있을 때만 읽는다. wanted 로 등급과 상관없이 쓰지 않을 기록을 미리 뺀다.
 */
export function gradedRecords(store, wanted = () => true) {
  let index;
  const recent = () => (index ??= indexOf(store.correctionsSince(new Date(Date.now() - REPEAT_DAYS * 86_400_000).toISOString())));
  return store.enforcementRecords().filter(wanted).map(record => ({ ...record, ...tierOf(record, recent) }));
}
