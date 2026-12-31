use dotskills::context::compress::{summarize, CompressConfig};
use dotskills::context::{hook, store};
use rusqlite::params;
use serde_json::json;
use tempfile::TempDir;

mod shell;
mod compress;

// ─────────────────────────────────────────────────────────────────────────────
// 기존 계약(하위 호환) — 임계값·소스 도구 제외·4개 호스트 출력 형식·prune·fail-open
// ─────────────────────────────────────────────────────────────────────────────

#[test]
fn below_cap_passes_through_without_creating_db() {
    let dir = TempDir::new().unwrap();
    let db = dir.path().join("context.db");
    let payload = json!({
        "tool_name": "Bash",
        "tool_input": { "command": "echo ok" },
        "tool_response": "ok\n"
    })
    .to_string();

    let out = hook::process_hook(&payload, Some("claude"), &db, 8192, 48);
    assert_eq!(out, json!({}));
    assert!(!db.exists(), "임계값 미만이면 DB를 열거나 생성하지 않아야 한다");
}

#[test]
fn source_code_tools_are_excluded_even_when_large() {
    let dir = TempDir::new().unwrap();
    let db = dir.path().join("context.db");
    let big_code = "fn main() { println!(\"hello\"); }\n".repeat(400);
    let payload = json!({
        "tool_name": "Read",
        "tool_input": { "file_path": "src/main.rs" },
        "tool_response": big_code
    })
    .to_string();

    let out = hook::process_hook(&payload, Some("claude"), &db, 1024, 48);
    assert_eq!(out, json!({}));
    assert!(!db.exists(), "소스 코드 도구는 gortex 영역이므로 인덱싱하지 않는다");
}

#[test]
fn above_cap_stores_fts5_and_bm25_search_works() {
    let dir = TempDir::new().unwrap();
    let db = dir.path().join("context.db");

    let mut log = String::new();
    for i in 1..=200 {
        if i == 120 {
            log.push_str("error[E0425]: cannot find value `missing_token_xyz` in this scope\n");
        } else {
            log.push_str(&format!("info line {}: compiling module step {}\n", i, i));
        }
    }
    assert!(log.len() > 4096);

    let payload = json!({
        "tool_name": "Bash",
        "tool_input": { "command": "cargo test" },
        "tool_response": claude_bash_response(&log, ""),
        "cwd": dir.path().to_string_lossy(),
        "session_id": "sess-1"
    })
    .to_string();

    let out = hook::process_hook(&payload, Some("claude"), &db, 4096, 48);
    let ctx = out["hookSpecificOutput"]["updatedToolOutput"]["stdout"]
        .as_str()
        .expect("Claude PostToolUse updatedToolOutput.stdout이 반환되어야 한다");
    assert!(ctx.contains("[context-mode] 출력 압축됨"));
    assert!(ctx.contains("missing_token_xyz"));
    assert!(ctx.contains("dotskills context search --run r_"));

    let hits = store::search(&db, "missing_token_xyz", None, 5).unwrap();
    assert!(!hits.is_empty(), "BM25 검색 결과가 있어야 한다");
    assert!(hits[0].snippet.contains("missing_token_xyz"));

    let st = store::stats(&db).unwrap();
    assert_eq!(st.total_runs, 1);
    assert!(st.total_chunks >= 2);
    assert_eq!(st.total_saved_bytes, (log.len() - ctx.len()) as i64);
}

// ─────────────────────────────────────────────────────────────────────────────
// 호스트별 교체 계약 — 실제로 교체한 출력만 절감으로 센다
// ─────────────────────────────────────────────────────────────────────────────

/// Claude Code 2.1.355 가 훅에 넘기는 Bash `tool_response` 모양(2026-12-23 실측).
fn claude_bash_response(stdout: &str, stderr: &str) -> serde_json::Value {
    json!({
        "stdout": stdout,
        "stderr": stderr,
        "interrupted": false,
        "isImage": false,
        "noOutputExpected": false
    })
}

