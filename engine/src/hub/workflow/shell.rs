//! 셸 명령을 낱말과 리다이렉션으로 나눈다. 무엇을 바꾸는 명령인지는 `programs` 가 정한다.
//!
//! shortcut: 글로 적힌 경로와 명령만 읽는다. 스스로 파일을 쓰는 프로그램(빌드·포매터)은 여기서 알 수 없고, 그 결과는 다음 수정·커밋·종료 때 작업본 지문이 잡는다.
use super::{
    programs::Runner,
    targets::{home, Plan, Unclear},
};
use std::{
    collections::{BTreeMap, VecDeque},
    env,
    path::Path,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Dialect {
    Posix,
    PowerShell,
}

/// 실행할 때 정해지는 글이 있던 자리. 입력의 제어 문자는 낱말이 되지 않으므로 겹치지 않는다.
pub(super) const DYNAMIC: char = '\u{1}';
const MAX_DEPTH: usize = 24;
/// 명령 속에서 다시 정하지 않았으면 훅과 도구가 같은 값을 본다.
const SHARED_VARS: &[&str] = &["HOME", "USERPROFILE", "TEMP", "TMP", "TMPDIR"];

#[derive(Debug, Clone, Default)]
pub(super) struct Simple {
    pub words: Vec<String>,
    /// 출력을 쓰는 파일.
    pub writes: Vec<String>,
    /// 표준 입력으로 받는 글. 읽을 수 없으면 `DYNAMIC` 이다.
    pub stdin: Option<String>,
}

#[derive(Debug, Clone)]
pub(super) enum Node {
    Simple(Simple),
    /// 괄호·치환·스크립트 블록. 안에서 바꾼 폴더는 밖에 남지 않는다.
    Group(Vec<Node>),
}

/// 여기 적힌 글로 구문을 읽지 못했다.
#[derive(Debug)]
struct Unreadable;
type Parsed<T> = Result<T, Unreadable>;

/// 명령을 읽어 `plan` 에 더한다. 셸을 모르면 두 문법으로 읽어 걸리는 것을 모두 모은다.
pub(super) fn read(command: &str, dialect: Option<Dialect>, cwd: &Path, plan: &mut Plan) {
    nested(command, dialect, cwd, 0, plan);
}

pub(super) fn nested(command: &str, dialect: Option<Dialect>, cwd: &Path, depth: usize, plan: &mut Plan) {
    let dialects: &[Dialect] = match dialect {
        Some(Dialect::Posix) => &[Dialect::Posix],
        Some(Dialect::PowerShell) => &[Dialect::PowerShell],
        None => &[Dialect::Posix, Dialect::PowerShell],
    };
    let mut readable = false;
    for dialect in dialects {
        if depth > MAX_DEPTH {
            break;
        }
        let Ok(nodes) = Scanner::new(command, *dialect, depth).list(None) else { continue };
        readable = true;
        let mut found = Plan::default();
        Runner::new(&mut found, cwd, *dialect, depth).run(&nodes);
        plan.merge(found);
    }
    if !readable {
        plan.unclear(Unclear::Syntax);
    }
}

/// 이미 낱말로 나뉜 명령(`["bash", "-lc", "..."]`).
pub(super) fn read_words(words: &[&str], cwd: &Path, plan: &mut Plan) {
    let simple = Simple { words: words.iter().map(|word| (*word).to_owned()).collect(), ..Simple::default() };
    Runner::new(plan, cwd, Dialect::Posix, 0).run(&[Node::Simple(simple)]);
}

/// 본문을 기다리는 heredoc.
struct Pending {
    end: String,
    literal: bool,
    tabs: bool,
}

struct Scanner {
    src: Vec<char>,
    at: usize,
    dialect: Dialect,
    depth: usize,
    vars: BTreeMap<String, String>,
}

/// 읽고 있는 명령 하나.
#[derive(Default)]
struct Draft {
    simple: Simple,
    word: Option<String>,
    /// 다음 낱말의 쓸모.
    next: Next,
    nested: Vec<Node>,
    pending: VecDeque<Pending>,
}

#[derive(Default, Clone, Copy, PartialEq, Eq)]
enum Next {
    #[default]
    Word,
    Write,
    /// 읽는 파일의 이름. 버린다.
    Read,
    /// `<<<` 뒤의 글.
    Stdin,
}

impl Draft {
    fn push(&mut self, c: char) {
        self.word.get_or_insert_with(String::new).push(c);
    }

    fn end_word(&mut self) {
        let Some(word) = self.word.take() else { return };
        match std::mem::take(&mut self.next) {
            Next::Word => self.simple.words.push(word),
            Next::Write => self.simple.writes.push(word),
            Next::Read => {}
            Next::Stdin => self.simple.stdin = Some(word),
        }
    }
}

impl Scanner {
    fn new(text: &str, dialect: Dialect, depth: usize) -> Self {
        // 제어 문자는 낱말에 쓰이지 않는다. 표시와 섞이지 않게 먼저 뺀다.
        let src = text.replace("\r\n", "\n").chars().filter(|c| !c.is_control() || matches!(c, '\n' | '\t')).collect();
        Self { src, at: 0, dialect, depth, vars: BTreeMap::new() }
    }

    fn peek(&self, ahead: usize) -> Option<char> {
        self.src.get(self.at + ahead).copied()
    }

    fn eat(&mut self, text: &str) -> bool {
        let found = text.chars().enumerate().all(|(i, c)| self.peek(i) == Some(c));
        if found {
            self.at += text.chars().count();
        }
        found
    }

    fn posix(&self) -> bool {
        self.dialect == Dialect::Posix
    }

    /// `end` 를 만날 때까지의 명령들. `end` 가 없으면 글의 끝까지다.
    fn list(&mut self, end: Option<char>) -> Parsed<Vec<Node>> {
        self.depth += 1;
        if self.depth > MAX_DEPTH {
            return Err(Unreadable);
        }
        let mut nodes = Vec::new();
        let mut draft = Draft::default();
        let mut heredocs = VecDeque::new();
        let mut piped = false;
        loop {
            let Some(c) = self.peek(0) else {
                self.finish(&mut draft, &mut nodes, &mut heredocs, piped);
                // 본문이 끝나지 않은 heredoc 도 셸은 받는다.
                return if end.is_none() { self.close(nodes) } else { Err(Unreadable) };
            };
            if Some(c) == end {
                self.at += 1;
                self.finish(&mut draft, &mut nodes, &mut heredocs, piped);
                return self.close(nodes);
            }
            self.at += 1;
            match c {
                ' ' | '\t' => draft.end_word(),
                '\n' => {
                    self.finish(&mut draft, &mut nodes, &mut heredocs, piped);
                    piped = false;
                    self.bodies(&mut nodes, &mut heredocs)?;
                }
                ';' => {
                    self.finish(&mut draft, &mut nodes, &mut heredocs, piped);
                    piped = false;
                }
                '&' if self.posix() && self.peek(0) == Some('>') => {
                    draft.end_word();
                    self.at += 1;
                    self.eat(">");
                    draft.next = Next::Write;
                }
                '&' if !self.posix() && self.peek(0) != Some('&') && draft.simple.words.is_empty() && draft.word.is_none() => {} // 호출 연산자
                '&' => {
                    self.eat("&");
                    self.finish(&mut draft, &mut nodes, &mut heredocs, piped);
                    piped = false;
                }
                '|' => {
                    let or = self.eat("|");
                    self.eat("&");
                    self.finish(&mut draft, &mut nodes, &mut heredocs, piped);
                    piped = !or;
                }
                '#' if draft.word.is_none() => {
                    while self.peek(0).is_some_and(|c| c != '\n') {
                        self.at += 1;
                    }
                }
                '<' | '>' => self.redirect(c, &mut draft)?,
                '(' => self.paren(&mut draft)?,
                '{' if !self.posix() => {
                    let inner = self.list(Some('}'))?;
                    draft.nested.push(Node::Group(inner));
                    draft.push(DYNAMIC);
                }
                ')' if self.posix() => {
                    // `case` 의 무늬 뒤에 오는 괄호.
                    draft = Draft::default();
                }
                ')' | '}' if !self.posix() => return Err(Unreadable),
                _ => {
                    self.at -= 1;
                    self.piece(&mut draft)?;
                }
            }
        }
    }

    fn close(&mut self, nodes: Vec<Node>) -> Parsed<Vec<Node>> {
        self.depth -= 1;
        Ok(nodes)
    }

    /// 명령 하나를 끝낸다. 치환 안의 명령이 먼저 돈다.
    fn finish(&mut self, draft: &mut Draft, nodes: &mut Vec<Node>, heredocs: &mut VecDeque<Pending>, piped: bool) {
        draft.end_word();
        let Draft { mut simple, nested, pending, .. } = std::mem::take(draft);
        nodes.extend(nested);
        if piped && simple.stdin.is_none() {
            simple.stdin = Some(DYNAMIC.into());
        }
        self.assign(&simple.words);
        if !pending.is_empty() {
            simple.stdin = Some(String::new());
        }
        heredocs.extend(pending);
        if !simple.words.is_empty() || !simple.writes.is_empty() {
            nodes.push(Node::Simple(simple));
        }
    }

    /// 다음 줄부터 이어지는 heredoc 의 본문을 읽어, 그것을 받는 명령의 표준 입력에 적는다.
    fn bodies(&mut self, nodes: &mut Vec<Node>, heredocs: &mut VecDeque<Pending>) -> Parsed<()> {
        while let Some(Pending { end, literal, tabs }) = heredocs.pop_front() {
            let mut body = String::new();
            while self.at < self.src.len() {
                let line: String = self.src[self.at..].iter().take_while(|c| **c != '\n').collect();
                self.at = (self.at + line.chars().count() + 1).min(self.src.len());
                let line = if tabs { line.trim_start_matches('\t') } else { &line };
                if line == end {
                    break;
                }
                body.push_str(line);
                body.push('\n');
            }
            if !literal {
                let mut inner = Self { src: body.chars().collect(), at: 0, dialect: self.dialect, depth: self.depth, vars: self.vars.clone() };
                let mut draft = Draft::default();
                inner.double(&mut draft, None)?;
                nodes.extend(draft.nested);
                body = draft.word.unwrap_or_default();
            }
            let waiting = nodes.iter_mut().rev().find_map(|node| match node {
                Node::Simple(simple) if simple.stdin.as_deref() == Some("") => Some(simple),
                Node::Simple(_) | Node::Group(_) => None,
            });
            if let Some(simple) = waiting {
                simple.stdin = Some(body);
            }
        }
        Ok(())
    }

    fn redirect(&mut self, c: char, draft: &mut Draft) -> Parsed<()> {
        // `2>` 의 숫자는 낱말이 아니다. PowerShell 의 `*>` 도 같다.
        if draft.word.as_deref().is_some_and(|word| word.chars().all(|c| c.is_ascii_digit() || c == '*')) {
            draft.word = None;
        }
        draft.end_word();
        if c == '<' {
            if self.eat("<<") {
                draft.next = Next::Stdin;
            } else if self.eat("<") {
                return self.heredoc(draft);
            } else if self.eat("(") {
                let inner = self.list(Some(')'))?;
                draft.nested.push(Node::Group(inner));
                draft.push(DYNAMIC);
            } else {
                self.eat("&");
                draft.next = Next::Read;
                draft.simple.stdin = Some(DYNAMIC.into());
            }
            return Ok(());
        }
        if self.eat("(") {
            let inner = self.list(Some(')'))?;
            draft.nested.push(Node::Group(inner));
            draft.push(DYNAMIC);
            return Ok(());
        }
        let _ = self.eat(">") || self.eat("|");
        draft.next = Next::Write;
        if self.eat("&") && self.peek(0).is_some_and(|c| c.is_ascii_digit() || c == '-') {
            draft.next = Next::Read; // `2>&1`
        }
        Ok(())
    }

    fn heredoc(&mut self, draft: &mut Draft) -> Parsed<()> {
        if !self.posix() {
            return Err(Unreadable);
        }
        let tabs = self.eat("-");
        while matches!(self.peek(0), Some(' ' | '\t')) {
            self.at += 1;
        }
        let (mut end, mut literal) = (String::new(), false);
        while let Some(c) = self.peek(0).filter(|c| !c.is_whitespace() && !matches!(c, ';' | '&' | '|' | '<' | '>' | '(' | ')')) {
            self.at += 1;
            if matches!(c, '\'' | '"' | '\\') {
                literal = true;
            } else {
                end.push(c);
            }
        }
        if end.is_empty() {
            return Err(Unreadable);
        }
        draft.pending.push_back(Pending { end, literal, tabs });
        Ok(())
    }

    fn paren(&mut self, draft: &mut Draft) -> Parsed<()> {
        if self.posix() && draft.word.is_some() {
            if self.eat(")") {
                // `name()` 함수. 몸통은 이어지는 명령으로 읽는다.
                draft.word = None;
                return Ok(());
            }
            if !draft.word.as_deref().is_some_and(|word| word.ends_with('=')) {
                return Err(Unreadable);
            }
        }
        let inner = self.list(Some(')'))?;
        let array = draft.word.is_some();
        // 배열의 값은 명령이 아니지만 그 안의 치환은 돈다.
        draft.nested.push(Node::Group(if array && self.posix() { inner.into_iter().filter(|node| matches!(node, Node::Group(_))).collect() } else { inner }));
        if array || !self.posix() {
            draft.push(DYNAMIC);
        }
        Ok(())
    }

    /// 낱말의 한 조각.
    fn piece(&mut self, draft: &mut Draft) -> Parsed<()> {
        let c = self.peek(0).ok_or(Unreadable)?;
        self.at += 1;
        draft.word.get_or_insert_with(String::new);
        match c {
            '\'' => loop {
                let c = self.peek(0).ok_or(Unreadable)?;
                self.at += 1;
                if c != '\'' {
                    draft.push(c);
                } else if self.posix() || !self.eat("'") {
                    return Ok(());
                } else {
                    draft.push('\'');
                }
            },
            '"' => self.double(draft, Some('"')),
            '@' if !self.posix() && matches!(self.peek(0), Some('\'' | '"')) && self.peek(1) == Some('\n') => self.here_string(draft),
            '\\' if self.posix() => {
                if let Some(c) = self.peek(0) {
                    self.at += 1;
                    if c != '\n' {
                        draft.push(c);
                    }
                }
                Ok(())
            }
            '$' => self.dollar(draft),
            '`' => self.backtick(draft),
            c => {
                draft.push(c);
                Ok(())
            }
        }
    }

    /// 큰따옴표 안의 글. `end` 가 없으면 글의 끝까지다.
    fn double(&mut self, draft: &mut Draft, end: Option<char>) -> Parsed<()> {
        draft.word.get_or_insert_with(String::new);
        loop {
            let Some(c) = self.peek(0) else { return if end.is_none() { Ok(()) } else { Err(Unreadable) } };
            self.at += 1;
            match c {
                c if Some(c) == end => {
                    if self.posix() || !self.eat("\"") {
                        return Ok(());
                    }
                    draft.push('"');
                }
                '\\' if self.posix() => match self.peek(0) {
                    Some('\n') => self.at += 1,
                    Some(c @ ('"' | '\\' | '$' | '`')) => {
                        self.at += 1;
                        draft.push(c);
                    }
                    _ => draft.push('\\'),
                },
                '$' => self.dollar(draft)?,
                '`' => self.backtick(draft)?,
                c => draft.push(c),
            }
        }
    }

    /// PowerShell 의 `@'…'@`.
    fn here_string(&mut self, draft: &mut Draft) -> Parsed<()> {
        let quote = self.peek(0).ok_or(Unreadable)?;
        self.at += 2;
        let close: Vec<char> = ['\n', quote, '@'].into();
        // 본문이 비면 여는 줄의 줄바꿈이 닫는 줄의 것이기도 하다.
        let from = self.at - 1;
        let length = self.src[from..].windows(close.len()).position(|part| part == close).ok_or(Unreadable)?;
        let body: Vec<char> = self.src[from..from + length].iter().skip(1).copied().collect();
        self.at = from + length + close.len();
        if quote == '\'' {
            draft.word.get_or_insert_with(String::new).extend(body);
            return Ok(());
        }
        let mut inner = Self { src: body, at: 0, dialect: self.dialect, depth: self.depth, vars: self.vars.clone() };
        inner.double(draft, None)
    }

    fn backtick(&mut self, draft: &mut Draft) -> Parsed<()> {
        if !self.posix() {
            if let Some(c) = self.peek(0) {
                self.at += 1;
                match c {
                    '\n' => {}
                    'n' | 'r' => draft.push('\n'),
                    't' => draft.push('\t'),
                    c => draft.push(c),
                }
            }
            return Ok(());
        }
        let mut inner = String::new();
        loop {
            let c = self.peek(0).ok_or(Unreadable)?;
            self.at += 1;
            match c {
                '`' => break,
                '\\' if matches!(self.peek(0), Some('`' | '\\' | '$')) => {
                    inner.extend(self.peek(0));
                    self.at += 1;
                }
                c => inner.push(c),
            }
        }
        let nodes = Self { src: inner.chars().collect(), at: 0, dialect: self.dialect, depth: self.depth, vars: self.vars.clone() }.list(None)?;
        draft.nested.push(Node::Group(nodes));
        draft.push(DYNAMIC);
        Ok(())
    }

    /// `$` 뒤. 값을 알면 그 글을, 모르면 `DYNAMIC` 을 적는다.
    fn dollar(&mut self, draft: &mut Draft) -> Parsed<()> {
        if self.posix() && self.eat("((") {
            let mut depth = 2;
            while depth > 0 {
                match self.peek(0).ok_or(Unreadable)? {
                    '(' => depth += 1,
                    ')' => depth -= 1,
                    _ => {}
                }
                self.at += 1;
            }
            draft.push(DYNAMIC);
            return Ok(());
        }
        if self.eat("(") {
            let nodes = self.list(Some(')'))?;
            match printed(&nodes) {
                Some(text) => draft.word.get_or_insert_with(String::new).push_str(text.trim_end_matches('\n')),
                None => {
                    draft.nested.push(Node::Group(nodes));
                    draft.push(DYNAMIC);
                }
            }
            return Ok(());
        }
        let name = if self.eat("{") {
            let length = self.src[self.at..].iter().position(|c| *c == '}').ok_or(Unreadable)?;
            let name: String = self.src[self.at..self.at + length].iter().collect();
            self.at += length + 1;
            name
        } else {
            let scoped = |c: &char| c.is_alphanumeric() || *c == '_' || (!self.posix() && *c == ':');
            let name: String = self.src[self.at..].iter().take_while(|c| scoped(c)).collect();
            self.at += name.chars().count();
            name
        };
        if name.is_empty() {
            match self.peek(0) {
                // `$'…'` 과 `$"…"`. 따옴표는 이어서 읽는다.
                Some('\'' | '"') if self.posix() => {}
                Some('?' | '$' | '!' | '#' | '@' | '*' | '-') => {
                    self.at += 1;
                    draft.push(DYNAMIC);
                }
                _ => draft.push('$'),
            }
            return Ok(());
        }
        if !self.posix() && name.eq_ignore_ascii_case("null") {
            draft.word.get_or_insert_with(String::new).push_str("$null");
            return Ok(());
        }
        let assigns = !self.posix() && draft.simple.words.is_empty() && draft.word.as_deref().is_none_or(str::is_empty);
        if assigns && self.src[self.at..].iter().find(|c| !matches!(c, ' ' | '\t')) == Some(&'=') {
            draft.word.get_or_insert_with(String::new).push_str(&format!("${name}"));
            return Ok(());
        }
        match self.value(&name) {
            Some(value) => draft.word.get_or_insert_with(String::new).push_str(&value),
            None => draft.push(DYNAMIC),
        }
        Ok(())
    }

    fn value(&self, name: &str) -> Option<String> {
        let name = if self.posix() { name } else { name.strip_prefix("env:").unwrap_or(name) };
        if let Some(value) = self.vars.get(name) {
            return Some(value.clone());
        }
        let shared = SHARED_VARS.contains(&name);
        let value = shared.then(|| env::var(name).ok()).flatten().filter(|value| !value.is_empty());
        value.or_else(|| (shared && name == "HOME").then(|| home()?.into_os_string().into_string().ok()).flatten())
    }

    /// `a=b` 만 있는 명령과 `for a in …` 가 정한 값을 기억한다.
    fn assign(&mut self, words: &[String]) {
        let unknown = || DYNAMIC.to_string();
        if self.posix() {
            if let Some(at) = words.iter().position(|word| word == "for" || word == "read") {
                if let Some(name) = words.get(at + 1) {
                    self.vars.insert(name.clone(), unknown());
                }
            }
            let words = words.strip_prefix(&["export".to_owned()]).unwrap_or(words);
            let pairs: Option<Vec<_>> = words.iter().map(|word| word.split_once('=').filter(|(name, _)| is_name(name))).collect();
            for (name, value) in pairs.into_iter().flatten() {
                self.vars.insert(name.to_owned(), value.to_owned());
            }
            return;
        }
        let Some(name) = words.first().and_then(|word| word.strip_prefix('$')) else { return };
        let (name, rest) = name.split_once('=').map_or((name, None), |(name, value)| (name, Some(value)));
        let name = name.strip_prefix("env:").unwrap_or(name).to_owned();
        let value = match (rest, &words[1..]) {
            (Some(value), []) if !value.is_empty() => value.to_owned(),
            (None, [equals, value]) if equals == "=" => value.clone(),
            _ => unknown(),
        };
        self.vars.insert(name, value);
    }
}

pub(super) fn is_name(text: &str) -> bool {
    text.starts_with(|c: char| c.is_ascii_alphabetic() || c == '_') && text.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
}

/// 적힌 글을 그대로 내는 치환(`$(cat <<'EOF' … EOF)`)의 글.
fn printed(nodes: &[Node]) -> Option<&str> {
    match nodes {
        [Node::Simple(Simple { words, writes, stdin: Some(text) })] if writes.is_empty() && !text.contains(DYNAMIC) => {
            (words.iter().map(String::as_str).eq(["cat"])).then_some(text)
        }
        _ => None,
    }
}
