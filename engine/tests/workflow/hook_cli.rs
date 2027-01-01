//! `dotskills hook` 을 호스트처럼 프로세스로 돌린다: 거르기, 한 번만 막기, 전하지 못한 글, JS 로 넘기기와 되돌리기.

use dotskills::runtime_db::RuntimeDb;
use crate::hook_common::{edit, slash, Sandbox};
use rusqlite::Connection;
use serde_json::{json, Value};
use std::fs;
use std::process::Command;
use std::time::{Duration, Instant};

const HOSTS: [&str; 5] = ["claude", "codex", "antigravity", "opencode", "grok"];
const JS: &[(&str, &str)] = &[("DOTSKILLS_HOOK_ENGINE", "js")];

fn home() -> Sandbox {
    Sandbox::new(json!([
        {"kind": "decision", "text": "버튼은 파란색", "scope": "ui/"},
        {"kind": "correction", "text": "결제 금액은 서버에서만 정한다", "scope": "pay/", "grade": "critical"},
    ]))
}

/// 막는 사유. 막지 않았으면 `None`.
fn denial(out: &Value) -> Option<String> {
    let found = [out.pointer("/hookSpecificOutput/permissionDecisionReason"), out.get("reason"), out.get("block")];
    found.into_iter().flatten().find_map(|text| text.as_str().filter(|text| !text.is_empty()).map(str::to_owned))
}

fn after(host: &str, session: &str, home: &Sandbox) -> (&'static str, Value) {
    match host {
        "antigravity" => ("PreInvocation", json!({"conversationId": session, "workspacePaths": [slash(&home.work)], "invocationNum": 1})),
        _ => ("PostToolUse", json!({"sessionId": session, "cwd": slash(&home.work), "toolName": "read_file"})),
    }
}

#[test]
fn irrelevant_calls_leave_no_trace() {
    let home = home();
    for host in HOSTS {
        for input in ["", "{", "null", r#"{"tool_name":"Read","tool_input":{"file_path":"pay/a"}}"#, r#"{"tool_name":"Bash","tool_input":{"command":"git status"}}"#] {
            let out = home.raw(host, "PreToolUse", &home.hooks(), input.as_bytes(), &[]);
            assert_eq!(out.status.code(), Some(0));
            assert!(String::from_utf8_lossy(&out.stderr).starts_with("dotskills hook: pass "), "{host} {input}");
        }
        assert_eq!(home.run(host, "Unknown", &json!({})), (if host == "opencode" { json!({"context": "", "block": ""}) } else { json!({}) }, "pass".into()));
    }
    assert_eq!(home.run("claude", "PostToolUse", &edit("claude", "s", &home.work, "pay/a")).1, "pass");
    assert!(!home.state().exists(), "거른 호출은 상태 폴더를 만들지 않는다");
}

/// 4순위 판단이 띄운 CLI 안에서는 어떤 훅도 일하지 않는다: 막지 않고, 글도 상태도 남기지 않는다.
#[test]
fn skip_hooks_passes_every_call_without_a_trace() {
    let home = home();
    let skip = [("DOTSKILLS_SKIP_HOOKS", "1")];
    for host in HOSTS {
        let nothing = if host == "opencode" { json!({"context": "", "block": ""}) } else { json!({}) };
        let call = edit(host, host, &home.work, "pay/a.ts");
        for event in ["SessionStart", "PreToolUse", "PostToolUse", "Stop"] {
            assert_eq!(home.run_with(host, event, &call, &skip), (nothing.clone(), "pass".into()), "{host} {event}");
        }
    }
    assert!(!home.state().exists(), "건너뛴 훅은 상태 폴더를 만들지 않는다");
    // 값이 1 이 아니면 그대로 막는다.
    let (out, _) = home.run_with("claude", "PreToolUse", &edit("claude", "s", &home.work, "pay/a.ts"), &[("DOTSKILLS_SKIP_HOOKS", "0")]);
    assert!(denial(&out).is_some(), "{out}");
}

