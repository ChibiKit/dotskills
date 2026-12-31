use rusqlite::{params, Connection, Transaction, TransactionBehavior};
use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

const DEFAULT_CHUNK_BYTES: usize = 2048;
const DEFAULT_CHUNK_LINES: usize = 40;
const AUTO_PRUNE_INTERVAL: i64 = 25;
const WAL_AUTO_CHECKPOINT_BYTES: u64 = 4 * 1024 * 1024;
/// 정기 정리 한 번에 파일에서 떼어 내는 빈 쪽 수.
const VACUUM_PAGES: u32 = 200;
const BUSY_TIMEOUT: Duration = Duration::from_millis(2000);
/// WAL 을 비우려고 다른 연결의 읽기를 기다리는 시간. 못 비우면 다음 쓰기가 다시 하므로 훅을 오래 붙잡지 않는다.
const CHECKPOINT_WAIT: Duration = Duration::from_millis(250);

#[derive(Debug, Clone)]
pub struct StoreResult {
    pub run_id: String,
    pub orig_bytes: usize,
    pub orig_lines: usize,
    pub chunk_count: usize,
    /// 이 호출이 저장했고 DB 에 남아 있다. 아니면 `run_id` 로 원문을 찾을 수 없거나 같은 요약이 이미 나갔다.
    pub kept: bool,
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
        PRAGMA auto_vacuum = INCREMENTAL;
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
            replaced INTEGER NOT NULL DEFAULT 0,
            last_used_at INTEGER NOT NULL DEFAULT 0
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
        ",
    )?;
    // `replaced`: 1.39.3 이하는 요약을 덧붙이기만 한 실행도 `saved_bytes`에 적었고 나중에 구분할 수 없으므로,
    // 기존 행은 0으로 두어 절감 통계에서만 뺀다.
    add_runs_column(&conn, "replaced")?;
    add_runs_column(&conn, "last_used_at")?;
    ensure_external_index(&conn)?;
    Ok(conn)
}

fn has_external_index(conn: &Connection) -> rusqlite::Result<bool> {
    conn.prepare("SELECT 1 FROM sqlite_master WHERE name = 'chunks_fts' AND sql LIKE '%content=''chunks''%'")?
        .exists([])
}

/// 색인이 본문을 따로 복사하지 않고 `chunks`를 읽게 한다. 옛 색인은 지우고 `chunks`에서 다시 만들므로 잃는 글이 없다.
/// 열 이름은 옛 엔진의 INSERT와 DELETE가 그대로 돌도록 유지한다.
fn ensure_external_index(conn: &Connection) -> rusqlite::Result<()> {
    if has_external_index(conn)? {
        return Ok(());
    }
    let tx = Transaction::new_unchecked(conn, TransactionBehavior::Immediate)?;
    // 잠금을 기다리는 동안 다른 훅 프로세스가 먼저 옮겼을 수 있다.
    if !has_external_index(&tx)? {
        tx.execute_batch(
            "
            DROP TABLE IF EXISTS chunks_fts;
            CREATE VIRTUAL TABLE chunks_fts USING fts5(
                run_id UNINDEXED,
                chunk_idx UNINDEXED,
                content,
                content='chunks',
                content_rowid='id',
                tokenize='unicode61'
            );
            INSERT INTO chunks_fts(chunks_fts) VALUES ('rebuild');
            ",
        )?;
    }
    tx.commit()
}

