/**
 * 표를 만들고, 옛 DB 에는 없는 열만 더한다. 열을 지우거나 바꾸지 않으므로 옛 CLI 도 같은 DB 를 계속 읽고 쓴다.
 * 기록이 든 DB 를 바꾸기 전에는 같은 폴더에 사본을 남긴다: <이름>.db.before-replaces.bak(대체 관계), <이름>.db.before-grade.bak(등급).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import { GRADES } from './grade.mjs';
import { DmError } from './messages.mjs';

const AGENT = "TEXT CHECK(source_agent IN ('claude','codex','opencode'))";
const STATUS = "TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','superseded'))";
const GRADE = `TEXT CHECK(grade IN (${GRADES.map(grade => `'${grade}'`).join(',')}))`;
const note = table => `CREATE TABLE IF NOT EXISTS ${table} (id INTEGER PRIMARY KEY, ts TEXT NOT NULL, text TEXT NOT NULL, quote TEXT, ref TEXT, project TEXT, source_agent ${AGENT});`;
const CREATE = `CREATE TABLE IF NOT EXISTS decisions (
    id INTEGER PRIMARY KEY, ts TEXT NOT NULL, text TEXT NOT NULL, quote TEXT, scope TEXT,
    project TEXT, source_agent ${AGENT}, status ${STATUS}, supersedes_id INTEGER, superseded_by INTEGER
  );
  ${['corrections', 'verifications', 'failures'].map(note).join('\n  ')}
  CREATE TABLE IF NOT EXISTS pending (id INTEGER PRIMARY KEY, ts TEXT NOT NULL, job_id TEXT, command TEXT NOT NULL, pid INTEGER, notify TEXT, text TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','closed')), opened_at TEXT NOT NULL, closed_at TEXT);
  CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(kind UNINDEXED, record_id UNINDEXED, text, quote, scope, ref, tokenize='trigram');`;
/** 처음 판 뒤에 더한 열. *_kind 는 그 번호가 결정(decision)인지 정정(correction)인지다. 비어 있으면 결정이다. */
const ADDED = {
  decisions: { ref: 'TEXT', supersedes_kind: 'TEXT', superseded_by_kind: 'TEXT', grade: GRADE },
  corrections: { status: STATUS, supersedes_id: 'INTEGER', supersedes_kind: 'TEXT', superseded_by: 'INTEGER', superseded_by_kind: 'TEXT', scope: 'TEXT', grade: GRADE },
};

export const columnsOf = (db, table) => new Set(db.prepare(`PRAGMA table_info(${table})`).all().map(column => column.name));
const missing = db => Object.entries(ADDED).flatMap(([table, columns]) => {
  const have = columnsOf(db, table);
  return Object.entries(columns).filter(([name]) => !have.has(name)).map(([name, type]) => `ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
});

function keepCopy(db, file) {
  const copy = `${file}.before-${columnsOf(db, 'corrections').has('superseded_by') ? 'grade' : 'replaces'}.bak`;
  if (fs.existsSync(copy)) return;
  const temp = `${copy}.${crypto.randomUUID()}.tmp`;
  try {
    db.prepare('VACUUM INTO ?').run(temp);
    // 이미 있으면 실패하는 방식으로 놓는다. 함께 연 다른 프로세스가 먼저 만든 사본을, 이관된 뒤의 내용으로 덮지 않는다.
    try { fs.linkSync(temp, copy); } catch (error) {
      if (error.code === 'EEXIST') return;
      fs.copyFileSync(temp, copy, fs.constants.COPYFILE_EXCL); // 하드 링크가 없는 파일 시스템
    }
  } catch (error) {
    if (error.code !== 'EEXIST') throw new DmError('schema.copy', { copy, reason: error.message });
  } finally { fs.rmSync(temp, { force: true }); }
}

export function prepareSchema(db, file) {
  const old = columnsOf(db, 'decisions').size > 0;
  if (old && !missing(db).length) return;
  if (old) keepCopy(db, file);
  // 두 프로세스가 함께 열어도 한 번만 더하도록, 잠근 뒤에 다시 본다.
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(CREATE);
    for (const sql of missing(db)) db.exec(sql);
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}