#[test]
fn critical_records_deny_once_and_the_rest_only_inform() {
    let home = home();
    for host in HOSTS {
        let (out, path) = home.run(host, "PreToolUse", &edit(host, host, &home.work, "pay/a.ts"));
        let reason = denial(&out).unwrap_or_else(|| panic!("{host}: {out}"));
        assert_eq!(path, "native");
        assert!((3..=5).contains(&reason.lines().count()), "{reason}");
        assert!(reason.contains("정정 #1 [치명] 결제"), "{reason}");
        let (again, _) = home.run(host, "PreToolUse", &edit(host, host, &home.work, "pay/a.ts"));
        assert_eq!(denial(&again), None, "{host}: {again}");
        let (advice, _) = home.run(host, "PreToolUse", &edit(host, host, &home.work, "ui/a.ts"));
        assert_eq!(denial(&advice), None, "{host}: {advice}");
        assert_eq!(advice.to_string().contains("파란색"), host != "antigravity", "{host}: {advice}");
    }
    let db = Connection::open(home.state().join("runtime.db")).unwrap();
    let count = |sql: &str| db.query_row(sql, [], |row| row.get::<_, i64>(0)).unwrap();
    assert_eq!(count("SELECT count(*) FROM receipts WHERE kind='decision-deny' AND expires_at>unixepoch()"), 5);
    assert_eq!(count("SELECT count(*) FROM kv_state WHERE namespace='hook-session'"), 5);
}

/// 어느 쪽에서 막았든 다른 쪽이 같은 기록으로 다시 막지 않는다.
#[test]
fn switching_engines_does_not_deny_again() {
    let home = home();
    for (first, second, session) in [(JS, &[][..], "a"), (&[][..], JS, "b")] {
        for host in HOSTS {
            let call = edit(host, &format!("{session}-{host}"), &home.work, "pay/a.ts");
            let (denied, _) = home.run_with(host, "PreToolUse", &call, first);
            assert!(denial(&denied).is_some(), "{host} {denied}");
            let (passed, _) = home.run_with(host, "PreToolUse", &call, second);
            assert_eq!(denial(&passed), None, "{host} {passed}");
        }
    }
    // 옛 파일이 지워져도 DB 의 영수증이 남아 있다.
    fs::remove_dir_all(home.state().join("decision-read")).unwrap();
    let (passed, _) = home.run("claude", "PreToolUse", &edit("claude", "b-claude", &home.work, "pay/a.ts"));
    assert_eq!(denial(&passed), None);
}

#[test]
fn undelivered_text_survives_a_switch_and_is_delivered_once() {
    let home = home();
    for host in ["grok", "antigravity"] {
        for (at, (write, read)) in [(&[][..], &[][..]), (&[][..], JS), (JS, &[][..])].into_iter().enumerate() {
            let session = format!("{host}{at}");
            // Grok 은 세션 시작의 목록을, Antigravity 는 도구 호출 앞의 알림을 적어 둔다.
            let (event, call) = match host {
                "grok" => ("SessionStart", json!({"sessionId": session, "cwd": slash(&home.work)})),
                _ => ("PreToolUse", edit(host, &session, &home.work, "ui/a.ts")),
            };
            assert_eq!(home.run_with(host, event, &call, write).0, json!({}));
            let (event, call) = after(host, &session, &home);
            let (_, other) = after(host, "other", &home);
            assert_eq!(home.run_with(host, event, &other, read).0, json!({}), "다른 세션에는 싣지 않는다");
            let (text, _) = home.run_with(host, event, &call, read);
            assert!(text.to_string().contains("파란색"), "{host} {at}: {text}");
            for engine in [&[][..], JS] {
                assert_eq!(home.run_with(host, event, &call, engine).0, json!({}), "{host} {at}");
            }
        }
    }
}

/// Grok 은 10,000자에서 자른다. 넘친 글은 그다음 도구 결과에 붙는다.
#[test]
fn long_pending_text_is_split_without_loss() {
    let home = home();
    let session = json!({"sessionId": "long", "cwd": slash(&home.work)});
    home.run("grok", "SessionStart", &session);
    let mut db = RuntimeDb::open(&home.state()).unwrap();
    let lines: String = (0..1500).map(|at| format!("줄 {at} 😀\n")).collect();
    let key: String = Connection::open(home.state().join("runtime.db")).unwrap()
        .query_row("SELECT key FROM kv_state WHERE namespace='hook-pending'", [], |row| row.get(0)).unwrap();
    db.set("hook-pending", &key, &json!([lines]).to_string(), None).unwrap();
    drop(db);
    let mut all = String::new();
    loop {
        let (out, _) = home.run("grok", "PostToolUse", &session);
        let Some(text) = out.pointer("/hookSpecificOutput/additionalContext").and_then(Value::as_str) else { break };
        assert!(text.encode_utf16().count() <= 9_800);
        all.push_str(text);
        all.push('\n');
    }
    assert_eq!(all, lines);
}

