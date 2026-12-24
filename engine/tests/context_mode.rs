use dotskills::context::compress::{summarize, CompressConfig};
use dotskills::context::{hook, store};
use rusqlite::params;
use serde_json::json;
use tempfile::TempDir;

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

/// 11KB 로그를 낸 셸 명령을 기본 임계값(8KB)으로 처리한다. `true`면 요약으로 교체됐다.
fn claude_replaces_command(tool: &str, command: &str) -> bool {
    let dir = TempDir::new().unwrap();
    let db = dir.path().join("context.db");
    let big = "line output sample\n".repeat(600);
    let mut payload = claude_payload(tool, &claude_bash_response(&big, ""));
    payload["tool_input"] = json!({ "command": command });
    let out = hook::process_hook(&payload.to_string(), Some("claude"), &db, 8192, 48);
    if out == json!({}) {
        assert!(!db.exists(), "원문을 유지하면 저장하지 않아야 한다: {command}");
        return false;
    }
    let st = store::stats(&db).unwrap();
    assert_eq!(st.total_runs, 1, "{command}");
    let saved = st.total_saved_bytes;
    let summary = out["hookSpecificOutput"]["updatedToolOutput"]["stdout"].as_str().unwrap();
    assert!(summary.contains("dotskills context search --run r_"), "{command}");
    assert_eq!(saved, (big.len() - summary.len()) as i64, "{command}");
    true
}

#[test]
fn claude_keeps_original_for_file_reads_and_diffs() {
    for command in [
        "cat foo.rs",
        "CAT foo.rs",
        "/usr/bin/cat foo.rs",
        "sed -n '1,200p' bar.ts",
        "head -400 a.md",
        "tail -n +20 a.md",
        "nl -ba a.rs",
        "awk 'NR>10 && NR<900 { print; }' a.rs",
        "bat --plain a.rs",
        "LC_ALL=C FOO=\"a b\" cat foo.rs",
        "timeout 30 cat foo.rs",
        "cd repo && cat foo.rs",
        "cat foo.rs 2>/dev/null | head -500",
        "cat foo.rs 2>&1",
        "cargo test; cat foo.rs",
        "# don't stop\ncat foo.rs",
        "for f in *.rs; do cat \"$f\"; done",
        "(cd repo; cat foo.rs)",
        "{ cat foo.rs; }",
        "find src -name '*.rs' -exec cat {} +",
        "git ls-files | xargs -d '\\n' cat",
        "bash -lc 'cd repo && cat foo.rs'",
        "cat > gen.mjs <<'EOF'\nit's text\nEOF\ncat foo.rs",
        "git diff",
        "git -C repo diff a..b",
        "git -C \"my repo\" -c core.pager=cat --no-pager diff",
        "GIT_PAGER=cat git show abc123",
        "git.exe blame src/main.rs",
        "git diff a..b | grep '^+'",
    ] {
        assert!(!claude_replaces_command("Bash", command), "원문 유지: {command}");
    }
    for command in [
        "Get-Content baz.json",
        "get-content -Raw C:\\repo\\baz.json",
        "gc baz.json | Select-Object -First 500",
        "type baz.json",
        "$env:A = 'b'; Get-Content baz.json",
        "$x = Get-Content baz.json; $x",
        "(Get-Content baz.json)[0..500]",
        "Get-ChildItem *.rs | ForEach-Object { Get-Content $_ }",
        "foreach ($f in $files) {gc $f}",
        "Set-Location \"C:\\repo\\\"; Get-Content baz.json",
        "git -C repo show abc123",
    ] {
        assert!(!claude_replaces_command("PowerShell", command), "원문 유지: {command}");
    }
}

#[test]
fn claude_still_replaces_build_test_and_log_output() {
    for command in [
        "cargo test",
        "cargo clippy --all-targets -- -D warnings",
        "npm test",
        "npx vitest run",
        "npx tsc --noEmit",
        "python -m pytest -q",
        "go test ./...",
        "git log --stat",
        "git -C repo status",
        "git log --grep diff",
        "cargo test 2>&1 | tail -500",
        "npm test | sed 's/x/y/' | head -500",
        "RUST_LOG=debug cargo test show diff cat",
        "echo \"cat foo.rs; git diff\" && npm test",
        "cat > gen.mjs <<'EOF'\ncat foo.rs\nEOF\nnode gen.mjs",
        "cat a.txt b.txt > c.txt && cargo test",
        "bash -c 'cargo test'",
        "",
    ] {
        assert!(claude_replaces_command("Bash", command), "요약 교체: {command}");
    }
    assert!(claude_replaces_command("PowerShell", "cargo test | Select-Object -Last 500"));
    assert!(claude_replaces_command("PowerShell", "$env:CI = '1'; npm test"));
}

