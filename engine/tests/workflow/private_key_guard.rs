//! 개인키 파일의 본문을 읽는 호출은 종료 코드 2 로 막고, 공개키·소스·목록·삭제·권한 명령은 하나도 막지 않는다.

use crate::hook_common::{repo, Sandbox};
use serde_json::{json, Value};
use std::process::Output;

/// 막고 지나가는 파일과 명령의 목록. JS 쪽 시험(`tests/private-key-guard.test.mjs`)도 같은 파일을 읽는다.
fn list(name: &str) -> Vec<Value> {
    let all: Value = serde_json::from_str(&std::fs::read_to_string(repo("tests/private-key-guard.json")).unwrap()).unwrap();
    let found = all[name].as_array().cloned().unwrap_or_default();
    assert!(found.len() > 10, "{name} 목록을 읽지 못했다");
    found
}

/// 시험하는 사람의 언어가 섞이지 않게 한다.
const ENGLISH: &[(&str, &str)] = &[("DOTSKILLS_LANG", ""), ("LANG", ""), ("LC_ALL", "")];

fn call(home: &Sandbox, host: &str, input: &Value, set: &[(&str, &str)]) -> Output {
    let set: Vec<_> = ENGLISH.iter().chain(set).copied().collect();
    home.raw(host, "PreToolUse", &home.hooks(), input.to_string().as_bytes(), &set)
}

fn tool(name: &str, input: Value) -> Value {
    json!({"session_id": "s", "tool_name": name, "tool_input": input})
}

/// Claude 의 답이 기대한 꼴인지. 막을 때는 Claude 의 결정 칸이 `deny` 이고, 지나갈 때는 빈 객체다. `ask`·`allow` 도 없어야 한다.
fn answers(out: &Output, denied: bool) -> bool {
    let Ok(answer) = serde_json::from_slice::<Value>(&out.stdout) else { return false };
    if denied {
        answer.pointer("/hookSpecificOutput/permissionDecision").is_some_and(|v| v == "deny")
    } else {
        answer == json!({})
    }
}

/// 막지 않은 것과 잘못 막은 것을 한꺼번에 알린다.
fn check(home: &Sandbox, calls: impl IntoIterator<Item = Value>, code: i32) {
    let right = |input: &Value| {
        let out = call(home, "claude", input, &[]);
        out.status.code() == Some(code) && answers(&out, code == 2)
    };
    let wrong: Vec<_> = calls.into_iter().filter(|input| !right(input)).map(|input| input.to_string()).collect();
    assert!(wrong.is_empty(), "종료 코드 {code} 와 그에 맞는 답이어야 하는 {}건\n{}", wrong.len(), wrong.join("\n"));
}

#[test]
fn read_tools_cannot_open_private_keys() {
    let home = Sandbox::new(json!([]));
    check(&home, list("keys").iter().map(|file| tool("Read", json!({"file_path": file}))), 2);
    let aliases = ["Read", "read", "READ_FILE", "read_file", "view_file", "View"].iter().flat_map(|name| {
        ["file_path", "path", "Path", "filePath", "AbsolutePath"].iter().map(move |field| tool(name, json!({*field: "certs/server.key"})))
    });
    check(&home, aliases, 2);
    check(&home, [tool("read_many_files", json!({"paths": ["a.md", "id_rsa"]})), tool("Grep", json!({"pattern": ".", "path": "server.key"}))], 2);
}

#[test]
fn public_keys_and_sources_are_readable() {
    let home = Sandbox::new(json!([]));
    check(&home, list("safeFiles").iter().map(|file| tool("Read", json!({"file_path": file}))), 0);
    // 쓰거나 이름만 보는 도구는 본문을 내지 않는다.
    check(&home, ["Write", "Glob"].map(|name| tool(name, json!({"file_path": "server.key", "path": "server.key"}))), 0);
    check(&home, [tool("Grep", json!({"pattern": "server.key", "path": "src"}))], 0);
    check(&home, [tool("Read", json!({"file_path": 3})), tool("Read", json!([])), tool("Bash", json!({"command": null}))], 0);
}