#[test]
fn failures_fall_back_to_js_and_never_exit_with_two() {
    // 시간 초과, 망가진 runtime.db, 되돌리기 스위치(환경변수와 파일)에서 JS 훅이 같은 답을 낸다.
    let broken = home();
    fs::create_dir_all(broken.state()).unwrap();
    fs::write(broken.state().join("runtime.db"), "이것은 데이터베이스가 아니다".repeat(100)).unwrap();
    let switched = home();
    fs::create_dir_all(switched.state()).unwrap();
    fs::write(switched.state().join("hook-engine"), "js\n").unwrap();
    let plain = home();
    for (home, set) in [(&broken, &[][..]), (&switched, &[][..]), (&plain, &[("DOTSKILLS_HOOK_TIMEOUT_MS", "0")][..]), (&plain, JS)] {
        for host in HOSTS {
            let session = format!("{host}{}", set.len() + set.first().map_or(0, |(name, _)| name.len()));
            let (out, path) = home.run_with(host, "PreToolUse", &edit(host, &session, &home.work, "pay/a.ts"), set);
            assert_eq!(path, "js");
            assert!(denial(&out).is_some_and(|reason| reason.contains("결제")), "{host}: {out}");
        }
    }
    // 환경변수가 파일보다 앞선다.
    let call = edit("claude", "env", &switched.work, "pay/a.ts");
    assert_eq!(switched.run_with("claude", "PreToolUse", &call, &[("DOTSKILLS_HOOK_ENGINE", "rust")]).1, "native");
}

/// 엔진도 node 도 못 쓰면 막지 않고 지나간다.
#[test]
fn without_node_the_hook_fails_open() {
    let home = home();
    for host in HOSTS {
        let empty = [("DOTSKILLS_HOOK_ENGINE", "js"), ("PATH", "")];
        let (out, _) = home.run_with(host, "PreToolUse", &edit(host, "s", &home.work, "pay/a.ts"), &empty);
        assert_eq!(out, if host == "opencode" { json!({"context": "", "block": ""}) } else { json!({}) });
    }
    let missing_host = Command::new(env!("CARGO_BIN_EXE_dotskills")).args(["hook", "PreToolUse"]).output().unwrap();
    assert_eq!(missing_host.status.code(), Some(64), "2 는 호스트가 거부로 읽는다");
    let contract = Command::new(env!("CARGO_BIN_EXE_dotskills")).args(["hook", "--contract"]).output().unwrap();
    assert_eq!(String::from_utf8_lossy(&contract.stdout).trim(), "dotskills-hook 1");
}

/// 엔진이 모르는 플러그인의 가드는 JS 로 돈다. 조용히 통과시키지 않는다.
#[test]
fn guards_of_other_plugins_stay_in_js() {
    let home = home();
    let guard = home.dot.join("guard");
    fs::create_dir_all(guard.join("hooks")).unwrap();
    fs::write(guard.join("deny.mjs"), "console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: '가드' } }));").unwrap();
    let hooks = json!({"hooks": {"PreToolUse": [{"hooks": [{"type": "command", "command": "node \"${CLAUDE_PLUGIN_ROOT}/deny.mjs\""}]}]}});
    fs::write(guard.join("hooks/hooks.json"), hooks.to_string()).unwrap();
    let call = edit("grok", "s", &home.work, "free/a.ts");
    let out = home.raw("grok", "PreToolUse", &slash(&guard.join("hooks/hooks.json")), call.to_string().as_bytes(), &[]);
    assert_eq!(denial(&serde_json::from_slice(&out.stdout).unwrap()).as_deref(), Some("가드"));
}

