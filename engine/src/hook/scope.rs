//! 기록의 스코프가 도구 호출의 대상에 걸리는지 본다. `plugins/decision-memory/lib/scope.mjs` 와 같은 규칙이다.
use super::paths::{inside, resolve, slash};
use super::target::CallTarget;
use super::text::{is_space, trim};
use regex::Regex;
use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::path::Path;

/// 어디에나 걸리는 말. 저장소 이름도 더한다.
const WIDE: [&str; 8] = ["*", "**", "all", "global", "project", "repo", "전체", "공통"];
const SOURCE_EXTENSIONS: [&str; 13] =
    ["rs", "py", "json", "md", "toml", "yaml", "yml", "sh", "ps1", "sql", "css", "html", "js"];

fn is_word(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_'
}

/// `.` + 영문자 + 낱말 글자 0~5개로 끝나는지.
fn has_extension(text: &str) -> bool {
    let Some((_, end)) = text.rsplit_once('.') else {
        return false;
    };
    end.starts_with(|c: char| c.is_ascii_alphabetic()) && end.len() <= 6 && end.chars().all(is_word)
}

fn is_path(term: &str) -> bool {
    !term.contains(is_space) && (term.contains(['/', '*']) || has_extension(term))
}

fn is_separator(c: char) -> bool {
    is_space(c) || "<>,;|&()'\"`=".contains(c)
}

/// 인자 하나를 낱 경로로 가른다. 드라이브 글자의 `:` 는 남기고 리비전·마운트의 `:` 는 가른다.
fn pieces_of(text: &str) -> Vec<String> {
    let chars: Vec<char> = text.chars().collect();
    let (mut all, mut piece) = (Vec::new(), String::new());
    for (i, &c) in chars.iter().enumerate() {
        let drive = c == ':'
            && i > 0
            && chars[i - 1].is_ascii_alphabetic()
            && (i == 1 || is_separator(chars[i - 2]));
        if is_separator(c) || (c == ':' && !drive) {
            all.push(std::mem::take(&mut piece));
        } else {
            piece.push(c);
        }
    }
    all.push(piece);
    all.retain(|piece| !piece.is_empty());
    all
}

/// 따옴표(`"` `'` `` ` ``) 안의 글. 줄을 넘지 않는다.
fn quoted_in(text: &str) -> Vec<&str> {
    let (mut found, mut at) = (Vec::new(), 0);
    while let Some(open) = text[at..].find(['"', '\'', '`']).map(|i| at + i) {
        let quote = text[open..].chars().next().expect("found above");
        let body = &text[open + 1..];
        match body.find([quote, '\n']).filter(|&end| end > 0 && body[end..].starts_with(quote)) {
            Some(end) => {
                found.push(&body[..end]);
                at = open + end + 2;
            }
            None => at = open + 1,
        }
    }
    found
}

/// 공백이 든 글이 명령이나 문장이 아니라 경로 하나인지 본다.
fn is_spaced_path(value: &str, dir: &str) -> bool {
    let text = slash(value);
    let text = trim(&text);
    if !text.contains(is_space)
        || text.contains(['<', '>', '|', ';', '&', '"', '\'', '`', '\n'])
        || !(text.contains(['/', '*']) || has_extension(text))
    {
        return false;
    }
    let words: Vec<_> = text.split(is_space).filter(|w| !w.is_empty()).collect();
    // 앞 낱말이 확장자로 끝나면 파일 여럿을 나열한 것이다.
    if words[..words.len() - 1].iter().any(|word| has_extension(word)) {
        return false;
    }
    // 첫 낱말에 '/' 가 없는데 뒤에 있으면, 첫 폴더가 실제로 있을 때만 경로로 본다.
    words[0].contains('/')
        || !text.contains('/')
        || Path::new(&resolve(dir, text.split('/').next().unwrap_or_default())).exists()
}

fn is_nested_shell(token: &str) -> bool {
    let name = token.rsplit(['/', '\\']).next().unwrap_or_default().to_ascii_lowercase();
    let name = name.strip_suffix(".exe").unwrap_or(&name);
    matches!(name, "bash" | "sh" | "zsh" | "dash" | "cmd" | "powershell" | "pwsh")
}

fn is_script_flag(token: &str) -> bool {
    let flag = token.to_ascii_lowercase();
    matches!(flag.as_str(), "-command" | "/c")
        || flag.strip_prefix('-').and_then(|f| f.strip_suffix('c')).is_some_and(|f| f.chars().all(|c| c.is_ascii_lowercase()))
}

/// `-옵션=값` 이나 `-옵션:값` 에서 값만.
fn option_value(token: &str) -> &str {
    let Some(rest) = token.strip_prefix('-') else {
        return token;
    };
    match rest.find(|c: char| !is_word(c) && c != '-') {
        Some(end) if end > 0 && rest[end..].starts_with([':', '=']) => &rest[end + 1..],
        _ => token,
    }
}

