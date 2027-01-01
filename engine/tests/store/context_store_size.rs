//! context.db 크기 계약: external-content FTS5, 옛 DB 무손실 이관, 조각 회수, 크기 상한.
use dotskills::context::store;
use rusqlite::{params, Connection};
use std::path::Path;
use tempfile::TempDir;

const MB: u64 = 1024 * 1024;

fn text(tag: &str, bytes: usize) -> String {
    let mut body = String::new();
    for i in 0u64.. {
        let line = format!("{tag} line {i} token{:x} value{:x}\n", i * 7919, i * 104_729);
        if body.len() + line.len() > bytes {
            break;
        }
        body.push_str(&line);
    }
    body
}

fn put(db: &Path, tag: &str, bytes: usize) -> String {
    let body = text(tag, bytes);
    let id = store::new_run_id("Bash", tag, &body);
    store::store_output(db, &id, "claude", "Bash", tag, "", "", &body, Some(1), 48).unwrap();
    id
}

fn number(conn: &Connection, sql: &str) -> i64 {
    conn.query_row(sql, [], |row| row.get(0)).unwrap()
}

/// 색인과 본문이 어긋나면 실패한다.
fn check_index(conn: &Connection) {
    conn.execute("INSERT INTO chunks_fts(chunks_fts, rank) VALUES ('integrity-check', 1)", [])
        .unwrap();
}

