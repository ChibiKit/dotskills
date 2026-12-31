//! 다섯 호스트의 서로 다른 훅 입력을 [`NormalizedHookEvent`] 하나로 바꾼다. 표준 입력의 글만 보고 정하며 환경변수와 디스크는 보지 않는다.
//! JS 쪽 짝은 `scripts/hook-bridge.mjs` 의 `normalizeHookEvent` 다. 둘은 `tests/hook-golden-contract.json` 하나로 맞춘다.
use super::text;
use serde_json::{json, Map, Value};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Host {
    Claude,
    Codex,
    Antigravity,
    OpenCode,
    Grok,
}

impl Host {
    pub fn parse(name: &str) -> Option<Self> {
        Some(match name {
            "claude" => Self::Claude,
            "codex" => Self::Codex,
            "antigravity" | "agy" => Self::Antigravity,
            "opencode" => Self::OpenCode,
            "grok" => Self::Grok,
            _ => return None,
        })
    }

    pub fn name(self) -> &'static str {
        match self {
            Self::Claude => "claude",
            Self::Codex => "codex",
            Self::Antigravity => "antigravity",
            Self::OpenCode => "opencode",
            Self::Grok => "grok",
        }
    }
}

/// 이 훅이 맡는 이벤트. 나머지는 JS 다리에 등록된 그대로다.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Event {
    SessionStart,
    PreToolUse,
    PostToolUse,
    /// Antigravity 가 모델을 부르기 직전.
    PreInvocation,
}

impl Event {
    pub fn parse(name: &str) -> Option<Self> {
        Some(match name {
            "SessionStart" => Self::SessionStart,
            "PreToolUse" => Self::PreToolUse,
            "PostToolUse" => Self::PostToolUse,
            "PreInvocation" => Self::PreInvocation,
            _ => return None,
        })
    }

    pub fn name(self) -> &'static str {
        match self {
            Self::SessionStart => "SessionStart",
            Self::PreToolUse => "PreToolUse",
            Self::PostToolUse => "PostToolUse",
            Self::PreInvocation => "PreInvocation",
        }
    }
}

/// 비어 있지 않은 세션 ID.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SessionId(String);

/// 비어 있지 않은 하위 에이전트 ID.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AgentId(String);

impl SessionId {
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl AgentId {
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

/// 이름과 입력 칸을 Claude 의 것으로 맞춘 도구 호출.
#[derive(Debug, Clone, PartialEq)]
pub struct Tool {
    pub name: String,
    pub input: Value,
}

#[derive(Debug, Clone, PartialEq)]
pub struct NormalizedHookEvent {
    pub host: Host,
    pub event: Event,
    pub session: Option<SessionId>,
    pub agent: Option<AgentId>,
    pub parents: Vec<SessionId>,
    pub cwd: Option<String>,
    pub source: Option<String>,
    pub tool: Option<Tool>,
    /// 한 발화 안에서 몇 번째 모델 호출인지. Antigravity 는 0 이면 칸을 뺀다.
    pub invocation: u64,
}

fn text_of(value: Option<&Value>) -> Option<String> {
    value.and_then(Value::as_str).filter(|s| !text::trim(s).is_empty()).map(str::to_owned)
}

fn first_text(input: &Map<String, Value>, keys: &[&str]) -> Option<String> {
    keys.iter().find_map(|key| text_of(input.get(*key)))
}

/// JS 의 `a ?? b`: 없거나 null 이면 다음.
fn first<'a>(input: &'a Map<String, Value>, keys: &[&str]) -> Option<&'a Value> {
    keys.iter().find_map(|key| input.get(*key).filter(|v| !v.is_null()))
}

fn canonical_name(host: Host, name: &str) -> &str {
    match host {
        Host::Claude | Host::Codex => name,
        Host::Antigravity => match name {
            "write_file" | "write_to_file" => "Write",
            "edit_file" | "replace_file_content" => "Edit",
            "multi_replace_file_content" => "MultiEdit",
            "run_command" => "Bash",
            other => other,
        },
        Host::OpenCode => match name {
            "bash" => "Bash",
            "powershell" => "PowerShell",
            "edit" => "Edit",
            "multiedit" => "MultiEdit",
            "write" => "Write",
            "task" => "Task",
            other => other,
        },
        Host::Grok => match name {
            "run_terminal_command" | "run_terminal_cmd" | "Shell" => "Bash",
            "spawn_subagent" => "Task",
            "search_replace" | "hashline_edit" | "StrReplace" => "Edit",
            "write" => "Write",
            "EditNotebook" => "NotebookEdit",
            "read_file" | "hashline_read" => "Read",
            "grep" | "hashline_grep" => "Grep",
            "list_dir" => "LS",
            "web_fetch" => "WebFetch",
            "web_search" => "WebSearch",
            other => other,
        },
    }
}

