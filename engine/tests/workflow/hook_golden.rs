//! `tests/hook-golden-contract.json` 을 엔진의 정규화와 출력에 대 본다. JS 쪽은 `tests/hook-golden-contract.test.mjs` 다.
use dotskills::hook::normalize::{Event, Host, NormalizedHookEvent};
use dotskills::hook::render::{render, Answer};
use dotskills::hook::target::{GATED, KEY_READERS};
use dotskills::hook::{classify, Env, Plan, Work};
use serde_json::Value;
use std::path::Path;

fn repo_json(path: &str) -> Value {
    let file = Path::new(env!("CARGO_MANIFEST_DIR")).join("..").join(path);
    serde_json::from_slice(&std::fs::read(file).unwrap()).unwrap()
}

fn who(case: &Value) -> (Host, Event) {
    (Host::parse(case["host"].as_str().unwrap()).unwrap(), Event::parse(case["event"].as_str().unwrap()).unwrap())
}

#[test]
fn inputs_become_one_shape() {
    for case in repo_json("tests/hook-golden-contract.json")["inputs"].as_array().unwrap() {
        let (host, event) = who(case);
        let found = NormalizedHookEvent::from_payload(host, event, &case["payload"]);
        assert_eq!(found.map_or(Value::Null, |call| call.to_json()), case["normalized"], "{case}");
    }
}

/// 칸의 차례까지 견주려고 계약 파일의 글을 그대로 쓴다. 답은 한 줄에 하나이고 `output` 이 마지막 칸이다.
#[test]
fn answers_match_the_contract_byte_for_byte() {
    let text = std::fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("../tests/hook-golden-contract.json")).unwrap();
    let mut differ = Vec::new();
    let mut hosts = std::collections::BTreeSet::new();
    for line in text.lines().skip_while(|line| !line.contains("\"answers\"")).filter_map(|line| line.trim().trim_end_matches(',').strip_suffix("}")) {
        let Some((_, want)) = line.split_once("\"output\":") else { continue };
        let case: Value = serde_json::from_str(&format!("{line}}}")).unwrap();
        let (host, event) = who(&case);
        hosts.insert(host.name());
        let answer = match (case["context"].as_str(), case["block"].as_str()) {
            (Some(text), _) => Answer::context(text.into()),
            (None, Some(reason)) => Answer::Deny(reason.into()),
            (None, None) => Answer::Pass,
        };
        let ours = render(host, event, &answer).to_string();
        if ours != want {
            differ.push(format!("엔진: {ours}\n계약: {want}"));
        }
    }
    assert_eq!(hosts.len(), 5);
    assert!(differ.is_empty(), "{}건이 다르다\n{}", differ.len(), differ.join("\n"));
}

/// 등록된 matcher 와 엔진이 보는 도구 이름이 갈리면 한쪽 호스트만 막는다.
#[test]
fn gated_names_follow_the_registered_matcher() {
    let hooks = repo_json("plugins/decision-memory/hooks/hooks.json");
    let matcher = hooks["hooks"]["PreToolUse"][0]["matcher"].as_str().unwrap();
    let mut registered: Vec<_> = matcher.trim_start_matches("^(").trim_end_matches(")$").split('|').collect();
    let mut ours = [&GATED[..], &KEY_READERS[..]].concat();
    registered.sort_unstable();
    ours.sort_unstable();
    assert_eq!(ours, registered);
}

/// Grok 에 등록하는 목록에서 정규화기가 읽기 도구로 보는 이름이 빠지면 개인키 차단이 불리지 않는다.
#[test]
fn grok_registers_every_read_tool_the_engine_denies() {
    let source = std::fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("../scripts/lib/plugin-hooks-install.mjs")).unwrap();
    let list = source.split_once("const GROK_GATED = \"").unwrap().1.split_once('"').unwrap().0;
    for name in ["read_file", "hashline_read", "grep", "hashline_grep"] {
        let call = format!(r#"{{"toolName":"{name}","toolInput":{{"path":"id_rsa"}}}}"#);
        assert!(matches!(classify(Host::Grok, Event::PreToolUse, call.as_bytes(), Env::default()), Plan::DenyPrivateKey), "{name}");
        assert!(list.split('|').any(|item| item == name), "{name} 이 등록 목록에 없다");
    }
}

/// `classify` 는 순수 함수라 여기서 `Pass` 면 파일도 DB 도 열지 않는다.
#[test]
fn irrelevant_calls_never_reach_the_disk() {
    let pass = |host, event, raw: &str, env| matches!(classify(host, event, raw.as_bytes(), env), Plan::Pass);
    let plain = Env::default();
    for host in [Host::Claude, Host::Codex, Host::Antigravity, Host::OpenCode, Host::Grok] {
        for event in [Event::SessionStart, Event::PreToolUse, Event::PostToolUse, Event::PreInvocation] {
            for raw in ["", "{", "null", "[]", "3"] {
                assert!(pass(host, event, raw, plain), "{host:?} {event:?} {raw}");
            }
        }
        for call in [r#"{"tool_name":"Read","tool_input":{"file_path":"a"}}"#, r#"{"tool_name":"Bash","tool_input":{"command":"ls -la"}}"#, r#"{"tool_name":"Bash"}"#] {
            assert!(pass(host, Event::PreToolUse, call, plain), "{host:?} {call}");
        }
        let edit = r#"{"session_id":"s","tool_name":"Edit","tool_input":{"file_path":"a"}}"#;
        assert!(pass(host, Event::PreToolUse, edit, Env { worker: true, ..plain }), "{host:?}");
        assert!(matches!(classify(host, Event::PreToolUse, edit.as_bytes(), plain), Plan::Native(_, Work::Gate(_))), "{host:?}");
        assert_eq!(pass(host, Event::PostToolUse, edit, plain), host != Host::Grok, "{host:?}");
    }
    assert!(pass(Host::Claude, Event::SessionStart, "{}", Env { under_grok: true, ..plain }));
}