/// 교차검수에서 놓친 것으로 확인된 읽기: 파이프 뒤, 대입문, 명령 치환, 선행 리디렉션.
#[test]
fn claude_keeps_original_for_reads_hidden_by_shell_syntax() {
    for command in [
        // 파이프 뒤에서도 파일 인자나 Git 열람은 직접 읽는다.
        "true | cat a.rs",
        "true | sed -n \"1,320p\" a.rs",
        "true | sed -ne '1,320p' a.rs",
        "true | sed -e 's/a/b/' a.rs",
        "true | head -n 500 a.rs",
        "true | tail -n +1 -- a.rs",
        "true | awk -F: '{print}' a.rs",
        "true | nl -ba a.rs",
        "true | cat < a.rs",
        "true |\n  cat a.rs",
        "true |& cat a.rs",
        "true | git -C \"$repo\" diff 22555c3b 223df957 -- engine/tests",
        "true | git show abc123",
        // 명령 치환
        "printf \"%s\\n\" \"$(cat a.rs)\"",
        "printf \"%s\\n\" \"$(printf '%s' \"$(cat \"a b.rs\")\")\"",
        "out=$(cat a.rs); printf \"%s\\n\" \"$out\"",
        "out=\"$(git diff a..b)\"; echo \"$out\"",
        "echo `cat a.rs`",
        "echo \"`git show abc123`\"",
        "diff <(git show a:x.rs) <(git show b:x.rs)",
        // 리디렉션
        "2>/dev/null cat a.rs",
        "2> /dev/null cat a.rs",
        "< a.rs cat",
        "git 2>/dev/null diff",
        "cat a.rs >&2",
        "cat a.rs > /dev/stderr",
        // 묶음·실행 형태
        "(git diff)",
        "{ git diff; } 2>&1",
        "case $x in a) cat a.rs;; esac",
        "git -C \"$(pwd)\" diff",
        "git -C ${repo} diff",
        "sudo -u me cat a.rs",
        "eval \"cat a.rs\"",
        "bash <<'EOF'\ncat a.rs\nEOF",
        "echo $((1<<2))\ncat a.rs",
        "echo $'it\\'s'; cat a.rs",
        // 끝나지 않은 따옴표는 해석할 수 없으므로 원문을 둔다.
        "cargo test 'unclosed",
    ] {
        assert!(!claude_replaces_command("Bash", command), "원문 유지: {command}");
    }
    for command in [
        "Get-ChildItem a.rs | type",
        "Get-ChildItem a.rs | cat",
        "Get-ChildItem a.rs |\n  Get-Content",
        "$s=Get-Content -Raw a.rs; $s",
        "$s= Get-Content -Raw a.rs; $s",
        "$s =Get-Content -Raw a.rs; $s",
        "$s=(Get-Content -Raw a.rs); $s",
        "$s = (Get-Content -Raw a.rs); $s",
        "$s+=cat a.rs; $s",
        "[string]$s=Get-Content -Raw a.rs; $s",
        "$d=git -C \"$repo\" diff 22555c3b 223df957 -- engine/tests; $d",
        "$d=(git diff); $d",
        "Write-Output \"$(Get-Content -Raw a.rs)\"",
        "Write-Output (Get-Content -Raw a.rs)",
        "$t=[string]::Join(\"`n\",(gc a.rs)); $t",
        "Get-ChildItem *.rs | %{gc $_}",
        "& {git diff}",
        "git -C ${repo} diff",
        "$m = @'\nit's text\n'@\nGet-Content a.rs",
        "Write-Output @\"\nsay \"hi\" $(gc a.rs)\n\"@",
        "<# don't #> Get-Content a.rs",
        "2>$null git diff",
    ] {
        assert!(!claude_replaces_command("PowerShell", command), "원문 유지: {command}");
    }
}