#[test]
fn parallel_calls_deny_once_and_are_never_busy() {
    let home = home();
    // 다른 쪽이 짧은 쓰기를 이어 가는 동안에도 기다려서 해낸다.
    let state = home.state();
    fs::create_dir_all(&state).unwrap();
    let until = Instant::now() + Duration::from_secs(3);
    let results: Vec<_> = std::thread::scope(|scope| {
        scope.spawn(|| {
            let mut db = RuntimeDb::open(&state).unwrap();
            while Instant::now() < until {
                db.set("noise", "k", "v", None).unwrap();
            }
        });
        let calls: Vec<_> = (0..24)
            .map(|at| {
                let home = &home;
                scope.spawn(move || home.run("claude", "PreToolUse", &edit("claude", &format!("p{}", at % 3), &home.work, "pay/a.ts")))
            })
            .collect();
        calls.into_iter().map(|call| call.join().unwrap()).collect()
    });
    assert!(results.iter().all(|(_, path)| path == "native"), "잠금 때문에 JS 로 넘어간 호출이 있다");
    assert_eq!(results.iter().filter(|(out, _)| denial(out).is_some()).count(), 3, "세션마다 한 번");
}

/// 결정 목록은 엔진이, 허브 브리프는 다리가 낸다. 둘을 이어도 상한 안이고, 한 줄로 적은 목표와 제약은 온전한 JSON 으로 남는다.
#[test]
fn a_long_hub_brief_keeps_its_goal_next_to_the_decisions() {
    let home = home();
    let owns: Vec<String> = (0..11).map(|at| format!("src/module-{at}/**")).collect();
    let brief = format!(
        "[HUB-OVER-SUMMARY] [GROUND-TRUTH]\nbrief_hash: {}\n{}",
        "b".repeat(64),
        json!({"issue": {"id": "HUB-1", "goal": format!("{}GOAL_END", "목표".repeat(4_700)), "owns": owns}, "nodes": [{"id": "N-1", "kind": "Constraint", "title": "규칙", "body": "RULE_ONE", "immutable": true}]}),
    );
    let skills = home.dot.join("skills");
    for dir in [skills.join("project-journal"), skills.join("plugins/cache/dotskills/project-journal/1.0.0")] {
        fs::create_dir_all(dir.join("hooks")).unwrap();
        let hook = json!({"type": "command", "command": r#"node "${CLAUDE_PLUGIN_ROOT}/brief.mjs""#, "timeout": 15});
        fs::write(dir.join("hooks/session-start.json"), json!({"hooks": {"SessionStart": [{"hooks": [hook]}]}}).to_string()).unwrap();
        let answer = json!({"hookSpecificOutput": {"hookEventName": "SessionStart", "additionalContext": brief}});
        fs::write(dir.join("brief.mjs"), format!("process.stdout.write(JSON.stringify({answer}));")).unwrap();
    }
    fs::write(skills.join("config.toml"), "[plugins.\"project-journal@dotskills\"]\nenabled = true\n").unwrap();
    for (host, set) in [("claude", &[][..]), ("codex", &[][..]), ("claude", JS), ("codex", JS)] {
        let input = json!({"session_id": format!("long-{host}{}", set.len()), "cwd": slash(&home.work), "hook_event_name": "SessionStart", "source": "startup"});
        let (out, path) = home.run_with(host, "SessionStart", &input, set);
        assert_eq!(path, if set.is_empty() { "native" } else { "js" }, "{host}");
        let text = out.pointer("/hookSpecificOutput/additionalContext").and_then(Value::as_str).unwrap();
        assert!(text.encode_utf16().count() <= 9_800, "{host}");
        assert!(text.contains("결제 금액은 서버에서만 정한다"), "{host}: 결정 목록이 빠졌다");
        let body: Value = text.lines().find(|line| line.starts_with("{\"issue\"")).and_then(|line| serde_json::from_str(line).ok()).unwrap_or_else(|| panic!("{host}: 브리프 본문이 없다\n{text}"));
        assert!(body["issue"]["goal"].as_str().unwrap().ends_with("GOAL_END"), "{host}");
        assert_eq!(body["nodes"][0]["body"], "RULE_ONE", "{host}");
        assert_eq!(body["issue"]["owns"], json!(owns), "{host}: 자리가 남는데 경로를 줄였다");
    }
}
