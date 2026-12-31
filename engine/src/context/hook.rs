use super::store;
use serde_json::{json, Value};
use std::path::Path;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HostKind {
    Claude,
    Codex,
    Antigravity,
    OpenCode,
    Grok,
}

pub struct HookInput {
    pub host: HostKind,
    pub tool_name: String,
    pub command_or_target: String,
    pub cwd: String,
    pub session_id: String,
    pub tool_use_id: String,
    pub output_text: String,
    pub tool_response: Value,
    pub in_subagent: bool,
}

fn is_excluded_source_tool(tool_name: &str) -> bool {
    matches!(
        tool_name.trim().to_ascii_lowercase().as_str(),
        "read"
            | "write"
            | "edit"
            | "multiedit"
            | "notebookedit"
            | "grep"
            | "glob"
            | "apply_patch"
            | "view_file"
            | "view_file_outline"
            | "view_code_item"
            | "write_to_file"
            | "replace_file_content"
            | "multi_replace_file_content"
            | "grep_search"
            | "find_by_name"
            | "list_dir"
    )
}

fn is_target_tool(tool_name: &str) -> bool {
    if is_excluded_source_tool(tool_name) {
        return false;
    }
    let lower = tool_name.trim().to_ascii_lowercase();
    matches!(
        lower.as_str(),
        "bash"
            | "powershell"
            | "shell"
            | "shell_command"
            | "exec_command"
            | "run_command"
            | "run_terminal_cmd"
            | "command_status"
            | "webfetch"
            | "web_fetch"
            | "fetch"
            | "read_url_content"
    ) || lower.contains("bash")
        || lower.contains("shell")
        || lower.contains("command")
        || lower.contains("fetch")
}

fn extract_str(v: Option<&Value>) -> String {
    match v {
        Some(Value::String(s)) => s.clone(),
        _ => String::new(),
    }
}

fn extract_response_text(v: &Value) -> String {
    if let Some(s) = v.get("tool_response").and_then(Value::as_str) {
        return s.to_string();
    }
    if let Some(obj) = v.get("tool_response").and_then(Value::as_object) {
        let mut parts = Vec::new();
        for key in ["stdout", "stderr", "output", "content", "text", "body", "result"] {
            if let Some(val) = obj.get(key) {
                if let Some(s) = val.as_str() {
                    if !s.is_empty() {
                        parts.push(s.to_string());
                    }
                } else if let Some(arr) = val.as_array() {
                    for item in arr {
                        if let Some(t) = item.get("text").and_then(Value::as_str) {
                            if !t.is_empty() {
                                parts.push(t.to_string());
                            }
                        }
                    }
                }
            }
        }
        if !parts.is_empty() {
            return parts.join("\n");
        }
        return serde_json::to_string(obj).unwrap_or_default();
    }
    for key in ["tool_output", "toolResponse", "output", "result"] {
        if let Some(s) = v.get(key).and_then(Value::as_str) {
            return s.to_string();
        }
    }
    String::new()
}

/// Claude Code에서 요약으로 바꿔도 안전한 텍스트 필드. 없으면 원문을 그대로 둔다.
///
/// `updatedToolOutput`은 도구의 출력 모양과 같아야 한다. 다르면 Claude Code가 거부하고
/// 원문을 보내므로, 실측으로 확인한 도구와 필수 필드·자료형만 받는다.
fn claude_replaceable_field(inp: &HookInput, cap_bytes: usize) -> Option<(&'static str, &str)> {
    let response = inp.tool_response.as_object()?;
    let has_all = |keys: &[&str], is_type: fn(&Value) -> bool| {
        keys.iter().all(|key| response.get(*key).is_some_and(is_type))
    };
    let is_fetch = inp.tool_name == "WebFetch";
    let fields: &[&'static str] = match inp.tool_name.as_str() {
        "Bash" | "PowerShell" if has_all(&["interrupted", "isImage"], Value::is_boolean) => {
            &["stdout", "stderr"]
        }
        "WebFetch"
            if has_all(&["codeText", "url"], Value::is_string)
                && has_all(&["bytes", "code", "durationMs"], Value::is_number) =>
        {
            &["result"]
        }
        _ => return None,
    };
    let texts = fields
        .iter()
        .map(|&key| Some((key, response.get(key)?.as_str()?)))
        .collect::<Option<Vec<_>>>()?;
    if texts.iter().map(|(_, text)| text.len()).sum::<usize>() <= cap_bytes {
        return None;
    }
    // WebFetch만 가진 하위 에이전트는 셸이 없어 run_id로 원문을 찾을 수 없다.
    if is_fetch && inp.in_subagent {
        return None;
    }
    // Read 도구처럼 셸로 읽은 소스·문서·diff도 원문 그대로 보여야 한다.
    if !is_fetch && super::command::reads_source(&inp.command_or_target, inp.tool_name == "PowerShell") {
        return None;
    }
    // 이미지는 stdout이 데이터 자체다. persistedOutputPath 키가 있으면 Claude Code가 이미
    // 원문을 파일로 저장하고 약 2KB 미리보기만 보내므로, 바꾸면 검색 안내까지 잘린다.
    if response.get("isImage").and_then(Value::as_bool) == Some(true)
        || response.contains_key("persistedOutputPath")
    {
        return None;
    }
    texts.into_iter().max_by_key(|(_, text)| text.len())
}

