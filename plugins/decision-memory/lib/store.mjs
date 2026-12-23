import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { redact } from './secrets.mjs';

const tables = { decision: 'decisions', correction: 'corrections', verification: 'verifications', failure: 'failures', pending: 'pending' };

export function sanitizeRecord(input) {
  const data = { ...input };
  const kinds = new Set();
  for (const field of ['text', 'quote', 'scope', 'ref', 'command', 'notify']) {
    if (typeof data[field] !== 'string') continue;
    const shortened = data[field].replace(/(?<![A-Za-z0-9_])gh[pousr]_[A-Za-z0-9]{35}(?![A-Za-z0-9])/g, () => {
      kinds.add('github-token');
      return '[REDACTED:github-token]';
    });
    const result = redact(shortened);
    if (result.rejected) {
      const error = new Error('비밀값처럼 보이는 문자열 때문에 기록하지 않았습니다 (high-entropy).');
      error.code = 'high-entropy';
      throw error;
    }
    data[field] = result.text;
    for (const kind of result.kinds) kinds.add(kind);
  }
  return { data, kinds: [...kinds].sort() };
}

function validPath(value) {
  if (typeof value !== 'string' || !value.trim()) throw new Error('DB 경로를 지정해 주세요.');
  if (/^(?:\\\\|\/\/)/.test(value)) throw new Error('UNC 경로는 사용할 수 없습니다.');
  if (!path.isAbsolute(value)) throw new Error('DB 경로는 절대 경로여야 합니다.');
  return path.resolve(value);
}

export function resolveDbPath({ env = {}, project = 'default', db } = {}) {
  if (typeof project !== 'string' || !/^[A-Za-z0-9._-]+$/.test(project) || project === '.' || project === '..') {
    throw new Error('프로젝트 이름이 올바르지 않습니다.');
  }
  const selected = db || env.DM_DB;
  if (selected) return validPath(selected);
  // 기본 위치는 다른 dotskills 기능과 같다: ${DOTSKILLS_HOME:-~/.dotskills}/decision-memory/<project>.db (모든 PC·모든 프로젝트).
  const home = env.DOTSKILLS_HOME ? validPath(env.DOTSKILLS_HOME) : path.join(env.HOME || env.USERPROFILE || os.homedir(), '.dotskills');
  return validPath(path.join(home, 'decision-memory', `${project}.db`));
}