#[test]
fn shell_reads_are_denied() {
    let home = Sandbox::new(json!([]));
    check(&home, list("reads").iter().map(|pair| tool(pair[0].as_str().unwrap(), json!({"command": pair[1]}))), 2);
    check(&home, ["bash", "shell", "exec_command", "run_command", "run_terminal_cmd"].map(|name| tool(name, json!({"cmd": ["cat", "server.key"]}))), 2);
}

#[test]
fn shell_metadata_and_public_keys_pass() {
    let home = Sandbox::new(json!([]));
    check(&home, list("allowed").iter().map(|pair| tool(pair[0].as_str().unwrap(), json!({"command": pair[1]}))), 0);
}

/// 종료 코드를 읽는 호스트에도, 출력의 JSON 을 읽는 호스트에도 같은 사유가 간다.
#[test]
fn every_host_gets_the_reason_both_ways() {
    let home = Sandbox::new(json!([]));
    let calls = [
        ("claude", tool("Read", json!({"file_path": "id_rsa"})), "/hookSpecificOutput/permissionDecisionReason", Some("/hookSpecificOutput/permissionDecision")),
        ("codex", tool("exec_command", json!({"cmd": "cat id_rsa"})), "/hookSpecificOutput/permissionDecisionReason", Some("/hookSpecificOutput/permissionDecision")),
        ("antigravity", json!({"conversationId": "s", "toolCall": {"name": "view_file", "args": {"AbsolutePath": "/srv/id_rsa"}}}), "/reason", Some("/decision")),
        ("antigravity", json!({"conversationId": "s", "toolCall": {"name": "run_command", "args": {"CommandLine": "type id_rsa"}}}), "/reason", Some("/decision")),
        ("opencode", json!({"sessionID": "s", "tool": "read", "input": {"filePath": "id_rsa"}}), "/block", None),
        ("grok", json!({"sessionId": "s", "toolName": "read_file", "toolInput": {"path": "id_rsa"}}), "/hookSpecificOutput/permissionDecisionReason", Some("/hookSpecificOutput/permissionDecision")),
    ];
    for (host, input, field, decision) in calls {
        // 작업자도, JS 로 되돌린 세션도 막는다.
        for set in [&[][..], &[("DUALTRACK_CODEX", "1")], &[("DOTSKILLS_HOOK_ENGINE", "js")]] {
            let out = call(&home, host, &input, set);
            assert_eq!(out.status.code(), Some(2), "{host} {input}");
            let answer: Value = serde_json::from_slice(&out.stdout).unwrap();
            // OpenCode 는 결정 칸이 따로 없고 `block` 에 적힌 사유가 곧 거부다.
            if let Some(decision) = decision {
                assert_eq!(answer.pointer(decision).and_then(Value::as_str), Some("deny"), "{host}: {answer}");
            }
            let reason = answer.pointer(field).and_then(Value::as_str).unwrap_or_else(|| panic!("{host}: {answer}"));
            assert!(reason.contains("private key") && reason.contains(".pub"), "{reason}");
            assert!(String::from_utf8_lossy(&out.stderr).contains(reason), "{host}");
            assert!(!reason.contains("id_rsa"), "경로를 되풀이하지 않는다");
        }
    }
    assert!(!home.state().exists(), "막은 호출은 상태를 남기지 않는다");
}

#[test]
fn the_reason_follows_the_language() {
    let home = Sandbox::new(json!([]));
    let input = tool("Read", json!({"file_path": "server.key"}));
    for (set, korean) in [
        (&[][..], false),
        (&[("LANG", "en_US.UTF-8")], false),
        (&[("LANG", "ko_KR.UTF-8")], true),
        (&[("LC_ALL", "ko_KR.UTF-8")], true),
        (&[("DOTSKILLS_LANG", "ko")], true),
        (&[("DOTSKILLS_LANG", "KO-kr"), ("LANG", "en_US.UTF-8")], true),
        (&[("DOTSKILLS_LANG", "en"), ("LANG", "ko_KR.UTF-8"), ("LC_ALL", "ko_KR.UTF-8")], false),
    ] {
        let out = call(&home, "claude", &input, set);
        let reason = String::from_utf8_lossy(&out.stderr).into_owned();
        assert_eq!(out.status.code(), Some(2));
        assert_eq!(reason.contains("개인키"), korean, "{set:?}: {reason}");
        assert!(reason.contains(".pub"), "{reason}");
    }
}