/// 같은 버전의 WebFetch `tool_response` 모양(2026-12-23 실측).
fn claude_fetch_response(result: &str) -> serde_json::Value {
    json!({
        "bytes": 308578, "code": 200, "codeText": "OK", "result": result,
        "durationMs": 9588, "url": "https://example.invalid/"
    })
}

fn claude_payload(tool: &str, response: &serde_json::Value) -> serde_json::Value {
    json!({
        "tool_name": tool,
        "tool_input": { "command": "run", "url": "https://example.invalid/" },
        "tool_response": response
    })
}

fn assert_claude_untouched(payload: &serde_json::Value) {
    let dir = TempDir::new().unwrap();
    let db = dir.path().join("context.db");
    let out = hook::process_hook(&payload.to_string(), Some("claude"), &db, 1024, 48);
    assert_eq!(out, json!({}), "원문을 유지해야 한다");
    assert!(!db.exists(), "원문을 유지하면 저장하지 않아야 한다");
}

/// 지정한 필드만 요약으로 바뀌고 나머지 필드는 그대로인지 확인한다.
fn assert_claude_replaces_only(tool: &str, response: &serde_json::Value, field: &str) {
    let dir = TempDir::new().unwrap();
    let db = dir.path().join("context.db");
    let payload = claude_payload(tool, response).to_string();
    let out = hook::process_hook(&payload, Some("claude"), &db, 1024, 48);
    let hso = &out["hookSpecificOutput"];
    assert_eq!(hso["hookEventName"], "PostToolUse");
    assert!(hso.get("additionalContext").is_none(), "요약을 덧붙이지 않아야 한다");

    let original = response[field].as_str().unwrap();
    let summary = hso["updatedToolOutput"][field].as_str().unwrap();
    assert!(summary.len() < original.len());
    assert!(summary.contains("dotskills context search --run r_"));

    let mut expected = response.clone();
    expected[field] = json!(summary);
    assert_eq!(hso["updatedToolOutput"], expected);
    assert_eq!(
        store::stats(&db).unwrap().total_saved_bytes,
        (original.len() - summary.len()) as i64
    );
}

#[test]
fn claude_replaces_only_the_large_text_field_and_keeps_the_shape() {
    let big = "line output sample\n".repeat(300);
    assert_claude_replaces_only("Bash", &claude_bash_response(&big, "warn: keep me"), "stdout");
    assert_claude_replaces_only("Bash", &claude_bash_response("short", &big), "stderr");
    assert_claude_replaces_only(
        "PowerShell",
        &json!({ "stdout": big, "stderr": "", "interrupted": false, "isImage": false }),
        "stdout",
    );
    assert_claude_replaces_only(
        "WebFetch",
        &claude_fetch_response(&big),
        "result",
    );
}

#[test]
fn claude_keeps_original_when_summary_is_not_smaller() {
    // 한 줄짜리 오류 블록은 원문 그대로 보존되므로 머리글·꼬리글만큼 요약이 더 커진다.
    let one_line = format!("error: {}\n", "x".repeat(2000));
    let summary = summarize("r_000000000000", &one_line, &CompressConfig::default());
    assert!(summary.len() >= one_line.len(), "시험 전제: 요약이 원문 이상이어야 한다");
    assert_claude_untouched(&claude_payload("Bash", &claude_bash_response(&one_line, "")));
}

#[test]
fn claude_keeps_original_when_replacement_is_unsafe() {
    let big = "line output sample\n".repeat(300);

    let mut image = claude_bash_response(&big, "");
    image["isImage"] = json!(true);
    assert_claude_untouched(&claude_payload("Bash", &image));

    // Claude Code 가 이미 파일로 저장하고 미리보기만 보내는 출력.
    let mut persisted = claude_bash_response(&big, "");
    persisted["persistedOutputPath"] = json!("tool-results/out.txt");
    assert_claude_untouched(&claude_payload("Bash", &persisted));

    // 모르는 모양.
    assert_claude_untouched(&claude_payload("Bash", &json!(big)));
    assert_claude_untouched(&claude_payload("Bash", &json!({ "output": big })));
    assert_claude_untouched(&claude_payload("WebFetch", &json!({ "content": big })));

    // 하위 에이전트의 WebFetch: 셸이 없는 에이전트는 run_id 로 원문을 찾을 수 없다.
    let mut sub = claude_payload("WebFetch", &claude_fetch_response(&big));
    sub["agent_id"] = json!("a1");
    assert_claude_untouched(&sub);
}

