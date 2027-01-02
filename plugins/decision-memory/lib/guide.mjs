import { DmError, t } from './messages.mjs';

const BEGIN = '<!-- decision-memory:begin -->';
const END = '<!-- decision-memory:end -->';

const AGENTS = ['codex', 'opencode', 'claude'];

export function guideText({ agent, cliPath, lang }) {
  if (!AGENTS.includes(agent)) throw new DmError('guide.agent');
  return t('guide.body', { cli: cliPath, extra: t(`guide.${agent}`, {}, lang) }, lang);
}

export function wrapBlock(body) {
  return `${BEGIN}\n${body}\n${END}\n`;
}

export function applyBlock(fileText, body) {
  const newline = fileText.includes('\r\n') ? '\r\n' : '\n';
  const block = wrapBlock(body.replace(/\r\n|\r|\n/g, '\n')).replace(/\n/g, newline);
  const start = fileText.indexOf(BEGIN);
  if (start < 0) {
    const separator = !fileText ? '' : fileText.endsWith(newline + newline) ? '' : fileText.endsWith(newline) ? newline : newline + newline;
    return fileText + separator + block;
  }
  const end = fileText.indexOf(END, start + BEGIN.length);
  if (end < 0) throw new DmError('guide.marker');
  let after = end + END.length;
  if (fileText.startsWith('\r\n', after)) after += 2;
  else if (fileText.startsWith('\n', after)) after++;
  return fileText.slice(0, start) + block + fileText.slice(after);
}
