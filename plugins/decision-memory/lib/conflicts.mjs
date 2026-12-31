/**
 * CHECKLIST.md 의 끝나지 않은 항목이 가리키는 결정 번호를 DB 와 맞춰 본다. 읽기만 한다.
 * 충돌은 번호로만 정한다. 글이 비슷하다는 이유로 충돌이라고 하지 않는다.
 */
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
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

/** cwd 가 속한 저장소 루트(없으면 cwd)의 CHECKLIST.md 자리. */
function checklistOf(cwd) {
  let root = path.resolve(cwd);
  for (let dir = root; ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, '.git'))) { root = dir; break; }
    if (path.dirname(dir) === dir) break;
  }
  return path.join(root, 'CHECKLIST.md');
}

const itemsIn = file => fs.existsSync(file) ? openItems(fs.readFileSync(file, 'utf8')) : [];
/** cwd 의 체크리스트에서 끝나지 않은 항목. 파일이 없으면 빈 배열. */
export const readOpenItems = cwd => itemsIn(checklistOf(cwd));

// 파일 시각의 눈금보다 넉넉한 값. 이보다 가까운 때에 고친 파일은 같은 시각에 또 고쳐질 수 있어 캐시하지 않는다.
const SETTLED_MS = 50;

/** 답이 같을 조건을 적은 글. 체크리스트가 방금 바뀌었으면 settled 가 false 다. */
function cacheKey(store, checklist) {
  const stat = fs.statSync(checklist, { throwIfNoEntry: false });
  return { key: JSON.stringify([stat ? [stat.mtimeMs, stat.ctimeMs, stat.size] : null, store.revision()]), settled: !stat || Date.now() - stat.mtimeMs > SETTLED_MS };
}

function readCache(file, key) {
  try {
    const { conflicts, invalid, ...saved } = JSON.parse(fs.readFileSync(file, 'utf8'));
    return saved.key === key && Array.isArray(conflicts) && Array.isArray(invalid) ? { conflicts, invalid } : null;
  } catch { return null; }
}

function writeCache(file, value) {
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(temp, JSON.stringify(value));
    fs.renameSync(temp, file);
  } catch { try { fs.rmSync(temp, { force: true }); } catch { /* 다음 호출이 다시 계산한다. */ } }
}

/**
 * conflicts: 대체된 결정을 가리킴(latest 는 사슬 끝), invalid: 없는 번호.
 * 체크리스트와 결정 DB 가 그대로면 전에 낸 답을 돌려준다. fresh 는 캐시를 보지도 쓰지도 않는다.
 */
export function checkDecisions(store, cwd, { fresh = false } = {}) {
  const checklist = checklistOf(cwd);
  if (fresh) return compare(store, checklist);
  const name = createHash('sha256').update(JSON.stringify([store.file, checklist])).digest('hex');
  const file = path.join(process.env.DOTSKILLS_HOME || path.join(os.homedir(), '.dotskills'), 'state', 'decision-memory', 'checks', `${name}.json`);
  // 읽기 전에 조건을 잡는다. 그 사이에 바뀌면 다음 호출의 조건이 달라져 다시 계산한다.
  const { key, settled } = cacheKey(store, checklist), cached = readCache(file, key);
  if (cached) return cached;
  const result = compare(store, checklist);
  if (settled) writeCache(file, { key, ...result });
  return result;
}

function compare(store, checklist) {
  const conflicts = [], invalid = [];
  for (const { id: item, line, refs } of itemsIn(checklist)) for (const id of refs) {
    const latest = store.latest({ kind: 'decision', id });
    if (!latest) invalid.push({ item, line, decision: id });
    else if (latest.kind !== 'decision' || latest.id !== id) conflicts.push({ item, line, decision: id, latest });
  }
  return { conflicts, invalid };
}

/** 활성 정정에 연결했는데 없어진 파일. DB 가 그대로여도 답이 바뀌므로 캐시하지 않는다. */
export function missingDevices(store) {
  return store.enforcementRecords().flatMap(({ kind, id, ref }) => {
    const [, link, target] = /(?:^|\s)enforce(-doc|-task)?:(.+)$/.exec(ref ?? '') ?? [];
    const file = link === '-task' ? target.split('#').at(-1) : target;
    return kind === 'correction' && file && !fs.existsSync(file) ? [{ correction: id, file }] : [];
  });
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