/// 옛 엔진이 만든 `runs`에 기본값이 0인 정수 열을 더한다.
fn add_runs_column(conn: &Connection, name: &str) -> rusqlite::Result<()> {
    let exists = || {
        conn.prepare("SELECT 1 FROM pragma_table_info('runs') WHERE name = ?1")?
            .exists([name])
    };
    if exists()? {
        return Ok(());
    }
    match conn.execute_batch(&format!("ALTER TABLE runs ADD COLUMN {name} INTEGER NOT NULL DEFAULT 0")) {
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

/// 도구 호출 하나의 같은 결과면 언제나 같은 번호. 훅이 두 곳에 등록돼 함께 돌아도 한 번만 저장된다.
pub fn call_run_id(session_id: &str, tool_use_id: &str, text: &str) -> String {
    let mut hasher = Sha256::new();
    for part in [session_id, tool_use_id, text] {
        hasher.update(part.len().to_le_bytes());
        hasher.update(part.as_bytes());
    }
    run_id_of(hasher)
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
    run_id_of(hasher)
}

fn run_id_of(hasher: Sha256) -> String {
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
    // 원문만으로 상한을 넘으면 담을 수 없다. 자리를 만들려고 다른 실행을 지우지는 않지만, DB 가 이미 상한을 넘었으면 줄인다.
    if raw_output.len() as u64 >= super::resolve_max_db_bytes() {
        if db_path.exists() {
            maybe_maintain(&open_db(db_path)?, db_path, now_epoch_secs(), max_age_hours);
        }
        return Ok(StoreResult {
            run_id: run_id.to_string(),
            orig_bytes: raw_output.len(),
            orig_lines: raw_output.lines().count().max(1),
            chunk_count: 0,
            kept: false,
        });
    }
    let mut conn = open_db(db_path)?;
    let now = now_epoch_secs();
    let run_id = run_id.to_string();
    let orig_bytes = raw_output.len();
    let orig_lines = raw_output.lines().count().max(1);
    let chunks = chunk_text(raw_output);
    let chunk_count = chunks.len();

    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let added = tx.execute(
        "INSERT OR IGNORE INTO runs (run_id, created_at, host, tool_name, command_or_target, cwd, session_id, orig_bytes, orig_lines, saved_bytes, chunk_count, replaced)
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

    if added > 0 {
        let mut stmt_chunk = tx.prepare(
            "INSERT INTO chunks (run_id, chunk_idx, line_start, line_end, content) VALUES (?1, ?2, ?3, ?4, ?5)",
        )?;
        let mut stmt_fts = tx.prepare(
            "INSERT INTO chunks_fts (rowid, run_id, chunk_idx, content) VALUES (?1, ?2, ?3, ?4)",
        )?;
        for (idx, (ls, le, content)) in chunks.iter().enumerate() {
            stmt_chunk.execute(params![run_id, idx as i64, *ls, *le, content])?;
            stmt_fts.execute(params![tx.last_insert_rowid(), run_id, idx as i64, content])?;
        }
    }
    tx.commit()?;

    maybe_maintain(&conn, db_path, now, max_age_hours);
    let kept = added > 0 && conn.prepare("SELECT 1 FROM runs WHERE run_id = ?1")?.exists([&run_id])?;

    Ok(StoreResult {
        run_id,
        orig_bytes,
        orig_lines,
        chunk_count,
        kept,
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

    let max_db_bytes = super::resolve_max_db_bytes();

    if (run_count > 0 && run_count % AUTO_PRUNE_INTERVAL == 0)
        || wal_size > WAL_AUTO_CHECKPOINT_BYTES
        || Pages::read(conn).is_ok_and(|pages| pages.file_bytes() > max_db_bytes)
        // 읽는 연결이 막아 쪽수만 줄고 파일은 그대로일 수 있다.
        || db_path.metadata().is_ok_and(|file| file.len() > max_db_bytes)
    {
        let _ = delete_older_than(conn, now - max_age_hours.max(1) * 3600);
        let _ = shrink_to(conn, max_db_bytes);
        let _ = checkpoint(conn);
    }
}

/// WAL 을 파일에 옮기고 비운다. 이때 줄어든 쪽수만큼 파일도 짧아진다. 읽는 연결이 있으면 일부만 하고 넘어간다.
fn checkpoint(conn: &Connection) -> rusqlite::Result<()> {
    conn.busy_timeout(CHECKPOINT_WAIT)?;
    let done = conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
    conn.busy_timeout(BUSY_TIMEOUT)?;
    done
}

struct Pages {
    size: u64,
    total: u64,
    free: u64,
}

impl Pages {
    fn read(conn: &Connection) -> rusqlite::Result<Self> {
        let pragma = |name: &str| {
            conn.query_row(&format!("PRAGMA {name}"), [], |r| r.get::<_, i64>(0))
                .map(|n| n as u64)
        };
        Ok(Self {
            size: pragma("page_size")?,
            total: pragma("page_count")?,
            free: pragma("freelist_count")?,
        })
    }

    fn file_bytes(&self) -> u64 {
        self.total * self.size
    }

    fn live_bytes(&self) -> u64 {
        (self.total - self.free) * self.size
    }
}

/// 나이와 크기 상한을 지금 적용하고 WAL을 비운다.
pub fn enforce_limits(conn: &Connection, max_age_hours: i64, max_db_bytes: u64) -> rusqlite::Result<()> {
    delete_older_than(conn, now_epoch_secs() - max_age_hours.max(1) * 3600)?;
    shrink_to(conn, max_db_bytes)?;
    checkpoint(conn)
}

/// 파일이 상한을 넘으면 상한 안에 들 때까지 오래 쓰지 않은 실행을 지우고 빈 쪽을 모두 떼어 낸다. 넘지 않으면 조금만 떼어 낸다.
fn shrink_to(conn: &Connection, max_db_bytes: u64) -> rusqlite::Result<()> {
    if Pages::read(conn)?.file_bytes() <= max_db_bytes {
        return release_free_pages(conn, VACUUM_PAGES);
    }
    // 상한의 80%까지 줄여, 상한에 닿은 뒤에도 저장할 때마다 지우지 않게 한다.
    let target = max_db_bytes / 5 * 4;
    // 색인이 차지하는 몫은 글마다 달라 한 번에 맞출 수 없다. 지울 때마다 실제 크기를 다시 잰다.
    loop {
        let live = Pages::read(conn)?.live_bytes();
        if live <= target || drop_oldest(conn, target as f64 / live as f64)? == 0 {
            break;
        }
    }
    release_free_pages(conn, 0)?;
    // 가장 새 실행은 요약이 가리키고 있어 80%를 넘어도 남기지만, 혼자 상한을 넘으면 남기지 않는다.
    if Pages::read(conn)?.file_bytes() > max_db_bytes {
        // 어느 실행에도 딸리지 않은 조각이 자리를 차지했을 수도 있으므로 표를 통째로 비운다.
        let tx = conn.unchecked_transaction()?;
        tx.execute_batch("INSERT INTO chunks_fts(chunks_fts) VALUES ('delete-all'); DELETE FROM chunks; DELETE FROM runs;")?;
        tx.commit()?;
        release_free_pages(conn, 0)?;
    }
    Ok(())
}

/// 최근에 쓴 것부터 `share` 만큼만 남긴다. 가장 새 실행은 남기고, 지울 것이 더 있으면 적어도 하나는 지운다. 지운 건수를 돌려준다.
fn drop_oldest(conn: &Connection, share: f64) -> rusqlite::Result<usize> {
    // 원문이 아주 작은 실행도 행과 색인만큼은 차지한다.
    const WEIGHT: &str = "orig_bytes + 128 * (chunk_count + 1)";
    let stored: i64 = conn.query_row(&format!("SELECT COALESCE(SUM({WEIGHT}), 0) FROM runs"), [], |r| r.get(0))?;
    let (deleted, _) = delete_runs(
        conn,
        &format!(
            "SELECT run_id FROM (
                SELECT run_id, SUM({WEIGHT}) OVER recent AS kept, ROW_NUMBER() OVER recent AS place, COUNT(*) OVER () AS total
                FROM runs
                WINDOW recent AS (ORDER BY MAX(created_at, last_used_at) DESC, rowid DESC ROWS UNBOUNDED PRECEDING)
            ) WHERE place > 1 AND (kept > ?1 OR place = total)"
        ),
        (stored as f64 * share) as i64,
    )?;
    if deleted > 0 {
        merge_index(conn)?;
    }
    Ok(deleted)
}

/// 지운 글의 색인은 병합해야 자리가 빈다.
fn merge_index(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute("INSERT INTO chunks_fts(chunks_fts) VALUES ('optimize')", [])?;
    Ok(())
}

/// 빈 쪽을 파일 끝에서 떼어 낸다. `limit`이 0이면 모두 떼어 낸다.
fn release_free_pages(conn: &Connection, limit: u32) -> rusqlite::Result<()> {
    const INCREMENTAL: i64 = 2;
    let mode: i64 = conn.query_row("PRAGMA auto_vacuum", [], |r| r.get(0))?;
    if mode != INCREMENTAL {
        // 옛 DB는 파일을 한 번 다시 써야 방식이 바뀐다.
        return conn.execute_batch("PRAGMA auto_vacuum = INCREMENTAL; VACUUM;");
    }
    // 한 행에 한 쪽씩 비우므로 끝까지 읽어야 한다.
    let mut stmt = conn.prepare(&format!("PRAGMA incremental_vacuum({limit})"))?;
    let mut rows = stmt.query([])?;
    while rows.next()?.is_some() {}
    Ok(())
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
        SELECT c.run_id, c.chunk_idx, c.line_start, c.line_end, r.tool_name, r.command_or_target, r.created_at,
               bm25(chunks_fts) AS score,
               snippet(chunks_fts, 2, '[', ']', '...', 24) AS snip
        FROM chunks_fts f
        JOIN chunks c ON c.id = f.rowid
        JOIN runs r ON r.run_id = c.run_id
        WHERE chunks_fts MATCH ?1 AND (?2 IS NULL OR c.run_id = ?2)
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

    // 찾아본 실행은 상한 정리에서 늦게 지운다. 적지 못해도 검색 결과는 그대로 준다.
    let now = now_epoch_secs();
    for hit in &hits {
        let _ = conn.execute(
            "UPDATE runs SET last_used_at = ?1 WHERE run_id = ?2 AND last_used_at < ?1",
            params![now, hit.run_id],
        );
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
    delete_runs(conn, "SELECT run_id FROM runs WHERE created_at < ?1", cutoff_epoch)
}

/// `selected`는 지울 run_id를 고르는 질의고 `?1`에 `param`을 받는다.
/// 색인은 `chunks`의 본문을 읽어야 지울 수 있으므로 먼저 지운다.
fn delete_runs(conn: &Connection, selected: &str, param: i64) -> rusqlite::Result<(usize, usize)> {
    let tx = conn.unchecked_transaction()?;
    tx.execute(
        &format!("DELETE FROM chunks_fts WHERE rowid IN (SELECT id FROM chunks WHERE run_id IN ({selected}))"),
        [param],
    )?;
    let deleted_chunks = tx.execute(&format!("DELETE FROM chunks WHERE run_id IN ({selected})"), [param])?;
    let deleted_runs = tx.execute(&format!("DELETE FROM runs WHERE run_id IN ({selected})"), [param])?;
    tx.commit()?;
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
    shrink_to(&conn, super::resolve_max_db_bytes())?;
    checkpoint(&conn)?;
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
