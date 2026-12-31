/** 세션마다 이미 한 번 막은 기록의 목록. 병렬 호출이 같은 기록으로 함께 막지 않도록 판정부터 저장까지 잠근다. */
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { stateDir } from './hook.mjs';
import { resolveProject } from './project.mjs';

const STALE_LOCK_MS = 30_000, WAIT_MS = 1_000;
const fileOf = (cwd, session) => path.join(stateDir(), 'decision-read', resolveProject({ cwd }), `${createHash('sha256').update(session).digest('hex')}.json`);

/** 없거나 깨졌으면 빈 목록. 그러면 한 번 더 막고 새로 적는다. */
function read(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  try { const keys = JSON.parse(text); return Array.isArray(keys) ? keys : []; } catch { return []; }
}

/** 엔진은 오래 쓰지 않은 세션 파일을 지운다. 다시 쓸 일이 없는 영수증도 하루에 한 번 시각만 새로 적는다. */
function keepFresh(file) {
  try {
    const now = new Date();
    if (now - fs.statSync(file).mtimeMs > 86_400_000) fs.utimesSync(file, now, now);
  } catch { /* 아직 막은 적이 없다. */ }
}

function readDenied(cwd, sessions) {
  return new Set(sessions.flatMap(session => { const file = fileOf(cwd, session); keepFresh(file); return read(file); }));
}

function lock(file) {
  for (const until = Date.now() + WAIT_MS; ;) {
    try { return fs.openSync(file, 'wx'); } catch (error) {
      // Windows 는 다른 프로세스가 지우는 중인 파일에 EPERM 을 낸다.
      if (!['EEXIST', 'EPERM'].includes(error.code) || Date.now() > until) throw error;
      const stat = fs.statSync(file, { throwIfNoEntry: false });
      if (stat && Date.now() - stat.mtimeMs > STALE_LOCK_MS) fs.rmSync(file, { force: true });
      else Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 15);
    }
  }
}

/**
 * 이 세션의 영수증을 잠근 채 decide(이미 막은 기록) 을 부르고, 돌려준 답의 denied 를 적은 뒤 답을 돌려준다.
 * 함께 온 호출은 앞의 호출이 적은 것을 보고 판정하므로 같은 기록으로 두 번 막지 않는다. 잠그거나 적지 못하면 던진다.
 */
export function withReceipt(cwd, session, parents, decide) {
  const file = fileOf(cwd, session), temp = `${file}.${randomUUID()}.tmp`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const fd = lock(`${file}.lock`);
  try {
    const denied = readDenied(cwd, [session, ...parents]), answer = decide(denied);
    if (answer.denied?.length) {
      fs.writeFileSync(temp, JSON.stringify([...new Set([...read(file), ...answer.denied])]));
      fs.renameSync(temp, file);
    }
    return answer;
  } finally {
    fs.rmSync(temp, { force: true });
    fs.closeSync(fd);
    fs.rmSync(`${file}.lock`, { force: true });
  }
}
