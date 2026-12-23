use rusqlite::{params, Connection};
use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

const DEFAULT_CHUNK_BYTES: usize = 2048;
const DEFAULT_CHUNK_LINES: usize = 40;
const AUTO_PRUNE_INTERVAL: i64 = 25;
const WAL_AUTO_CHECKPOINT_BYTES: u64 = 4 * 1024 * 1024;

#[derive(Debug, Clone)]
pub struct StoreResult {
    pub run_id: String,
    pub orig_bytes: usize,
    pub orig_lines: usize,
    pub chunk_count: usize,
}

#[derive(Debug, Clone)]
pub struct SearchHit {
    pub run_id: String,
    pub chunk_idx: i64,
    pub line_start: i64,
    pub line_end: i64,
    pub tool_name: String,
    pub command_or_target: String,
    pub created_at: i64,
    pub score: f64,
    pub snippet: String,
}

#[derive(Debug, Clone)]
pub struct ContextStats {
    pub db_path: String,
    pub total_runs: i64,
    pub total_chunks: i64,
    pub total_orig_bytes: i64,
    pub total_saved_bytes: i64,
    pub est_tokens_saved: i64,
    pub db_bytes: u64,
    pub wal_bytes: u64,
}

#[derive(Debug, Clone)]
pub struct PruneResult {
    pub deleted_runs: usize,
    pub deleted_chunks: usize,
    pub wal_bytes_after: u64,
}

pub fn now_epoch_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