#[test]
fn claude_still_replaces_filters_and_literals() {
    for command in [
        "cargo test |& tail -500",
        "cargo test |\ntail -500",
        "cargo test | # 마지막만\n  tail -500",
        "cargo test 2>&1 | tail -n 500",
        "cargo test 2>&1 | tail -n500",
        "cargo test 2>&1 | head -c 20000",
        "cargo test | cat",
        "cargo test | cat -",
        "cargo test | cat -n | sed -n '1,500p'",
        "cargo test | sed -E -e 's/a/b/' -e 's/c/d/'",
        "cargo test | awk -v n=1 '{ print $n }'",
        "cargo test | (tail -500)",
        "cargo test | { tail -500; }",
        "echo 'cat a.rs'; cargo test",
        "echo '$(cat a.rs)'; cargo test",
        "echo \"\\$(cat a.rs)\"; cargo test",
        "echo cat; cargo test",
        "echo cat a.rs; cargo test",
        "out=$(date); cargo test",
        "2>/dev/null cargo test",
        "cargo test > /dev/null; npm test 2>&1",
        "echo \"$(cat a.rs)\" > b.rs; cargo test",
    ] {
        assert!(claude_replaces_command("Bash", command), "요약 교체: {command}");
    }
    for command in [
        "$r=cargo test; $r",
        "$r=(cargo test 2>&1); $r",
        "Write-Output 'Get-Content a.rs'; npm test",
        "$c='cat a.rs'; npm test",
        "cargo test 2>&1 |\n  Select-Object -Last 500",
    ] {
        assert!(claude_replaces_command("PowerShell", command), "요약 교체: {command}");
    }
}

/// 기대와 다르게 판정한 명령을 한 번에 모두 보여 준다.
fn assert_replacement(tool: &str, replaced: bool, commands: &[&str]) {
    let wrong: Vec<_> = commands
        .iter()
        .filter(|command| claude_replaces_command(tool, command) != replaced)
        .collect();
    assert!(wrong.is_empty(), "{tool} 교체={replaced}여야 한다: {wrong:#?}");
}

#[test]
fn prefix_options_consume_values_per_program() {
    assert_replacement("Bash", false, &[
        "sudo --non-interactive git diff",
        "sudo -n git diff",
        "sudo -s git diff",
        "sudo -k git diff",
        "sudo -E -H git diff",
        "sudo -i git diff",
        "sudo -n -u user git diff",
        "sudo -nu user git diff",
        "sudo -u user git diff",
        "sudo -uuser git diff",
        "sudo --user user git diff",
        "sudo --user=user git diff",
        "sudo -g staff -p 'pw: ' -- git diff",
        "sudo -n cat a.rs",
        "sudo -n git -C repo show HEAD:a.rs",
        "sudo -n env LANG=C nice -n 10 cat a.rs",
        "nice -n 10 cat a.rs",
        "nice -n10 cat a.rs",
        "nice -10 cat a.rs",
        "nice cat a.rs",
        "timeout 5 git diff",
        "timeout $LIMIT git diff",
        "timeout -s KILL 5 git diff",
        "timeout -k 1s 5s git diff",
        "timeout --signal KILL 5 git diff",
        "timeout --foreground 5 git diff",
        "env -i cat a.rs",
        "env -u HOME -C repo git diff",
        "env -S 'git diff'",
        "env -S git diff",
        "stdbuf -o L cat a.rs",
        "stdbuf -oL cat a.rs",
        "time -p cat a.rs",
        "exec -a name cat a.rs",
    ]);
    assert_replacement("Bash", true, &[
        "sudo -n cargo test",
        "sudo -s cargo test",
        "sudo -k cargo test",
        "sudo -u user cargo test",
        // 옵션 값이 읽기 명령과 이름이 같아도 실행되는 명령이 아니다.
        "sudo -u cat cargo test",
        "nice -n 10 cargo test",
        "timeout -s KILL 5 cargo test",
        "timeout 5 cargo test",
        "env -u HOME cargo test",
        "env -S 'cargo test'",
        "stdbuf -oL cargo test",
        "cargo test | sudo -n tail -500",
    ]);
}

