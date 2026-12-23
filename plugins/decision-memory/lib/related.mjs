/** 프롬프트와 관련된 결정·정정을 찾아 한 묶음(최대 3건·1KB)으로 만든다. 정정이 많아도 결정 한 자리는 남긴다. */
import { hash } from './hook.mjs';

const LIMIT = 3, MAX_BYTES = 1024;
const wordsOf = prompt => prompt.slice(0, 400).match(/[\p{L}\p{N}]{3,}/gu) ?? [];

export function relatedRecords(store, prompt) {
  if (prompt.trim().length < 4 || prompt.trimStart().startsWith('/')) return [];
  const words = wordsOf(prompt), unique = [...new Set(words.map(word => word.toLowerCase()))];
  if (!unique.length) return [];
  // 긴 글에서 낱말 하나만 겹친 것은 우연이다.
  const need = words.length >= 6 ? 2 : 1;
  const find = kind => store.search(unique.join(' '), { kind, limit: LIMIT }).filter(record => {
    const content = [record.text, record.quote, record.scope].filter(Boolean).join(' ').toLowerCase();
    return unique.filter(word => content.includes(word)).length >= need;
  });
  const corrections = find('correction'), decisions = find('decision');
  const top = corrections.slice(0, LIMIT - Math.min(1, decisions.length));
  return [...top, ...decisions.slice(0, LIMIT - top.length)];
}

export const recordKey = ({ kind, id, text }) => hash(`${kind}:${id}:${text}`);

function clip(text, bytes) {
  if (Buffer.byteLength(text) <= bytes) return text;
  let result = '';
  for (const char of text) {
    if (Buffer.byteLength(`${result}${char}…`) > bytes) break;
    result += char;
  }
  return `${result}…`;
}

export function renderRelated(records) {
  if (!records.length) return '';
  let block = '## 이미 정한 결정';
  records.forEach(({ kind, id, ts, scope, text, quote }, index) => {
    const line = `- ${kind === 'correction' ? '정정' : '결정'} #${id} (${[String(ts).slice(0, 10), scope].filter(Boolean).join(', ')}) ${text}${quote ? ` — 원문: "${quote}"` : ''}`.replace(/\s+/g, ' ');
    // 앞의 긴 기록이 뒤의 자리를 빼앗지 않도록 남은 바이트를 남은 건수로 나눈다.
    const share = Math.floor((MAX_BYTES - Buffer.byteLength(block)) / (records.length - index)) - 1;
    block += `\n${clip(line, share)}`;
  });
  return block;
}
