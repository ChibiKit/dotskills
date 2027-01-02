/** 세션 시작에 싣는 결정 목록. 기록마다 번호와 한 줄 요약만 적고, 상한을 넘으면 막는 등급·이 폴더·최신 순으로 남긴다. */
import path from 'node:path';
import { gradedRecords } from './grade.mjs';
import { t } from './messages.mjs';

const LINE_CHARS = 140;
const oneLine = value => String(value ?? '').replace(/\s+/gu, ' ').trim();
const shorten = (value, limit) => {
  const chars = Array.from(oneLine(value));
  return chars.length > limit ? `${chars.slice(0, Math.max(0, limit - 1)).join('')}…` : chars.join('');
};
const size = lines => Buffer.byteLength(lines.join('\n'), 'utf8');
const newestFirst = (a, b) => String(b.ts ?? '').localeCompare(String(a.ts ?? '')) || b.id - a.id;

/** prefix + value + suffix 를 room 바이트 안에 넣는다. 한 글자도 못 넣으면 null. */
function fitLine(prefix, value, suffix, room, limit) {
  const chars = Array.from(shorten(value, limit)), fixed = Buffer.byteLength(prefix + suffix);
  let text = chars.join('');
  while (chars.length && fixed + Buffer.byteLength(text) > room) {
    chars.pop();
    text = `${chars.join('').replace(/…$/u, '')}…`;
  }
  return chars.length ? prefix + text + suffix : null;
}

/** heading 아래에 들어가는 만큼의 기록. 한 건도 못 넣으면 빈 배열. */
function section(heading, rows, room, lang) {
  const lines = [heading];
  for (const { id, ts, scope, level, why, text } of rows) {
    const left = room - size(lines) - 1, tags = `${why ? `[${level ? t(`grade.${level}`, {}, lang) : why}] ` : ''}${scope ? `[${shorten(scope, lines.length > 1 ? 40 : 12)}] ` : ''}`;
    const line = fitLine(`- #${id} ${oneLine(ts).slice(0, 10)} ${tags}`, text, '', left, LINE_CHARS);
    // 앞부분도 안 되게 잘리는 줄은 넣지 않는다. 첫 줄만은 줄여서라도 넣는다.
    if (!line || (lines.length > 1 && line.endsWith('…') && Array.from(oneLine(text)).length <= LINE_CHARS)) break;
    lines.push(line);
  }
  return lines.length > 1 ? lines : [];
}

function pendingSection(open, room, lang) {
  const lines = [t('brief.pending', {}, lang)];
  for (const [i, row] of open.entries()) {
    const prefix = `- #${row.id} `, suffix = ` (pid ${shorten(row.pid, 20)}, ${t('brief.pendingNotify', {}, lang)} ${shorten(row.notify, 40)}, ${oneLine(row.opened_at ?? row.ts).slice(0, 10)})`;
    const omitted = count => t('brief.pendingMore', { count }, lang);
    const rest = open.length - i - 1, left = room - size(lines) - 1 - (rest ? Buffer.byteLength(omitted(rest)) + 1 : 0);
    const line = fitLine(prefix, row.command, suffix, left, Math.max(1, 160 - Array.from(prefix + suffix).length));
    if (line) { lines.push(line); continue; }
    if (size([...lines, omitted(rest + 1)]) <= room) lines.push(omitted(rest + 1));
    break;
  }
  return lines.length > 1 ? lines : [];
}

/** lang 을 주지 않으면 엔진의 훅과 같은 한국어다. */
export function renderBrief({ pending = [], records = [], cwd, maxBytes = 2048, dmPath, lang = 'ko' } = {}) {
  const open = [...pending].sort((a, b) => String(a.opened_at ?? a.ts ?? '').localeCompare(String(b.opened_at ?? b.ts ?? '')) || a.id - b.id);
  const folder = cwd ? path.basename(path.resolve(cwd)).toLowerCase() : '';
  const here = row => Number(Boolean(folder) && String(row.scope ?? '').toLowerCase() === folder);
  const ranked = [...records].sort((a, b) => (b.tier === 'block') - (a.tier === 'block') || here(b) - here(a) || newestFirst(a, b));
  const corrections = ranked.filter(({ kind }) => kind === 'correction'), decisions = ranked.filter(({ kind }) => kind === 'decision');
  if (!open.length && !ranked.length) return '';

  // 안내가 상한의 1/4(총계는 1/6)을 넘을 만큼 상한이 작으면 목록에 양보한다. 기본 상한에서는 총계를 언제나 적는다.
  const guideOf = (text, share = 4) => (text && Buffer.byteLength(text) <= maxBytes / share ? [text] : []);
  const footer = guideOf(dmPath && t('brief.search', { dm: oneLine(dmPath) }, lang));
  const notice = shown => (ranked.length ? guideOf(t('brief.total', { total: ranked.length, decisions: decisions.length, corrections: corrections.length, shown }, lang), 6) : []);

  const decisionHeading = t('brief.decisions', {}, lang);
  /** 안내 줄(tail)의 자리를 먼저 떼고 목록을 채운다. */
  const fill = tail => {
    const lines = [t('brief.heading', {}, lang)], room = () => maxBytes - size(lines) - 1 - tail.reduce((sum, line) => sum + Buffer.byteLength(line) + 1, 0);
    const correctionLines = section(t('brief.corrections', {}, lang), corrections, decisions.length ? Math.min(room(), Math.floor(maxBytes / 2)) : room(), lang);
    if (open.length) {
      // 대기 목록이 정정이나 결정의 첫 줄에 필요한 공간을 쓰지 않도록 한다.
      const first = correctionLines.length ? section(decisionHeading, decisions.slice(0, 1).map(row => ({ ...row, text: shorten(row.text, 20) })), room(), lang) : [];
      lines.push(...pendingSection(open, room() - [correctionLines, first].reduce((sum, part) => sum + (part.length ? size(part) + 1 : 0), 0), lang));
    }
    lines.push(...correctionLines);
    const decisionLines = section(decisionHeading, decisions, room(), lang);
    return { lines: [...lines, ...decisionLines], shown: Math.max(0, correctionLines.length - 1) + Math.max(0, decisionLines.length - 1) };
  };
  // 실은 건수는 채운 뒤에 알 수 있다. 가장 긴 숫자로 자리를 떼어 둔다.
  const { lines, shown } = fill([...footer, ...notice(ranked.length)]);
  const text = [...lines, ...footer, ...notice(shown)].join('\n');
  return Buffer.byteLength(text) <= maxBytes ? text : '';
}

export const briefOf = (store, options) => renderBrief({ ...options, pending: store.listPending(), records: gradedRecords(store) });