/// Grok이 모델에게 보여 주는 글 가운데 요약으로 바꿔도 안전한 것. 없으면 원문을 그대로 둔다.
///
/// 셸 결과는 `output_for_prompt`, 웹 페치는 `content`에 그 글이 있다. 결과가 128 KiB를 넘으면
/// 객체 대신 글 전체가 문자열로 온다. 그 밖의 모양은 무엇인지 모르므로 건드리지 않는다.
fn grok_replaceable_text(inp: &HookInput, cap_bytes: usize) -> Option<&str> {
    let is_fetch = inp.tool_name.to_ascii_lowercase().contains("fetch");
    let field = if is_fetch { "content" } else { "output_for_prompt" };
    let text = match &inp.tool_response {
        Value::String(text) => text.as_str(),
        response => response.get(field)?.as_str()?,
    };
    if text.len() <= cap_bytes {
        return None;
    }
    // 웹 페치만 가진 하위 에이전트는 셸이 없어 run_id로 원문을 찾을 수 없다.
    if is_fetch {
        return (!inp.in_subagent).then_some(text);
    }
    // Windows에서는 PowerShell과 Git Bash 가운데 무엇으로 돌았는지 입력에 없다. 한쪽으로라도 파일을 읽으면 둔다.
    let reads = |powershell| super::command::reads_source(&inp.command_or_target, powershell);
    (!reads(false) && !reads(true)).then_some(text)
}

/// 요약하면서 잃으면 안 되는 셸 결과의 값. Grok은 `updatedToolOutput` 문자열로 결과 전체를 바꾼다.
fn grok_result_note(response: &Value) -> String {
    let mut note = String::new();
    if let Some(code) = response.get("exit_code").and_then(Value::as_i64) {
        note.push_str(&format!("exit code: {code}\n"));
    }
    if response.get("truncated").and_then(Value::as_bool) == Some(true) {
        if let Some(file) = response.get("output_file").and_then(Value::as_str).filter(|f| !f.is_empty()) {
            note.push_str(&format!("full output: {file}\n"));
        }
    }
    note
}

