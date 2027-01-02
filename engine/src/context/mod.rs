mod command;
pub mod compress;
pub mod hook;
mod shell;
pub mod store;

use serde_json::json;
use std::io::Read;
use std::path::PathBuf;

const DEFAULT_CAP_BYTES: usize = 8192;
const DEFAULT_MAX_AGE_HOURS: i64 = 48;
const DEFAULT_MAX_DB_BYTES: u64 = 20 * 1024 * 1024;

pub fn resolve_context_dir() -> PathBuf {
    if let Ok(dir) = std::env::var("DOTSKILLS_CONTEXT_DIR") {
        let trimmed = dir.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed);
        }
    }
    if let Ok(home) = std::env::var("DOTSKILLS_HOME") {
        let trimmed = home.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed).join("state").join("context");
        }
    }
    let user_home = std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .unwrap_or_else(|_| ".".to_string());
    PathBuf::from(user_home)
        .join(".dotskills")
        .join("state")
        .join("context")
}

pub fn resolve_db_path() -> PathBuf {
    if let Ok(db) = std::env::var("DOTSKILLS_CONTEXT_DB") {
        let trimmed = db.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed);
        }
    }
    resolve_context_dir().join("context.db")
}

pub fn resolve_cap_bytes() -> usize {
    std::env::var("DOTSKILLS_CONTEXT_CAP_BYTES")
        .ok()
        .and_then(|v| v.trim().parse::<usize>().ok())
        .filter(|&n| n > 0)
        .unwrap_or(DEFAULT_CAP_BYTES)
}

pub fn resolve_max_age_hours() -> i64 {
    std::env::var("DOTSKILLS_CONTEXT_MAX_AGE_HOURS")
        .ok()
        .and_then(|v| v.trim().parse::<i64>().ok())
        .filter(|&n| n >= 0)
        .unwrap_or(DEFAULT_MAX_AGE_HOURS)
}

/// `context.db` 파일의 상한. 넘으면 오래 쓰지 않은 실행부터 지운다.
pub fn resolve_max_db_bytes() -> u64 {
    std::env::var("DOTSKILLS_CONTEXT_MAX_DB_BYTES")
        .ok()
        .and_then(|v| v.trim().parse::<u64>().ok())
        .filter(|&n| n > 0)
        .unwrap_or(DEFAULT_MAX_DB_BYTES)
}

fn flag_value(args: &[String], name: &str) -> Option<String> {
    let mut i = 0;
    while i < args.len() {
        if args[i] == name && i + 1 < args.len() {
            return Some(args[i + 1].clone());
        }
        i += 1;
    }
    None
}

fn has_flag(args: &[String], name: &str) -> bool {
    args.iter().any(|a| a == name)
}

fn run_hook(args: &[String]) -> i32 {
    let host_override = flag_value(args, "--host");
    let mut raw = String::new();
    if std::io::stdin().read_to_string(&mut raw).is_err() || crate::hook::skipped() {
        println!("{{}}");
        return 0;
    }
    let db_path = resolve_db_path();
    let cap_bytes = resolve_cap_bytes();
    let max_age_hours = resolve_max_age_hours();
    let out = hook::process_hook(
        &raw,
        host_override.as_deref(),
        &db_path,
        cap_bytes,
        max_age_hours,
    );
    println!("{}", out);
    0
}