/// 이관 전 판이 만들던 DB. 본문을 `chunks` 와 `chunks_fts` 에 두 번 적는다.
fn legacy_db(db: &Path, runs: usize, bytes: usize) {
    let conn = Connection::open(db).unwrap();
    conn.execute_batch(
        "PRAGMA journal_mode = WAL;
        CREATE TABLE runs (
            run_id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, host TEXT NOT NULL DEFAULT '',
            tool_name TEXT NOT NULL DEFAULT '', command_or_target TEXT NOT NULL DEFAULT '',
            cwd TEXT NOT NULL DEFAULT '', session_id TEXT NOT NULL DEFAULT '',
            orig_bytes INTEGER NOT NULL, orig_lines INTEGER NOT NULL,
            saved_bytes INTEGER NOT NULL DEFAULT 0, chunk_count INTEGER NOT NULL DEFAULT 0,
            replaced INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE chunks (
            id INTEGER PRIMARY KEY AUTOINCREMENT, run_id TEXT NOT NULL, chunk_idx INTEGER NOT NULL,
            line_start INTEGER NOT NULL, line_end INTEGER NOT NULL, content TEXT NOT NULL
        );
        CREATE VIRTUAL TABLE chunks_fts USING fts5(
            run_id UNINDEXED, chunk_idx UNINDEXED, content, tokenize='unicode61'
        );
        BEGIN;",
    )
    .unwrap();
    for run in 0..runs {
        let (id, body) = (format!("r_{run:04}"), text(&format!("legacy{run}"), bytes));
        conn.execute(
            "INSERT INTO runs (run_id, created_at, orig_bytes, orig_lines) VALUES (?1, ?2, ?3, 1)",
            params![id, store::now_epoch_secs() - (runs - run) as i64, body.len() as i64],
        )
        .unwrap();
        for (idx, (start, end, content)) in store::chunk_text(&body).into_iter().enumerate() {
            conn.execute(
                "INSERT INTO chunks (run_id, chunk_idx, line_start, line_end, content) VALUES (?1, ?2, ?3, ?4, ?5)",
                params![id, idx as i64, start, end, content],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO chunks_fts (run_id, chunk_idx, content) VALUES (?1, ?2, ?3)",
                params![id, idx as i64, content],
            )
            .unwrap();
        }
    }
    conn.execute_batch("COMMIT; PRAGMA wal_checkpoint(TRUNCATE);").unwrap();
}

#[test]
fn new_db_indexes_chunks_without_a_second_copy() {
    let dir = TempDir::new().unwrap();
    let db = dir.path().join("context.db");
    put(&db, "fresh", 64 * 1024);
    let conn = store::open_db(&db).unwrap();
    assert_eq!(number(&conn, "SELECT count(*) FROM sqlite_master WHERE name = 'chunks_fts_content'"), 0);
    assert_eq!(number(&conn, "PRAGMA auto_vacuum"), 2, "INCREMENTAL");
    check_index(&conn);
}

#[test]
fn legacy_db_migrates_without_losing_rows_or_hits() {
    let dir = TempDir::new().unwrap();
    let db = dir.path().join("context.db");
    legacy_db(&db, 40, 40 * 1024);
    let rows = |conn: &Connection| -> Vec<(i64, String, i64, String)> {
        conn.prepare("SELECT id, run_id, chunk_idx, content FROM chunks ORDER BY id")
            .unwrap()
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
            .unwrap()
            .map(Result::unwrap)
            .collect()
    };
    let before = rows(&Connection::open(&db).unwrap());

    let conn = store::open_db(&db).unwrap();
    assert_eq!(number(&conn, "SELECT count(*) FROM runs"), 40);
    assert!(before == rows(&conn), "원문이 한 글자도 바뀌지 않는다");
    assert_eq!(number(&conn, "SELECT count(*) FROM sqlite_master WHERE name = 'chunks_fts_content'"), 0);
    check_index(&conn);
    for run in [0, 17, 39] {
        let hits = store::search(&db, &format!("legacy{run}"), None, 50).unwrap();
        let id = format!("r_{run:04}");
        assert!(!hits.is_empty() && hits.iter().all(|hit| hit.run_id == id), "run {run}");
    }
}

#[test]
fn the_cap_drops_the_least_recently_used_runs_and_shrinks_the_file() {
    let dir = TempDir::new().unwrap();
    let db = dir.path().join("context.db");
    let ids: Vec<_> = (0..12).map(|i| put(&db, &format!("run{i}x"), 512 * 1024)).collect();
    let conn = store::open_db(&db).unwrap();
    for (age, id) in ids.iter().rev().enumerate() {
        conn.execute(
            "UPDATE runs SET created_at = created_at - ?1 - 10 WHERE run_id = ?2",
            params![age as i64, id],
        )
        .unwrap();
    }
    // 가장 오래됐지만 방금 찾아본 실행은 남아야 한다.
    assert!(!store::search(&db, "run0x", None, 1).unwrap().is_empty());
    store::enforce_limits(&conn, 48, 4 * MB).unwrap();
    check_index(&conn);
    drop(conn);

    let stats = store::stats(&db).unwrap();
    assert!(stats.db_bytes <= 4 * MB, "{} bytes", stats.db_bytes);
    assert!(stats.total_runs >= 3, "필요한 만큼만 지운다: {}", stats.total_runs);
    let kept = |id: &String| !store::search(&db, "line", Some(id), 1).unwrap().is_empty();
    assert!(kept(&ids[0]), "최근에 찾아본 실행");
    assert!(!kept(&ids[1]) && !kept(&ids[2]), "오래 쓰지 않은 실행부터 지운다");
    assert!(kept(&ids[11]), "가장 새 실행");
}

/// 원문 크기만으로는 DB 크기를 알 수 없다. 아주 작은 실행이 많거나 낱말이 모두 다르면 색인과 행이 원문보다 커진다.
#[test]
fn the_cap_holds_for_mixed_data() {
    let cap = 2 * MB;
    let dir = TempDir::new().unwrap();
    let db = dir.path().join("context.db");
    let conn = store::open_db(&db).unwrap();
    let mut seed = 1u64;
    let mut word = || {
        seed = seed.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
        format!("{:x}", seed >> 8)
    };
    conn.execute_batch("BEGIN").unwrap();
    let add = |run: usize, bytes_on_record: usize, body: &str| {
        let id = format!("r_{run:05}");
        conn.execute(
            "INSERT INTO runs (run_id, created_at, orig_bytes, orig_lines) VALUES (?1, ?2, ?3, 1)",
            params![id, store::now_epoch_secs() - 20_000 + run as i64, bytes_on_record as i64],
        )
        .unwrap();
        for (idx, (start, end, content)) in store::chunk_text(body).into_iter().enumerate() {
            conn.execute(
                "INSERT INTO chunks (run_id, chunk_idx, line_start, line_end, content) VALUES (?1, ?2, ?3, ?4, ?5)",
                params![id, idx as i64, start, end, content],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO chunks_fts (rowid, run_id, chunk_idx, content) VALUES (?1, ?2, ?3, ?4)",
                params![conn.last_insert_rowid(), id, idx as i64, content],
            )
            .unwrap();
        }
    };
    // 오래된 쪽은 잘 눌리는 큰 글, 새 쪽은 색인이 원문보다 커지는 글과 한 줄짜리 실행.
    for run in 0..4 {
        let body = "same words again and again\n".repeat(20_000);
        add(run, body.len(), &body);
    }
    for run in 4..40 {
        let body: String = (0..3_000).map(|_| word() + "\n").collect();
        add(run, body.len(), &body);
    }
    for run in 40..4_000 {
        add(run, 0, &word());
    }
    conn.execute_batch("COMMIT").unwrap();
    store::enforce_limits(&conn, 48, cap).unwrap();
    check_index(&conn);
    drop(conn);
    let stats = store::stats(&db).unwrap();
    assert!(stats.db_bytes <= cap, "{} > {cap}", stats.db_bytes);
    assert!(stats.db_bytes > cap / 4 && stats.total_runs > 1, "필요한 만큼만 지운다: {stats:?}");
    assert!(!store::search(&db, "same", Some("r_00000"), 1).unwrap().iter().any(|hit| hit.run_id == "r_00000"), "오래된 것부터");
}

/// 실행 기록 없이 남은 조각만으로 상한을 넘어도 줄인다.
#[test]
fn the_cap_holds_when_chunks_lost_their_run() {
    let dir = TempDir::new().unwrap();
    let db = dir.path().join("context.db");
    put(&db, "orphan", 3 * MB as usize);
    let conn = store::open_db(&db).unwrap();
    conn.execute("DELETE FROM runs", []).unwrap();
    store::enforce_limits(&conn, 48, MB).unwrap();
    check_index(&conn);
    drop(conn);
    assert!(store::stats(&db).unwrap().db_bytes <= MB);
}

const CAP: u64 = 20 * MB;

fn file_bytes(db: &Path) -> u64 {
    db.metadata().unwrap().len()
}

/// 저장하지 않는 큰 결과가 와도, 이미 상한을 넘은 옛 DB 는 그 자리에서 줄인다.
#[test]
fn an_oversized_db_shrinks_even_when_the_new_result_is_rejected() {
    let dir = TempDir::new().unwrap();
    let db = dir.path().join("context.db");
    legacy_db(&db, 80, 128 * 1024);
    assert!(file_bytes(&db) > 26 * MB, "{}", file_bytes(&db));
    let body = "x".repeat(CAP as usize + 1);
    let result = store::store_output(&db, "r_big", "claude", "Bash", "big", "", "", &body, Some(1), 48).unwrap();
    assert!(!result.kept);
    assert!(file_bytes(&db) <= CAP, "{}", file_bytes(&db));
    let stats = store::stats(&db).unwrap();
    assert!(stats.total_runs > 10, "필요한 만큼만 지운다: {}", stats.total_runs);
    assert!(!store::search(&db, "legacy79", None, 1).unwrap().is_empty(), "최근 실행은 남는다");
}

/// 읽는 쪽이 파일 축소를 막는 동안에도 쓰는 쪽수는 상한 안이고, 읽기가 끝난 뒤 첫 쓰기나 정리가 파일을 줄인다.
#[test]
fn a_reader_only_delays_the_physical_shrink() {
    for rejected in [false, true] {
        for prune in [false, true] {
            let dir = TempDir::new().unwrap();
            let db = dir.path().join("context.db");
            legacy_db(&db, 80, 128 * 1024);
            // 읽는 연결은 끝까지 열어 둔다. 마지막 연결이 닫히며 저절로 줄어드는 것을 세지 않기 위해서다.
            let reader = Connection::open(&db).unwrap();
            reader.execute_batch("BEGIN").unwrap();
            assert_eq!(number(&reader, "SELECT count(*) FROM runs"), 80);
            if rejected {
                let body = "x".repeat(CAP as usize + 1);
                store::store_output(&db, "r_big", "claude", "Bash", "big", "", "", &body, Some(1), 48).unwrap();
            } else {
                put(&db, "during", 16 * 1024);
            }
            {
                let conn = store::open_db(&db).unwrap();
                let logical = number(&conn, "PRAGMA page_count") * number(&conn, "PRAGMA page_size");
                assert!(logical as u64 <= CAP, "rejected={rejected}: {logical}");
            }
            assert_eq!(number(&reader, "SELECT count(*) FROM runs"), 80, "읽는 쪽은 시작할 때의 내용을 본다");
            assert!(file_bytes(&db) > CAP, "읽는 동안에는 줄일 수 없다");
            // WAL 이 작아도 실제 파일 크기를 보고 줄여야 한다.
            reader.execute_batch("COMMIT").unwrap();
            if prune {
                store::prune(&db, 48).unwrap();
            } else {
                put(&db, "after", 16 * 1024);
            }
            assert!(file_bytes(&db) <= CAP, "rejected={rejected} prune={prune}: {}", file_bytes(&db));
            check_index(&store::open_db(&db).unwrap());
        }
    }
}

/// `context prune` 도 나이만 보지 않고 상한을 지킨다.
#[test]
fn prune_applies_the_cap() {
    let dir = TempDir::new().unwrap();
    let db = dir.path().join("context.db");
    legacy_db(&db, 80, 128 * 1024);
    store::prune(&db, 48).unwrap();
    assert!(file_bytes(&db) <= CAP, "{}", file_bytes(&db));
}

/// 혼자 상한을 넘는 결과는 담아 둘 수 없다. 원문을 찾을 길이 없는 요약으로 바꾸지 않고, 있던 실행도 지우지 않는다.
#[test]
fn a_result_larger_than_the_cap_is_left_alone() {
    let dir = TempDir::new().unwrap();
    let db = dir.path().join("context.db");
    let small = put(&db, "small", 64 * 1024);
    let hook = |bytes: usize| -> serde_json::Value {
        let payload = serde_json::json!({
            "session_id": "s", "tool_name": "Bash", "tool_input": { "command": "npm test" },
            "tool_response": { "stdout": text("huge", bytes), "stderr": "", "interrupted": false, "isImage": false },
        });
        let mut child = std::process::Command::new(env!("CARGO_BIN_EXE_dotskills"))
            .args(["context", "hook", "--host", "claude"])
            .env("DOTSKILLS_CONTEXT_DB", &db)
            .env("DOTSKILLS_CONTEXT_MAX_DB_BYTES", MB.to_string())
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .spawn()
            .unwrap();
        std::io::Write::write_all(&mut child.stdin.take().unwrap(), payload.to_string().as_bytes()).unwrap();
        serde_json::from_slice(&child.wait_with_output().unwrap().stdout).unwrap()
    };
    let size = || db.metadata().unwrap().len();
    assert_eq!(hook(3 * MB as usize), serde_json::json!({}), "원문을 그대로 둔다");
    assert!(size() <= MB);
    assert!(!store::search(&db, "small", Some(&small), 1).unwrap().is_empty());
    // 원문은 상한보다 작지만 색인까지 더하면 넘는다.
    assert_eq!(hook(MB as usize - 4096), serde_json::json!({}));
    assert!(size() <= MB, "{}", size());
    assert_ne!(hook(200 * 1024), serde_json::json!({}), "담을 수 있으면 요약한다");
    assert!(size() <= MB);
}

/// 판단 도구가 띄운 CLI 안에서는 요약하지도, 담아 두지도 않는다.
#[test]
fn skip_hooks_leaves_the_result_and_the_store_alone() {
    let dir = TempDir::new().unwrap();
    let db = dir.path().join("context.db");
    let run = |skip: &str| {
        let payload = serde_json::json!({
            "session_id": "s", "tool_name": "Bash", "tool_input": { "command": "npm test" },
            "tool_response": { "stdout": text("big", 200 * 1024), "stderr": "", "interrupted": false, "isImage": false },
        });
        let mut child = std::process::Command::new(env!("CARGO_BIN_EXE_dotskills"))
            .args(["context", "hook", "--host", "claude"])
            .env("DOTSKILLS_CONTEXT_DB", &db)
            .env("DOTSKILLS_SKIP_HOOKS", skip)
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .spawn()
            .unwrap();
        std::io::Write::write_all(&mut child.stdin.take().unwrap(), payload.to_string().as_bytes()).unwrap();
        let out = child.wait_with_output().unwrap();
        assert!(out.status.success());
        serde_json::from_slice::<serde_json::Value>(&out.stdout).unwrap()
    };
    assert_eq!(run("1"), serde_json::json!({}));
    assert!(!db.exists(), "건너뛴 훅은 저장소를 만들지 않는다");
    assert_ne!(run("0"), serde_json::json!({}), "1 이 아니면 평소대로 요약한다");
}

/// 옛 판 Codex 플러그인의 훅과 설치기가 적은 훅이 함께 돌아도 요약은 한 번만 붙는다.
#[test]
fn codex_summarizes_one_tool_call_once() {
    let dir = TempDir::new().unwrap();
    let db = dir.path().join("context.db");
    let run = |host: &str, call: &str, body: &str| {
        let payload = serde_json::json!({
            "session_id": "s", "tool_use_id": call, "tool_name": "Bash",
            "tool_input": { "command": "npm test" }, "tool_response": body,
        });
        dotskills::context::hook::process_hook(&payload.to_string(), Some(host), &db, 1024, 48)
    };
    let (one, two) = ("line one\n".repeat(400), "line two\n".repeat(400));
    assert_ne!(run("codex", "call_1", &one), serde_json::json!({}));
    assert_eq!(run("codex", "call_1", &one), serde_json::json!({}), "같은 호출의 같은 결과");
    assert_ne!(run("codex", "call_1", &two), serde_json::json!({}), "이어서 나온 다른 결과");
    assert_ne!(run("codex", "call_2", &one), serde_json::json!({}), "같은 명령을 다시 돌린 결과");
    assert_eq!(store::stats(&db).unwrap().total_runs, 3);
}

/// 실측용: cargo test --release --test context_store_size -- --ignored --nocapture
#[test]
#[ignore]
fn measure_an_oversized_legacy_db() {
    let dir = TempDir::new().unwrap();
    let db = dir.path().join("context.db");
    legacy_db(&db, 260, 128 * 1024);
    let size = || db.metadata().unwrap().len() as f64 / 1e6;
    println!("legacy db: {:.1} MB, 260 runs", size());
    let at = std::time::Instant::now();
    let conn = store::open_db(&db).unwrap();
    println!("open + index migration: {:?}", at.elapsed());
    let at = std::time::Instant::now();
    store::enforce_limits(&conn, 48, 20 * MB).unwrap();
    println!("20 MiB cap: {:?}, {:.1} MB, {} runs", at.elapsed(), size(), number(&conn, "SELECT count(*) FROM runs"));
    drop(conn);
    let (mut peak, mut slowest) = (0f64, std::time::Duration::ZERO);
    for i in 0..400 {
        let at = std::time::Instant::now();
        put(&db, &format!("more{i}"), 128 * 1024);
        slowest = slowest.max(at.elapsed());
        peak = peak.max(size());
    }
    let runs = store::stats(&db).unwrap().total_runs;
    println!("400 more runs of 128 KiB: {:.1} MB, peak {peak:.1} MB, {runs} runs, slowest store {slowest:?}", size());
}