pub fn open_db(db_path: &Path) -> rusqlite::Result<Connection> {
    if let Some(parent) = db_path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let conn = Connection::open(db_path)?;
    conn.execute_batch(
        "
        PRAGMA journal_mode = WAL;
        PRAGMA synchronous = NORMAL;
        PRAGMA busy_timeout = 2000;
        CREATE TABLE IF NOT EXISTS runs (
            run_id TEXT PRIMARY KEY,
            created_at INTEGER NOT NULL,
            host TEXT NOT NULL DEFAULT '',
            tool_name TEXT NOT NULL DEFAULT '',
            command_or_target TEXT NOT NULL DEFAULT '',
            cwd TEXT NOT NULL DEFAULT '',
            session_id TEXT NOT NULL DEFAULT '',
            orig_bytes INTEGER NOT NULL,
            orig_lines INTEGER NOT NULL,
            saved_bytes INTEGER NOT NULL DEFAULT 0,
            chunk_count INTEGER NOT NULL DEFAULT 0,
            replaced INTEGER NOT NULL DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS idx_runs_created_at ON runs(created_at);
        CREATE TABLE IF NOT EXISTS chunks (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            run_id TEXT NOT NULL,
            chunk_idx INTEGER NOT NULL,
            line_start INTEGER NOT NULL,
            line_end INTEGER NOT NULL,
            content TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_chunks_run_id ON chunks(run_id);
        CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(
            run_id UNINDEXED,
            chunk_idx UNINDEXED,
            content,
            tokenize='unicode61'
        );
        ",
    )?;
    add_replaced_column(&conn)?;
    Ok(conn)
}

/// 1.39.3 이하가 만든 DB에 `replaced` 열을 더한다.
///
/// 그때는 요약을 덧붙이기만 한 실행도 `saved_bytes`에 적었고 나중에 구분할 수 없으므로,
/// 기존 행은 0으로 두어 절감 통계에서만 뺀다.
fn add_replaced_column(conn: &Connection) -> rusqlite::Result<()> {
    let exists = || {
        conn.prepare("SELECT 1 FROM pragma_table_info('runs') WHERE name = 'replaced'")?
            .exists([])
    };
    if exists()? {
        return Ok(());
    }
    match conn.execute_batch("ALTER TABLE runs ADD COLUMN replaced INTEGER NOT NULL DEFAULT 0") {
        // 다른 훅 프로세스가 먼저 추가했다.
        Err(_) if exists()? => Ok(()),
        result => result,
    }
}

pub fn chunk_text(text: &str) -> Vec<(i64, i64, String)> {
    let mut chunks = Vec::new();
    let mut buf = String::new();
    let mut start_line: i64 = 1;
    let mut cur_line: i64 = 0;
    let mut lines_in_buf: usize = 0;

    for raw_line in text.split_inclusive('\n') {
        cur_line += 1;
        if !buf.is_empty()
            && (buf.len() + raw_line.len() > DEFAULT_CHUNK_BYTES
                || lines_in_buf >= DEFAULT_CHUNK_LINES)
        {
            chunks.push((start_line, cur_line - 1, std::mem::take(&mut buf)));
            start_line = cur_line;
            lines_in_buf = 0;
        }
        buf.push_str(raw_line);
        lines_in_buf += 1;
    }

    if !buf.is_empty() {
        chunks.push((start_line, cur_line.max(start_line), buf));
    }
    if chunks.is_empty() {
        chunks.push((1, 1, String::new()));
    }
    chunks
}

pub fn new_run_id(tool_name: &str, command_or_target: &str, text: &str) -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let mut hasher = Sha256::new();
    hasher.update(nanos.to_le_bytes());
    hasher.update(tool_name.as_bytes());
    hasher.update(command_or_target.as_bytes());
    let sample_end = floor_char_boundary(text, 512);
    hasher.update(&text.as_bytes()[..sample_end]);
    hasher.update(text.len().to_le_bytes());
    let digest = hasher.finalize();
    format!(
        "r_{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",
        digest[0], digest[1], digest[2], digest[3], digest[4], digest[5]
    )
}

pub fn floor_char_boundary(s: &str, max_bytes: usize) -> usize {
    if max_bytes >= s.len() {
        return s.len();
    }
    let mut idx = max_bytes;
    while idx > 0 && !s.is_char_boundary(idx) {
        idx -= 1;
    }
    idx
}

/// `saved_bytes`는 출력을 교체해 컨텍스트에서 실제로 줄어든 양이다. 교체하지 않았으면 `None`.
#[allow(clippy::too_many_arguments)]
pub fn store_output(
    db_path: &Path,
    run_id: &str,
    host: &str,
    tool_name: &str,
    command_or_target: &str,
    cwd: &str,
    session_id: &str,
    raw_output: &str,
    saved_bytes: Option<usize>,
    max_age_hours: i64,
) -> rusqlite::Result<StoreResult> {
    let mut conn = open_db(db_path)?;
    let now = now_epoch_secs();
    let run_id = run_id.to_string();
    let orig_bytes = raw_output.len();
    let orig_lines = raw_output.lines().count().max(1);
    let chunks = chunk_text(raw_output);
    let chunk_count = chunks.len();

    let tx = conn.transaction()?;
    tx.execute(
        "INSERT OR REPLACE INTO runs (run_id, created_at, host, tool_name, command_or_target, cwd, session_id, orig_bytes, orig_lines, saved_bytes, chunk_count, replaced)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
        params![
            run_id,
            now,
            host,
            tool_name,
            command_or_target,
            cwd,
            session_id,
            orig_bytes as i64,
            orig_lines as i64,
            saved_bytes.unwrap_or(0) as i64,
            chunk_count as i64,
            saved_bytes.is_some(),
        ],
    )?;

    {
        let mut stmt_chunk = tx.prepare(
            "INSERT INTO chunks (run_id, chunk_idx, line_start, line_end, content) VALUES (?1, ?2, ?3, ?4, ?5)",
        )?;
        let mut stmt_fts = tx.prepare(
            "INSERT INTO chunks_fts (run_id, chunk_idx, content) VALUES (?1, ?2, ?3)",
        )?;
        for (idx, (ls, le, content)) in chunks.iter().enumerate() {
            stmt_chunk.execute(params![run_id, idx as i64, *ls, *le, content])?;
            stmt_fts.execute(params![run_id, idx as i64, content])?;
        }
    }
    tx.commit()?;

    maybe_maintain(&conn, db_path, now, max_age_hours);

    Ok(StoreResult {
        run_id,
        orig_bytes,
        orig_lines,
        chunk_count,
    })
}

fn maybe_maintain(conn: &Connection, db_path: &Path, now: i64, max_age_hours: i64) {
    let run_count: i64 = conn
        .query_row("SELECT COUNT(*) FROM runs", [], |r| r.get(0))
        .unwrap_or(0);
    let wal_size = wal_file_path(db_path)
        .metadata()
        .map(|m| m.len())
        .unwrap_or(0);

    if (run_count > 0 && run_count % AUTO_PRUNE_INTERVAL == 0) || wal_size > WAL_AUTO_CHECKPOINT_BYTES {
        let cutoff = now - max_age_hours.max(1) * 3600;
        let _ = delete_older_than(conn, cutoff);
        let _ = conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
    }
}

fn sanitize_fts_query(raw: &str) -> String {
    let tokens: Vec<String> = raw
        .split_whitespace()
        .filter_map(|tok| {
            let cleaned = tok.replace('"', "");
            if cleaned.is_empty() {
                None
            } else {
                Some(format!("\"{}\"", cleaned))
            }
        })
        .collect();
    if tokens.is_empty() {
        String::new()
    } else {
        tokens.join(" OR ")
    }
}

pub fn search(
    db_path: &Path,
    query: &str,
    run_id: Option<&str>,
    limit: usize,
) -> rusqlite::Result<Vec<SearchHit>> {
    if !db_path.exists() {
        return Ok(Vec::new());
    }
    let conn = open_db(db_path)?;
    let fts_q = sanitize_fts_query(query);
    if fts_q.is_empty() {
        return Ok(Vec::new());
    }
    let lim = limit.clamp(1, 50) as i64;

    let mut hits = Vec::new();
    let sql_with_run = "
        SELECT f.run_id, f.chunk_idx, c.line_start, c.line_end, r.tool_name, r.command_or_target, r.created_at,
               bm25(chunks_fts) AS score,
               snippet(chunks_fts, 2, '[', ']', '...', 24) AS snip
        FROM chunks_fts f
        JOIN chunks c ON c.run_id = f.run_id AND c.chunk_idx = f.chunk_idx
        JOIN runs r ON r.run_id = f.run_id
        WHERE chunks_fts MATCH ?1 AND (?2 IS NULL OR f.run_id = ?2)
        ORDER BY score ASC
        LIMIT ?3
    ";

    let mut stmt = conn.prepare(sql_with_run)?;
    let rows = stmt.query_map(params![fts_q, run_id, lim], |row| {
        Ok(SearchHit {
            run_id: row.get(0)?,
            chunk_idx: row.get(1)?,
            line_start: row.get(2)?,
            line_end: row.get(3)?,
            tool_name: row.get(4)?,
            command_or_target: row.get(5)?,
            created_at: row.get(6)?,
            score: row.get(7)?,
            snippet: row.get(8)?,
        })
    })?;
    for hit in rows.flatten() {
        hits.push(hit);
    }

    // FTS5 unicode61 토크나이저가 부분 문자열을 못 잡을 경우 LIKE 폴백
    if hits.is_empty() {
        let pattern = format!("%{}%", query.trim());
        let mut like_stmt = conn.prepare(
            "
            SELECT c.run_id, c.chunk_idx, c.line_start, c.line_end, r.tool_name, r.command_or_target, r.created_at,
                   c.content
            FROM chunks c
            JOIN runs r ON r.run_id = c.run_id
            WHERE c.content LIKE ?1 AND (?2 IS NULL OR c.run_id = ?2)
            ORDER BY r.created_at DESC, c.chunk_idx ASC
            LIMIT ?3
            ",
        )?;
        let like_rows = like_stmt.query_map(params![pattern, run_id, lim], |row| {
            let content: String = row.get(7)?;
            let end = floor_char_boundary(&content, 300);
            Ok(SearchHit {
                run_id: row.get(0)?,
                chunk_idx: row.get(1)?,
                line_start: row.get(2)?,
                line_end: row.get(3)?,
                tool_name: row.get(4)?,
                command_or_target: row.get(5)?,
                created_at: row.get(6)?,
                score: 0.0,
                snippet: content[..end].to_string(),
            })
        })?;
        for hit in like_rows.flatten() {
            hits.push(hit);
        }
    }

    Ok(hits)
}

pub fn stats(db_path: &Path) -> rusqlite::Result<ContextStats> {
    let db_str = db_path.display().to_string();
    if !db_path.exists() {
        return Ok(ContextStats {
            db_path: db_str,
            total_runs: 0,
            total_chunks: 0,
            total_orig_bytes: 0,
            total_saved_bytes: 0,
            est_tokens_saved: 0,
            db_bytes: 0,
            wal_bytes: 0,
        });
    }
    let conn = open_db(db_path)?;
    let (total_runs, total_orig_bytes, total_saved_bytes): (i64, i64, i64) = conn.query_row(
        "SELECT COUNT(*), COALESCE(SUM(orig_bytes), 0), COALESCE(SUM(CASE WHEN replaced = 1 THEN saved_bytes END), 0) FROM runs",
        [],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )?;
    let total_chunks: i64 = conn.query_row("SELECT COUNT(*) FROM chunks", [], |r| r.get(0))?;
    let db_bytes = db_path.metadata().map(|m| m.len()).unwrap_or(0);
    let wal_bytes = wal_file_path(db_path).metadata().map(|m| m.len()).unwrap_or(0);
    Ok(ContextStats {
        db_path: db_str,
        total_runs,
        total_chunks,
        total_orig_bytes,
        total_saved_bytes,
        est_tokens_saved: total_saved_bytes / 4,
        db_bytes,
        wal_bytes,
    })
}

fn delete_older_than(conn: &Connection, cutoff_epoch: i64) -> rusqlite::Result<(usize, usize)> {
    let deleted_fts = conn.execute(
        "DELETE FROM chunks_fts WHERE run_id IN (SELECT run_id FROM runs WHERE created_at < ?1)",
        params![cutoff_epoch],
    )?;
    let deleted_chunks = conn.execute(
        "DELETE FROM chunks WHERE run_id IN (SELECT run_id FROM runs WHERE created_at < ?1)",
        params![cutoff_epoch],
    )?;
    let deleted_runs = conn.execute(
        "DELETE FROM runs WHERE created_at < ?1",
        params![cutoff_epoch],
    )?;
    let _ = deleted_fts;
    Ok((deleted_runs, deleted_chunks))
}

pub fn prune(db_path: &Path, max_age_hours: i64) -> rusqlite::Result<PruneResult> {
    prune_at(db_path, max_age_hours, now_epoch_secs())
}

pub fn prune_at(db_path: &Path, max_age_hours: i64, now_secs: i64) -> rusqlite::Result<PruneResult> {
    if !db_path.exists() {
        return Ok(PruneResult {
            deleted_runs: 0,
            deleted_chunks: 0,
            wal_bytes_after: 0,
        });
    }
    let conn = open_db(db_path)?;
    let cutoff = now_secs - max_age_hours.max(0) * 3600;
    let (deleted_runs, deleted_chunks) = delete_older_than(&conn, cutoff)?;
    conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);")?;
    let wal_bytes_after = wal_file_path(db_path).metadata().map(|m| m.len()).unwrap_or(0);
    Ok(PruneResult {
        deleted_runs,
        deleted_chunks,
        wal_bytes_after,
    })
}

fn wal_file_path(db_path: &Path) -> PathBuf {
    let mut s = db_path.as_os_str().to_os_string();
    s.push("-wal");
    PathBuf::from(s)
}