/// 명령의 낱말에서 경로 후보를 하나씩 꺼낸다. 적힌 그대로의 후보에, 경로처럼 생겼거나 실제로 있는 이름은 저장소 루트 기준으로 바꾼 것을 더한다.
/// shortcut: JS 와 같이 명령 안의 cd 는 따라가지 않는다. 그쪽이 바뀌면 함께 바꾼다.
fn command_paths(tokens: &[String], dir: &str, root: &str) -> Vec<String> {
    let mut found = Vec::new();
    let nested = tokens.first().is_some_and(|t| is_nested_shell(t));
    for (index, token) in tokens.iter().enumerate() {
        let bare = option_value(token);
        let script = nested && index > 0 && is_script_flag(&tokens[index - 1]);
        let whole = (!script).then_some(bare);
        let spaced = whole.into_iter().chain(quoted_in(bare)).filter(|value| is_spaced_path(value, dir)).map(str::to_owned);
        let mut named: Vec<String> = spaced.collect();
        found.extend(named.iter().cloned());
        for piece in pieces_of(bare) {
            if is_path(&slash(&piece)) {
                named.push(piece.clone());
            }
            found.push(piece);
        }
        if !script && Path::new(&resolve(dir, token)).exists() {
            named.push(token.clone());
        }
        for value in named {
            // 집·변수에서 시작하는 경로는 어느 폴더인지 모르므로 적힌 그대로만 견준다.
            if value.starts_with(['~', '$', '%']) {
                continue;
            }
            let full = resolve(dir, &slash(&value));
            match inside(root, &full) {
                Some(relative) if relative.is_empty() => {}
                Some(relative) => found.push(relative),
                None => found.push(full),
            }
        }
    }
    found
}

pub struct Units {
    paths: Vec<String>,
    words: Vec<HashSet<String>>,
}

pub struct Scopes {
    units: Units,
    wide: HashSet<String>,
    words: Regex,
    patterns: RefCell<HashMap<String, bool>>,
}

fn words_of(words: &Regex, text: &str) -> Vec<String> {
    let lower = text.to_lowercase();
    words.find_iter(&lower).map(|w| w.as_str().to_owned()).collect()
}

/// 경로 글로브를 정규식으로. `/**/` 는 폴더가 하나도 없어도 맞는다.
fn path_pattern(term: &str) -> Option<Regex> {
    let term = slash(term).to_lowercase();
    let mut body = term.as_str();
    while let Some(rest) = ["./", "/", "**/"].iter().find_map(|start| body.strip_prefix(start)) {
        body = rest;
    }
    let body = body.strip_suffix("/**").or_else(|| body.strip_suffix('/')).unwrap_or(body);
    let (mut pattern, mut rest) = (String::from("(?:^|/)"), body);
    while let Some(c) = rest.chars().next() {
        let mut deep = rest;
        // `/` 뒤에 `**/` 가 이어지는 만큼.
        while let Some(stars) = deep.strip_prefix('/') {
            let after = stars.trim_start_matches('*');
            if stars.len() - after.len() < 2 || !after.starts_with('/') {
                break;
            }
            deep = after;
        }
        if deep.len() < rest.len() {
            pattern.push_str("/(?:.*/)?");
            rest = &deep[1..];
        } else if c == '*' {
            let after = rest.trim_start_matches('*');
            pattern.push_str(if rest.len() - after.len() > 1 { ".*" } else { "[^/]*" });
            rest = after;
        } else {
            pattern.push_str(&regex::escape(&c.to_string()));
            rest = &rest[c.len_utf8()..];
        }
    }
    pattern.push_str("(?:$|/)");
    Regex::new(&pattern).ok()
}

/// 본문에 적힌 `` `글` `` 과 경로들.
fn mentions(text: &str) -> Vec<&str> {
    let (mut found, mut at) = (Vec::new(), 0);
    while let Some(c) = text[at..].chars().next() {
        let rest = &text[at..];
        let hit = if c == '`' {
            let body = &rest[1..];
            let end = body.find(['`', '\n']).filter(|&end| body[end..].starts_with('`'));
            end.filter(|&end| (2..=80).contains(&body[..end].encode_utf16().count())).map(|end| (&body[..end], end + 2))
        } else {
            folder_mention(rest)
                .or_else(|| {
                    let after_word = text[..at].chars().next_back().is_some_and(|p| is_word(p) || p == '.');
                    if after_word { None } else { file_mention(rest) }
                })
                .map(|end| (&rest[..end], end))
        };
        match hit {
            Some((mention, length)) => {
                found.push(mention);
                at += length;
            }
            None => at += c.len_utf8(),
        }
    }
    found
}

/// `폴더/…` 꼴의 길이.
fn folder_mention(text: &str) -> Option<usize> {
    let in_name = |c: char| is_word(c) || matches!(c, '.' | '@' | '-');
    let mut end = 0;
    loop {
        let rest = &text[end..];
        let name = rest.find(|c| !in_name(c)).unwrap_or(rest.len());
        if name == 0 || !rest[name..].starts_with('/') {
            break;
        }
        end += name + 1;
    }
    (end > 0).then(|| {
        let rest = &text[end..];
        end + rest.find(|c| !in_name(c) && c != '*').unwrap_or(rest.len())
    })
}

