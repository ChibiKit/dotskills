import path from 'node:path';

const oneLine = value => String(value ?? '').replace(/\s+/gu, ' ').trim();
const shorten = (value, limit) => {
  const chars = Array.from(oneLine(value));
  return chars.length > limit ? `${chars.slice(0, Math.max(0, limit - 1)).join('')}…` : chars.join('');
};
const size = lines => Buffer.byteLength(lines.join('\n'), 'utf8');
const newestFirst = (a, b) => String(b.ts ?? '').localeCompare(String(a.ts ?? '')) || b.id - a.id;
const decisionPrefix = (row, scopeLimit = 40) => `- ${oneLine(row.ts).slice(0, 10)} [${shorten(row.scope, scopeLimit)}] `;
const fitText = (value, prefix, suffix, before, after, maxBytes, limit) => {
  const chars = Array.from(shorten(value, limit));
  let text = chars.join('');
  while (chars.length && size([...before, prefix + text + suffix, ...after]) > maxBytes) {
    chars.pop();
    text = `${chars.join('').replace(/…$/u, '')}…`;
  }
  return chars.length && size([...before, prefix + text + suffix, ...after]) <= maxBytes ? prefix + text + suffix : null;
};

function renderCorrections(corrections, maxBytes) {
  const heading = '### 최근 정정';
  const section = [heading];
  for (const row of [...corrections].sort(newestFirst)) {
    const prefix = `- ${oneLine(row.ts).slice(0, 10)} `;
    const line = prefix + oneLine(row.text);
    if (size([...section, line]) <= maxBytes) {
      section.push(line);
      continue;
    }
    if (section.length === 1) {
      const fitted = fitText(row.text, prefix, '', section, [], maxBytes, maxBytes);
      if (fitted) section.push(fitted);
    }
    break;
  }
  return section.length > 1 ? section : [];
}

export function renderBrief({ pending = [], decisions = [], corrections = [], cwd, maxBytes = 2048, dmPath } = {}) {
  const open = pending.filter(row => row.status == null || row.status === 'open')
    .sort((a, b) => String(a.opened_at ?? a.ts ?? '').localeCompare(String(b.opened_at ?? b.ts ?? '')) || a.id - b.id);
  const folder = cwd ? path.basename(path.resolve(cwd)).toLowerCase() : '';
  const active = decisions.filter(row => row.status == null || row.status === 'active')
    .sort((a, b) => {
      const relevant = row => folder && String(row.scope ?? '').toLowerCase() === folder ? 1 : 0;
      return relevant(b) - relevant(a) || newestFirst(a, b);
    });

  const lines = ['## 결정 기억 (decision-memory)'];
  const sectionBudget = maxBytes - size(lines) - 1;
  const correctionLines = renderCorrections(corrections, active.length ? Math.min(sectionBudget, Math.floor(maxBytes / 2)) : sectionBudget);
  if (!open.length && !active.length && !correctionLines.length) return '';

  const decisionHeading = '### 이미 정한 결정';
  const pendingHeading = '### 대기 중';
  let pendingBudget = maxBytes;
  if (correctionLines.length) {
    // 대기 목록이 최신 정정이나 결정의 첫 줄에 필요한 공간을 쓰지 않도록 한다.
    pendingBudget -= size(correctionLines) + 1;
    if (active.length) {
      pendingBudget -= size([decisionHeading, decisionPrefix(active[0]) + shorten(active[0].text, 2)]) + 1;
    }
  }
  if (open.length && (!correctionLines.length || size([...lines, pendingHeading]) <= pendingBudget)) {
    lines.push(pendingHeading);
    for (let i = 0; i < open.length; i++) {
      const row = open[i];
      const suffix = ` (pid ${shorten(row.pid, 20)}, 알림 ${shorten(row.notify, 40)}, ${oneLine(row.opened_at ?? row.ts).slice(0, 10)})`;
      const prefix = `- #${row.id} `;
      const remaining = open.length - i - 1;
      const notice = remaining ? `- 외 ${remaining}건: list-pending 으로 전체 확인` : null;
      const line = fitText(row.command, prefix, suffix, lines, notice ? [notice] : [], pendingBudget, Math.max(1, 160 - Array.from(prefix + suffix).length));
      if (!line) {
        const omitted = `- 외 ${open.length - i}건: list-pending 으로 전체 확인`;
        if (size([...lines, omitted]) <= pendingBudget) lines.push(omitted);
        break;
      }
      lines.push(line);
    }
  }
  lines.push(...correctionLines);
  if (active.length) {
    const selected = [];
    for (const row of active) {
      const before = [...lines, decisionHeading, ...selected];
      let line = fitText(row.text, decisionPrefix(row), '', before, [], maxBytes, 140);
      if (!line && correctionLines.length && !selected.length) {
        line = fitText(row.text, decisionPrefix(row, 4), '', before, [], maxBytes, 140);
      }
      if (!line) break;
      selected.push(line);
    }
    if (selected.length) lines.push(decisionHeading, ...selected);
  }
  if (dmPath) {
    const footer = `검색: node "${oneLine(dmPath)}" search "<질의>"`;
    if (size([...lines, footer]) <= maxBytes) lines.push(footer);
  }
  return size(lines) <= maxBytes ? lines.join('\n') : '';
}
