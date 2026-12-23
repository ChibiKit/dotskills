//! Bash·PowerShell 명령줄을 실행 단위로 나눈다. 완전한 문법 해석기가 아니라
//! 어떤 프로그램이 어떤 인자로 실행되는지 알아낼 만큼만 다룬다.

use super::command::{is_shell, program_name};

/// 파이프로 이어진 명령 하나.
#[derive(Default)]
pub struct Stage {
    pub words: Vec<String>,
    /// `$(...)`와 역따옴표 안에서 실행되는 명령.
    pub nested: Vec<String>,
    /// 앞 명령의 출력을 파이프로 받는다.
    pub piped: bool,
    /// `<`로 파일을 표준 입력에 연결한다.
    pub stdin_file: bool,
    /// 표준 출력을 파일로 보내므로 도구 출력에 내용이 나타나지 않는다.
    pub redirected: bool,
}

/// 다음 단어가 인자가 아니라 리디렉션 대상일 때 그 종류.
enum Target {
    Stdin,
    Stdout,
    Other,
}

struct Quote {
    mark: char,
    /// PowerShell here-string(`@'`…`'@`).
    here: bool,
    /// Bash `$'...'`.
    ansi: bool,
}

#[derive(Default)]
struct Builder {
    stages: Vec<Stage>,
    stage: Stage,
    word: Option<String>,
    target: Option<Target>,
    /// 열린 중괄호마다 PowerShell 해시 테이블(`@{`)인지.
    braces: Vec<bool>,
}

impl Builder {
    fn push(&mut self, c: char) {
        self.word.get_or_insert_default().push(c);
    }

    fn nest(&mut self, inner: String) {
        self.stage.nested.push(inner);
        self.word.get_or_insert_default().push_str("$()");
    }

    fn end_word(&mut self) {
        let Some(word) = self.word.take() else {
            return;
        };
        match self.target.take() {
            None => self.stage.words.push(word),
            Some(Target::Stdin) => self.stage.stdin_file = true,
            // `/dev/stdout`·`/dev/stderr`는 그대로 도구 출력에 나타난다.
            Some(Target::Stdout) => self.stage.redirected |= !word.starts_with("/dev/std"),
            Some(Target::Other) => {}
        }
    }

    /// 리디렉션 기호 앞에 붙은 파일 번호(`2>`)를 떼어 낸다.
    fn take_fd(&mut self) -> Option<String> {
        let is_fd = |w: &String| w == "*" || !w.is_empty() && w.chars().all(|c| c.is_ascii_digit());
        let fd = self.word.take_if(|w| is_fd(w));
        self.end_word();
        fd
    }

    fn end_stage(&mut self, piped: bool) {
        self.end_word();
        self.target = None;
        let done = std::mem::replace(&mut self.stage, Stage { piped, ..Stage::default() });
        if !done.words.is_empty() || !done.nested.is_empty() || done.stdin_file {
            self.stages.push(done);
        }
    }

    /// 아직 명령이 나오지 않은 파이프 뒤(`|` 다음 줄바꿈이나 괄호)인지.
    fn awaiting_piped_command(&self) -> bool {
        self.stage.piped && self.stage.words.is_empty() && self.word.is_none()
    }

    /// `$s =`, `[string]$s +=`, `@{ key =`처럼 PowerShell 대입문의 왼쪽인지.
    fn is_assignment_target(&self) -> bool {
        let first = self.stage.words.first().or(self.word.as_ref());
        let is_key = self.braces.last() == Some(&true)
            && self.stage.words.len() + usize::from(self.word.is_some()) == 1;
        is_key || first.is_some_and(|w| w.starts_with(['$', '[']))
    }
}