pub fn parse_hook_input(raw: &str, host_override: Option<&str>) -> Option<HookInput> {
    let v: Value = serde_json::from_str(raw).ok()?;
    let obj = v.as_object()?;

    let is_agy = obj.contains_key("toolCall");
    let host = match host_override.map(|s| s.trim().to_ascii_lowercase()).as_deref() {
        Some("opencode") => HostKind::OpenCode,
        Some("antigravity") | Some("agy") => HostKind::Antigravity,
        Some("codex") => HostKind::Codex,
        Some("claude") => HostKind::Claude,
        Some("grok") => HostKind::Grok,
        _ if is_agy => HostKind::Antigravity,
        _ if obj.contains_key("sessionID") || obj.contains_key("callID") => HostKind::OpenCode,
        _ if obj.get("transcript_path").and_then(Value::as_str).is_some_and(|p| p.contains(".codex")) => HostKind::Codex,
        _ => HostKind::Claude,
    };

    let (tool_name, args_val) = if is_agy {
        let tc = obj.get("toolCall")?;
        (
            extract_str(tc.get("name")),
            tc.get("args").cloned().unwrap_or(Value::Null),
        )
    } else {
        let tn = obj
            .get("tool_name")
            .or_else(|| obj.get("tool"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let ti = obj
            .get("tool_input")
            .or_else(|| obj.get("args"))
            .cloned()
            .unwrap_or(Value::Null);
        (tn, ti)
    };

    let command_or_target = ["command", "CommandLine", "cmd", "url", "uri"]
        .iter()
        .find_map(|k| args_val.get(*k).and_then(Value::as_str))
        .unwrap_or("")
        .to_string();

    let cwd = obj
        .get("cwd")
        .or_else(|| args_val.get("Cwd"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();

    let session_id = obj
        .get("session_id")
        .or_else(|| obj.get("sessionID"))
        .or_else(|| obj.get("conversationId"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();

    let tool_use_id = extract_str(obj.get("tool_use_id"));
    let output_text = extract_response_text(&v);

    Some(HookInput {
        host,
        tool_name,
        command_or_target,
        cwd,
        session_id,
        tool_use_id,
        output_text,
        tool_response: obj.get("tool_response").cloned().unwrap_or(Value::Null),
        in_subagent: obj.get("agent_id").is_some_and(|id| !id.is_null()),
    })
}

pub fn process_hook(
    raw_stdin: &str,
    host_override: Option<&str>,
    db_path: &Path,
    cap_bytes: usize,
    max_age_hours: i64,
) -> Value {
    let Some(inp) = parse_hook_input(raw_stdin, host_override) else {
        return json!({});
    };
    if !is_target_tool(&inp.tool_name) {
        return json!({});
    }
    let claude_field = claude_replaceable_field(&inp, cap_bytes);
    let text = match (&inp.host, claude_field) {
        (HostKind::Claude, Some((_, text))) => text,
        (HostKind::Claude, None) => return json!({}),
        (HostKind::Grok, _) => match grok_replaceable_text(&inp, cap_bytes) {
            Some(text) => text,
            None => return json!({}),
        },
        _ if inp.output_text.len() < cap_bytes => return json!({}),
        _ => inp.output_text.as_str(),
    };

    // 압축 요약을 먼저 만들어 실제 절감 바이트(원문 − 요약)를 정확히 기록한다.
    let cfg = super::compress::CompressConfig::from_env();
    let original = if inp.host == HostKind::Grok { text } else { inp.output_text.as_str() };
    // 옛 판 Codex 플러그인은 제 훅으로도 이 엔진을 부른다. 설치기가 적은 훅과 함께 돌아도 요약은 한 번만 붙인다.
    let run_id = if inp.host == HostKind::Codex && !inp.tool_use_id.is_empty() {
        store::call_run_id(&inp.session_id, &inp.tool_use_id, original)
    } else {
        store::new_run_id(&inp.tool_name, &inp.command_or_target, original)
    };
    let mut summary = super::compress::summarize(&run_id, text, &cfg);
    if inp.host == HostKind::Grok {
        summary.insert_str(0, &grok_result_note(&inp.tool_response));
    }
    let saved_bytes = match inp.host {
        // additionalContext는 원문 옆에 덧붙을 뿐이라 줄어드는 양이 없다.
        HostKind::Codex => None,
        _ => Some(text.len().saturating_sub(summary.len())),
    };
    if matches!(inp.host, HostKind::Claude | HostKind::Grok) && saved_bytes == Some(0) {
        return json!({});
    }

    let stored = store::store_output(
        db_path,
        &run_id,
        match inp.host {
            HostKind::Claude => "claude",
            HostKind::Codex => "codex",
            HostKind::Antigravity => "antigravity",
            HostKind::OpenCode => "opencode",
            HostKind::Grok => "grok",
        },
        &inp.tool_name,
        &inp.command_or_target,
        &inp.cwd,
        &inp.session_id,
        original,
        saved_bytes,
        max_age_hours,
    );
    // fail-open: DB 잠금·오류로 담지 못했거나 상한 때문에 남기지 못했으면 원문을 그대로 둔다.
    if !stored.is_ok_and(|stored| stored.kept) {
        return json!({});
    }

    match inp.host {
        HostKind::Antigravity | HostKind::OpenCode => json!({
            "overwriteResult": summary,
            "runId": run_id,
        }),
        HostKind::Claude => {
            let mut updated = inp.tool_response.clone();
            if let Some((field, _)) = claude_field {
                updated[field] = Value::String(summary);
            }
            json!({
                "hookSpecificOutput": {
                    "hookEventName": "PostToolUse",
                    "updatedToolOutput": updated
                }
            })
        }
        HostKind::Grok => json!({
            "hookSpecificOutput": {
                "hookEventName": "PostToolUse",
                "updatedToolOutput": summary
            }
        }),
        HostKind::Codex => json!({
            "hookSpecificOutput": {
                "hookEventName": "PostToolUse",
                "additionalContext": summary
            }
        }),
    }
}
