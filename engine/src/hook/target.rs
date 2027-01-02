//! 도구 호출이 무엇을 건드리는지 뽑는다. 디스크를 보지 않는다. `plugins/decision-memory/lib/tool-gate.mjs` 와 같은 규칙이다.
use super::normalize::Tool;
use super::text::{is_space, SPACE};
use regex::Regex;
use serde_json::Value;

/// 결정을 확인하는 도구. [`KEY_READERS`] 와 합치면 `plugins/decision-memory/hooks/hooks.json` 의 PreToolUse matcher 와 같다. `engine/tests/workflow/hook_golden.rs` 가 견준다.
pub const GATED: [&str; 19] = [
    "Edit", "Write", "MultiEdit", "NotebookEdit", "apply_patch", "Agent", "Task", "SendMessage", "spawn_agent",
    "send_input", "resume_agent", "followup_task", "send_message", "subagent", "Bash", "PowerShell", "shell",
    "shell_command", "exec_command",
];

/// 개인키 파일을 여는지만 보는 읽기 도구. 결정은 확인하지 않는다.
pub const KEY_READERS: [&str; 9] = ["Read", "read", "read_file", "read_many_files", "view", "view_file", "hashline_read", "Grep", "grep"];

#[derive(Debug, Default, PartialEq, Eq)]
pub struct CallTarget {
    pub paths: Vec<String>,
    pub texts: Vec<String>,
    /// 명령마다 따옴표를 벗긴 낱말들.
    pub commands: Vec<Vec<String>>,
    /// 호출이 작업 폴더를 따로 적었으면 그 값.
    pub dir: Option<String>,
}

fn regex(pattern: &str) -> Regex {
    Regex::new(pattern).expect("built-in pattern")
}

fn unquote(token: &str) -> &str {
    ['"', '\''].iter().find_map(|&quote| token.strip_prefix(quote)?.strip_suffix(quote)).unwrap_or(token)
}

fn executable(token: &str) -> String {
    let name = unquote(token).rsplit(['/', '\\']).next().unwrap_or_default().to_lowercase();
    match [".exe", ".cmd", ".bat"].iter().find_map(|end| name.strip_suffix(end)) {
        Some(stem) => stem.to_owned(),
        None => name,
    }
}

struct Dialect {
    escape: char,
    continuation: &'static [char],
    /// PowerShell 은 작은따옴표 안에서 '' 를 따옴표 하나로 읽는다.
    doubled_quote: bool,
}

const BASH: Dialect = Dialect { escape: '\\', continuation: &['\\'], doubled_quote: false };
const POWERSHELL: Dialect = Dialect { escape: '`', continuation: &['`'], doubled_quote: true };
const LIKE_BASH: Dialect = Dialect { escape: '\\', continuation: &['\\', '`'], doubled_quote: false };
const LIKE_POWERSHELL: Dialect = Dialect { escape: '`', continuation: &['\\', '`'], doubled_quote: true };
const OPERATORS: [char; 7] = [';', '&', '|', '(', ')', '{', '}'];

/// 여는 따옴표 다음 자리에서 시작해 닫는 따옴표 다음 자리. 닫히지 않으면 글의 끝.
fn quote_end(chars: &[char], mut i: usize, quote: char, dialect: &Dialect) -> usize {
    while let Some(&c) = chars.get(i) {
        let next = chars.get(i + 1);
        let pair = if quote == '"' {
            c == dialect.escape && next.is_some_and(|n| !matches!(n, '\r' | '\n'))
        } else {
            dialect.doubled_quote && c == '\'' && next == Some(&'\'')
        };
        if pair {
            i += 2;
        } else if c == quote {
            return i + 1;
        } else {
            i += 1;
        }
    }
    i
}

/// `at` 에서 시작하는 낱말의 끝. 낱말이 아니면 `at`.
fn word_end(chars: &[char], at: usize, dialect: &Dialect) -> usize {
    let mut i = at;
    while let Some(&c) = chars.get(i) {
        let escaped = |n: &char| matches!(n, ' ' | '\t' | '"' | '\'') || OPERATORS.contains(n);
        if matches!(c, '"' | '\'') {
            i = quote_end(chars, i + 1, c, dialect);
        } else if c == dialect.escape && chars.get(i + 1).is_some_and(escaped) {
            i += 2;
        } else if is_space(c) || OPERATORS.contains(&c) {
            break;
        } else {
            i += 1;
        }
    }
    i
}

