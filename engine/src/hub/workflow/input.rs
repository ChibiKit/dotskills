//! 훅이 표준 입력으로 주는 JSON 객체 하나. 여기서 자료형까지 확인하고, 그 뒤의 판정은 이 값만 본다.
//!
//! 모르는 이벤트·칸·자료형은 받지 않는다. 오타 난 칸을 조용히 버리면 검사가 빠진 줄 모른다.
use super::{
    shell::{self, Dialect},
    targets::{patch_targets, Plan, Unclear},
};
use serde::Deserialize;
use serde_json::Value;
use std::{
    io::Read,
    path::{Path, PathBuf},
};

/// 호스트 어댑터는 파일 본문을 빼고 보낸다. 이보다 크면 잘못된 입력이다.
const MAX_BYTES: u64 = 8 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
pub enum Event {
    PreToolUse,
    /// 턴의 끝. 처음 어긋났을 때 한 번만 막는다.
    Stop,
    /// 완료를 관리하는 실행기가 부르는 명시 검사. 언제나 막는다.
    Complete,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Host {
    Claude,
    Codex,
    Antigravity,
    #[serde(rename = "opencode")]
    OpenCode,
    Grok,
}

/// 맡은 일. 어느 이슈 상태에서 일해도 되는지를 가른다.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    #[default]
    Implement,
    Review,
    Qa,
    Verify,
    Release,
}

impl Role {
    pub(super) fn parse(text: &str) -> Option<Self> {
        serde_json::from_value(Value::String(text.to_lowercase())).ok()
    }
}

/// 이번 턴에 부른 도구 하나.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Call {
    pub tool_name: String,
    #[serde(default)]
    pub tool_input: Value,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Request {
    pub event: Event,
    #[serde(default)]
    pub host: Option<Host>,
    /// 신뢰한 호스트가 정한 작업 루트. `.dotskills/` 가 놓이는 폴더다.
    #[serde(default)]
    pub project_root: Option<PathBuf>,
    #[serde(default)]
    pub cwd: Option<PathBuf>,
    #[serde(default)]
    pub session_id: Option<String>,
    /// 이 일을 맡은 에이전트의 이름. 이슈의 담당자와 견준다.
    #[serde(default)]
    pub agent: Option<String>,
    #[serde(default)]
    pub tool_name: Option<String>,
    #[serde(default)]
    pub tool_input: Value,
    /// 없으면 이 호스트는 재진입을 알려 주지 않는다.
    #[serde(default)]
    pub stop_hook_active: Option<bool>,
    #[serde(default)]
    pub issue_id: Option<String>,
    #[serde(default)]
    pub role: Option<Role>,
    /// 이번 턴의 도구 호출. 없으면 호스트가 이력을 주지 않은 것이고, 빈 목록이면 아무것도 하지 않은 것이다.
    #[serde(default)]
    pub work: Option<Vec<Call>>,
    #[serde(default)]
    pub locale: Option<String>,
    /// 이 세션이 띄운 허브의 실제 포트.
    #[serde(default)]
    pub port: Option<u16>,
}

impl Request {
    /// 구조체는 이름 없이 순서대로 적은 배열로도 읽히므로 객체인지 먼저 본다.
    pub(super) fn read(source: impl Read) -> Option<Self> {
        let mut text = String::new();
        source.take(MAX_BYTES + 1).read_to_string(&mut text).ok()?;
        let fits = text.len() as u64 <= MAX_BYTES && text.trim_start().starts_with('{');
        fits.then(|| serde_json::from_str(&text).ok()).flatten()
    }
}

/// 위임 하나. 어느 티켓인지는 구조화한 칸이나 작업 지시의 첫 줄로만 안다.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Dispatch {
    /// 구조화한 칸에 적힌 글 그대로.
    pub ticket: Option<String>,
    /// 작업 지시의 글. 읽을 수 없으면 비어 있다.
    pub brief: String,
}