/// 폴더 없이 적은 소스 파일 이름의 길이.
fn file_mention(text: &str) -> Option<usize> {
    let in_name = |c: char| is_word(c) || c == '-';
    let name_length = |text: &str| text.find(|c| !in_name(c)).unwrap_or(text.len());
    let mut end = name_length(text);
    if end == 0 {
        return None;
    }
    let mut best = None;
    while let Some(rest) = text[end..].strip_prefix('.') {
        let extension = rest.find(|c| !is_word(c)).unwrap_or(rest.len());
        if is_source_extension(&rest[..extension]) {
            best = Some(end + 1 + extension);
        }
        match name_length(rest) {
            0 => break,
            name => end += 1 + name,
        }
    }
    best
}

fn is_source_extension(text: &str) -> bool {
    let script = text.strip_prefix(['c', 'm']).unwrap_or(text);
    matches!(script, "js" | "ts" | "jsx" | "tsx") || SOURCE_EXTENSIONS.contains(&text)
}

impl Scopes {
    /// `cwd` 와 `root` 는 절대 경로다.
    pub fn new(target: &CallTarget, cwd: &str, root: &str, project: &str) -> Self {
        let words = Regex::new(r"[\p{L}\p{N}]+").expect("built-in pattern");
        let from = resolve(cwd, target.dir.as_deref().unwrap_or(""));
        let prefix = format!("{}/", slash(root).to_lowercase());
        let normal = |raw: &str| slash(raw).to_lowercase().replace(&prefix, "");
        let files: Vec<String> = target.paths.iter().map(|file| resolve(cwd, file)).collect();
        let in_commands: Vec<String> = target.commands.iter().flat_map(|tokens| command_paths(tokens, &from, root)).collect();
        let mut paths: Vec<String> = files.iter().chain(&in_commands).map(|raw| normal(raw)).collect();
        for text in &target.texts {
            paths.extend(pieces_of(&normal(text)));
            paths.extend(quoted_in(text).into_iter().filter(|value| is_spaced_path(value, &from)).map(normal));
        }
        let lines: Vec<String> = target.commands.iter().map(|tokens| tokens.join(" ")).collect();
        let unit_words = files.iter().chain(&target.texts).chain(&lines).chain(&in_commands);
        let units = Units { words: unit_words.map(|raw| words_of(&words, &normal(raw)).into_iter().collect()).collect(), paths };
        let mut wide: HashSet<String> = WIDE.iter().map(|w| (*w).to_owned()).collect();
        wide.insert(super::paths::file_name(root).to_lowercase());
        // 끝의 `-해시8` 을 뗀 저장소 이름.
        let named = project.len().checked_sub(9).and_then(|at| {
            let (name, digest) = (project.get(..at)?, project.get(at..)?);
            let digest = digest.strip_prefix('-')?;
            digest.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')).then_some(name)
        });
        wide.insert(named.unwrap_or(project).to_lowercase());
        Self { units, wide, words, patterns: RefCell::default() }
    }

    fn hits(&self, term: &str) -> bool {
        if let Some(&known) = self.patterns.borrow().get(term) {
            return known;
        }
        let hit = self.judge(term);
        self.patterns.borrow_mut().insert(term.to_owned(), hit);
        hit
    }

    fn judge(&self, term: &str) -> bool {
        if is_path(&slash(term)) {
            return path_pattern(term).is_some_and(|pattern| self.units.paths.iter().any(|file| pattern.is_match(file)));
        }
        // 옵션은 순서와 묶는 법이 제각각이라 뺀다.
        let plain: Vec<_> = term.split(is_space).filter(|word| !word.is_empty() && !word.starts_with('-')).collect();
        let words = words_of(&self.words, &plain.join(" "));
        // 한글은 조사가 붙으므로 앞부분만 맞으면 같은 낱말로 본다.
        let has = |unit: &HashSet<String>, word: &String| {
            unit.contains(word) || (!word.is_ascii() && unit.iter().any(|other| other.starts_with(word.as_str())))
        };
        !words.is_empty() && self.units.words.iter().any(|unit| words.iter().all(|word| has(unit, word)))
    }

    /// 스코프를 적었으면 그것만 본다. 적지 않은 막는 등급은 저장소 전체에 걸리고, 일반 기록은 본문의 경로와 `` `명령` `` 으로 본다.
    pub fn contains(&self, scope: Option<&str>, text: &str, blocks: bool) -> bool {
        let declared: Vec<_> = scope
            .unwrap_or_default()
            .split([',', ';', '\n'])
            .map(trim)
            .filter(|term| !term.is_empty() && !self.wide.contains(&term.to_lowercase()))
            .collect();
        if !declared.is_empty() {
            return declared.iter().any(|term| self.hits(term));
        }
        blocks || mentions(text).iter().any(|term| self.hits(term))
    }
}