/// 셸 연산자와 줄바꿈으로 나눈 명령마다의 낱말. 따옴표는 벗기지 않는다.
fn split_commands(command: &str, dialect: &Dialect) -> Vec<Vec<String>> {
    let chars: Vec<char> = command.chars().collect();
    let (mut all, mut tokens, mut i) = (Vec::new(), Vec::new(), 0);
    while let Some(&c) = chars.get(i) {
        let line_end = match (chars.get(i + 1), chars.get(i + 2)) {
            (Some('\n'), _) => 2,
            (Some('\r'), Some('\n')) => 3,
            _ => 0,
        };
        if line_end > 0 && dialect.continuation.contains(&c) && i > 0 && matches!(chars[i - 1], ' ' | '\t') {
            i += line_end;
        } else if c == '#' {
            while chars.get(i).is_some_and(|&c| c != '\n') {
                i += 1;
            }
        } else if c == '\n' || OPERATORS.contains(&c) {
            if !tokens.is_empty() {
                all.push(std::mem::take(&mut tokens));
            }
            i += 1;
        } else {
            let end = word_end(&chars, i, dialect);
            if end > i {
                tokens.push(chars[i..end].iter().collect());
            }
            i = end.max(i + 1);
        }
    }
    if !tokens.is_empty() {
        all.push(tokens);
    }
    all
}

fn wrapper_options(name: &str) -> Option<&'static [&'static str]> {
    Some(match name {
        "nohup" => &[],
        "time" => &["-f", "--format", "-o", "--output"],
        "timeout" => &["-k", "--kill-after", "-s", "--signal"],
        "env" => &["-u", "--unset", "-C", "--chdir"],
        "npx" => &["-p", "--package"],
        _ => return None,
    })
}

/// `이름=` 이나 `$이름=` 으로 시작하는지.
fn is_assignment(token: &str) -> bool {
    let Some((name, _)) = token.split_once('=') else {
        return false;
    };
    match name.strip_prefix('$') {
        Some(name) => is_variable_name(name),
        None => {
            name.starts_with(|c: char| c.is_ascii_alphabetic() || c == '_')
                && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
        }
    }
}

fn is_variable_name(name: &str) -> bool {
    !name.is_empty() && name.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | ':'))
}

/// 제어어·대입·감싸는 명령을 건너뛴 자리부터.
fn command_start(tokens: Vec<String>) -> Vec<String> {
    let mut i = 0;
    while i < tokens.len() {
        let token = tokens[i].as_str();
        if matches!(token, "if" | "elif" | "else" | "then" | "do" | "while" | "until" | "!") || is_assignment(token) {
            i += 1;
            continue;
        }
        if token.strip_prefix('$').is_some_and(is_variable_name) && tokens.get(i + 1).is_some_and(|t| t == "=") {
            i += 2;
            continue;
        }
        let wrapper = executable(token);
        let Some(options) = wrapper_options(&wrapper) else {
            break;
        };
        i += 1;
        while let Some(flag) = tokens.get(i).map(|t| unquote(t)).filter(|t| t.starts_with('-')) {
            i += 1;
            if flag == "--" {
                break;
            }
            if options.contains(&flag) {
                i += 1;
            }
        }
        if wrapper == "timeout" {
            i += 1;
        }
    }
    tokens.into_iter().skip(i).collect()
}

fn shell_commands(command: &Value, shell: &str) -> Vec<Vec<String>> {
    if let Value::Array(items) = command {
        let words: Option<Vec<_>> = items.iter().map(|v| v.as_str().map(str::to_owned)).collect();
        return words.into_iter().map(command_start).collect();
    }
    let Some(command) = command.as_str() else {
        return Vec::new();
    };
    // 출력을 합치거나 버리는 것은 쓰기가 아니다.
    let command = if command.contains('>') {
        let discarded = format!(r"(?i)[0-9]?>&[0-9]|(?:[0-9]|&|\*)?>{SPACE}*(?:/dev/null|\$null|nul)(?-u:\b)");
        regex(&discarded).replace_all(command, " ")
    } else {
        command.into()
    };
    let dialect = match shell {
        "bash" => BASH,
        "powershell" => POWERSHELL,
        _ => {
            let powershell = regex(&format!(
                r#"\$(?:env:|\?|[A-Za-z0-9_]+{SPACE}+=)|`["']|"[A-Za-z]:\\[^"\r\n]*\\"(?:{SPACE}|[;&|)]|$)"#
            ));
            if powershell.is_match(&command) { LIKE_POWERSHELL } else { LIKE_BASH }
        }
    };
    split_commands(&command, &dialect).into_iter().map(command_start).collect()
}

