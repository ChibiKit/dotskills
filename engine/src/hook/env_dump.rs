//! 환경변수 값을 그대로 출력하는 셸 명령을 알아본다. 디스크와 환경변수를 보지 않고 명령의 글만 읽는다.
//! JS 쪽 짝은 `plugins/decision-memory/lib/env-dump.mjs` 다. 규칙의 까닭과 한계는 거기에 적는다.
//! node·python 등에 인자로 준 한 줄 코드는 `inline_code.rs` 가 읽는다.
//! 두 쪽은 `tests/env-dump-guard.test.mjs` 의 명령 목록으로 견준다.
use super::inline_code::{inline_shows, Exposure};
use super::normalize::Tool;
use super::text::{is_space, trim};
use regex::Regex;
use serde_json::Value;

/// `env-dump.mjs` 의 `GUIDANCE` 와 같은 글.
pub const GUIDANCE: &str = "환경변수 값이 그대로 출력되는 명령이라 막았습니다. 값 대신 존재나 이름만 확인하십시오: `Test-Path Env:<NAME>`, `Get-ChildItem Env: | Select-Object Name`, `[ -n \"$VAR\" ]`.";

pub(super) const MAX_DEPTH: usize = 8;

/// 코드에 적어 둔 정규식을 만든다.
pub(super) fn built_in(pattern: &str) -> Regex {
    Regex::new(pattern).expect("built-in pattern")
}

/// 한 번만 만드는 정규식. `\b` 는 JS 처럼 ASCII 로 센다.
macro_rules! re {
    ($pattern:expr) => {{
        static RE: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
        RE.get_or_init(|| $crate::hook::env_dump::built_in($pattern))
    }};
}
pub(super) use re;

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Shell {
    Posix,
    PowerShell,
}
use Shell::{Posix, PowerShell};