function required(value, label) {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${label}을 입력해 주세요.`);
  return value;
}

function positive(value, label) {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 1) throw new Error(`${label}은 양의 정수여야 합니다.`);
  return n;
}

export function validateSearch(query, { limit, kind } = {}) {
  required(query, '검색어');
  const count = limit == null ? 20 : positive(limit, '검색 개수');
  if (kind != null && !Object.hasOwn(tables, kind)) throw new Error('검색 종류가 올바르지 않습니다.');
  return count;
}

export function openStore(dbPath, { readOnly = false } = {}) {
  const target = validPath(dbPath);
  if (!readOnly) fs.mkdirSync(path.dirname(target), { recursive: true });
  const db = new DatabaseSync(target, { readOnly });
  try {
    db.exec(`PRAGMA busy_timeout=${readOnly ? 3000 : 10000}`);
    if (!readOnly) {
    db.exec(`PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS decisions (
        id INTEGER PRIMARY KEY, ts TEXT NOT NULL, text TEXT NOT NULL, quote TEXT, scope TEXT,
        project TEXT, source_agent TEXT CHECK(source_agent IN ('claude','codex','opencode')),
        status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','superseded')),
        supersedes_id INTEGER, superseded_by INTEGER
      );
      CREATE TABLE IF NOT EXISTS corrections (id INTEGER PRIMARY KEY, ts TEXT NOT NULL, text TEXT NOT NULL, quote TEXT, ref TEXT, project TEXT, source_agent TEXT CHECK(source_agent IN ('claude','codex','opencode')));
      CREATE TABLE IF NOT EXISTS verifications (id INTEGER PRIMARY KEY, ts TEXT NOT NULL, text TEXT NOT NULL, quote TEXT, ref TEXT, project TEXT, source_agent TEXT CHECK(source_agent IN ('claude','codex','opencode')));
      CREATE TABLE IF NOT EXISTS failures (id INTEGER PRIMARY KEY, ts TEXT NOT NULL, text TEXT NOT NULL, quote TEXT, ref TEXT, project TEXT, source_agent TEXT CHECK(source_agent IN ('claude','codex','opencode')));
      CREATE TABLE IF NOT EXISTS pending (id INTEGER PRIMARY KEY, ts TEXT NOT NULL, job_id TEXT, command TEXT NOT NULL, pid INTEGER, notify TEXT, text TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','closed')), opened_at TEXT NOT NULL, closed_at TEXT);
      CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(kind UNINDEXED, record_id UNINDEXED, text, quote, scope, ref, tokenize='trigram');`);
      if (!db.prepare('PRAGMA table_info(decisions)').all().some(column => column.name === 'ref')) {
        try { db.exec('ALTER TABLE decisions ADD COLUMN ref TEXT'); }
        catch (error) {
          if (!db.prepare('PRAGMA table_info(decisions)').all().some(column => column.name === 'ref')) throw error;
        }
      }
    }
  } catch (error) { db.close(); throw error; }

  const transaction = (fn) => {
    db.exec('BEGIN IMMEDIATE');
    try { const result = fn(); db.exec('COMMIT'); return result; }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  };

  function insert(kind, data) {
    if (!Object.hasOwn(tables, kind)) throw new Error('기록 종류가 올바르지 않습니다.');
    const sanitized = sanitizeRecord(data);
    data = sanitized.data;
    required(data.text, '내용');
    if (data.source_agent != null && !['claude', 'codex', 'opencode'].includes(data.source_agent)) throw new Error('에이전트가 올바르지 않습니다.');
    const ts = data.ts ?? new Date().toISOString();
    let result;
    if (kind === 'decision') {
      result = db.prepare('INSERT INTO decisions(ts,text,quote,scope,ref,project,source_agent,supersedes_id) VALUES(?,?,?,?,?,?,?,?)')
        .run(ts, data.text, data.quote ?? null, data.scope ?? null, data.ref ?? null, data.project ?? null, data.source_agent ?? null, data.supersedes_id ?? null);
    } else if (kind === 'pending') {
      required(data.command, '명령');
      const pid = data.pid == null ? null : positive(data.pid, 'PID');
      result = db.prepare('INSERT INTO pending(ts,job_id,command,pid,notify,text,opened_at) VALUES(?,?,?,?,?,?,?)')
        .run(ts, data.job_id ?? null, data.command, pid, data.notify ?? null, data.text, ts);
    } else {
      result = db.prepare(`INSERT INTO ${tables[kind]}(ts,text,quote,ref,project,source_agent) VALUES(?,?,?,?,?,?)`)
        .run(ts, data.text, data.quote ?? null, data.ref ?? null, data.project ?? null, data.source_agent ?? null);
    }
    const id = Number(result.lastInsertRowid);
    db.prepare('INSERT INTO memory_fts(kind,record_id,text,quote,scope,ref) VALUES(?,?,?,?,?,?)')
      .run(kind, id, data.text, kind === 'pending' ? null : data.quote ?? null, kind === 'decision' ? data.scope ?? null : null, kind === 'pending' ? null : data.ref ?? null);
    return { id, kind, ...(sanitized.kinds.length ? { redacted: sanitized.kinds } : {}) };
  }

  function search(query, options = {}) {
    const limit = validateSearch(query, options);
    const words = [...new Set((query.match(/[\p{L}\p{N}_]+/gu) ?? []).map(w => w.toLowerCase()))];
    if (!words.length) return [];
    const long = words.filter(w => [...w].length >= 3);
    let matches;
    if (long.length) {
      const expr = long.map(w => `"${w.replaceAll('"', '""')}"`).join(' OR ');
      matches = db.prepare('SELECT kind, record_id, bm25(memory_fts) AS rank FROM memory_fts WHERE memory_fts MATCH ?').all(expr);
    } else {
      const conditions = words.map(() => "(coalesce(text,'') || ' ' || coalesce(quote,'') || ' ' || coalesce(scope,'') || ' ' || coalesce(ref,'') LIKE ? ESCAPE '!')").join(' OR ');
      const patterns = words.map(word => `%${word.replaceAll('!', '!!').replaceAll('%', '!%').replaceAll('_', '!_')}%`);
      matches = db.prepare(`SELECT kind, record_id, 0 AS rank FROM memory_fts WHERE ${conditions}`).all(...patterns);
    }
    const hits = [];
    for (const match of matches) {
      if (options.kind && options.kind !== match.kind) continue;
      const row = db.prepare(`SELECT * FROM ${tables[match.kind]} WHERE id = ?`).get(match.record_id);
      if (!row || (!options.all && (row.status === 'superseded' || row.status === 'closed'))) continue;
      const haystack = [row.text, row.quote, row.scope, row.ref].filter(Boolean).join(' ').toLowerCase();
      const count = words.filter(w => haystack.includes(w)).length;
      const relevance = Math.max(0, -match.rank);
      const score = count + 0.5 * relevance / (1 + relevance);
      hits.push({ kind: match.kind, id: row.id, text: row.text, quote: row.quote ?? null, scope: row.scope ?? null, ref: row.ref ?? null, ts: row.ts, status: row.status ?? null, source_agent: row.source_agent ?? null, supersedes_id: row.supersedes_id ?? null, superseded_by: row.superseded_by ?? null, score });
    }
    return hits.sort((a, b) => b.score - a.score || b.id - a.id).slice(0, limit);
  }

  return {
    add: (kind, data) => transaction(() => insert(kind, data)),
    search,
    enforcementRecords() {
      return db.prepare(`SELECT 'correction' AS kind, id, ts, text FROM corrections
        UNION ALL SELECT 'decision' AS kind, id, ts, text FROM decisions WHERE status = 'active'
        ORDER BY kind, ts DESC, id DESC`).all();
    },
    recentDecisions({ limit } = {}) {
      const sql = "SELECT * FROM decisions WHERE status='active' ORDER BY ts DESC, id DESC";
      return limit == null ? db.prepare(sql).all() : db.prepare(`${sql} LIMIT ?`).all(positive(limit, 'limit'));
    },
    listPending: () => db.prepare("SELECT * FROM pending WHERE status='open' ORDER BY id").all(),
    closePending(id) {
      id = positive(id, '대기 ID');
      const result = db.prepare("UPDATE pending SET status='closed', closed_at=? WHERE id=? AND status='open'").run(new Date().toISOString(), id);
      if (!result.changes) throw new Error('열린 대기 항목이 없습니다.');
      return { id, status: 'closed' };
    },
    supersede(id, data) {
      id = positive(id, '결정 ID');
      return transaction(() => {
        const old = db.prepare("SELECT * FROM decisions WHERE id=? AND status='active'").get(id);
        if (!old) throw new Error('대체할 활성 결정이 없습니다.');
        const result = insert('decision', { ...data, project: old.project, source_agent: old.source_agent, supersedes_id: id });
        db.prepare("UPDATE decisions SET status='superseded', superseded_by=? WHERE id=?").run(result.id, id);
        return result;
      });
    },
    close: () => db.close(),
  };
}
