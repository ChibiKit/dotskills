import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DmError } from '../lib/messages.mjs';

process.emitWarning = () => {};
// 자동 백업: DM_DB 가 있으면 그 파일 하나, 없으면 decision-memory 폴더의 모든 *.db(프로젝트별 DB)를 순회한다.
// 상태(하루 한 번)는 DB별 파일 state/decision-memory/last-backup/<db 이름>.json 로 둔다.
let result;
let date;
try {
  const args = process.argv.slice(2);
  if (args.shift() !== 'backup') throw new DmError('guide.command');
  let force = false;
  let now = new Date();
  while (args.length) {
    const arg = args.shift();
    if (arg === '--force') force = true;
    else if (arg === '--date' && args.length) {
      const value = args.shift();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new DmError('maintain.date');
      const [year, month, day] = value.split('-').map(Number);
      now = new Date(year, month - 1, day, 12);
      if (now.getFullYear() !== year || now.getMonth() !== month - 1 || now.getDate() !== day) throw new DmError('maintain.date');
    } else throw new DmError('guide.option');
  }
  date = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const { resolveDbPath } = await import('../lib/store.mjs');
  const { backupDb, backupName, resolveDest } = await import('../lib/backup.mjs');
  const first = resolveDbPath({ env: process.env });   // DM_DB 면 그 파일, 아니면 <home>/decision-memory/default.db (폴더를 알아내는 데만 쓴다)
  let dbs;
  if (process.env.DM_DB) dbs = fs.existsSync(first) ? [first] : [];
  else {
    const dir = path.dirname(first);
    try { dbs = fs.readdirSync(dir, { withFileTypes: true }).filter(e => e.isFile() && /\.db$/i.test(e.name)).map(e => path.join(dir, e.name)).sort(); } catch { dbs = []; }
  }
  if (!dbs.length) result = { ok: true, skipped: 'no-db' };
  else {
    const home = process.env.DOTSKILLS_HOME || path.join(os.homedir(), '.dotskills');
    if (!path.isAbsolute(home)) throw new DmError('maintain.statePath');
    const stateDir = path.join(home, 'state', 'decision-memory', 'last-backup');
    const results = [];
    for (const dbPath of dbs) {
      const name = backupName(dbPath);   // DB 파일 이름 + 경로 해시: 같은 이름의 다른 DB 가 사본·상태를 공유하지 않는다
      const stateFile = path.join(stateDir, `${name}.json`);
      const save = (value) => { try { fs.mkdirSync(stateDir, { recursive: true }); fs.writeFileSync(stateFile, JSON.stringify(value)); } catch { /* 조용히 실패 */ } };
      let one;
      try {
        let previous;
        try { previous = JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch { /* 첫 실행 또는 손상된 상태 */ }
        if (!force && previous?.date === date && previous.ok === true) one = { ok: true, skipped: true };
        else {
          one = backupDb({ dbPath, destDir: resolveDest(), now, force });
          save(one.ok ? { date, ok: true, file: one.file } : { date, ok: false, error: one.error });
        }
      } catch (error) {
        one = { ok: false, error: String(error.message || error) };
        save({ date, ok: false, error: one.error });
      }
      results.push({ db: path.parse(dbPath).name, ...one });
    }
    // 단일 DB 면 이전과 같은 모양(그 결과를 그대로), 여러 개면 dbs 배열을 덧붙인다.
    result = results.length === 1
      ? { ...results[0], dbs: results }
      : { ok: results.every(r => r.ok), ...(results.every(r => r.skipped) ? { skipped: true } : {}), dbs: results };
  }
} catch (error) {
  result = { ok: false, error: String(error.message || error) };
}
process.stdout.write(`${JSON.stringify(result)}\n`);
