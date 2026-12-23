//! 셸 명령이 소스·문서·diff를 읽는지 판정한다.
//!
//! 파이프 뒤에서 표준 입력만 거르는 명령(`cargo test | tail`)은 로그로 보고, 파일 인자를
//! 받거나 Git 열람을 하면(`true | cat a.rs`) 읽기로 본다. 여러 명령이 섞이면 하나만
//! 읽기여도 읽기다. 따옴표나 괄호가 닫히지 않은 명령도 원문이 사라지지 않도록 읽기로 본다.

use super::shell::{split_stages, Stage};

const READERS: &[&str] = &[
    "cat", "sed", "head", "tail", "nl", "awk", "bat", "get-content", "gc", "type",
];
const GIT_READERS: &[&str] = &["diff", "show", "blame"];
const GIT_VALUE_OPTIONS: &[&str] = &["-c", "--git-dir", "--work-tree", "--namespace"];
const PREFIXES: &[&str] = &[
    "do", "then", "else", "elif", "if", "while", "until", "!", "return", "sudo", "time",
    "timeout", "env", "command", "exec", "nohup", "nice", "stdbuf",
];
const SHELLS: &[&str] = &["bash", "sh", "zsh", "pwsh", "powershell", "cmd"];

pub fn reads_source(command: &str, powershell: bool) -> bool {
    split_stages(command, powershell).is_none_or(|stages| any_reads(&stages, powershell))
}

fn any_reads(stages: &[Stage], powershell: bool) -> bool {
    stages
        .iter()
        .any(|stage| !stage.redirected && stage_reads(stage, powershell))
}

/// 명령 치환의 안쪽. Bash의 `$(<file)`은 명령 없이도 파일 내용을 돌려준다.
fn substitution_reads(inner: &str, powershell: bool) -> bool {
    split_stages(inner, powershell).is_none_or(|stages| {
        // `$((1<2))`는 산술식이다.
        let opens_file = !inner.starts_with('(')
            && matches!(stages.as_slice(), [only] if only.words.is_empty() && only.stdin_file);
        opens_file || any_reads(&stages, powershell)
    })
}

fn stage_reads(stage: &Stage, powershell: bool) -> bool {
    if stage.nested.iter().any(|inner| substitution_reads(inner, powershell)) {
        return true;
    }
    let words = &strip_prefixes(&stage.words)[..];
    let Some(first) = words.first() else {
        return false;
    };
    let name = program_name(first);
    match name.as_str() {
        // 뒤에 오는 명령이 받은 이름의 파일을 직접 읽는다.
        "xargs" | "find" => (1..words.len()).any(|i| is_reader(&words[i..])),
        "eval" | "iex" | "invoke-expression" => reads_source(&words[1..].join(" "), powershell),
        shell if is_shell(shell) => nested_command(shell, &words[1..])
            .is_some_and(|inner| reads_source(&inner, matches!(shell, "pwsh" | "powershell"))),
        "git" => is_reader(words),
        // PowerShell의 cat·type은 Get-Content 별칭이라 파이프로도 경로를 받는다.
        "get-content" | "gc" => true,
        "cat" | "type" if powershell => true,
        _ => {
            is_reader(words)
                && (!stage.piped || stage.stdin_file || has_file_operand(&name, &words[1..]))
        }
    }
}

pub(super) fn is_shell(program: &str) -> bool {
    SHELLS.contains(&program)
}

fn is_reader(words: &[String]) -> bool {
    let Some(first) = words.first() else {
        return false;
    };
    let name = program_name(first);
    if name != "git" {
        return READERS.contains(&name.as_str());
    }
    let mut rest = words[1..].iter().map(|w| w.to_ascii_lowercase());
    while let Some(word) = rest.next() {
        if GIT_VALUE_OPTIONS.contains(&word.as_str()) {
            rest.next();
        } else if !word.starts_with('-') {
            return GIT_READERS.contains(&word.as_str());
        }
    }
    false
}

/// 표준 입력 말고 직접 여는 파일이 있는지 본다. 모르는 옵션의 값은 파일로 본다.
fn has_file_operand(name: &str, args: &[String]) -> bool {
    // 값을 따로 받는 짧은 옵션, 긴 옵션, 그중 sed·awk 스크립트를 대신하는 옵션.
    let (short, long, script_options): (&str, &[&str], &str) = match name {
        "head" | "tail" => ("nc", &["--lines", "--bytes"], ""),
        "sed" => ("ef", &["--expression", "--file"], "ef"),
        "awk" => ("Fvf", &["--field-separator", "--assign", "--file"], "f"),
        "nl" => ("bdfhilnsvw", &[], ""),
        "bat" => ("l", &["--language", "--style", "--color", "--paging"], ""),
        _ => ("", &[], ""),
    };
    let mut needs_script = matches!(name, "sed" | "awk");
    let mut options_ended = false;
    let mut args = args.iter();
    while let Some(arg) = args.next() {
        if options_ended || !arg.starts_with('-') {
            if needs_script {
                needs_script = false;
            } else if !(name == "tail" && arg.starts_with('+') || name == "awk" && is_assignment(arg)) {
                return true;
            }
        } else if arg == "--" {
            options_ended = true;
        } else if let Some(long_name) = arg.strip_prefix("--") {
            let (key, inline) = long_name.split_once('=').map_or((long_name, false), |(k, _)| (k, true));
            if matches!(key, "expression" | "file") {
                needs_script = false;
            }
            if !inline && long.contains(&arg.as_str()) {
                args.next();
            }
        } else if let Some(at) = arg.find(|c| short.contains(c)) {
            if arg[at..].starts_with(|c| script_options.contains(c)) {
                needs_script = false;
            }
            if at + 1 == arg.len() {
                args.next();
            }
        }
    }
    false
}

