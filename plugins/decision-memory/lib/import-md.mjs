import path from 'node:path';

export function parseDecisions(md, { file, scope = 'global' } = {}) {
  const items = [];
  const lines = md.split(/\r?\n/);
  let date = null;
  let current = null;
  function finish() {
    if (!current) return;
    const full = current.parts.join(' ');
    const quotes = [...full.matchAll(/“([^”]+)”/g)].map(match => match[1]);
    items.push({
      text: full.length > 600 ? `${full.slice(0, 600)}…` : full,
      quote: quotes.length ? quotes.join(' / ') : full,
      ref: `${path.basename(file)}:${current.line}`,
      ts: `${date}T00:00:00.000Z`,
      scope: /dotskills|dual-track|superpowers|impeccable|youtube-research|스킬/i.test(full) ? 'dotskills' : scope,
    });
    current = null;
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^#{1,2}\s/.test(line)) {
      finish();
      const match = /^##\s/.test(line) && line.includes('사용자') && !line.includes('질문') && line.match(/\d{4}-\d{2}-\d{2}/);
      date = match ? match[0] : null;
    } else if (date && /^-\s+/.test(line)) {
      finish();
      current = { parts: [line.replace(/^-\s+/, '').trim()], line: i + 1 };
    } else if (current && /^\s+\S/.test(line)) {
      current.parts.push(line.trim());
    } else {
      finish();
    }
  }
  finish();
  return items;
}