#[test]
fn claude_keeps_original_for_unknown_tools_and_schemas() {
    let big = "line output sample\n".repeat(600);
    let shell = claude_bash_response(&big, "");
    let fetch = claude_fetch_response(&big);

    for tool in ["mcp__demo__fetch", "web_fetch", "fetch"] {
        assert_claude_untouched(&claude_payload(tool, &fetch));
    }
    for tool in ["mcp__demo__bash", "BashOutput", "shell", "run_command"] {
        assert_claude_untouched(&claude_payload(tool, &shell));
    }
    for (tool, response, field, bad) in [
        ("Bash", &shell, "stdout", json!(17)),
        ("Bash", &shell, "stderr", json!(17)),
        ("Bash", &shell, "interrupted", json!("invalid")),
        ("PowerShell", &shell, "isImage", json!("false")),
        ("WebFetch", &fetch, "result", json!([big])),
        ("WebFetch", &fetch, "code", json!({})),
        ("WebFetch", &fetch, "codeText", json!(200)),
        ("WebFetch", &fetch, "bytes", json!("1")),
        ("WebFetch", &fetch, "durationMs", json!(null)),
        ("WebFetch", &fetch, "url", json!(1)),
    ] {
        let mut wrong_type = response.clone();
        wrong_type[field] = bad;
        assert_claude_untouched(&claude_payload(tool, &wrong_type));

        let mut missing = response.clone();
        missing.as_object_mut().unwrap().remove(field);
        // 큰 텍스트가 사라지면 임계값에 걸려 버리므로 다른 필드 누락만 의미가 있다.
        assert_claude_untouched(&claude_payload(tool, &missing));
    }
    for path in [json!(null), json!("tool-results/out.txt")] {
        for (tool, response) in [("Bash", &shell), ("WebFetch", &fetch)] {
            let mut persisted = response.clone();
            persisted["persistedOutputPath"] = path.clone();
            assert_claude_untouched(&claude_payload(tool, &persisted));
        }
    }

    // 정상 응답에 붙은 추가 메타데이터는 그대로 돌려준다.
    let mut extra = shell.clone();
    extra["bashEditDiff"] = json!({ "changedFiles": ["a.rs"] });
    assert_claude_replaces_only("Bash", &extra, "stdout");
}

/// `bytes`바이트짜리 여러 줄 로그.
fn log_of(bytes: usize) -> String {
    let mut log = "line output sample\n".repeat(bytes / 19 + 1);
    log.truncate(bytes);
    log
}

#[test]
fn claude_intervenes_only_above_the_cap() {
    let intervenes = |response: &serde_json::Value, tool: &str| {
        let dir = TempDir::new().unwrap();
        let db = dir.path().join("context.db");
        let payload = claude_payload(tool, response).to_string();
        let replaced = hook::process_hook(&payload, Some("claude"), &db, 8192, 48) != json!({});
        assert_eq!(db.exists(), replaced);
        replaced
    };
    for (stdout, stderr, expected) in [
        (8191, 0, false),
        (8192, 0, false),
        (8193, 0, true),
        (4096, 4096, false),
        (4097, 4096, true),
    ] {
        let response = claude_bash_response(&log_of(stdout), &log_of(stderr));
        assert_eq!(intervenes(&response, "Bash"), expected, "{stdout}+{stderr}");
    }
    assert!(!intervenes(&claude_fetch_response(&log_of(8192)), "WebFetch"));
    assert!(intervenes(&claude_fetch_response(&log_of(8193)), "WebFetch"));

    // 글자 수가 아니라 UTF-8 바이트로 센다: 3바이트 글자 2,730개와 줄바꿈 2개는 8,192바이트.
    let korean = format!("{}\n{}\n", "가".repeat(1365), "가".repeat(1365));
    assert_eq!(korean.len(), 8192);
    assert!(!intervenes(&claude_bash_response(&korean, ""), "Bash"));
    assert!(intervenes(&claude_bash_response(&format!("{korean}\n"), ""), "Bash"));
}