/// `bash -c '...'`, `powershell -Command ...`, `cmd /c ...`의 안쪽 명령.
fn nested_command(shell: &str, args: &[String]) -> Option<String> {
    if matches!(shell, "pwsh" | "powershell" | "cmd") {
        let at = args.iter().position(|w| {
            matches!(w.to_ascii_lowercase().as_str(), "-c" | "-command" | "/c" | "//c")
        })?;
        return Some(args[at + 1..].join(" "));
    }
    // `-ec`처럼 묶어 쓸 수 있고, 명령 문자열은 옵션이 모두 끝난 뒤 첫 인자다.
    let mut has_command = false;
    let mut args = args.iter();
    while let Some(arg) = args.next() {
        if arg == "--" {
            return args.next().filter(|_| has_command).cloned();
        } else if arg.starts_with("--") {
            if matches!(arg.as_str(), "--rcfile" | "--init-file") {
                args.next();
            }
        } else if let Some(flags) = arg.strip_prefix(['-', '+']) {
            has_command |= arg.starts_with('-') && flags.contains('c');
            // `-o pipefail`, `-O extglob`
            for _ in flags.matches(['o', 'O']) {
                args.next();
            }
        } else {
            return has_command.then(|| arg.clone());
        }
    }
    None
}

/// 환경변수 대입, 셸 예약어, `sudo`·`timeout 60` 같은 앞붙이를 걷어낸다.
fn strip_prefixes(mut words: &[String]) -> Vec<String> {
    while let Some((word, rest)) = words.split_first() {
        let name = program_name(word);
        if !is_assignment(word) && !PREFIXES.contains(&name.as_str()) {
            break;
        }
        words = rest;
        if is_assignment(word) {
            continue;
        }
        let (short, long) = prefix_value_options(&name);
        while let Some((option, rest)) = words.split_first().filter(|(w, _)| w.starts_with('-')) {
            words = rest;
            if option == "--" {
                break;
            }
            // `env -S 'git diff'`의 값은 이어서 실행할 명령이다.
            if let Some(inline) = option.strip_prefix("-S").filter(|_| name == "env") {
                let mut command: Vec<String> = inline.split_whitespace().map(str::to_string).collect();
                if command.is_empty() {
                    if let Some((value, rest)) = words.split_first() {
                        command.extend(value.split_whitespace().map(str::to_string));
                        words = rest;
                    }
                }
                command.extend_from_slice(words);
                return strip_prefixes(&command);
            }
            let takes_next = if option.starts_with("--") {
                long.contains(&option.as_str())
            } else {
                // `-nu user`는 다음 단어를, `-uuser`는 붙은 글자를 값으로 쓴다.
                option.find(|c| short.contains(c)).is_some_and(|at| at + 1 == option.len())
            };
            if takes_next {
                words = words.get(1..).unwrap_or_default();
            }
        }
        if name == "timeout" {
            // 제한 시간
            words = words.get(1..).unwrap_or_default();
        }
    }
    words.to_vec()
}

/// 앞붙이 프로그램에서 값을 따로 받는 짧은 옵션과 긴 옵션.
fn prefix_value_options(name: &str) -> (&'static str, &'static [&'static str]) {
    match name {
        "sudo" => (
            "ugCDhpRrTtU",
            &[
                "--user", "--group", "--close-from", "--chdir", "--host", "--prompt", "--chroot",
                "--role", "--command-timeout", "--type", "--other-user",
            ],
        ),
        "nice" => ("n", &["--adjustment"]),
        "timeout" => ("sk", &["--signal", "--kill-after"]),
        "env" => ("uC", &["--unset", "--chdir"]),
        "stdbuf" => ("ioe", &["--input", "--output", "--error"]),
        "time" => ("fo", &["--format", "--output"]),
        "exec" => ("a", &[]),
        _ => ("", &[]),
    }
}

fn is_assignment(word: &str) -> bool {
    word.split_once('=').is_some_and(|(name, _)| {
        name.starts_with(|c: char| c.is_ascii_alphabetic() || c == '_')
            && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
    })
}

pub(super) fn program_name(word: &str) -> String {
    let base = word.rsplit(['/', '\\']).next().unwrap_or(word).to_ascii_lowercase();
    base.strip_suffix(".exe").map(str::to_string).unwrap_or(base)
}
