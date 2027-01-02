import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { GRADES } from './grade.mjs';
import { DmError, t } from './messages.mjs';
import { mostOverlapping } from './overlap.mjs';
import { columnsOf, prepareSchema } from './schema.mjs';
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
      throw new DmError('store.secret', {}, { code: 'high-entropy' });
    }
    data[field] = result.text;
    for (const kind of result.kinds) kinds.add(kind);
  }
  return { data, kinds: [...kinds].sort() };
}

function validPath(value) {
  if (typeof value !== 'string' || !value.trim()) throw new DmError('store.pathMissing');
  if (/^(?:\\\\|\/\/)/.test(value)) throw new DmError('store.pathUnc');
  if (!path.isAbsolute(value)) throw new DmError('store.pathRelative');
  return path.resolve(value);
}

export function resolveDbPath({ env = {}, project = 'default', db } = {}) {
  if (typeof project !== 'string' || !/^[A-Za-z0-9._-]+$/.test(project) || project === '.' || project === '..') {
    throw new DmError('store.project');
  }
  const selected = db || env.DM_DB;
  if (selected) return validPath(selected);
  // 기본 위치는 다른 dotskills 기능과 같다: ${DOTSKILLS_HOME:-~/.dotskills}/decision-memory/<project>.db (모든 PC·모든 프로젝트).
  const home = env.DOTSKILLS_HOME ? validPath(env.DOTSKILLS_HOME) : path.join(env.HOME || env.USERPROFILE || os.homedir(), '.dotskills');
  return validPath(path.join(home, 'decision-memory', `${project}.db`));
}

function required(value, label) {
  if (typeof value !== 'string' || !value.trim()) throw new DmError('store.required', { label });
  return value;
}

function validGrade(value) {
  if (!GRADES.includes(value)) throw new DmError('store.grade', { grades: GRADES.join('·') });
  return value;
}

function positive(value, label) {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 1) throw new DmError('store.positive', { label });
  return n;
}

/** "17"·"#17"·"decision:17" 은 결정, "correction:10" 은 정정을 가리킨다. */
export function parseTarget(value, label = t('label.replaced')) {
  const match = /^(?:(decision|correction):)?#?(\d+)$/.exec(String(value ?? '').trim());
  if (!match) throw new DmError('store.target', { label });
  return { kind: match[1] ?? 'decision', id: positive(match[2], label) };
}

export function validateSearch(query, { limit, kind } = {}) {
  required(query, t('label.query'));
  const count = limit == null ? 20 : positive(limit, t('label.limit'));
  if (kind != null && !Object.hasOwn(tables, kind)) throw new DmError('store.searchKind');
  return count;
}

