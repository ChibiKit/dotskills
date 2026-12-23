import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { pathKey } from './project.mjs';

const dotskillsHome = (env) => env.DOTSKILLS_HOME || path.join(os.homedir(), '.dotskills');
/** 이 PC 만의 값(state/local.json): 백업을 둘 곳(backupDir)과 두지 않을 곳(backupDenyRoots). */
function localState(env) {
  const file = path.join(dotskillsHome(env), 'state', 'local.json');
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
}
/** --dest > DM_NAS_DIR > 이 PC 설정 > <DOTSKILLS_HOME>/backups/dm */
export function resolveDest({ env = process.env, dest } = {}) {
  return dest ?? env.DM_NAS_DIR ?? localState(env).backupDir ?? path.join(dotskillsHome(env), 'backups', 'dm');
}

// 백업 보관 목적지 검증: 이 PC 설정이 막은 곳에는 보관하지 않는다. 링크를 따라간 실제 위치도 본다. 같은 디스크인지는 검사하지 않는다.
// 주 DB 복원 목적지는 이 검증을 쓰지 않는다(checkMainDbPath).
export function rejectDenied(p, denyRoots = localState(process.env).backupDenyRoots ?? []) {
  if (typeof p !== 'string' || !p) throw new Error('Path is required');
  const resolved = path.resolve(p);
  let ancestor = resolved;
  while (!fs.existsSync(ancestor) && path.dirname(ancestor) !== ancestor) ancestor = path.dirname(ancestor);
  const actual = fs.existsSync(ancestor) ? path.join(fs.realpathSync(ancestor), path.relative(ancestor, resolved)) : resolved;
  for (const root of denyRoots) for (const target of [resolved, actual]) {
    const rel = path.relative(pathKey(path.resolve(root)), pathKey(target));
    if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) throw new Error(`backup storage is not allowed under ${root} (보관 금지 정책: state/local.json 의 backupDenyRoots)`);
  }
}

// 주 DB 위치 규칙(store.mjs validPath 와 같다): 절대 경로만, UNC·상대 경로 거부, C: 허용.
function checkMainDbPath(p) {
  if (typeof p !== 'string' || !p.trim()) throw new Error('Path is required');
  if (/^(?:\\\\|\/\/)/.test(p)) throw new Error('UNC path is not allowed');
  if (!path.isAbsolute(p)) throw new Error('Absolute path is required');
}

function hash(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}
function temporary(file) {
  return `${file}.tmp-${process.pid}-${crypto.randomBytes(8).toString('hex')}`;
}
function remove(file) {
  try { fs.rmSync(file, { force: true }); } catch { /* best effort */ }
}
function dayString(now) {
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) throw new Error('Invalid date');
  return `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`;
}

/**
 * 백업 파일 이름(날짜 앞부분)·마지막 백업 상태 파일 이름. DB 파일 이름만 쓰면 이름이 같은 다른 DB
 * (예: E:/a/dm.db 와 F:/b/dm.db, 다른 PC 의 같은 프로젝트 DB)가 같은 사본을 덮거나, 이미 있는 사본 때문에 "오늘 것 있음"으로 건너뛴다.
 * 그래서 DB 파일 이름(프로젝트 식별자를 그대로 포함) 뒤에 DB 절대 경로의 해시 8자리를 붙인다.
 */
export function backupName(dbPath, options) {
  const full = path.resolve(dbPath);
  const digest = crypto.createHash('sha256').update(pathKey(full, options)).digest('hex').slice(0, 8);
  return `${path.parse(full).name}-${digest}`;
}

export function verifyBackup(file) {
  try {
    if (!fs.existsSync(file)) return { ok: false, reason: 'missing' };
    if (!fs.existsSync(`${file}.sha256`)) return { ok: false, reason: 'no-sidecar' };
    const sidecar = fs.readFileSync(`${file}.sha256`, 'utf8');
    const match = /^([a-f\d]{64})  ([^\r\n]+)\r?\n?$/i.exec(sidecar);
    if (!match || match[2] !== path.basename(file) || hash(file) !== match[1].toLowerCase()) {
      return { ok: false, reason: 'hash-mismatch' };
    }
    let db;
    try {
      db = new DatabaseSync(file, { readOnly: true });
      const rows = db.prepare('PRAGMA integrity_check').all();
      if (rows.length !== 1 || Object.values(rows[0])[0] !== 'ok') return { ok: false, reason: 'integrity' };
    } catch {
      return { ok: false, reason: 'integrity' };
    } finally {
      if (db) db.close();
    }
    return { ok: true, reason: null };
  } catch {
    return { ok: false, reason: 'integrity' };
  }
}