#[test]
fn other_hosts_still_intervene_at_the_cap() {
    let dir = TempDir::new().unwrap();
    let db = dir.path().join("context.db");
    for host in ["opencode", "antigravity", "codex"] {
        let run = |bytes| {
            let payload = json!({
                "tool_name": "bash",
                "tool_input": { "command": "npm test" },
                "tool_response": log_of(bytes)
            });
            hook::process_hook(&payload.to_string(), Some(host), &db, 8192, 48)
        };
        assert_eq!(run(8191), json!({}), "{host}");
        assert_ne!(run(8192), json!({}), "{host}");
    }
}

/// 1.39.2가 만든 DB: `replaced` 열이 없고, 요약을 덧붙이기만 한 실행도 절감으로 적었다.
#[test]
fn legacy_db_stays_searchable_but_reports_only_new_savings() {
    let dir = TempDir::new().unwrap();
    let db = dir.path().join("context.db");
    let conn = rusqlite::Connection::open(&db).unwrap();
    conn.execute_batch(
        "PRAGMA journal_mode = WAL;
        CREATE TABLE runs (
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
            chunk_count INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE chunks (
            id INTEGER PRIMARY KEY AUTOINCREMENT, run_id TEXT NOT NULL, chunk_idx INTEGER NOT NULL,
            line_start INTEGER NOT NULL, line_end INTEGER NOT NULL, content TEXT NOT NULL
        );
        CREATE VIRTUAL TABLE chunks_fts USING fts5(
            run_id UNINDEXED, chunk_idx UNINDEXED, content, tokenize='unicode61'
        );",
    )
    .unwrap();
    // 구버전 엔진이 같은 DB에 계속 쓰는 경우도 이 문장과 같다.
    let insert_legacy = |conn: &rusqlite::Connection, id: &str, host: &str| {
        conn.execute(
            "INSERT INTO runs (run_id, created_at, host, orig_bytes, orig_lines, saved_bytes, chunk_count)
             VALUES (?1, ?2, ?3, 11400, 600, 11167, 1)",
            params![id, store::now_epoch_secs(), host],
        )
        .unwrap();
        conn.execute("INSERT INTO chunks (run_id, chunk_idx, line_start, line_end, content) VALUES (?1, 0, 1, 1, 'legacy_marker')", params![id]).unwrap();
        conn.execute("INSERT INTO chunks_fts (run_id, chunk_idx, content) VALUES (?1, 0, 'legacy_marker')", params![id]).unwrap();
    };
    insert_legacy(&conn, "r_codex", "codex");
    insert_legacy(&conn, "r_claude", "claude");

    // 여러 훅이 동시에 처음 열어도 열 추가가 충돌하지 않아야 한다.
    std::thread::scope(|scope| {
        for _ in 0..8 {
            scope.spawn(|| store::stats(&db).unwrap());
        }
    });
    let st = store::stats(&db).unwrap();
    assert_eq!((st.total_runs, st.total_orig_bytes), (2, 22800));
    assert_eq!((st.total_saved_bytes, st.est_tokens_saved), (0, 0));

    insert_legacy(&conn, "r_claude_late", "claude");
    let big = "line output sample\n".repeat(600);
    let payload = claude_payload("Bash", &claude_bash_response(&big, "")).to_string();
    let out = hook::process_hook(&payload, Some("claude"), &db, 8192, 48);
    let summary = out["hookSpecificOutput"]["updatedToolOutput"]["stdout"].as_str().unwrap();

    let saved = (big.len() - summary.len()) as i64;
    let st = store::stats(&db).unwrap();
    assert_eq!(st.total_runs, 4);
    assert_eq!((st.total_saved_bytes, st.est_tokens_saved), (saved, saved / 4));
    assert_eq!(store::search(&db, "legacy_marker", None, 10).unwrap().len(), 3);
    assert_eq!(store::search(&db, "legacy_marker", Some("r_codex"), 10).unwrap().len(), 1);
}

#[test]
fn codex_keeps_additional_context_but_reports_no_savings() {
    let dir = TempDir::new().unwrap();
    let db = dir.path().join("context.db");
    let payload = json!({
        "tool_name": "Bash",
        "tool_input": { "command": "cargo test" },
        "tool_response": "line output sample\n".repeat(300)
    })
    .to_string();
    let out = hook::process_hook(&payload, Some("codex"), &db, 1024, 48);
    let hso = &out["hookSpecificOutput"];
    assert!(hso["additionalContext"].as_str().unwrap().contains("run_id: r_"));
    assert!(hso.get("updatedToolOutput").is_none());

    let st = store::stats(&db).unwrap();
    assert_eq!(st.total_runs, 1, "원문 검색용 저장은 유지한다");
    assert_eq!(st.total_saved_bytes, 0);
    assert_eq!(st.est_tokens_saved, 0);
}

#[test]
fn opencode_and_antigravity_return_overwrite_result() {
    let dir = TempDir::new().unwrap();
    let db = dir.path().join("context.db");
    let big = "line output sample\n".repeat(300);

    let oc_payload = json!({
        "tool": "bash",
        "sessionID": "oc-1",
        "args": { "command": "npm test" },
        "output": big
    })
    .to_string();
    let oc_out = hook::process_hook(&oc_payload, Some("opencode"), &db, 1024, 48);
    assert!(oc_out["overwriteResult"].as_str().is_some());
    assert!(oc_out["runId"].as_str().is_some_and(|r| r.starts_with("r_")));

    let agy_payload = json!({
        "toolCall": {
            "id": "tc-1",
            "name": "run_command",
            "args": { "CommandLine": "cargo build" }
        },
        "toolResponse": big,
        "conversationId": "conv-1"
    })
    .to_string();
    let agy_out = hook::process_hook(&agy_payload, None, &db, 1024, 48);
    let agy_summary = agy_out["overwriteResult"].as_str().unwrap();
    let oc_summary = oc_out["overwriteResult"].as_str().unwrap();
    assert_eq!(
        store::stats(&db).unwrap().total_saved_bytes,
        (2 * big.len() - agy_summary.len() - oc_summary.len()) as i64
    );
}

fn grok_payload(tool: &str, input: serde_json::Value, response: serde_json::Value) -> String {
    json!({
        "hook_event_name": "PostToolUse", "session_id": "g-1", "cwd": "/work",
        "tool_name": tool, "tool_input": input, "tool_response": response
    })
    .to_string()
}

#[test]
fn grok_replaces_shell_and_fetch_output_with_a_string() {
    let dir = TempDir::new().unwrap();
    let db = dir.path().join("context.db");
    let big = "line output sample\n".repeat(300);
    let run = json!({ "command": "cargo test" });
    let shell = |extra: serde_json::Value| {
        let mut value = json!({ "type": "Bash", "command": "cargo test", "exit_code": 101, "output_for_prompt": big, "truncated": false, "output_file": "" });
        value.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
        value
    };
    let updated = |payload: &str| {
        let out = hook::process_hook(payload, Some("grok"), &db, 1024, 48);
        out["hookSpecificOutput"]["updatedToolOutput"].as_str().map(str::to_string)
    };

    let text = updated(&grok_payload("run_terminal_command", run.clone(), shell(json!({})))).unwrap();
    assert!(text.starts_with("exit code: 101\n") && text.contains("run_id: r_"), "{text}");
    assert!(text.len() < big.len());
    let cut = updated(&grok_payload("run_terminal_command", run.clone(), shell(json!({ "truncated": true, "output_file": "/tmp/full.log" })))).unwrap();
    assert!(cut.contains("full output: /tmp/full.log\n"), "{cut}");
    // 128 KiB를 넘는 결과는 문자열로 온다.
    assert!(updated(&grok_payload("run_terminal_cmd", run, json!(big))).is_some());
    assert!(updated(&grok_payload("web_fetch", json!({ "url": "https://example.com" }), json!({ "url": "https://example.com", "content": big }))).is_some());
    assert_eq!(store::stats(&db).unwrap().total_runs, 4);
}

#[test]
fn grok_keeps_original_when_replacement_is_unsafe() {
    let dir = TempDir::new().unwrap();
    let db = dir.path().join("context.db");
    let big = "line output sample\n".repeat(300);
    let shell = |command: &str, response: serde_json::Value| grok_payload("run_terminal_command", json!({ "command": command }), response);
    let mut child: serde_json::Value = serde_json::from_str(&grok_payload("web_fetch", json!({ "url": "https://example.com" }), json!({ "content": big }))).unwrap();
    child["agent_id"] = json!("a1");
    for payload in [
        shell("cat src/main.rs", json!({ "output_for_prompt": big })),
        shell("Get-Content src/main.rs", json!({ "output_for_prompt": big })),
        shell("cargo test", json!({ "output_for_prompt": "short" })),
        shell("cargo test", json!({ "unknown_field": big })),
        shell("cargo test", serde_json::Value::Null),
        grok_payload("read_file", json!({ "file_path": "a" }), json!(big)),
        grok_payload("server__tool", json!({}), json!(big)),
        child.to_string(),
    ] {
        assert_eq!(hook::process_hook(&payload, Some("grok"), &db, 1024, 48), json!({}), "{payload:.120}");
    }
    assert!(!db.exists(), "바꾸지 않은 출력은 저장하지 않는다");
}

#[test]
fn prune_removes_old_runs_and_truncates_wal() {
    let dir = TempDir::new().unwrap();
    let db = dir.path().join("context.db");
    let text = "sample log line for prune test\n".repeat(120);

    let id1 = store::new_run_id("Bash", "cmd1", &text);
    let id2 = store::new_run_id("Bash", "cmd2", &text);
    let r1 = store::store_output(&db, &id1, "claude", "Bash", "cmd1", "", "", &text, Some(500), 48).unwrap();
    let r2 = store::store_output(&db, &id2, "claude", "Bash", "cmd2", "", "", &text, Some(500), 48).unwrap();
    assert_ne!(r1.run_id, r2.run_id);

    // r1의 created_at을 72시간 전으로 조작
    let conn = store::open_db(&db).unwrap();
    let now = store::now_epoch_secs();
    conn.execute(
        "UPDATE runs SET created_at = ?1 WHERE run_id = ?2",
        params![now - 72 * 3600, r1.run_id],
    )
    .unwrap();
    drop(conn);

    let res = store::prune_at(&db, 48, now).unwrap();
    assert_eq!(res.deleted_runs, 1);
    assert!(res.deleted_chunks >= 1);
    assert_eq!(res.wal_bytes_after, 0, "wal_checkpoint(TRUNCATE) 후 WAL은 0B여야 한다");

    let st = store::stats(&db).unwrap();
    assert_eq!(st.total_runs, 1);
}

#[test]
fn corrupted_input_and_unwritable_db_fail_open() {
    let dir = TempDir::new().unwrap();
    let db = dir.path().join("context.db");

    assert_eq!(hook::process_hook("{not valid json", None, &db, 1024, 48), json!({}));
    assert_eq!(hook::process_hook("", None, &db, 1024, 48), json!({}));

    // DB 경로가 이미 디렉터리인 경우에도 패닉 없이 {} 반환 (fail-open)
    let bad_db = dir.path().join("is_a_dir");
    std::fs::create_dir_all(&bad_db).unwrap();
    let big = "error: boom\n".repeat(300);
    let payload = json!({
        "tool_name": "Bash",
        "tool_input": { "command": "fail" },
        "tool_response": claude_bash_response(&big, "")
    })
    .to_string();
    assert_eq!(hook::process_hook(&payload, Some("claude"), &bad_db, 1024, 48), json!({}));
}