#[test]
fn shell_option_clusters_expose_the_inner_command() {
    assert_replacement("Bash", false, &[
        "bash -c 'cat a.rs'",
        "bash -e -c 'cat a.rs'",
        "bash -ec 'cat a.rs'",
        "bash -ce 'cat a.rs'",
        "bash -c -e 'cat a.rs'",
        "sh -euxc 'git diff'",
        "bash -euo pipefail -c 'cat a.rs'",
        "bash -euoc pipefail 'cat a.rs'",
        "bash --norc -ec 'cat a.rs'",
        "bash --rcfile x.rc -ec 'cat a.rs'",
        "bash +e -c 'cat a.rs'",
        "bash -ec 'cat \"$1\"' _ a.rs",
        "sudo -n bash -ec 'cat a.rs'",
        "bash -ec \"bash -xc 'cat a.rs'\"",
        "powershell -NoProfile -Command Get-Content a.rs",
        "cmd //c type a.rs",
    ]);
    assert_replacement("Bash", true, &[
        "bash -ec 'cargo test'",
        "sh -euxc 'cargo test'",
        "bash -euo pipefail -c 'cargo test 2>&1 | tail -500'",
        // 스크립트 뒤의 인자는 셸 옵션이 아니다.
        "bash run-tests.sh -c 'cat a.rs'",
        "bash -e run-tests.sh",
    ]);
}

#[test]
fn powershell_hashtable_values_are_commands() {
    assert_replacement("PowerShell", false, &[
        "$o=@{patch=Get-Content -Raw a.rs}; $o.patch",
        "$o = @{ patch = Get-Content -Raw a.rs }; $o.patch",
        "$o=[pscustomobject]@{patch=Get-Content -Raw a.rs}; $o.patch",
        "[pscustomobject]@{patch=Get-Content -Raw a.rs}",
        "[ordered]@{a=1; patch=git diff}",
        "@{\n  a = 1\n  'the patch' = git diff\n}",
        "@{a=@{b=1; patch=gc a.rs}; c=2}",
        "@{a=@{b=1}; patch=gc a.rs}",
        "@{patch=(Get-Content -Raw a.rs)}",
    ]);
    assert_replacement("PowerShell", true, &[
        "$o=@{out=cargo test}; $o.out",
        "[pscustomobject]@{out=cargo test}",
        // 키 이름과 문자열 값은 실행되지 않는다.
        "$o=@{cat=1; type=cargo test}; $o.type",
        "$o=@{hint='cat a.rs'; out=npm test}; $o.out",
        "$o=@{a=1}; cargo test --config key=cat",
    ]);
}