export function listBackups(destDir, name) {
  try {
    const prefix = `${name}-`;
    return fs.readdirSync(destDir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.startsWith(prefix) && /^\d{8}\.db$/.test(entry.name.slice(prefix.length)))
      .map((entry) => {
        const file = path.join(destDir, entry.name);
        const result = { file, date: entry.name.slice(prefix.length, prefix.length + 8) };
        try {
          const match = /^([a-f\d]{64})  ([^\r\n]+)\r?\n?$/i.exec(fs.readFileSync(`${file}.sha256`, 'utf8'));
          if (match && match[2] === entry.name) result.sha256 = match[1].toLowerCase();
        } catch { /* sidecar is optional */ }
        return result;
      }).sort((a, b) => b.date.localeCompare(a.date));
  } catch {
    return [];
  }
}

export function backupDb({ dbPath, destDir, keep = 7, now = new Date(), force = false, denyRoots } = {}) {
  let tempDb, tempSidecar;
  const pruned = [];
  try {
    rejectDenied(destDir, denyRoots);
    if (!Number.isInteger(keep) || keep < 1) throw new Error('keep must be a positive integer');
    if (!dbPath || !fs.statSync(dbPath).isFile()) throw new Error('Source database is missing');
    const date = dayString(now);
    const name = backupName(dbPath);
    fs.mkdirSync(destDir, { recursive: true });
    rejectDenied(destDir, denyRoots);
    const file = path.join(destDir, `${name}-${date}.db`);
    const skipped = !force && verifyBackup(file).ok;
    let sha256;
    if (skipped) {
      sha256 = hash(file);
    } else {
      tempDb = temporary(file);
      tempSidecar = temporary(`${file}.sha256`);
      const db = new DatabaseSync(dbPath, { readOnly: true });
      try {
        db.prepare('VACUUM INTO ?').run(tempDb);
      } finally {
        db.close();
      }
      sha256 = hash(tempDb);
      fs.writeFileSync(tempSidecar, `${sha256}  ${path.basename(file)}\n`, { flag: 'wx' });
      fs.renameSync(tempDb, file);
      fs.renameSync(tempSidecar, `${file}.sha256`);
    }
    for (const old of listBackups(destDir, name).slice(keep)) {
      fs.rmSync(old.file);
      fs.rmSync(`${old.file}.sha256`, { force: true });
      pruned.push(old.file);
    }
    return { ok: true, file, sha256, ...(skipped ? { skipped: true } : {}), pruned };
  } catch (error) {
    return { ok: false, file: null, sha256: null, pruned, error: String(error.message || error) };
  } finally {
    if (tempDb) remove(tempDb);
    if (tempSidecar) remove(tempSidecar);
  }
}

export function restoreBackup({ file, dbPath, force = false } = {}) {
  let temp, previous;
  try {
    const verified = verifyBackup(file);
    if (!verified.ok) throw new Error(`Backup verification failed: ${verified.reason}`);
    checkMainDbPath(dbPath);
    if (fs.existsSync(dbPath) && !force) throw new Error('Destination already exists');
    temp = temporary(dbPath);
    fs.copyFileSync(file, temp, fs.constants.COPYFILE_EXCL);
    if (hash(temp) !== hash(file)) throw new Error('Backup changed during restore');
    if (fs.existsSync(dbPath)) {
      if (!force) throw new Error('Destination already exists');
      previous = `${dbPath}.bak-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
      fs.renameSync(dbPath, previous);
    }
    try {
      fs.renameSync(temp, dbPath);
    } catch (error) {
      if (previous && !fs.existsSync(dbPath)) fs.renameSync(previous, dbPath);
      throw error;
    }
    return { ok: true };
  } catch (error) {
    return { ok: false, error: String(error.message || error) };
  } finally {
    if (temp) remove(temp);
  }
}