fn run_search(args: &[String]) -> i32 {
    let run_id = flag_value(args, "--run");
    let limit = flag_value(args, "--limit")
        .and_then(|v| v.parse::<usize>().ok())
        .unwrap_or(5);
    let as_json = has_flag(args, "--json");

    let mut query_parts = Vec::new();
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--run" | "--limit" => {
                i += 2;
                continue;
            }
            "--json" => {
                i += 1;
                continue;
            }
            s if s.starts_with("--") => {
                i += 1;
                continue;
            }
            s => query_parts.push(s.to_string()),
        }
        i += 1;
    }
    let query = query_parts.join(" ");
    if query.trim().is_empty() {
        eprintln!("사용법: dotskills context search <query> [--run <id>] [--limit <n>] [--json]");
        return 2;
    }

    let db_path = resolve_db_path();
    match store::search(&db_path, &query, run_id.as_deref(), limit) {
        Ok(hits) => {
            if as_json {
                let items: Vec<_> = hits
                    .iter()
                    .map(|h| {
                        json!({
                            "run_id": h.run_id,
                            "chunk_idx": h.chunk_idx,
                            "line_start": h.line_start,
                            "line_end": h.line_end,
                            "tool_name": h.tool_name,
                            "command": h.command_or_target,
                            "score": h.score,
                            "snippet": h.snippet,
                        })
                    })
                    .collect();
                println!("{}", json!({ "query": query, "hits": items }));
            } else if hits.is_empty() {
                println!("검색 결과가 없습니다: {}", query);
            } else {
                for (idx, h) in hits.iter().enumerate() {
                    println!(
                        "[{}] run={} lines={}-{} tool={} score={:.3}",
                        idx + 1,
                        h.run_id,
                        h.line_start,
                        h.line_end,
                        h.tool_name,
                        h.score
                    );
                    if !h.command_or_target.is_empty() {
                        println!("  cmd: {}", h.command_or_target);
                    }
                    println!("  {}", h.snippet.trim());
                }
            }
            0
        }
        Err(e) => {
            eprintln!("error[context-search]: {}", e);
            1
        }
    }
}

fn run_stats(args: &[String]) -> i32 {
    let as_json = has_flag(args, "--json");
    let db_path = resolve_db_path();
    match store::stats(&db_path) {
        Ok(st) => {
            if as_json {
                println!(
                    "{}",
                    json!({
                        "db_path": st.db_path,
                        "total_runs": st.total_runs,
                        "total_chunks": st.total_chunks,
                        "total_orig_bytes": st.total_orig_bytes,
                        "total_saved_bytes": st.total_saved_bytes,
                        "est_tokens_saved": st.est_tokens_saved,
                        "db_bytes": st.db_bytes,
                        "wal_bytes": st.wal_bytes,
                    })
                );
            } else {
                println!("context-mode 통계");
                println!("  DB: {}", st.db_path);
                println!("  저장 실행 수: {} ({} 청크)", st.total_runs, st.total_chunks);
                println!(
                    "  원문/절감 바이트: {}B / {}B (추정 절감 토큰 ~{})",
                    st.total_orig_bytes, st.total_saved_bytes, st.est_tokens_saved
                );
                println!("  DB/WAL 크기: {}B / {}B", st.db_bytes, st.wal_bytes);
            }
            0
        }
        Err(e) => {
            eprintln!("error[context-stats]: {}", e);
            1
        }
    }
}

fn run_prune(args: &[String]) -> i32 {
    let as_json = has_flag(args, "--json");
    let max_age_hours = flag_value(args, "--max-age-hours")
        .and_then(|v| v.parse::<i64>().ok())
        .unwrap_or_else(resolve_max_age_hours);
    let db_path = resolve_db_path();
    match store::prune(&db_path, max_age_hours) {
        Ok(res) => {
            if as_json {
                println!(
                    "{}",
                    json!({
                        "deleted_runs": res.deleted_runs,
                        "deleted_chunks": res.deleted_chunks,
                        "wal_bytes_after": res.wal_bytes_after,
                        "max_age_hours": max_age_hours,
                    })
                );
            } else {
                println!(
                    "정리 완료 ({}시간 초과): {}건 실행 / {}개 청크 삭제, WAL {}B",
                    max_age_hours, res.deleted_runs, res.deleted_chunks, res.wal_bytes_after
                );
            }
            0
        }
        Err(e) => {
            eprintln!("error[context-prune]: {}", e);
            1
        }
    }
}

pub fn run(args: &[String]) -> i32 {
    const USAGE: &str = "사용법: dotskills context <hook|search|stats|prune>";
    match args.first().map(String::as_str) {
        Some("hook") => run_hook(&args[1..]),
        Some("search") => run_search(&args[1..]),
        Some("stats") => run_stats(&args[1..]),
        Some("prune") => run_prune(&args[1..]),
        Some("--help" | "-h" | "help") => {
            println!("{USAGE}");
            0
        }
        _ => {
            eprintln!("{USAGE}");
            2
        }
    }
}