/// 도구가 하는 일의 갈래. 표에 없는 도구는 검사하지 않는다.
enum Tool {
    Edit,
    Shell(Option<Dialect>),
    Delegate,
    Other,
}

impl Tool {
    /// 다섯 호스트의 이름. 다리(`scripts/hook-bridge.mjs` 의 `TOOL_NAMES`)를 거치면 Claude 의 이름으로 온다.
    fn of(name: &str) -> Self {
        match name.trim().to_lowercase().as_str() {
            "edit" | "write" | "multiedit" | "notebookedit" | "apply_patch" | "patch" | "write_file" | "edit_file" | "write_to_file"
            | "replace_file_content" | "multi_replace_file_content" | "search_replace" | "hashline_edit" | "strreplace" | "editnotebook" => {
                Self::Edit
            }
            "bash" => Self::Shell(Some(Dialect::Posix)),
            "powershell" => Self::Shell(Some(Dialect::PowerShell)),
            "shell" | "shell_command" | "exec_command" | "local_shell" | "run_command" | "run_terminal_command" | "run_terminal_cmd" => {
                Self::Shell(None)
            }
            "agent" | "task" | "spawn_agent" | "subagent" | "spawn_subagent" | "invoke_subagent" => Self::Delegate,
            _ => Self::Other,
        }
    }
}

const PATH_KEYS: &[&str] =
    &["file_path", "filePath", "path", "target_file", "notebook_path", "target_notebook", "TargetFile", "Path"];
const PATCH_KEYS: &[&str] = &["command", "patch", "patchText", "input"];
const COMMAND_KEYS: &[&str] = &["command", "cmd", "CommandLine"];
const BRIEF_KEYS: &[&str] = &["prompt", "message", "task", "description"];
const TICKET_KEYS: &[&str] = &["issueId", "issue_id", "hubIssue"];

fn first<'a>(input: &'a Value, keys: &[&str]) -> Option<&'a Value> {
    keys.iter().filter_map(|key| input.get(key)).find(|value| !value.is_null())
}

fn text<'a>(input: &'a Value, keys: &[&str]) -> Option<&'a str> {
    keys.iter().filter_map(|key| input.get(key)?.as_str()).find(|text| !text.trim().is_empty())
}

/// 도구 호출 하나가 무엇을 바꾸는지. 바꾸는 것이 없으면 빈 계획이다.
pub(super) fn plan(name: &str, input: &Value, cwd: &Path) -> Plan {
    let mut plan = Plan::default();
    match Tool::of(name) {
        Tool::Other => {}
        Tool::Delegate => plan.dispatches.push(Dispatch {
            ticket: text(input, TICKET_KEYS).map(str::to_owned),
            brief: text(input, BRIEF_KEYS).unwrap_or_default().to_owned(),
        }),
        Tool::Shell(dialect) => match first(input, COMMAND_KEYS) {
            Some(Value::String(command)) => shell::read(command, dialect, cwd, &mut plan),
            Some(Value::Array(words)) => {
                let words: Vec<&str> = words.iter().filter_map(Value::as_str).collect();
                shell::read_words(&words, cwd, &mut plan);
            }
            _ => plan.unclear(Unclear::Scope),
        },
        Tool::Edit => edit(name, input, cwd, &mut plan),
    }
    plan
}

fn edit(name: &str, input: &Value, cwd: &Path, plan: &mut Plan) {
    if let Some(path) = text(input, PATH_KEYS) {
        plan.write(cwd, path);
    }
    for edit in input.get("edits").and_then(Value::as_array).into_iter().flatten() {
        if let Some(path) = text(edit, PATH_KEYS) {
            plan.write(cwd, path);
        }
    }
    if matches!(name.trim().to_lowercase().as_str(), "apply_patch" | "patch") {
        let patches = input.as_str().into_iter().chain(PATCH_KEYS.iter().filter_map(|key| input.get(key)?.as_str()));
        for path in patches.flat_map(patch_targets) {
            plan.write(cwd, path);
        }
    }
    if plan.writes.is_empty() {
        plan.unclear(Unclear::Scope);
    }
}