fn canonical_input(host: Host, input: Value) -> Value {
    let Value::Object(mut args) = input else {
        return input;
    };
    let mut put = |key: &str, from: &[&str]| {
        if let Some(value) = first(&args, from).filter(|v| v.as_str() != Some("")).cloned() {
            args.insert(key.into(), value);
        }
    };
    match host {
        Host::Claude | Host::Codex => {}
        Host::Antigravity => {
            put("command", &["CommandLine"]);
            put("file_path", &["TargetFile", "Path"]);
        }
        Host::OpenCode => {
            put("file_path", &["filePath"]);
            args.remove("filePath");
        }
        Host::Grok => {
            put("file_path", &["file_path", "filePath", "path", "target_notebook"]);
            put("content", &["content", "contents"]);
        }
    }
    Value::Object(args)
}

fn tool_of(host: Host, input: &Map<String, Value>) -> Option<Tool> {
    let (name, args) = match input.get("toolCall").and_then(Value::as_object) {
        Some(call) => (call.get("name"), first(call, &["args"])),
        None => (
            first(input, &["tool_name", "toolName", "tool"]),
            first(input, &["tool_input", "toolInput", "input", "args"]),
        ),
    };
    Some(Tool {
        name: canonical_name(host, name?.as_str()?).to_owned(),
        input: canonical_input(host, args.cloned().unwrap_or_else(|| json!({}))),
    })
}

impl NormalizedHookEvent {
    /// 객체가 아니면 `None`.
    pub fn from_payload(host: Host, event: Event, payload: &Value) -> Option<Self> {
        let input = payload.as_object()?;
        let parents: Vec<_> = match input.get("parent_session_ids") {
            Some(Value::Array(ids)) => ids.iter().filter_map(|id| text_of(Some(id))).collect(),
            one => text_of(one).into_iter().collect(),
        };
        let source = text_of(input.get("source"));
        let source = match (host, event) {
            (Host::Grok, Event::SessionStart) => {
                Some(if source.as_deref() == Some("load") { "resume" } else { "startup" }.to_owned())
            }
            (Host::Antigravity | Host::OpenCode, Event::SessionStart) => source.or_else(|| Some("startup".into())),
            (Host::Claude | Host::Codex | Host::Antigravity | Host::OpenCode | Host::Grok, _) => source,
        };
        Some(Self {
            host,
            event,
            session: first_text(input, &["session_id", "sessionId", "sessionID", "conversationId"]).map(SessionId),
            agent: first_text(input, &["agent_id", "agentId"]).map(AgentId),
            parents: parents.into_iter().map(SessionId).collect(),
            cwd: first_text(input, &["cwd", "workspaceRoot"])
                .or_else(|| text_of(input.get("workspacePaths").and_then(|paths| paths.get(0)))),
            source,
            tool: match event {
                Event::PreToolUse | Event::PostToolUse => tool_of(host, input),
                Event::SessionStart | Event::PreInvocation => None,
            },
            invocation: match event {
                Event::PreInvocation => input.get("invocationNum").and_then(Value::as_u64).unwrap_or(0),
                Event::SessionStart | Event::PreToolUse | Event::PostToolUse => 0,
            },
        })
    }

    /// 골든 계약에 적는 꼴. 없는 칸은 뺀다.
    pub fn to_json(&self) -> Value {
        let mut out = Map::new();
        out.insert("host".into(), self.host.name().into());
        out.insert("event".into(), self.event.name().into());
        let mut put = |key: &str, value: Option<&str>| {
            if let Some(value) = value {
                out.insert(key.into(), value.into());
            }
        };
        put("session_id", self.session.as_ref().map(SessionId::as_str));
        put("agent_id", self.agent.as_ref().map(AgentId::as_str));
        put("cwd", self.cwd.as_deref());
        put("source", self.source.as_deref());
        if !self.parents.is_empty() {
            let ids: Vec<_> = self.parents.iter().map(SessionId::as_str).collect();
            out.insert("parent_session_ids".into(), json!(ids));
        }
        if let Some(tool) = &self.tool {
            out.insert("tool_name".into(), tool.name.as_str().into());
            out.insert("tool_input".into(), tool.input.clone());
        }
        if self.invocation > 0 {
            out.insert("invocation".into(), self.invocation.into());
        }
        Value::Object(out)
    }
}