/// 아무것도 바꾸지 않는 명령. 여기 없으면 바꿀 수 있다고 본다.
fn is_reader(name: &str) -> bool {
    matches!(
        name,
        "ls" | "dir" | "cat" | "type" | "head" | "tail" | "wc" | "pwd" | "cd" | "echo" | "printf" | "which" | "where"
            | "grep" | "rg" | "find" | "tree" | "stat" | "file" | "date" | "whoami" | "hostname" | "true" | "test"
            | "sleep" | "diff" | "jq" | "get-content" | "get-childitem" | "get-item" | "get-command" | "get-process"
            | "get-location" | "select-string" | "select-object" | "where-object" | "measure-object" | "test-path"
            | "write-output" | "write-host" | "set-location"
    )
}

/// 읽는 명령이라도 이 인자가 있으면 쓴다.
fn writes_anyway(arg: &str) -> bool {
    arg.contains(['`', '>'])
        || arg.contains("$(")
        || matches!(arg, "-delete" | "-exec" | "-execdir" | "-ok" | "-okdir" | "-fls")
        || arg.strip_prefix("-fprint").is_some_and(|rest| rest.chars().all(|c| c.is_ascii_alphanumeric() || c == '_'))
        || ["--output", "--pre"].iter().any(|flag| arg.strip_prefix(flag).is_some_and(|rest| rest.is_empty() || rest.starts_with('=')))
}

fn only_reads(tokens: &[String]) -> bool {
    let Some((first, rest)) = tokens.split_first() else {
        return false;
    };
    let args: Vec<_> = rest.iter().map(|t| unquote(t)).collect();
    if args.iter().any(|arg| writes_anyway(arg)) {
        return false;
    }
    let name = executable(first);
    let git_reads = |arg: &&str| {
        matches!(*arg, "status" | "log" | "diff" | "show" | "rev-parse" | "ls-files" | "blame" | "grep" | "describe")
    };
    is_reader(&name) || (name == "git" && args.first().is_some_and(git_reads)) || matches!(args[..], ["--version" | "--help"])
}

fn strings_in(value: &Value, out: &mut Vec<String>) {
    match value {
        Value::String(text) => out.push(text.clone()),
        Value::Array(items) => items.iter().for_each(|v| strings_in(v, out)),
        Value::Object(map) => map.values().for_each(|v| strings_in(v, out)),
        Value::Null | Value::Bool(_) | Value::Number(_) => {}
    }
}

/// 결정을 확인할 필요가 없는 호출이면 `None`.
pub fn call_target(tool: &Tool) -> Option<CallTarget> {
    if !GATED.contains(&tool.name.as_str()) {
        return None;
    }
    let name = tool.name.to_lowercase();
    let input = &tool.input;
    let filled = |key: &&str| input.get(*key).and_then(Value::as_str).filter(|s| !s.is_empty()).map(str::to_owned);
    match name.as_str() {
        "edit" | "write" | "multiedit" | "notebookedit" | "apply_patch" => {
            let mut paths: Vec<_> = ["file_path", "filePath", "notebook_path", "path"].iter().filter_map(filled).collect();
            // 패치는 본문에 경로가 있다. 다른 편집의 본문은 대상이 아니므로 보지 않는다.
            if name == "apply_patch" {
                let patched = regex(&format!(r"(?m)^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+?){SPACE}*$"));
                let mut bodies = Vec::new();
                strings_in(input, &mut bodies);
                for body in &bodies {
                    paths.extend(patched.captures_iter(body).map(|found| found[1].to_owned()));
                }
            }
            Some(CallTarget { paths, ..Default::default() })
        }
        "bash" | "powershell" | "shell" | "shell_command" | "exec_command" => {
            let command = ["command", "cmd"].iter().find_map(|key| input.get(*key).filter(|v| !v.is_null()))?;
            let commands: Vec<Vec<String>> = shell_commands(command, &name)
                .into_iter()
                .filter(|tokens| !tokens.is_empty() && !only_reads(tokens))
                .map(|tokens| tokens.iter().map(|t| unquote(t).to_owned()).collect())
                .collect();
            let dir = ["workdir", "Cwd"].iter().find_map(filled);
            (!commands.is_empty()).then_some(CallTarget { commands, dir, ..Default::default() })
        }
        _ => {
            let mut texts = Vec::new();
            strings_in(input, &mut texts);
            Some(CallTarget { texts, ..Default::default() })
        }
    }
}
