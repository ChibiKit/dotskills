//! 답을 호스트마다 다른 출력 꼴로 적는다. JS 쪽 짝은 `renderHookAnswer` 다.
use super::normalize::{Event, Host};
use super::text;
use serde::Serialize;

/// 모델에게 줄 답.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Answer {
    Pass,
    /// 막지 않고 싣는 글.
    Context(String),
    /// 도구 호출을 막는 사유.
    Deny(String),
}

impl Answer {
    pub fn context(text: String) -> Self {
        if text::trim(&text).is_empty() { Self::Pass } else { Self::Context(text) }
    }
}

/// 호스트에 내는 JSON. 칸은 JS 훅이 적는 차례 그대로다. `serde_json::Value` 는 칸을 이름순으로 바꾸므로 거치지 않는다.
#[derive(Serialize)]
#[serde(untagged)]
enum Output<'a> {
    Nothing {},
    OpenCode { context: &'a str, block: &'a str },
    Decision { decision: &'static str, reason: &'a str },
    #[serde(rename_all = "camelCase")]
    Steps { inject_steps: [Step<'a>; 1] },
    #[serde(rename_all = "camelCase")]
    Specific { hook_specific_output: Specific<'a> },
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Step<'a> {
    system_message: Message<'a>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Message<'a> {
    system_message: &'a str,
}

#[derive(Serialize)]
#[serde(untagged)]
enum Specific<'a> {
    #[serde(rename_all = "camelCase")]
    Context { hook_event_name: &'static str, additional_context: &'a str },
    #[serde(rename_all = "camelCase")]
    Deny { hook_event_name: &'static str, permission_decision: &'static str, permission_decision_reason: &'a str },
}

/// 모르는 칸을 넣으면 출력 전체를 버리는 호스트가 있고, allow 를 적으면 사용자 승인을 건너뛴다. 할 말이 없으면 `{}` 다.
fn shape(host: Host, event: Event, answer: &Answer) -> Output<'_> {
    let hook_event_name = event.name();
    match host {
        Host::OpenCode => match answer {
            Answer::Pass => Output::OpenCode { context: "", block: "" },
            Answer::Context(text) => Output::OpenCode { context: text, block: "" },
            Answer::Deny(reason) => Output::OpenCode { context: "", block: reason },
        },
        Host::Antigravity => match (event, answer) {
            (_, Answer::Pass) => Output::Nothing {},
            (Event::PreToolUse, Answer::Deny(reason)) => Output::Decision { decision: "deny", reason },
            (Event::SessionStart | Event::PreInvocation, Answer::Context(text) | Answer::Deny(text)) => {
                Output::Steps { inject_steps: [Step { system_message: Message { system_message: text } }] }
            }
            // 도구 호출 앞뒤에는 글을 실을 칸이 없다.
            (Event::PreToolUse | Event::PostToolUse, Answer::Context(_)) | (Event::PostToolUse, Answer::Deny(_)) => Output::Nothing {},
        },
        // Grok 은 세션 시작에 낸 글을 버린다.
        Host::Grok if event == Event::SessionStart => Output::Nothing {},
        Host::Claude | Host::Codex | Host::Grok => match (event, answer) {
            (_, Answer::Pass) => Output::Nothing {},
            (Event::PreToolUse, Answer::Deny(reason)) => Output::Specific {
                hook_specific_output: Specific::Deny { hook_event_name, permission_decision: "deny", permission_decision_reason: reason },
            },
            (_, Answer::Context(text))
            | (Event::SessionStart | Event::PostToolUse | Event::PreInvocation, Answer::Deny(text)) => {
                Output::Specific { hook_specific_output: Specific::Context { hook_event_name, additional_context: text } }
            }
        },
    }
}

/// 호스트에 그대로 내보낼 글. JS 훅의 `JSON.stringify` 와 바이트까지 같다.
pub fn render(host: Host, event: Event, answer: &Answer) -> String {
    // 글과 고정된 칸뿐이라 실패하지 않는다. 그래도 실패하면 막지 않고 지나간다.
    serde_json::to_string(&shape(host, event, answer)).unwrap_or_else(|_| "{}".into())
}

/// 맡지 않는 이벤트의 답.
pub fn nothing(host: Host) -> String {
    render(host, Event::PostToolUse, &Answer::Pass)
}