/// 따옴표나 괄호가 닫히지 않아 해석할 수 없으면 `None`.
pub fn split_stages(command: &str, powershell: bool) -> Option<Vec<Stage>> {
    let chars: Vec<char> = command.replace("\r\n", "\n").chars().collect();
    let escape = if powershell { '`' } else { '\\' };
    let mut b = Builder::default();
    let mut quote: Option<Quote> = None;
    let mut heredocs: Vec<String> = Vec::new();
    let mut i = 0;

    while i < chars.len() {
        let c = chars[i];
        let next = chars.get(i + 1).copied();
        i += 1;

        // 명령 치환은 큰따옴표 안에서도 실행된다.
        if quote.as_ref().is_none_or(|q| q.mark == '"') {
            if c == '$' && next == Some('(') {
                b.nest(take_until(&chars, &mut i, ')', escape)?);
                continue;
            }
            if c == '`' && !powershell {
                i -= 1;
                b.nest(take_until(&chars, &mut i, '`', escape)?);
                continue;
            }
        }

        if let Some(q) = &quote {
            let closes = c == q.mark
                && (!q.here || next == Some('@') && i >= 2 && chars[i - 2] == '\n');
            if closes {
                i += usize::from(q.here);
                quote = None;
            } else if c == escape
                && !q.here
                && (q.ansi || q.mark == '"' && next.is_some_and(|n| "\"\\$`".contains(n)))
            {
                next.into_iter().for_each(|n| b.push(n));
                i += 1;
            } else {
                b.push(c);
            }
            continue;
        }

        let at_word_start = b.word.as_deref().is_none_or(|w| w == "@");
        match c {
            '\'' | '"' => {
                let word = b.word.get_or_insert_default();
                quote = Some(Quote {
                    mark: c,
                    here: powershell && word == "@" && next == Some('\n'),
                    ansi: !powershell && c == '\'' && word.ends_with('$'),
                });
            }
            _ if c == escape => {
                next.into_iter().filter(|&n| n != '\n').for_each(|n| b.push(n));
                i += 1;
            }
            '$' if next == Some('{') => {
                b.push(c);
                while let Some(&n) = chars.get(i) {
                    b.push(n);
                    i += 1;
                    if n == '}' {
                        break;
                    }
                }
            }
            '#' if at_word_start => {
                while i < chars.len() && chars[i] != '\n' {
                    i += 1;
                }
            }
            '<' if powershell && next == Some('#') => {
                while i < chars.len() && !(chars[i - 1] == '#' && chars[i] == '>') {
                    i += 1;
                }
                i += 1;
            }
            '<' if !powershell => {
                b.take_fd();
                if next != Some('<') {
                    b.target = Some(Target::Stdin);
                } else if chars.get(i + 1) == Some(&'<') {
                    i += 2;
                    b.target = Some(Target::Other);
                } else {
                    i += 1;
                    heredocs.extend(heredoc_delimiter(&chars, &mut i));
                }
            }
            '>' => {
                let fd = b.take_fd();
                let to_stdout = fd.is_none_or(|fd| fd == "1" || fd == "*") && next != Some('&');
                b.target = Some(if to_stdout { Target::Stdout } else { Target::Other });
                // `>>`, `>&1`, `>|` 의 나머지 기호.
                while chars.get(i).is_some_and(|n| ">&|".contains(*n)) {
                    i += 1;
                }
            }
            // `&>file`
            '&' if next == Some('>') => {}
            '\n' => {
                if !b.awaiting_piped_command() {
                    // 셸에 넘기는 heredoc 본문은 실행되는 명령이다.
                    if b.stage.words.first().is_some_and(|w| is_shell(&program_name(w))) {
                        heredocs.clear();
                    }
                    b.end_stage(false);
                }
                for delimiter in heredocs.drain(..) {
                    skip_heredoc(&chars, &mut i, &delimiter);
                }
            }
            '|' | '&' | ';' => {
                let piped = c == '|' && next != Some('|');
                if next == Some(c) || piped && next == Some('&') {
                    i += 1;
                }
                b.end_stage(piped);
            }
            '=' if powershell && b.is_assignment_target() => {
                b.word = None;
                b.stage.words.clear();
            }
            '(' if powershell || at_word_start => {
                b.word.take_if(|w| w == "@");
                let piped = b.awaiting_piped_command();
                b.end_stage(piped);
            }
            '{' if powershell || at_word_start && next.is_some_and(char::is_whitespace) => {
                b.braces.push(b.word.as_ref().is_some_and(|w| w.ends_with('@')));
                let piped = b.awaiting_piped_command();
                b.end_stage(piped);
            }
            ')' => b.end_stage(false),
            '}' if powershell => {
                b.braces.pop();
                b.end_stage(false);
            }
            _ if c.is_whitespace() => b.end_word(),
            _ => b.push(c),
        }
    }
    b.end_stage(false);
    quote.is_none().then_some(b.stages)
}

/// 여는 기호(`i`)부터 짝이 맞는 닫는 기호까지 읽어 안쪽을 돌려준다.
fn take_until(chars: &[char], i: &mut usize, close: char, escape: char) -> Option<String> {
    *i += 1;
    let mut inner = String::new();
    let mut depth = 0;
    let mut quote: Option<char> = None;
    while let Some(&c) = chars.get(*i) {
        *i += 1;
        if c == escape && c != close && quote != Some('\'') {
            // Bash 역따옴표 안에서는 `\``가 안쪽 역따옴표다.
            let next = chars.get(*i).copied();
            if close != '`' || next != Some('`') {
                inner.push(c);
            }
            inner.extend(next);
            *i += 1;
            continue;
        }
        if c == close && quote.is_none() && depth == 0 {
            return Some(inner);
        }
        match quote {
            Some(q) if c == q => quote = None,
            Some(_) => {}
            None if c == '\'' || c == '"' => quote = Some(c),
            None if c == '(' => depth += 1,
            None if c == ')' => depth -= 1,
            None => {}
        }
        inner.push(c);
    }
    None
}

/// `<<` 바로 뒤에서 종료 표식을 읽는다(`<<-`, 따옴표 허용).
fn heredoc_delimiter(chars: &[char], i: &mut usize) -> Option<String> {
    while chars.get(*i).is_some_and(|c| matches!(c, '-' | ' ' | '\t')) {
        *i += 1;
    }
    let mut delimiter = String::new();
    while let Some(&c) = chars.get(*i) {
        match c {
            '\'' | '"' | '\\' => {}
            _ if c.is_whitespace() || "|&;<>()".contains(c) => break,
            _ => delimiter.push(c),
        }
        *i += 1;
    }
    (!delimiter.is_empty()).then_some(delimiter)
}

/// 본문을 건너뛴다. 종료 표식이 없으면 heredoc이 아니라고 보고 그대로 둔다.
fn skip_heredoc(chars: &[char], i: &mut usize, delimiter: &str) {
    let mut start = *i;
    while start < chars.len() {
        let end = chars[start..].iter().position(|&c| c == '\n').map_or(chars.len(), |n| start + n);
        let line: String = chars[start..end].iter().collect();
        start = (end + 1).min(chars.len());
        if line.trim() == delimiter {
            *i = start;
            return;
        }
    }
}
