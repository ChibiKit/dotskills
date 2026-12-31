/**
 * 끝난 세션의 결정 기록과 Grok 대기 글을 지운다. 엔진의 상태 청소(engine/src/tmpclean/session_state.rs)와 같은 규칙이다.
 * 엔진이 없거나 maintenance 를 끈 PC 에서도 쌓이지 않도록 세션을 시작할 때 이 두 폴더만 본다.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const DIRS = ['decision-memory/sessions', 'grok-context'];
const TTL_DAYS = 7;
const SESSION_ID = /^(?:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|ses_[0-9a-z]{16,})$/i;

const hashedKey = id => createHash('sha256').update(id).digest('hex').slice(0, 16);
const idOf = name => name.split('.')[0];
/** 같은 세션이면 같은 값. 해시로 적은 이름은 앞 16자로 맞춘다. */
const sessionKey = id => SESSION_ID.test(id) ? hashedKey(id) : /^[0-9a-f]{64}$/i.test(id) ? id.slice(0, 16) : id;
const list = dir => { try { return fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; } };
const folders = dir => list(dir).filter(entry => entry.isDirectory()).map(entry => path.join(dir, entry.name));
const mtimeOf = file => { try { return fs.lstatSync(file).mtimeMs; } catch { return 0; } };
/** 링크와 정션은 state 밖을 가리킬 수 있으므로, 거기까지 가는 길이 모두 진짜 폴더일 때만 본다. */
const isReal = (state, relative) => ['', ...relative.split('/').map((_, i, parts) => parts.slice(0, i + 1).join('/'))]
  .every(part => fs.lstatSync(path.join(state, part), { throwIfNoEntry: false })?.isDirectory());

function keepMs(env) {
  const days = Number(env.DOTSKILLS_STATE_TTL_DAYS);
  return (Number.isInteger(days) && days >= 1 && days <= 36_500 ? days : TTL_DAYS) * 86_400_000;
}

/** wanted 가운데 어느 플러그인에든 최근 파일이나 잠금, active/ 표시가 있는 세션. */
function activeAmong(wanted, state, cutoff) {
  const active = new Set();
  for (const dir of folders(state).flatMap(dir => [dir, ...folders(dir)])) for (const { name } of list(dir)) {
    const full = name.replace(/\.lock$/, '').replace(/\.json$/, '');
    const keys = [sessionKey(idOf(name)), hashedKey(idOf(full)), hashedKey(full)].filter(key => wanted.has(key) && !active.has(key));
    if (keys.length && (path.basename(dir) === 'active' || name.endsWith('.lock') || mtimeOf(path.join(dir, name)) >= cutoff)) for (const key of keys) active.add(key);
  }
  return active;
}

export function removeOldStates(state, { now = Date.now(), env = process.env } = {}) {
  const cutoff = now - keepMs(env);
  const old = DIRS.filter(dir => isReal(state, dir)).flatMap(dir => list(path.join(state, dir)).filter(entry => entry.isFile())
    .map(({ name }) => ({ file: path.join(state, dir, name), key: sessionKey(idOf(name)) }))).filter(({ file }) => mtimeOf(file) < cutoff);
  if (!old.length) return;
  const active = activeAmong(new Set(old.map(({ key }) => key)), state, cutoff);
  for (const { file, key } of old) if (!active.has(key)) try { fs.rmSync(file); } catch { /* 다른 세션이 먼저 지웠다. */ }
}
