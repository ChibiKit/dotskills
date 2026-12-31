import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveProject } from './project.mjs';
import { openStore, resolveDbPath } from './store.mjs';

const bodyBytes = 56 * 1024;
const recentLimit = 20;
// 영수증에 기록한 조각의 번호를 기존 세션과 맞춘다.
const textBytes = 7400;
const hash = text => createHash('sha256').update(text).digest('hex');
const validSession = key => typeof key === 'string' && key.trim();
const deny = reason => ({ allow: false, reason });
const warn = warning => ({ allow: true, warning });

function readReceipt(file) {
  let entries;
  try {
    entries = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  if (!Array.isArray(entries) || entries.some(key => typeof key !== 'string' || !/^[0-9a-f]{64}$/.test(key))) {
    throw new Error('영수증 형식이 올바르지 않습니다.');
  }
  return entries;
}

function writeReceipt(file, parts) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const lock = file + '.lock';
  let fd;
  try {
    fd = fs.openSync(lock, 'wx');
  } catch (error) {
    // 호출부가 프로세스를 종료한 뒤 남은 잠금은 다음 호출에서 회수한다.
    if (error.code !== 'EEXIST' || Date.now() - fs.statSync(lock).mtimeMs < 30_000) throw error;
    fs.unlinkSync(lock);
    fd = fs.openSync(lock, 'wx');
  }
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    const entries = new Set(readReceipt(file));
    for (const part of parts) entries.add(part.key);
    fs.writeFileSync(temp, JSON.stringify([...entries]), { flag: 'wx' });
    fs.renameSync(temp, file);
  } finally {
    try { fs.rmSync(temp, { force: true }); } finally {
      fs.closeSync(fd);
      fs.unlinkSync(lock);
    }
  }
}

/** 엔진은 오래 쓰지 않은 세션 파일을 지운다. 다 전달한 영수증은 다시 쓰지 않으므로 하루에 한 번 시각만 새로 적는다. */
function keepFresh(file) {
  try {
    const now = new Date();
    if (now - fs.statSync(file).mtimeMs > 86_400_000) fs.utimesSync(file, now, now);
  } catch { /* 부모 세션의 영수증만 있으면 제 파일이 없다. */ }
}

function splitText(text, maxBytes) {
  const parts = [];
  let bytes = 0, start = 0, end = 0;
  for (const character of text) {
    const size = Buffer.byteLength(character);
    if (bytes + size > maxBytes) {
      parts.push(text.slice(start, end));
      start = end;
      bytes = 0;
    }
    bytes += size;
    end += character.length;
  }
  parts.push(text.slice(start));
  return parts;
}

function* recordParts(records) {
  for (const { kind, id, ts, text } of records) {
    const label = `${kind === 'correction' ? '정정' : '결정'} #${id} ${ts.slice(0, 40)}`;
    const digest = hash(JSON.stringify([kind, id, text]));
    const parts = Buffer.byteLength(text) <= textBytes ? [text] : splitText(text, textBytes);
    for (const [index, part] of parts.entries()) {
      const fraction = parts.length === 1 ? '' : ` (${index + 1}/${parts.length})`;
      yield { key: hash(`${digest}:${index}`), line: `${label}${fraction}\n${part}` };
    }
  }
}

function paginate(records, delivered) {
  const first = [];
  let pages = 0, used = 0;
  for (const part of recordParts(records)) {
    if (delivered.has(part.key)) continue;
    const size = Buffer.byteLength(part.line);
    if (pages === 0 || used + 2 + size > bodyBytes) {
      pages++;
      used = 0;
    }
    used += (used ? 2 : 0) + size;
    if (pages === 1) first.push(part);
  }
  return { first, pages };
}

export function readGate(input, env = process.env) {
  const { cwd, session, parents } = input;
  let project, records;
  try {
    project = resolveProject({ cwd });
    const db = resolveDbPath({ project, env });
    if (!fs.statSync(db, { throwIfNoEntry: false })) return { allow: true };
    const store = openStore(db, { readOnly: true });
    try { records = store.enforcementRecords(); } finally { store.close(); }
  } catch {
    return warn('결정·정정 DB를 읽을 수 없습니다.');
  }
  if (!records.length) return { allow: true };
  if (!validSession(session)) return deny('세션 식별자가 없어 결정·정정을 전달할 수 없습니다.');
  try {
    const home = env.DOTSKILLS_HOME || path.join(env.HOME || env.USERPROFILE || os.homedir(), '.dotskills');
    const receipt = key => path.join(home, 'state', 'decision-read', project, `${hash(key)}.json`);
    const file = receipt(session);
    const delivered = new Set(readReceipt(file));
    for (const parent of new Set(Array.isArray(parents) ? parents : [])) {
      if (!validSession(parent) || parent === session) continue;
      for (const key of readReceipt(receipt(parent))) delivered.add(key);
    }
    const corrections = records.filter(record => record.kind === 'correction');
    const decisions = records.filter(record => record.kind === 'decision');
    const selected = [...corrections, ...decisions.slice(0, recentLimit)];
    const { first, pages } = paginate(selected, delivered);
    if (!pages) { keepFresh(file); return { allow: true }; }
    const search = decisions.length > recentLimit ? '\n지난 결정은 `dm search "<검색어>" --kind decision`으로 찾으세요.' : '';
    const reason = `결정·정정을 확인해 주세요. 이번 포함 ${pages}쪽, 남은 ${pages - 1}쪽.${search}\n\n${first.map(part => part.line).join('\n\n')}`;
    writeReceipt(file, first);
    return deny(reason);
  } catch {
    return warn('결정·정정 전달 영수증을 읽거나 쓸 수 없습니다.');
  }
}