#[test]
fn bash_file_substitution_is_a_read() {
    assert_replacement("Bash", false, &[
        "printf \"%s\\n\" \"$(<a.rs)\"",
        "echo $(< a.rs)",
        "echo \"$( < \"a b.rs\" )\"",
        "echo `<a.rs`",
        "out=$(<a.rs); echo \"$out\"",
        "echo \"$(printf '%s' \"$(<a.rs)\")\"",
        "bash -ec 'echo \"$(<a.rs)\"'",
    ]);
    assert_replacement("Bash", true, &[
        "echo \"$(date)\"; cargo test",
        "echo '$(<a.rs)'; cargo test",
        "echo \"\\$(<a.rs)\"; cargo test",
        "echo $((1<2)); cargo test",
        "echo \"$(<a.rs)\" > b.rs; cargo test",
        // 치환 밖에서 입력만 여는 명령은 아무것도 출력하지 않는다.
        "< a.rs; cargo test",
        "cargo test < input.txt",
    ]);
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

// ─────────────────────────────────────────────────────────────────────────────
// ① JSON SmartCrusher — 이상치 byte-for-byte 보존 + 60%+ 압축
// ─────────────────────────────────────────────────────────────────────────────

#[test]
fn json_array_preserves_anomaly_byte_for_byte_and_compresses() {
    let cfg = CompressConfig::default();

    // 120개 반복 JSON 배열. 67번째(인덱스 67)만 FATAL/error/status>=400 이상치.
    let mut items: Vec<serde_json::Value> = Vec::new();
    for i in 0..120 {
        if i == 67 {
            items.push(json!({
                "id": 67,
                "name": "node-67",
                "status": 500,
                "error": "FATAL: disk failure on node-67"
            }));
        } else {
            items.push(json!({ "id": i, "name": format!("node-{i}"), "status": 200 }));
        }
    }
    let raw = serde_json::to_string_pretty(&serde_json::Value::Array(items)).unwrap();
    let orig_len = raw.len();

    let run_id = "r_testjson";
    let summary = summarize(run_id, &raw, &cfg);

    // 이상치 항목의 원문 조각이 바이트 단위 그대로 살아남아야 한다.
    assert!(
        summary.contains("\"error\": \"FATAL: disk failure on node-67\""),
        "67번째 이상치 error 필드가 원문 그대로 보존되어야 한다:\n{summary}"
    );
    assert!(summary.contains("\"status\": 500"));
    assert!(summary.contains("⚠ 이상치"));
    assert!(summary.contains("similar items omitted"));
    assert!(summary.contains("dotskills context search --run r_testjson"));

    // 60%+ 압축(= 요약은 원문의 40% 미만).
    assert!(
        summary.len() * 10 < orig_len * 4,
        "60%+ 압축 실패: 요약 {}B / 원문 {}B",
        summary.len(),
        orig_len
    );
}

#[test]
fn json_object_with_large_array_field_is_crushed() {
    let cfg = CompressConfig::default();
    let mut rows: Vec<serde_json::Value> = Vec::new();
    for i in 0..60 {
        rows.push(json!({ "k": i, "ok": true }));
    }
    rows[40] = json!({ "k": 40, "ok": false }); // 불리언 성공 플래그 false → 이상치
    let raw = serde_json::to_string(&json!({
        "total": 60,
        "page": 1,
        "items": rows
    }))
    .unwrap();

    let summary = summarize("r_obj", &raw, &cfg);
    assert!(summary.contains("스키마"));
    assert!(summary.contains("\"ok\":false"));
    assert!(summary.contains("⚠ 이상치"));
}

#[test]
fn jsonl_logs_preserve_error_record_and_fold_rest() {
    let cfg = CompressConfig::default();
    let mut raw = String::new();
    for i in 0..100 {
        if i == 73 {
            raw.push_str(r#"{"ts":73,"level":"error","msg":"connection refused"}"#);
        } else {
            raw.push_str(&format!(r#"{{"ts":{i},"level":"info","msg":"heartbeat"}}"#));
        }
        raw.push('\n');
    }
    let summary = summarize("r_jsonl", &raw, &cfg);
    assert!(
        summary.contains(r#"{"ts":73,"level":"error","msg":"connection refused"}"#),
        "JSONL 오류 레코드가 원문 그대로 보존되어야 한다:\n{summary}"
    );
    assert!(summary.contains("jsonl"));
    assert!(summary.contains("similar items omitted"));
}

// ─────────────────────────────────────────────────────────────────────────────
// ② 로그·테스트·스택트레이스 — 원문 보존 + 반복 접기
// ─────────────────────────────────────────────────────────────────────────────

#[test]
fn log_preserves_panic_stacktrace_and_folds_ok_lines() {
    let cfg = CompressConfig::default();
    let mut raw = String::new();
    for i in 0..30 {
        raw.push_str(&format!("   Compiling crate_{i} v0.1.0\n"));
    }
    raw.push_str("running 150 tests\n");
    for i in 0..150 {
        raw.push_str(&format!("test suite::case_{i} ... ok\n"));
    }
    raw.push_str("test suite::bad_case ... FAILED\n");
    raw.push('\n');
    raw.push_str("thread 'main' panicked at 'assertion failed: left == right', src/lib.rs:42:5\n");
    raw.push_str("   0: std::panicking::begin_panic\n");
    raw.push_str("   1: core::panicking::panic_fmt\n");
    raw.push_str("   2: suite::bad_case\n");
    raw.push_str("note: run with `RUST_BACKTRACE=full` for a verbose backtrace\n");
    let orig_len = raw.len();

    let summary = summarize("r_log", &raw, &cfg);

    // 패닉 줄과 스택 프레임이 원문 그대로 보존.
    assert!(
        summary.contains("thread 'main' panicked at 'assertion failed: left == right', src/lib.rs:42:5"),
        "패닉 줄 원문 보존 실패:\n{summary}"
    );
    assert!(summary.contains("0: std::panicking::begin_panic"));
    assert!(summary.contains("FAILED"));
    // 반복 ok/Compiling 라인은 접힘.
    assert!(summary.contains("similar lines omitted"), "반복 줄 접기 실패:\n{summary}");
    // 압축 효과.
    assert!(summary.len() < orig_len, "요약이 원문보다 작아야 한다");
    assert!(summary.len() * 2 < orig_len, "최소 50% 이상 압축되어야 한다");
}

#[test]
fn log_typescript_and_exit_code_anchors_preserved() {
    let cfg = CompressConfig::default();
    let mut raw = String::new();
    for i in 0..40 {
        raw.push_str(&format!("[12:00:{:02}] INFO building bundle chunk\n", i % 60));
    }
    raw.push_str("src/app.ts(10,5): error TS2322: Type 'string' is not assignable to type 'number'.\n");
    raw.push_str("Process finished with exit code 2\n");
    let summary = summarize("r_ts", &raw, &cfg);
    assert!(summary.contains("TS2322"), "TS 오류 앵커 보존 실패:\n{summary}");
    assert!(summary.contains("exit code 2"));
}

// ─────────────────────────────────────────────────────────────────────────────
// ③ 안전 폴백 — 깨진 JSON·비UTF8 경계·빈 입력·소형 출력
// ─────────────────────────────────────────────────────────────────────────────

#[test]
fn broken_json_degrades_to_safe_fallback_without_panic() {
    let cfg = CompressConfig::default();
    // 잘린 JSON 배열(닫히지 않음). 스캐너가 실패 → 텍스트/로그 폴백.
    let mut raw = String::from("[\n");
    for i in 0..50 {
        raw.push_str(&format!("  {{\"id\": {i}, \"v\": \"x\"}},\n"));
    }
    raw.push_str("  {\"id\": 50, \"v\": \"truncated"); // 잘림
    let summary = summarize("r_broken", &raw, &cfg);
    assert!(summary.contains("[context-mode] 출력 압축됨"));
    assert!(summary.contains("dotskills context search --run r_broken"));
}

#[test]
fn multibyte_lines_do_not_panic_on_truncation() {
    // 한글(3바이트) 경계에서 절삭되도록 line_max_bytes를 작게 설정.
    let cfg = CompressConfig {
        line_max_bytes: 20,
        ..CompressConfig::default()
    };
    let long_korean = "가".repeat(300); // 900바이트
    let mut raw = String::new();
    for _ in 0..40 {
        raw.push_str(&long_korean);
        raw.push('\n');
    }
    // 패닉 없이 완료되어야 한다.
    let summary = summarize("r_mb", &raw, &cfg);
    assert!(summary.contains("[context-mode] 출력 압축됨"));
    assert!(!summary.is_empty());
}

#[test]
fn empty_input_is_safe() {
    let cfg = CompressConfig::default();
    let summary = summarize("r_empty", "", &cfg);
    assert!(summary.contains("[context-mode] 출력 압축됨"));
    assert!(summary.contains("dotskills context search --run r_empty"));
}

#[test]
fn small_array_below_threshold_uses_text_fallback() {
    let cfg = CompressConfig::default();
    // min_array_len(8) 미만이면 JSON 크러셔를 쓰지 않는다.
    let raw = r#"[{"a":1},{"a":2},{"a":3}]"#;
    let summary = summarize("r_small", raw, &cfg);
    assert!(summary.contains("[context-mode] 출력 압축됨"));
    // text 폴백이므로 "스키마" 요약 줄은 없어야 한다.
    assert!(!summary.contains("스키마"));
}

// ─────────────────────────────────────────────────────────────────────────────
// 성능/안전 — 대용량 입력에서 패닉 없이 완료
// ─────────────────────────────────────────────────────────────────────────────

#[test]
fn large_inputs_complete_quickly_without_panic() {
    use std::time::Instant;
    let cfg = CompressConfig::default();

    // ~2MB JSON 배열
    let mut items: Vec<serde_json::Value> = Vec::with_capacity(40000);
    for i in 0..40000 {
        items.push(json!({ "id": i, "name": "row-value", "status": 200 }));
    }
    let big_json = serde_json::to_string(&serde_json::Value::Array(items)).unwrap();
    assert!(big_json.len() > 1_000_000);
    let t0 = Instant::now();
    let s1 = summarize("r_perf_json", &big_json, &cfg);
    let json_ms = t0.elapsed().as_millis();
    assert!(s1.contains("스키마"));

    // ~2MB 로그
    let big_log = "   Compiling crate v0.1.0 (some/very/long/path/to/package)\n".repeat(35000);
    assert!(big_log.len() > 1_000_000);
    let t1 = Instant::now();
    let s2 = summarize("r_perf_log", &big_log, &cfg);
    let log_ms = t1.elapsed().as_millis();
    assert!(s2.contains("similar lines omitted"));

    // 디버그 빌드 기준 넉넉한 상한(릴리스는 훨씬 빠름). 패닉 없이 완료가 핵심.
    assert!(json_ms < 8000, "JSON 압축이 너무 느림: {json_ms}ms");
    assert!(log_ms < 8000, "로그 압축이 너무 느림: {log_ms}ms");
}
