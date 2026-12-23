/**
 * CHECKLIST.md 의 끝나지 않은 항목이 가리키는 결정 번호를 DB 와 맞춰 본다. 읽기만 한다.
 * 충돌은 번호로만 정한다. 글이 비슷하다는 이유로 충돌이라고 하지 않는다.
 */
import fs from 'node:fs';
import path from 'node:path';
import { mostOverlapping } from './overlap.mjs';

// project-journal 의 checklist.mjs 와 같은 항목 꼴이다. 이 플러그인만 설치돼도 돌아야 해서 필요한 만큼만 읽는다.
const ITEM = /^- \[( |~|x|!)\] ([A-Z][A-Z0-9]*\d+(?:[a-z][a-z0-9]*)?) (.+)$/;
// 본문의 "dm #171", "dm #171·#172" 와 속성 "dm: 15+172".
const REFERENCE = /(?<![\p{L}\p{N}_-])dm(?:\s*#\d+(?:\s*[+,·/]\s*#\d+)*|:\s*#?\d+(?:\+#?\d+)*)/giu;

export const referencedIds = text => [...new Set([...text.matchAll(REFERENCE)].flatMap(([found]) => found.match(/\d+/g).map(Number)))];

function openItems(text) {
  let fence = false;
  return text.replace(/^\uFEFF/, '').split(/\r?\n/).flatMap((line, index) => {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    const match = fence ? null : ITEM.exec(line);
    return match && match[1] !== 'x' ? [{ id: match[2], text: match[3], line: index + 1, refs: referencedIds(match[3]) }] : [];
  });
}

/** cwd 가 속한 저장소 루트(없으면 cwd)의 CHECKLIST.md 항목. 파일이 없으면 빈 배열. */
export function readOpenItems(cwd) {
  let root = path.resolve(cwd);
  for (let dir = root; ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, '.git'))) { root = dir; break; }
    if (path.dirname(dir) === dir) break;
  }
  const file = path.join(root, 'CHECKLIST.md');
  return fs.existsSync(file) ? openItems(fs.readFileSync(file, 'utf8')) : [];
}

/** conflicts: 대체된 결정을 가리킴(latest 는 사슬 끝), invalid: 없는 번호, missingDevices: 활성 정정에 연결한 파일이 없어짐. */
export function checkDecisions(store, cwd) {
  const conflicts = [], invalid = [];
  for (const { id: item, line, refs } of readOpenItems(cwd)) for (const id of refs) {
    const latest = store.latest({ kind: 'decision', id });
    if (!latest) invalid.push({ item, line, decision: id });
    else if (latest.kind !== 'decision' || latest.id !== id) conflicts.push({ item, line, decision: id, latest });
  }
  const missingDevices = store.enforcementRecords().flatMap(({ kind, id, ref }) => {
    const [, link, target] = /(?:^|\s)enforce(-doc|-task)?:(.+)$/.exec(ref ?? '') ?? [];
    const file = link === '-task' ? target.split('#').at(-1) : target;
    return kind === 'correction' && file && !fs.existsSync(file) ? [{ correction: id, file }] : [];
  });
  return { conflicts, invalid, missingDevices };
}

const describe = {
  conflict: ({ item, decision, latest: { kind, id } }) => kind === 'decision'
    ? `- ${item}: dm #${decision} 은 #${id} 로 대체됨. 최신 결정에 맞춰 항목을 고치고 dm: ${id} 로 바꾸십시오.`
    : `- ${item}: dm #${decision} 은 정정 #${id} 로 대체됨. 정정에 맞춰 항목을 고치고 옛 번호를 지우십시오.`,
  invalid: ({ item, decision }) => `- ${item}: dm #${decision} 은 없는 결정 번호입니다. 번호를 고치십시오.`,
};

/** 사람에게 보일 글. 문제가 없으면 빈 문자열. 훅은 maxItems·maxBytes 로 줄여 쓰고 나머지는 건수로 알린다. */
export function renderConflicts({ conflicts, invalid }, { maxItems = Infinity, maxBytes = Infinity } = {}) {
  const lines = [...conflicts.map(describe.conflict), ...invalid.map(describe.invalid)];
  if (!lines.length) return '';
  const build = shown => ['## 결정 충돌', ...lines.slice(0, shown), ...(shown < lines.length ? [`- 외 ${lines.length - shown}건: dm check 로 확인`] : [])].join('\n');
  let shown = Math.min(maxItems, lines.length);
  while (shown > 0 && Buffer.byteLength(build(shown), 'utf8') > maxBytes) shown--;
  return build(shown);
}

/** 새 결정과 낱말이 겹치지만 번호를 적지 않은 항목. 충돌이 아니라 확인할 후보다. */
export const relatedItems = (text, cwd) => mostOverlapping(text, readOpenItems(cwd).filter(item => !item.refs.length), item => item.text)
  .map(({ id, text: title }) => ({ id, title: [...title].slice(0, 80).join('') }));

/** 충돌 하나를 가리키는 글. 줄 번호는 바뀌므로 넣지 않는다. */
export const conflictKeys = ({ conflicts, invalid }) => [...conflicts, ...invalid].map(({ item, decision, latest }) => `${item}:${decision}:${latest ? `${latest.kind}:${latest.id}` : 'none'}`);
