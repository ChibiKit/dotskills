/**
 * 결정 훅 네 개가 함께 쓰는 틀: 입력 읽기, 작업자 제외, DB 열기, 세션 상태.
 * 훅은 사용자의 일을 막으면 안 되므로 어떤 실패든 아무것도 내지 않고 끝낸다.
 */
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const DM = fileURLToPath(new URL('../scripts/dm.mjs', import.meta.url));
export const hash = text => createHash('sha256').update(text).digest('hex').slice(0, 16);
export const isText = value => typeof value === 'string' && value.trim() !== '';
const readJson = file => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };

/** 백지 검수 작업자는 이미 정한 결정을 보면 안 되고, Codex 회차 작업자의 기록은 주 에이전트가 맡는다. */
export function isWorker(cwd, env = process.env) {
  if (env.DUALTRACK_CODEX === '1' || String(env.BLIND_AUDIT_WORKER ?? '').trim() === '1') return true;
  let patterns = 'secreview*';
  for (let dir = path.resolve(cwd); ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, '.blind-audit-worker'))) return true;
    patterns = readJson(path.join(dir, '.dotskills', 'audit-profile.json'))?.blindWorktreePattern || patterns;
    if (fs.existsSync(path.join(dir, '.git')) || path.dirname(dir) === dir) break;
  }
  const name = path.basename(path.resolve(cwd));
  return [patterns].flat().filter(Boolean).some(pattern =>
    new RegExp(`^${String(pattern).replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`, 'i').test(name));
}

/** cwd 의 프로젝트 DB 를 읽기 전용으로 열어 fn 에 준다. 기록이 아직 없으면 null. */
export async function withStore(cwd, fn) {
  const [{ openStore, resolveDbPath }, { resolveProject }] = await Promise.all([import('./store.mjs'), import('./project.mjs')]);
  const file = resolveDbPath({ env: process.env, project: resolveProject({ cwd }) });
  if (!fs.existsSync(file)) return null;
  const store = openStore(file, { readOnly: true });
  try { return fn(store); } finally { store.close(); }
}

const sessionsDir = () => path.join(process.env.DOTSKILLS_HOME || path.join(os.homedir(), '.dotskills'), 'state', 'decision-memory', 'sessions');
const stateFile = session => path.join(sessionsDir(), `${hash(session)}.json`);
const KEEP_MS = 14 * 24 * 60 * 60 * 1000, KEEP_SEEN = 500;

/** seen: 이 세션의 문맥에 이미 넣은 것. turn: 지금 사용자 발화의 신호·기록 기준점·막은 횟수. 프롬프트 원문은 저장하지 않는다. */
export function readState(session) {
  const state = readJson(stateFile(session));
  return { seen: Array.isArray(state?.seen) ? state.seen : [], turn: state?.turn ?? null };
}

export function writeState(session, { seen, turn }) {
  const file = stateFile(session), temp = `${file}.${randomUUID()}.tmp`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try {
    fs.writeFileSync(temp, JSON.stringify({ seen: seen.slice(-KEEP_SEEN), turn }));
    fs.renameSync(temp, file);
  } finally { fs.rmSync(temp, { force: true }); }
}

export function removeOldStates(now = Date.now()) {
  for (const name of fs.existsSync(sessionsDir()) ? fs.readdirSync(sessionsDir()) : []) {
    const file = path.join(sessionsDir(), name);
    try { if (now - fs.statSync(file).mtimeMs > KEEP_MS) fs.rmSync(file); } catch { /* 다른 세션이 먼저 지웠다. */ }
  }
}

/** handle({input, cwd, session, agent}) 이 돌려준 값을 훅 출력으로 쓴다. agent 는 하위 에이전트 안에서 온 호출일 때만 있다. */
export async function runHook(handle) {
  const emitWarning = process.emitWarning;
  process.emitWarning = (warning, ...rest) => String(warning).includes('SQLite is an experimental feature') || emitWarning.call(process, warning, ...rest);
  // Grok 은 ~/.claude/settings.json 의 훅도 돌리는데, 거기서 낸 글은 버려진다. 다리를 거친 쪽만 일하게 한다.
  if (process.env.GROK_HOOK_EVENT && !process.env.DOTSKILLS_HOOK_BRIDGE) return;
  try {
    const input = JSON.parse(fs.readFileSync(0, 'utf8'));
    if (!input || typeof input !== 'object' || input.source === 'poll_event') return;
    const cwd = isText(input.cwd) ? input.cwd : process.cwd();
    if (isWorker(cwd)) return;
    const output = await handle({ input, cwd, session: isText(input.session_id) ? input.session_id : null, agent: isText(input.agent_id) ? input.agent_id : null });
    if (output) process.stdout.write(JSON.stringify(output));
  } catch { /* 결정 기록을 못 읽어도 작업은 계속한다. */ }
}

export const context = (event, blocks) => {
  const text = blocks.filter(Boolean).join('\n\n');
  return text ? { hookSpecificOutput: { hookEventName: event, additionalContext: text } } : null;
};