export function openStore(dbPath, { readOnly = false } = {}) {
  const target = validPath(dbPath);
  if (!readOnly) fs.mkdirSync(path.dirname(target), { recursive: true });
  const db = new DatabaseSync(target, { readOnly });
  let columns;
  try {
    db.exec(`PRAGMA busy_timeout=${readOnly ? 3000 : 10000}`);
    if (!readOnly) {
      db.exec('PRAGMA journal_mode=WAL');
      prepareSchema(db, target);
    }
    // 읽기만 할 때는 열을 더하지 않는다. 옛 DB 의 정정은 모두 활성이고 등급과 스코프가 없다.
    columns = { decisions: columnsOf(db, 'decisions'), corrections: columnsOf(db, 'corrections') };
  } catch (error) { db.close(); throw error; }
  const activeCorrections = columns.corrections.has('status') ? "WHERE status = 'active'" : '';
  const optional = (table, name) => columns[table].has(name) ? name : `NULL AS ${name}`;

  const transaction = (fn) => {
    db.exec('BEGIN IMMEDIATE');
    try { const result = fn(); db.exec('COMMIT'); return result; }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  };

  const insertRule = (table, ts, data) => db.prepare(`INSERT INTO ${table}(ts,text,quote,scope,ref,project,source_agent,supersedes_id,supersedes_kind,grade) VALUES(?,?,?,?,?,?,?,?,?,?)`)
    .run(ts, data.text, data.quote ?? null, data.scope ?? null, data.ref ?? null, data.project ?? null, data.source_agent ?? null, data.replaces?.id ?? null, data.replaces?.kind ?? null, data.grade ?? null);

  function insert(kind, data) {
    if (!Object.hasOwn(tables, kind)) throw new DmError('store.recordKind');
    const sanitized = sanitizeRecord(data);
    data = sanitized.data;
    required(data.text, t('label.text'));
    if (data.grade != null) validGrade(data.grade);
    if (data.source_agent != null && !['claude', 'codex', 'opencode'].includes(data.source_agent)) throw new DmError('store.agent');
    const ts = data.ts ?? new Date().toISOString();
    let result;
    if (kind === 'decision') {
      result = insertRule('decisions', ts, data);
    } else if (kind === 'pending') {
      required(data.command, t('label.command'));
      const pid = data.pid == null ? null : positive(data.pid, 'PID');
      result = db.prepare('INSERT INTO pending(ts,job_id,command,pid,notify,text,opened_at) VALUES(?,?,?,?,?,?,?)')
        .run(ts, data.job_id ?? null, data.command, pid, data.notify ?? null, data.text, ts);
    } else if (kind === 'correction') {
      result = insertRule('corrections', ts, data);
    } else {
      result = db.prepare(`INSERT INTO ${tables[kind]}(ts,text,quote,ref,project,source_agent) VALUES(?,?,?,?,?,?)`)
        .run(ts, data.text, data.quote ?? null, data.ref ?? null, data.project ?? null, data.source_agent ?? null);
    }
    const id = Number(result.lastInsertRowid);
    db.prepare('INSERT INTO memory_fts(kind,record_id,text,quote,scope,ref) VALUES(?,?,?,?,?,?)')
      .run(kind, id, data.text, kind === 'pending' ? null : data.quote ?? null, rules.includes(kind) ? data.scope ?? null : null, kind === 'pending' ? null : data.ref ?? null);
    return { id, kind, ...(sanitized.kinds.length ? { redacted: sanitized.kinds } : {}) };
  }

  const rules = ['decision', 'correction'];
  const row = ({ kind, id }) => db.prepare(`SELECT * FROM ${tables[kind]} WHERE id=?`).get(id);
  function activeRow(target, role) {
    const found = row(target);
    if (found?.status !== 'active') throw new DmError(`store.inactive.${role}`, { kind: t(`kind.${target.kind}`) });
    return found;
  }
  const retire = (old, by) => db.prepare(`UPDATE ${tables[old.kind]} SET status='superseded', superseded_by=?, superseded_by_kind=? WHERE id=?`).run(by.id, by.kind, old.id);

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
      if (options.kinds && !options.kinds.includes(match.kind)) continue;
      const row = db.prepare(`SELECT * FROM ${tables[match.kind]} WHERE id = ?`).get(match.record_id);
      if (!row || (!options.all && (row.status === 'superseded' || row.status === 'closed'))) continue;
      const haystack = [row.text, row.quote, row.scope, row.ref].filter(Boolean).join(' ').toLowerCase();
      const count = words.filter(w => haystack.includes(w)).length;
      const relevance = Math.max(0, -match.rank);
      const score = count + 0.5 * relevance / (1 + relevance);
      hits.push({ kind: match.kind, id: row.id, text: row.text, quote: row.quote ?? null, scope: row.scope ?? null, ref: row.ref ?? null, ts: row.ts, status: row.status ?? null, source_agent: row.source_agent ?? null, supersedes_id: row.supersedes_id ?? null, superseded_by: row.superseded_by ?? null, ...(row.superseded_by_kind === 'correction' && { superseded_by_kind: 'correction' }), score });
    }
    // 점수 차이가 작으면 관련도가 같다고 보고 최신 기록을 앞에 둔다.
    const rank = hit => Math.round(hit.score * 4);
    return hits.sort((a, b) => rank(b) - rank(a) || String(b.ts).localeCompare(String(a.ts)) || b.id - a.id).slice(0, limit);
  }

  return {
    /** replaces 를 주면 그 기록을 같은 트랜잭션에서 비활성화한다. */
    add: (kind, data) => transaction(() => {
      const { replaces } = data;
      if (replaces) {
        if (!rules.includes(kind)) throw new DmError('store.cannotReplace');
        activeRow(replaces, 'replaced');
      }
      const result = insert(kind, data);
      if (replaces) retire(replaces, result);
      return replaces ? { ...result, replaces } : result;
    }),
    /** 이미 있는 두 기록을 잇는다: old 를 by 가 대체한다. */
    link: (old, by) => transaction(() => {
      if (old.kind === by.kind && old.id === by.id) throw new DmError('store.sameRecord');
      activeRow(old, 'replaced');
      if (activeRow(by, 'replacing').supersedes_id == null) db.prepare(`UPDATE ${tables[by.kind]} SET supersedes_id=?, supersedes_kind=? WHERE id=?`).run(old.id, old.kind, by.id);
      retire(old, by);
      return { ...by, replaces: old };
    }),
    /** 이미 있는 기록의 등급을 바꾼다. scope 를 주면 함께 바꾼다. */
    regrade: (target, { grade, scope }) => transaction(() => {
      activeRow(target, 'graded');
      const table = tables[target.kind];
      db.prepare(`UPDATE ${table} SET grade=? WHERE id=?`).run(validGrade(grade), target.id);
      if (scope !== undefined) {
        const { data } = sanitizeRecord({ scope });
        db.prepare(`UPDATE ${table} SET scope=? WHERE id=?`).run(data.scope, target.id);
        db.prepare('UPDATE memory_fts SET scope=? WHERE kind=? AND record_id=?').run(data.scope, target.kind, target.id);
      }
      return { ...target, grade, scope: row(target).scope };
    }),
    /** 번호로 기록 하나를 찾는다. 없으면 null. 옛 DB 의 정정에는 상태가 없고 모두 활성이다. */
    find(target) {
      const found = row(target);
      return found ? { kind: target.kind, id: found.id, ts: found.ts, text: found.text, status: found.status ?? 'active' } : null;
    },
    /** 대체 사슬의 끝. 없는 번호면 null. */
    latest(target) {
      const seen = new Set();
      for (let at = target; ;) {
        const found = row(at), key = `${at.kind}:${at.id}`;
        if (!found) return null;
        if (found.status !== 'superseded' || !found.superseded_by || seen.has(key)) return at;
        seen.add(key);
        at = { kind: found.superseded_by_kind ?? 'decision', id: found.superseded_by };
      }
    },
    /** 같은 일을 말하는 듯한 다른 활성 결정. 자동으로 대체하지 않고 보여 주기만 한다. */
    similarDecisions(text, { except = [], limit = 3 } = {}) {
      const active = db.prepare("SELECT id, ts, text FROM decisions WHERE status='active' ORDER BY ts DESC, id DESC").all().filter(item => !except.includes(item.id));
      return mostOverlapping(text, active, item => item.text, limit);
    },
    file: target,
    /** 결정·정정의 내용·스코프·등급·대체 관계를 모두 담은 값. 결정에서 얻은 답을 캐시할 때는 이 값 하나로 견준다. 건수나 마지막 번호만 보면 중간 기록이 지워진 것을 놓친다. */
    revision() {
      const digest = createHash('sha256');
      for (const kind of rules) {
        const have = columnsOf(db, tables[kind]);
        const shown = ['id', 'ts', 'text', 'scope', 'grade', 'status', 'superseded_by', 'superseded_by_kind'].filter(name => have.has(name)).map(name => `quote(${name})`).join(" || ',' || ");
        const { state } = db.prepare(`SELECT group_concat(state, ';') AS state FROM (SELECT ${shown} AS state FROM ${tables[kind]} ORDER BY id)`).get();
        digest.update(`${kind}:${state ?? ''}\n`);
      }
      return digest.digest('hex');
    },
    lastIds: () => Object.fromEntries(rules.map(kind => [kind, db.prepare(`SELECT coalesce(max(id), 0) AS id FROM ${tables[kind]}`).get().id])),
    search,
    enforcementRecords() {
      return db.prepare(`SELECT 'correction' AS kind, id, ts, text, quote, ref, ${optional('corrections', 'scope')}, ${optional('corrections', 'grade')} FROM corrections ${activeCorrections}
        UNION ALL SELECT 'decision' AS kind, id, ts, text, quote, NULL AS ref, scope, ${optional('decisions', 'grade')} FROM decisions WHERE status = 'active'
        ORDER BY kind, ts DESC, id DESC`).all();
    },
    /** 그때부터의 정정을 최신순으로. 같은 일을 또 고쳤는지 보려고 대체된 것도 넣는다. */
    correctionsSince: ts => db.prepare('SELECT id, text FROM corrections WHERE ts >= ? ORDER BY ts DESC, id DESC').all(ts),
    listPending: () => db.prepare("SELECT * FROM pending WHERE status='open' ORDER BY id").all(),
    closePending(id) {
      id = positive(id, t('label.pendingId'));
      const result = db.prepare("UPDATE pending SET status='closed', closed_at=? WHERE id=? AND status='open'").run(new Date().toISOString(), id);
      if (!result.changes) throw new DmError('store.noPending');
      return { id, status: 'closed' };
    },
    supersede(old, data) {
      const target = typeof old === 'object' ? old : parseTarget(old);
      const { project, source_agent } = activeRow(target, 'replaced');
      return this.add('decision', { ...data, project, source_agent, replaces: target });
    },
    close: () => db.close(),
  };
}