/// 파이프라인의 한 단계. 낱말은 따옴표를 벗기지 않은 것이다.
#[derive(Clone, Default)]
pub(super) struct Stage {
    pub(super) words: Vec<String>,
    /// 중괄호 안의 글.
    pub(super) blocks: Vec<String>,
    /// `<` 로 받는 파일. 따옴표를 벗기지 않은 것이다.
    pub(super) inputs: Vec<String>,
    /// 표준 입력으로 준 글: heredoc 의 본문과 `<<<` 뒤의 낱말.
    pub(super) texts: Vec<String>,
    /// 표준 출력을 돌린 파일.
    to: Option<String>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Redirect {
    Nothing,
    Output,
    Input,
    /// `<<<` 뒤의 글.
    Text,
    /// 오류 출력. 다음 낱말을 버린다.
    Other,
}

pub(super) fn is_secret(name: &str) -> bool {
    re!(r"(?i)(?:^|_)(?:API_?KEY|TOKEN|PRIVATE_KEY|PASSWD)$|PASSWORD$|(?:^|_)SECRET").is_match(name)
}

fn text_of(chars: &[char]) -> String {
    chars.iter().collect()
}

fn chars_of(text: &str) -> Vec<char> {
    text.chars().collect()
}

pub(super) fn escapes(text: &[char], i: usize, shell: Shell) -> bool {
    let Some(next) = text.get(i + 1) else { return false };
    match shell {
        PowerShell => text[i] == '`',
        Posix => text[i] == '\\' && !next.is_ascii_alphanumeric(),
    }
}

fn find(text: &[char], from: usize, wanted: &[char]) -> Option<usize> {
    (from..text.len()).find(|&at| text[at..].starts_with(wanted))
}

/// `<<` 자리의 heredoc 표식과 그 글의 길이. heredoc 이 아니면 `None`.
fn heredoc_mark(text: &[char], i: usize) -> Option<(String, usize)> {
    let head = text_of(&text[i..text.len().min(i + 200)]);
    let found = re!(r#"^<<-?[ \t]*["']?([A-Za-z_][A-Za-z0-9_]*)["']?"#).captures(&head)?;
    // 맞은 글은 모두 ASCII 라 바이트 수와 글자 수가 같다.
    Some((found[1].to_owned(), found[0].len()))
}

/// `from` 뒤의 줄들에서 `mark` 만 적힌 줄의 끝.
fn heredoc_end(text: &[char], from: usize, mark: &str) -> usize {
    let mut at = find(text, from, &['\n']);
    while let Some(start) = at {
        let next = find(text, start + 1, &['\n']);
        let end = next.unwrap_or(text.len());
        if trim(&text_of(&text[start + 1..end])) == mark {
            return end;
        }
        at = next;
    }
    text.len()
}

fn nested_heredoc(text: &[char], i: usize, shell: Shell) -> Option<(String, usize)> {
    let opens = shell == Posix && text[i] == '<' && text.get(i + 1) == Some(&'<') && text.get(i + 2) != Some(&'<');
    opens.then(|| heredoc_mark(text, i)).flatten()
}

/// `i` 에서 시작하는 조각(따옴표·괄호·이스케이프·글자 하나) 다음 자리. 닫히지 않으면 글의 끝.
pub(super) fn skip(text: &[char], start: usize, shell: Shell, depth: usize) -> usize {
    let (c, end, mut i) = (text[start], text.len(), start);
    if escapes(text, i, shell) {
        return i + 2;
    }
    if let (PowerShell, '@', Some(&quote @ ('"' | '\''))) = (shell, c, text.get(i + 1)) {
        let line_end = text.get(i + 2) == Some(&'\n') || (text.get(i + 2) == Some(&'\r') && text.get(i + 3) == Some(&'\n'));
        if line_end {
            return find(text, i, &['\n', quote, '@']).map_or(end, |close| close + 3);
        }
    }
    if c == '\'' || (c == '`' && shell == Posix) {
        return find(text, i + 1, &[c]).map_or(end, |close| close + 1);
    }
    if depth > MAX_DEPTH {
        return i + 1;
    }
    i += 1;
    if c == '"' {
        while i < end && text[i] != '"' {
            i = if text[i] == '$' && text.get(i + 1) == Some(&'(') {
                skip(text, i + 1, shell, depth + 1)
            } else if escapes(text, i, shell) {
                i + 2
            } else {
                i + 1
            };
        }
        return end.min(i + 1);
    }
    if matches!(c, '(' | '{') {
        let close = if c == '(' { ')' } else { '}' };
        while i < end && text[i] != close {
            i = match nested_heredoc(text, i, shell) {
                Some((mark, _)) => heredoc_end(text, i, &mark),
                None => skip(text, i, shell, depth + 1),
            };
        }
        return end.min(i + 1);
    }
    i
}

/// 따옴표를 벗긴 낱말.
pub(super) fn plain(word: &str, shell: Shell) -> String {
    let (word, mut out, mut quote, mut i) = (chars_of(word), String::new(), None, 0);
    while i < word.len() {
        let c = word[i];
        if quote != Some('\'') && escapes(&word, i, shell) {
            i += 1;
            out.push(word[i]);
        } else if quote.map_or(matches!(c, '"' | '\''), |open| c == open) {
            quote = if quote.is_some() { None } else { Some(c) };
        } else {
            out.push(c);
        }
        i += 1;
    }
    out
}

struct Splitter {
    shell: Shell,
    all: Vec<Vec<Stage>>,
    stages: Vec<Stage>,
    stage: Stage,
    start: Option<usize>,
    redirect: Redirect,
}

impl Splitter {
    fn end_word(&mut self, text: &[char], i: usize) {
        let Some(start) = self.start.take() else { return };
        let word = text_of(&text[start..i]);
        match self.redirect {
            Redirect::Output => self.stage.to = Some(plain(&word, self.shell)),
            Redirect::Nothing => self.stage.words.push(word),
            Redirect::Input => self.stage.inputs.push(word),
            Redirect::Text => self.stage.texts.push(plain(&word, self.shell)),
            Redirect::Other => {}
        }
        self.redirect = Redirect::Nothing;
    }

    fn end_stage(&mut self, text: &[char], i: usize) {
        self.end_word(text, i);
        self.redirect = Redirect::Nothing;
        let stage = std::mem::take(&mut self.stage);
        if !stage.words.is_empty() || !stage.inputs.is_empty() {
            self.stages.push(stage);
        }
    }

    fn end_pipeline(&mut self, text: &[char], i: usize) {
        self.end_stage(text, i);
        if !self.stages.is_empty() {
            self.all.push(std::mem::take(&mut self.stages));
        }
    }
}

/// 명령을 파이프라인들로 나눈다.
pub(super) fn pipelines(text: &[char], shell: Shell) -> Vec<Vec<Stage>> {
    let mut at = Splitter { shell, all: Vec::new(), stages: Vec::new(), stage: Stage::default(), start: None, redirect: Redirect::Nothing };
    // line 은 이 줄에서 시작한 첫 파이프라인의 자리다.
    let (mut marks, mut line, mut i) = (Vec::<String>::new(), 0, 0);
    let continuation = if shell == PowerShell { '`' } else { '\\' };
    while i < text.len() {
        let (c, next) = (text[i], text.get(i + 1).copied());
        let crlf = next == Some('\r') && text.get(i + 2) == Some(&'\n');
        if c == continuation && (next == Some('\n') || crlf) {
            at.end_word(text, i);
            i += if crlf { 3 } else { 2 };
        } else if c == '\n' {
            at.end_word(text, i);
            // 파이프 뒤의 줄바꿈은 파이프라인을 잇는다.
            if !at.stage.words.is_empty() || at.stages.is_empty() {
                at.end_pipeline(text, i);
            }
            for mark in marks.drain(..) {
                let end = heredoc_end(text, i, &mark);
                let body = text_of(&text[i..end]);
                at.all[line..].iter_mut().flatten().chain(&mut at.stages).for_each(|stage| stage.texts.push(body.clone()));
                i = end;
            }
            line = at.all.len();
            if text.get(i) == Some(&'\n') {
                i += 1;
            }
        } else if is_space(c) {
            at.end_word(text, i);
            i += 1;
        } else if c == '#' && at.start.is_none() {
            i = find(text, i, &['\n']).unwrap_or(text.len());
        } else if c == '&' && next == Some('>') {
            at.end_word(text, i);
            at.redirect = Redirect::Output;
            i += if text.get(i + 2) == Some(&'>') { 3 } else { 2 };
        } else if c == '|' && next != Some('|') {
            at.end_stage(text, i);
            i += if next == Some('&') { 2 } else { 1 };
        } else if matches!(c, ';' | '&' | '|' | ')' | '}') {
            at.end_pipeline(text, i);
            i += if next == Some(c) && !matches!(c, ')' | '}') { 2 } else { 1 };
        } else if c == '<' {
            at.end_word(text, i);
            if let Some((mark, length)) = nested_heredoc(text, i, shell) {
                marks.push(mark);
                i += length;
            } else {
                let from = i;
                while text.get(i) == Some(&'<') {
                    i += 1;
                }
                at.redirect = match i - from {
                    1 => Redirect::Input,
                    3 => Redirect::Text,
                    _ => Redirect::Other,
                };
            }
        } else if c == '>' {
            let stream = at.start.filter(|&start| start + 1 == i).map(|start| text[start]).filter(|c| c.is_ascii_digit() || *c == '*');
            if stream.is_some() {
                at.start = None;
            } else {
                at.end_word(text, i);
            }
            i += if next == Some('>') { 2 } else { 1 };
            let joined = text.get(i) == Some(&'&');
            if joined && text.get(i + 1).is_some_and(|c| c.is_ascii_digit() || *c == '-') {
                i += 2;
                at.redirect = Redirect::Nothing;
            } else {
                i += usize::from(joined);
                at.redirect = if matches!(stream, None | Some('1' | '*')) { Redirect::Output } else { Redirect::Other };
            }
        } else {
            at.start.get_or_insert(i);
            let end = skip(text, i, shell, 0);
            if c == '{' && (i == 0 || text[i - 1] != '$') {
                at.stage.blocks.push(text_of(inside(text, i + 1, end)));
            }
            i = end;
        }
    }
    at.end_pipeline(text, i);
    at.all
}

/// 여는 글자 다음부터 닫는 글자 앞까지. 닫히지 않은 글은 비어 있을 수 있다.
pub(super) fn inside(text: &[char], from: usize, end: usize) -> &[char] {
    text.get(from..end.saturating_sub(1)).unwrap_or_default()
}

fn wrapper_values(name: &str) -> Option<&'static [&'static str]> {
    Some(match name {
        "sudo" => &["-u", "-g"],
        "time" => &["-f", "-o"],
        "timeout" => &["-k", "-s"],
        "nice" => &["-n"],
        "nohup" | "command" | "exec" | "builtin" => &[],
        _ => return None,
    })
}

/// 실행 파일 이름. env·printenv 는 시스템의 것일 때만 그 이름으로 본다.
pub(super) fn executable(word: &str, shell: Shell) -> String {
    let file = plain(word, shell).to_lowercase();
    let base = file.rsplit(['/', '\\']).next().unwrap_or_default();
    let base = base.strip_suffix(".exe").unwrap_or(base);
    let local = file.contains(['/', '\\']) && !re!(r"(?:^|[\\/])usr[\\/]bin[\\/]|^/bin/").is_match(&file);
    if matches!(base, "env" | "printenv") && local { String::new() } else { base.to_owned() }
}

/// 제어어·조건·대입·감싸는 명령을 건너뛴 자리부터. 값을 변수에 담는 PowerShell 문장은 출력하지 않으므로 빈 목록이다.
pub(super) fn command_start(words: &[String], shell: Shell) -> &[String] {
    let is_variable = |word: &String| re!(r"^\$[A-Za-z0-9_:]+$").is_match(word);
    if words.first().is_some_and(is_variable) && words.get(1).is_some_and(|next| re!(r"^[+?]*=").is_match(next)) {
        return &[];
    }
    let mut i = 0;
    while let Some(word) = words.get(i) {
        let next = words.get(i + 1);
        if re!(r"^\$(?:[A-Za-z0-9_:]+|\{[A-Za-z0-9_:]+\})[+?]*=").is_match(word) {
            return &[];
        }
        if shell == PowerShell
            && re!(r"(?i)^(?:if|elseif|while|until|switch|foreach|for|catch|param)$").is_match(word)
            && next.is_some_and(|next| next.starts_with('('))
        {
            i += 2;
            continue;
        }
        if re!(r"(?i)^(?:if|elif|elseif|else|then|do|while|until|try|finally|!)$").is_match(word)
            || re!(r"(?i)^(?:if|elseif|while|until|switch|foreach|for|catch|param)\(").is_match(word)
            || re!(r"^[A-Za-z_][A-Za-z0-9_]*\+?=").is_match(word)
        {
            i += 1;
            continue;
        }
        let wrapper = executable(word, shell);
        let Some(values) = wrapper_values(&wrapper) else { break };
        if wrapper == "command" && next.is_some_and(|next| next.starts_with("-v") || next.starts_with("-V")) {
            return &[];
        }
        i += 1;
        while let Some(option) = words.get(i).filter(|word| word.starts_with('-')) {
            i += if values.contains(&option.as_str()) { 2 } else { 1 };
        }
        i += usize::from(wrapper == "timeout");
    }
    words.get(i..).unwrap_or_default()
}

/// 거르개가 비밀이 아닌 이름만 남기는지. `^NAME=` 은 그 이름만, 나머지는 세 글자 이상의 이름 조각이어야 한다.
fn safe_filter(pattern: &str) -> bool {
    re!(r"\\?\|").split(pattern).all(|part| {
        if let Some(exact) = re!(r"^\^([A-Za-z_][A-Za-z0-9_]*)=$").captures(part) {
            return !is_secret(&exact[1]);
        }
        re!(r"^[\^(.*]*([A-Za-z][A-Za-z0-9_]{2,})[)$=.*]*$").captures(part).is_some_and(|found| {
            // 일부만 적은 거르개는 비밀 이름까지 잡을 수 있다.
            !re!(r"(?i)KEY|TOKEN|SECRET|PASS|CRED|AUTH|PRIVATE|API$|(?:^|_)PAT$").is_match(&found[1])
                && !re!(r"(?i)^(?:AWS|AZURE|ANTHROPIC|CLAUDE|OPENAI|GEMINI|GOOGLE|GITHUB|GITLAB|GH|HF|STRIPE|SLACK|TYPESAFE|DATABASE|DB|NPM)_?$").is_match(&found[1])
        })
    })
}

/// PowerShell 식이 이름만 쓰고 값은 길이로만 쓰는지.
fn names_only(text: &str) -> bool {
    let rest = re!(r"(?i)(?:\$_)?\.Value\.Length").replace_all(text, "");
    re!(r"(?i)\.(?:Name|Key)(?-u:\b)").is_match(&rest)
        && !re!(r"(?i)\.Value(?-u:\b)").is_match(&rest)
        && !re!(r"\$_(?:[^.A-Za-z0-9_]|$)").is_match(&rest)
}

/// 글은 버리고 개수나 있는지만 남기는 단계인지.
fn counts_only(stage: &Stage, shell: Shell) -> bool {
    let Some((first, rest)) = command_start(&stage.words, shell).split_first() else { return false };
    let any = |wanted: &Regex| rest.iter().any(|word| wanted.is_match(&plain(word, shell)));
    match executable(first, shell).as_str() {
        "wc" | "measure-object" | "measure" | "out-null" => true,
        "grep" | "egrep" | "rg" => any(re!(r"^(?:-[A-Za-z]*[qc][A-Za-z]*|--quiet|--count)$")),
        "select-string" | "sls" => any(re!(r"(?i)^-quiet$")),
        _ => false,
    }
}

/// 환경변수 목록을 받아 이름·개수·비밀이 아닌 줄만 남기는 단계인지.
fn keeps_safe(stage: &Stage, shell: Shell) -> bool {
    let Some((first, rest)) = command_start(&stage.words, shell).split_first() else { return false };
    let args: Vec<String> = rest.iter().map(|word| plain(word, shell)).collect();
    let (all, raw) = (args.join(" "), rest.join(" "));
    let named: Vec<&str> = args.iter().map(String::as_str).filter(|arg| !arg.starts_with('-')).collect();
    let option = |name: &str| args.iter().any(|arg| arg.eq_ignore_ascii_case(name));
    match executable(first, shell).as_str() {
        "wc" | "measure-object" | "measure" | "out-null" => true,
        "cut" => re!(r"-d ?=").is_match(&all) && re!(r"-f ?1(?:$|[^0-9,-])").is_match(&all),
        "sed" => args.iter().any(|arg| re!(r"s[/|,#]=\.\*[/|,#]").is_match(arg)),
        "awk" | "gawk" => re!(r"-F ?=").is_match(&all) && all.contains("$1") && !re!(r"\$0|\$[2-9]|\$NF|print[\t-\r ]*[;}]").is_match(&all),
        "grep" | "egrep" | "rg" | "findstr" => {
            let has = |short: char, long: &str| args.iter().any(|arg| arg == long || (re!(r"^-[A-Za-z]+$").is_match(arg) && arg.contains(short)));
            if has('q', "--quiet") || has('c', "--count") {
                return true;
            }
            let patterns: Vec<&str> = named.iter().copied().filter(|arg| !re!(r"(?i)^/[a-z]$").is_match(arg)).collect();
            if has('v', "--invert-match") || option("/v") || patterns.is_empty() {
                return false;
            }
            patterns.iter().all(|pattern| safe_filter(pattern))
                || (has('o', "--only-matching") && patterns.iter().all(|pattern| re!(r"^\^\[\^=\][*+]$").is_match(pattern)))
        }
        "select-string" | "sls" => option("-quiet") || (!named.is_empty() && !option("-notmatch") && named.iter().all(|pattern| safe_filter(pattern))),
        "select-object" | "select" | "format-table" | "ft" | "format-list" | "fl" => {
            let fields: Vec<&str> = named.iter().flat_map(|arg| arg.split(',')).filter(|field| !field.is_empty()).collect();
            let is_name = |field: &&str| re!(r"(?i)^(?:name|key)$").is_match(field);
            fields.iter().any(is_name) && fields.iter().all(|field| is_name(field) || field.chars().all(|c| c.is_ascii_digit()))
        }
        "foreach-object" | "foreach" | "%" => re!(r"(?i)^(?:-MemberName )?(?:name|key)$").is_match(&all) || names_only(&raw),
        "where-object" | "where" | "?" => {
            let mut patterns = re!(r#"(?i)-c?i?(?:like|match|eq)[\t-\r ]+["']([^"']*)["']"#).captures_iter(&raw).peekable();
            re!(r"(?i)(?-u:\b)(?:Name|Key)(?-u:\b)").is_match(&raw)
                && !re!(r"(?i)(?-u:\b)Value(?-u:\b)|-c?i?not|-c?i?ne(?-u:\b)|!").is_match(&raw)
                && patterns.peek().is_some()
                && patterns.all(|found| safe_filter(&found[1]))
        }
        _ => false,
    }
}

/// 받은 글을 그대로 다시 내는 명령.
fn passes_on(name: &str) -> bool {
    matches!(
        name,
        "cat" | "tee" | "head" | "tail" | "sort" | "uniq" | "tr" | "base64" | "xxd" | "od" | "rev" | "out-string" | "out-host"
            | "write-output" | "write-host"
    )
}

/// 한 명령과 그 결과를 받는 뒤의 단계들.
#[derive(Clone)]
struct Flow {
    to: Option<String>,
    later: Vec<Stage>,
}

impl Flow {
    fn targets(&self) -> impl Iterator<Item = &String> {
        self.to.iter().chain(self.later.iter().filter_map(|stage| stage.to.as_ref()))
    }

    /// 목록 전체를 내는 명령의 결과가 거르지 않고 남는지.
    fn dumped(&self, shell: Shell) -> bool {
        self.dumped_past(shell, keeps_safe)
    }

    fn dumped_past(&self, shell: Shell, safe: fn(&Stage, Shell) -> bool) -> bool {
        !self.targets().any(|to| re!(r"(?i)^(?:/dev/null|\$null|nul)$").is_match(to)) && !self.later.iter().any(|stage| safe(stage, shell))
    }

    /// 값 하나가 화면까지 가는지. 파일이나 다른 명령으로 넘기는 것은 출력이 아니다.
    fn shown(&self, shell: Shell) -> bool {
        let passes = |stage: &Stage| stage.words.is_empty() || command_start(&stage.words, shell).first().is_some_and(|word| passes_on(&executable(word, shell)));
        self.targets().all(|to| re!(r"(?i)^(?:/dev/(?:stdout|stderr|tty)|con)$").is_match(to)) && self.later.iter().all(passes)
    }

    /// 안쪽 명령의 결과를 받는 단계들. 이 명령은 돌린 파일만 남긴다.
    fn received(&self) -> Vec<Stage> {
        let own = Stage { to: self.to.clone(), ..Stage::default() };
        std::iter::once(own).chain(self.later.iter().cloned()).collect()
    }
}

fn is_safe_member(text: &str) -> bool {
    re!(r"(?i)^\.(?:Name|Keys?|Count|Length)(?-u:\b)").is_match(text)
}

/// 출력할 글 안에 비밀 이름의 변수가 값 그대로 있는지.
fn reveals(word: &str, flow: &Flow, shell: Shell, depth: usize) -> bool {
    let (word, mut quoted, mut i) = (chars_of(word), false, 0);
    while i < word.len() {
        let c = word[i];
        if escapes(&word, i, shell) {
            i += 2;
            continue;
        }
        if c == '"' {
            quoted = !quoted;
            i += 1;
            continue;
        }
        if c == '\'' && !quoted {
            i = skip(&word, i, shell, 0);
            continue;
        }
        let open = if c == '$' && word.get(i + 1) == Some(&'(') {
            Some(i + 1)
        } else {
            ((c == '(' && !quoted) || (c == '`' && shell == Posix)).then_some(i)
        };
        if let Some(open) = open {
            let end = skip(&word, open, shell, 0);
            if !is_safe_member(&text_of(&word[end..])) && printed(inside(&word, open + 1, end), &flow.received(), shell, depth + 1) {
                return true;
            }
            i = end;
            continue;
        }
        if c == '$' && names_secret(&text_of(&word[i..]), quoted, shell) {
            return true;
        }
        i += 1;
    }
    false
}

/// `$` 로 시작하는 글이 비밀 이름의 변수를 값 그대로 쓰는지.
fn names_secret(text: &str, quoted: bool, shell: Shell) -> bool {
    if let Some(found) = re!(r"(?i)^\$(?:env:([A-Za-z0-9_]+)|\{env:([A-Za-z0-9_]+)\})").captures(text) {
        // 문자열 밖의 `.Length`·`.Substring(0, 4)` 는 값 그대로가 아니다.
        let member = !quoted && text[found[0].len()..].starts_with(['.', '[']);
        return !member && found.get(1).or(found.get(2)).is_some_and(|name| is_secret(name.as_str()));
    }
    let bare = || re!(r"^\$([A-Z][A-Z0-9_]*)").captures(text);
    let braced = || re!(r"^\$\{([A-Z][A-Z0-9_]*)(?:\}|:?[-=?])").captures(text);
    shell == Posix && bare().or_else(braced).is_some_and(|found| is_secret(&found[1]))
}

/// 낱말들로 된 명령 하나가 값을 내는지.
fn command_prints(words: &[String], flow: &Flow, shell: Shell, depth: usize) -> bool {
    let Some((first, rest)) = words.split_first() else { return false };
    let args: Vec<String> = rest.iter().map(|word| plain(word, shell)).collect();
    let alone = rest.is_empty();
    let opened = ["(", "$(", "@("].iter().find(|open| first.starts_with(**open)).map(|open| open.len());
    if let Some(from) = opened.filter(|&from| shell == PowerShell || from == 1) {
        let chars = chars_of(first);
        let end = skip(&chars, from - 1, shell, 0);
        return alone && !is_safe_member(&text_of(&chars[end..])) && printed(inside(&chars, from, end), &flow.received(), shell, depth + 1);
    }
    if let Some(all) = re!(r"(?i)^\[(?:System\.)?Environment\]::GetEnvironmentVariables\([^()]*\)(.*)$").captures(first) {
        return alone && re!(r"(?i)^(?:\.Values|\.GetEnumerator\(\))?$").is_match(&all[1]) && flow.dumped(shell);
    }
    let single = re!(r#"(?i)^\[(?:System\.)?Environment\]::GetEnvironmentVariable\([\t-\r ]*["']([^"']+)["'][^()]*\)$"#);
    if let Some(single) = single.captures(first) {
        return alone && is_secret(&single[1]) && flow.shown(shell);
    }
    // PowerShell 은 식 하나만 적어도 그 값을 낸다.
    if shell == PowerShell && alone && re!(r#"(?i)^"?\$(?:env:|\{env:)"#).is_match(first) {
        return flow.shown(shell) && reveals(first, flow, shell, depth);
    }
    let name = executable(first, shell);
    match name.as_str() {
        "env" => {
            let (mut at, mut clean) = (0, false);
            while let Some(arg) = args.get(at) {
                if ["-S", "--split-string", "--help", "--version"].iter().any(|flag| arg.starts_with(flag)) {
                    return false;
                }
                if matches!(arg.as_str(), "-" | "-i" | "--ignore-environment") {
                    clean = true;
                } else if matches!(arg.as_str(), "-u" | "-C" | "--unset" | "--chdir") {
                    at += 1;
                } else if !arg.starts_with('-') && !re!(r"^[A-Za-z_][A-Za-z0-9_]*=").is_match(arg) {
                    break;
                }
                at += 1;
            }
            match rest.get(at..).filter(|inner| !inner.is_empty()) {
                Some(inner) => command_prints(command_start(inner, shell), flow, shell, depth + 1),
                None => !clean && flow.dumped(shell),
            }
        }
        "printenv" => {
            if args.iter().any(|arg| matches!(arg.as_str(), "--help" | "--version")) {
                return false;
            }
            let mut names = args.iter().filter(|arg| !arg.starts_with('-')).peekable();
            if names.peek().is_none() {
                return flow.dumped(shell);
            }
            names.any(|name| is_secret(name)) && flow.shown(shell)
        }
        "get-childitem" | "gci" | "dir" | "ls" | "get-item" | "gi" | "get-content" | "gc" | "cat" | "type" => {
            let drive = re!(r"(?i)^(?:Microsoft\.PowerShell\.Core\\Environment::|env:)[\\/]?(.*)$");
            let Some(found) = args.iter().find_map(|arg| Some(drive.captures(arg)?[1].to_owned())) else { return false };
            if args.iter().any(|arg| arg.eq_ignore_ascii_case("-name")) {
                return false;
            }
            if matches!(name.as_str(), "get-content" | "gc" | "cat" | "type") {
                return is_secret(&found) && flow.shown(shell);
            }
            let wide = if found.contains('*') { !safe_filter(&found) } else { is_secret(&found) };
            (found.is_empty() || wide) && flow.dumped(shell)
        }
        "echo" | "printf" | "write-output" | "write-host" | "write" => flow.shown(shell) && rest.iter().any(|word| reveals(word, flow, shell, depth)),
        "bash" | "sh" | "zsh" | "dash" => {
            let script = args.iter().position(|arg| re!(r"^-[a-z]*c$").is_match(arg)).and_then(|at| args.get(at + 1));
            script.is_some_and(|script| printed(&chars_of(script), &flow.received(), Posix, depth + 1))
        }
        "powershell" | "pwsh" => {
            let at = args.iter().position(|arg| re!(r"(?i)^-c(?:ommand)?$").is_match(arg));
            if at.is_none() && args.first().is_some_and(|arg| arg.starts_with('-')) {
                return false;
            }
            let script = args[at.map_or(0, |at| at + 1)..].join(" ");
            printed(&chars_of(&script), &flow.received(), PowerShell, depth + 1)
        }
        // 객체를 통째로 찍으면 한 줄에 여러 값이 섞이므로 줄을 고르는 거르개는 믿지 않는다.
        _ => match inline_shows(&name, &args) {
            Exposure::Nothing => false,
            Exposure::One => flow.shown(shell),
            Exposure::Mapping | Exposure::Values => flow.dumped_past(shell, counts_only),
        },
    }
}

/// 글로 적은 명령이 값을 내는지. `after` 는 이 결과를 받는 바깥 단계들이다.
fn printed(text: &[char], after: &[Stage], shell: Shell, depth: usize) -> bool {
    if depth > MAX_DEPTH {
        return false;
    }
    pipelines(text, shell).iter().any(|stages| {
        stages.iter().enumerate().any(|(at, stage)| {
            let words = command_start(&stage.words, shell);
            if words.is_empty() {
                return false;
            }
            let flow = Flow { to: stage.to.clone(), later: stages[at + 1..].iter().chain(after).cloned().collect() };
            // 중괄호 안의 명령도 그 자리에서 출력한다.
            stage.blocks.iter().any(|block| printed(&chars_of(block), &flow.received(), shell, depth + 1)) || command_prints(words, &flow, shell, depth)
        })
    })
}

/// 셸 도구 호출의 명령과 그것을 읽는 셸.
pub(super) fn shell_command(tool: &Tool) -> Option<(String, Shell)> {
    let powershell = tool.name.eq_ignore_ascii_case("powershell");
    match ["command", "cmd"].iter().find_map(|key| tool.input.get(*key).filter(|value| !value.is_null()))? {
        Value::String(command) => {
            // 호스트에 따라 Bash 라는 이름으로 PowerShell 명령이 온다.
            let hint = re!(r"(?i)\$env:|\$\{env:|(?-u:\b)env:|::GetEnv|(?-u:\b)(?:Write-(?:Output|Host)|Get-ChildItem)(?-u:\b)");
            Some((command.clone(), if powershell || hint.is_match(command) { PowerShell } else { Posix }))
        }
        Value::Array(items) => {
            let quote = |word: &str| if re!(r"^[A-Za-z0-9_@%+=:,./-]+$").is_match(word) { word.to_owned() } else { format!("'{}'", word.replace('\'', r"'\''")) };
            let words = items.iter().map(|item| item.as_str().map(quote)).collect::<Option<Vec<_>>>()?;
            Some((words.join(" "), if powershell { PowerShell } else { Posix }))
        }
        _ => None,
    }
}

/// 셸 도구 호출이 환경변수 값을 그대로 내는지.
pub fn dumps_env(tool: &Tool) -> bool {
    matches!(tool.name.to_lowercase().as_str(), "bash" | "powershell" | "shell" | "shell_command" | "exec_command")
        && shell_command(tool).is_some_and(|(command, shell)| printed(&chars_of(&command), &[], shell, 0))
}
