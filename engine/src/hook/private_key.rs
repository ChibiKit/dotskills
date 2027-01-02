//! 개인키 파일의 본문을 읽는 도구 호출을 알아본다. 디스크를 보지 않고 도구의 입력만 읽는다.
//! 셸 명령은 `env_dump.rs` 의 낱말 나누기로 읽는다. JS 쪽 짝은 `plugins/decision-memory/lib/private-key.mjs` 이고,
//! 두 쪽은 `tests/private-key-guard.json` 의 목록으로 견준다.
//!
//! shortcut: 읽기 명령과 파일 이름이 명령의 글에 드러난 것만 막는다. 다른 이름으로 옮겨 적은 사본, 실행 중에 조립한 이름,
//! 스크립트 파일 안의 읽기는 알 수 없다. 그것까지 막아야 하면 파일 권한이나 샌드박스로 옮긴다.
use super::env_dump::{command_start, escapes, executable, inside, pipelines, plain, re, shell_command, skip, Shell, Stage, MAX_DEPTH};
use super::normalize::Tool;
use regex::Regex;
use serde_json::Value;
use std::collections::HashMap;

const ENGLISH: &str = "Blocked: this call would read the contents of a private key file. Private keys must never enter the conversation. Use the public key (`.pub`) instead; listing, checking, deleting the file or changing its permissions is still allowed.";
const KOREAN: &str = "개인키 파일의 본문을 읽는 호출이라 막았습니다. 개인키는 대화에 들어오면 안 됩니다. 공개키(`.pub`)만 사용하십시오. 목록·존재 확인·삭제·권한 변경은 그대로 할 수 있습니다.";

/// 막는 사유. `DOTSKILLS_LANG` 이 있으면 그것만 보고, 없으면 `LC_ALL`·`LANG` 가운데 하나라도 한국어면 한국어다.
pub fn guidance() -> &'static str {
    let korean = |name: &str| std::env::var(name).ok().filter(|value| !value.is_empty()).map(|value| value.to_lowercase().starts_with("ko"));
    let is_korean = korean("DOTSKILLS_LANG").unwrap_or_else(|| ["LC_ALL", "LANG"].into_iter().filter_map(korean).any(|found| found));
    if is_korean { KOREAN } else { ENGLISH }
}

/// 경로를 뗀 파일 이름이 개인키의 것인지. `.pub` 로 끝나면 언제나 아니다.
fn is_key_name(name: &str) -> bool {
    // Windows 는 이름 끝의 점과 공백을 버린다.
    let name = name.trim_end_matches(['.', ' ']).to_lowercase();
    re!(r"^.+\.(?:key|pem|p12|pfx|jks|ppk|kdbx|pkcs8|p8)\**$|^id_(?:rsa|ed25519|ecdsa|dsa|xmss)$|^id_[a-z0-9]*[*?]+$").is_match(&name)
}

/// 경로 하나가 개인키 파일인지. `:` 은 드라이브, `HEAD:파일`, `파일::$DATA` 를 가른다.
fn is_key_path(path: &str) -> bool {
    path.rsplit(['/', '\\']).next().unwrap_or_default().split(':').any(is_key_name)
}

/// 낱말이 끝나는 글자. 공백도 여기에 든다.
fn is_delimiter(c: char) -> bool {
    c.is_whitespace() || ",{}()[]=;|<>@\"'`".contains(c)
}

/// 글에 적힌 첫 개인키 경로. 공백이 든 경로 하나일 수도, `--in=파일`·`{a,b}` 처럼 여럿이 붙은 것일 수도 있다.
fn key_in(text: &str) -> Option<&str> {
    std::iter::once(text).chain(text.split(is_delimiter)).find(|piece| is_key_path(piece))
}

/// 셸 낱말을 따옴표 밖에서만 끊는다. 따옴표 안의 공백과 구두점은 파일 이름의 일부다.
fn arg_pieces(word: &str, shell: Shell) -> Vec<String> {
    let chars: Vec<char> = word.chars().collect();
    let (mut pieces, mut from, mut i) = (Vec::new(), 0, 0);
    while i < chars.len() {
        if escapes(&chars, i, shell) {
            i += 2;
        } else if matches!(chars[i], '"' | '\'') {
            i = skip(&chars, i, shell, 0);
        } else {
            if is_delimiter(chars[i]) {
                pieces.push(chars[from..i].iter().collect());
                from = i + 1;
            }
            i += 1;
        }
    }
    pieces.push(chars.get(from..).unwrap_or_default().iter().collect());
    pieces
}

fn is_pattern_reader(name: &str) -> bool {
    matches!(name, "sed" | "awk" | "gawk" | "mawk" | "grep" | "egrep" | "fgrep" | "rg" | "findstr" | "select-string" | "sls")
}

/// 인자로 준 파일의 본문을 내는 명령.
fn is_reader(name: &str) -> bool {
    is_pattern_reader(name)
        || matches!(
            name,
            "get-content" | "gc" | "cat" | "type" | "head" | "tail" | "less" | "more" | "strings" | "base64" | "certutil" | "openssl"
                | "bat" | "batcat" | "tac" | "nl" | "xxd" | "od" | "hexdump" | "format-hex" | "fhx" | "cut" | "sort" | "diff"
        )
}

fn is_interpreter(name: &str) -> bool {
    re!(r"^(?:python|py|node|nodejs|bun|deno|perl|ruby)[0-9.]*$").is_match(name)
}

fn is_posix_shell(name: &str) -> bool {
    matches!(name, "bash" | "sh" | "zsh" | "dash")
}

/// 다른 명령을 인자로 받아 돌리는 명령.
fn is_carrier(name: &str) -> bool {
    matches!(name, "env" | "find" | "xargs" | "ssh" | "docker" | "podman" | "kubectl" | "wsl" | "busybox" | "winpty")
}

/// 옵션이 받는 값.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Kind {
    /// 찾을 글.
    Pattern,
    /// 찾을 글이나 프로그램을 담은 파일. sed 의 식은 `r 파일` 로 파일을 읽을 수 있어 여기에 든다.
    Program,
    /// 읽을 파일을 고르는 글.
    Filter,
    /// 파일과 상관없는 값.
    Value,
}

/// 값을 받는 한 글자 옵션. 값을 받지 않는 옵션을 적으면 뒤의 파일 이름을 값으로 삼켜 놓친다.
fn short_kind(name: &str, option: char) -> Option<Kind> {
    let (pattern, program, filter, value) = match name {
        "rg" => ("e", "f", "g", "ABCEMTtjmrd"),
        "sed" => ("", "ef", "", ""),
        "awk" | "gawk" | "mawk" => ("e", "f", "", "Fv"),
        _ => ("e", "f", "", "ABCDdm"),
    };
    let kinds = [(pattern, Kind::Pattern), (program, Kind::Program), (filter, Kind::Filter), (value, Kind::Value)];
    kinds.into_iter().find(|(letters, _)| letters.contains(option)).map(|(_, kind)| kind)
}

/// 값을 받는 긴 옵션. grep 의 `--color` 처럼 `=` 로만 값을 받는 것은 적지 않는다.
fn long_kind(name: &str, option: &str) -> Option<Kind> {
    let is = |pattern: &Regex, kind: Kind| pattern.is_match(option).then_some(kind);
    match name {
        "rg" => is(re!(r"^regexp$"), Kind::Pattern).or_else(|| is(re!(r"^file$"), Kind::Program)).or_else(|| is(re!(r"^i?glob$"), Kind::Filter)).or_else(|| {
            is(re!(r"^(?:(?:after-|before-)?context|colors?|(?:field-)?context-separator|field-match-separator|dfa-size-limit|regex-size-limit|encoding|engine|hostname-bin|hyperlink-format|ignore-file|max-(?:columns|count|depth|filesize)|maxdepth|path-separator|pre|pre-glob|replace|sortr?|threads|type|type-(?:add|clear|not))$"), Kind::Value)
        }),
        "sed" => is(re!(r"^(?:exp[a-z]*|file)$"), Kind::Program),
        "awk" | "gawk" | "mawk" => is(re!(r"^source$"), Kind::Pattern).or_else(|| is(re!(r"^file$"), Kind::Program)).or_else(|| is(re!(r"^(?:assign|field-separator)$"), Kind::Value)),
        _ => is(re!(r"^reg[a-z]*$"), Kind::Pattern).or_else(|| is(re!(r"^file$"), Kind::Program)).or_else(|| is(re!(r"^include$"), Kind::Filter)).or_else(|| {
            is(re!(r"^(?:(?:after-|before-)?context|max-count|label|binary-files|devices|directories|exclude(?:-from|-dir)?)$"), Kind::Value)
        }),
    }
}

/// 찾을 글이나 프로그램을 뺀, 파일일 수 있는 인자의 자리. 파일의 본문을 읽지 않고 목록만 내는 명령이면 비어 있다.
fn files_of(name: &str, args: &[String]) -> Vec<usize> {
    if matches!(name, "select-string" | "sls") {
        return powershell_files(args);
    }
    let (mut files, mut named, mut known, mut ended, mut i) = (Vec::new(), Vec::new(), false, false, 0);
    let mut take = |kind: Option<Kind>, at: usize| {
        known |= matches!(kind, Some(Kind::Pattern | Kind::Program));
        if !matches!(kind, Some(Kind::Pattern | Kind::Value)) && at < args.len() {
            files.push(at);
        }
    };
    while let Some(arg) = args.get(i) {
        if ended {
            named.push(i);
        } else if name == "findstr" && re!(r"(?i)^//?(?:[a-z]+$|[acdfg]:)").is_match(arg) {
            let option = re!(r"(?i)^/+([cfg]):").captures(arg).map(|found| found[1].to_lowercase());
            match option.as_deref() {
                Some("c") => take(Some(Kind::Pattern), i),
                Some("g") => take(Some(Kind::Program), i),
                Some("f") => take(Some(Kind::Filter), i),
                _ => {}
            }
        } else if arg == "--" {
            ended = true;
        } else if let Some(long) = arg.strip_prefix("--") {
            if name == "rg" && matches!(long, "files" | "type-list") {
                return Vec::new();
            }
            let kind = long_kind(name, long.split('=').next().unwrap_or_default());
            i += usize::from(kind.is_some() && !long.contains('='));
            take(kind, i);
        } else if let Some(short) = arg.strip_prefix('-').filter(|short| !short.is_empty()) {
            // sed 의 `-i` 뒤에 붙은 글은 백업 이름의 꼬리다.
            let letters = short.char_indices().take_while(|(_, c)| name != "sed" || *c != 'i');
            let found = letters.filter_map(|(at, c)| Some((at + c.len_utf8(), short_kind(name, c)?))).next();
            if let Some((end, kind)) = found {
                i += usize::from(end == short.len());
                take(Some(kind), i);
            }
        } else {
            named.push(i);
        }
        i += 1;
    }
    files.extend(named.into_iter().skip(usize::from(!known)));
    files
}

/// Select-String 의 인자에서 찾을 글을 뺀 자리.
fn powershell_files(args: &[String]) -> Vec<usize> {
    let (mut known, mut out, mut i) = (args.iter().any(|arg| re!(r"(?i)^-pattern(?::|$)").is_match(arg)), Vec::new(), 0);
    while let Some(arg) = args.get(i) {
        if re!(r"(?i)^-pattern:?$").is_match(arg) {
            i += 1;
        } else if re!(r"(?i)^-(?:literal)?path$").is_match(arg) {
            i += 1;
            out.extend((i < args.len()).then_some(i));
        } else if re!(r"(?i)^-pattern:").is_match(arg) {
            // 찾을 글이 붙어 있다.
        } else if arg.starts_with('-') || known {
            out.push(i);
        } else {
            known = true;
        }
        i += 1;
    }
    out
}

/// 한 줄 코드나 표준 입력으로 준 코드가 개인키 파일을 여는지. 글로 적은 이름만 보므로 `event.key` 같은 속성은 걸리지 않는다.
fn code_reads(name: &str, code: &str) -> bool {
    let code = code.replace("readdir", "");
    let hash_comments = !matches!(name, "node" | "nodejs" | "bun" | "deno");
    let strings = if hash_comments {
        re!(r#"#[^\n]*|"(?:[^"\\]|\\[\s\S])*"|'(?:[^'\\]|\\[\s\S])*'|`[^`]*`"#)
    } else {
        re!(r#"//[^\n]*|"(?:[^"\\]|\\[\s\S])*"|'(?:[^'\\]|\\[\s\S])*'|`[^`]*`"#)
    };
    let opens = re!(r"(?i)open|read|load|exec|spawn|system|(?-u:\b)(?:run|file|cat)(?-u:\b)").is_match(&code);
    opens && strings.find_iter(&code).any(|found| key_in(&re!(r"\{[^{}]*\}").replace_all(found.as_str(), "")).is_some())
}

/// 파이프로 넘긴 낱말을 코드로 읽는다. PowerShell 의 `@'…'@` 안에서는 따옴표가 글자다.
fn script_of(word: &str, shell: Shell) -> String {
    let here = ["@'", "@\""].iter().find_map(|open| word.strip_prefix(open)).map(|rest| rest.trim_end_matches('@').to_owned());
    here.unwrap_or_else(|| plain(word, shell))
}

/// `$이름 = 명령` 에서 명령만 남긴다. 변수에 담아도 본문을 읽은 것이다.
fn without_assignment(words: &[String]) -> Vec<String> {
    let variable = re!(r"^(?:\[[A-Za-z0-9_.\[\]]+\])?\$[A-Za-z0-9_:{}]+$");
    let (value, rest) = match words {
        [name, sign, rest @ ..] if variable.is_match(name) => (re!(r"^[+?]*=([\s\S]*)$").captures(sign), rest),
        [first, rest @ ..] => (re!(r"^(?:\[[A-Za-z0-9_.\[\]]+\])?\$[A-Za-z0-9_:{}]+[+?]*=([\s\S]*)$").captures(first), rest),
        [] => (None, words),
    };
    let Some(value) = value else { return words.to_vec() };
    std::iter::once(value[1].to_owned()).filter(|word| !word.is_empty()).chain(rest.iter().cloned()).collect()
}

/// 명령의 글 하나. 개인키 경로를 담은 변수의 이름을 안다.
struct Script {
    shell: Shell,
    depth: usize,
    names: HashMap<String, String>,
}

impl Script {
    /// 안쪽의 글이 개인키를 읽는지.
    fn reads_inner(&self, text: &str, shell: Shell, item: Option<&str>) -> bool {
        let mut names = self.names.clone();
        names.extend(item.map(|key| ("_".to_owned(), key.to_owned())));
        Self { shell, depth: self.depth + 1, names }.reads(text)
    }

    fn reads(mut self, text: &str) -> bool {
        if self.depth > MAX_DEPTH {
            return false;
        }
        self.remember(text);
        let chars: Vec<char> = text.chars().collect();
        pipelines(&chars, self.shell).iter().any(|stages| (0..stages.len()).any(|at| self.stage_reads(&stages[at], &stages[..at])))
    }

    /// 대입·반복·`while read` 가 개인키 경로를 담는 변수를 적는다.
    fn remember(&mut self, text: &str) {
        for binding in [
            re!(r"(?:^|[\s;&({])\$?(?P<name>[A-Za-z_][A-Za-z0-9_]*)\s*=\s*(?P<value>[^;\n|&]*)"),
            re!(r"(?i)(?-u:\b)(?:for|foreach)\s*\(?\s*\$?(?P<name>[A-Za-z_][A-Za-z0-9_]*)\s+in\s+(?P<value>[^;{\n]*)"),
            re!(r"(?P<value>[^;\n|]*)\|\s*while\s+(?:IFS=\S*\s+)?read\s+(?:-r\s+)?(?P<name>[A-Za-z_][A-Za-z0-9_]*)"),
        ] {
            for found in binding.captures_iter(text) {
                if let Some(key) = key_in(&found["value"]) {
                    self.names.insert(found["name"].to_owned(), key.to_owned());
                }
            }
        }
    }

    /// 따옴표를 벗긴 글에서 아는 변수를 담긴 경로로 바꾼다.
    fn filled(&self, word: &str) -> String {
        let word = plain(word, self.shell);
        let variable = re!(r"\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?(?i:\.(?:FullName|PSPath|Path|Name)(?-u:\b))?");
        variable.replace_all(&word, |found: &regex::Captures| self.names.get(&found[1]).unwrap_or(&found[0].to_owned()).clone()).into_owned()
    }

    /// 코드·파이프의 글에 적힌 개인키 경로.
    fn key_of(&self, word: &str) -> Option<String> {
        key_in(&self.filled(word)).map(str::to_owned)
    }

    /// 파일 인자로 쓴 낱말 가운데 개인키 파일이 있는지. 낱말은 따옴표를 벗기지 않은 것이다.
    fn any_file<'a>(&self, words: impl IntoIterator<Item = &'a String>) -> bool {
        // `-g '!*.key'` 와 `--exclude=*.key` 는 읽지 않겠다는 말이다.
        let unwanted = re!(r"^(?:!|--exclude|--i?glob=!|-g!)");
        // `"$(rg --files -g '*.key')"` 는 개인키의 이름을 넘긴다. 목록만 내므로 안쪽 명령으로는 막지 않는다.
        let listed = re!(r"(?:\$\(|`)\s*rg\s[^)`]*--files(?-u:\b)");
        words.into_iter().map(|word| (word, plain(word, self.shell))).filter(|(_, text)| !unwanted.is_match(text)).any(|(word, text)| {
            (listed.is_match(&text) && self.key_of(word).is_some())
                || is_key_path(&self.filled(word))
                || arg_pieces(word, self.shell).iter().any(|piece| is_key_path(&self.filled(piece)))
        })
    }

    /// 파이프라인의 한 단계가 개인키를 읽는지. `before` 는 앞 단계들이다.
    fn stage_reads(&self, stage: &Stage, before: &[Stage]) -> bool {
        let given = before.iter().flat_map(|stage| &stage.words).find_map(|word| self.key_of(word));
        let static_read = re!(r"(?i)\]::(?:ReadAll(?:Text|Lines|Bytes)|ReadLines|Open(?:Read|Text)?)\(");
        stage.inputs.iter().any(|file| !file.starts_with('(') && self.any_file([file]))
            || stage.words.iter().any(|word| static_read.is_match(word) && self.key_of(word).is_some())
            || stage.words.iter().chain(&stage.inputs).any(|word| self.substitution_reads(word))
            || stage.blocks.iter().any(|block| self.reads_inner(block, self.shell, given.as_deref()))
            || self.command_reads(command_start(&without_assignment(&stage.words), self.shell), stage, before, given.is_some())
    }

    /// 낱말 안의 `$(…)`·`(…)`·백틱 명령이 개인키를 읽는지.
    fn substitution_reads(&self, word: &str) -> bool {
        let (word, mut quoted, mut i) = (word.chars().collect::<Vec<_>>(), false, 0);
        while i < word.len() {
            let c = word[i];
            if escapes(&word, i, self.shell) {
                i += 2;
            } else if c == '"' {
                quoted = !quoted;
                i += 1;
            } else if c == '\'' && !quoted {
                i = skip(&word, i, self.shell, 0);
            } else if (c == '(' && (!quoted || (i > 0 && word[i - 1] == '$'))) || (c == '`' && self.shell == Shell::Posix) {
                let end = skip(&word, i, self.shell, 0);
                let inner: String = inside(&word, i + 1, end).iter().collect();
                if self.reads_inner(&inner, self.shell, None) {
                    return true;
                }
                i = end;
            } else {
                i += 1;
            }
        }
        false
    }

    /// 낱말들로 된 명령 하나가 개인키를 읽는지. `given` 은 앞 단계가 개인키의 이름을 넘기는지다.
    fn command_reads(&self, words: &[String], stage: &Stage, before: &[Stage], given: bool) -> bool {
        let Some((first, rest)) = words.split_first() else { return false };
        let (name, args) = (executable(first, self.shell), rest.iter().map(|word| plain(word, self.shell)).collect::<Vec<_>>());
        let after = |flag: &Regex| args.iter().position(|arg| flag.is_match(arg)).map(|at| args[at + 1..].join(" "));
        match name.as_str() {
            "return" => self.command_reads(rest, stage, before, given),
            "get-content" | "gc" if given => true,
            "cat" | "type" if given && self.shell == Shell::PowerShell => true,
            "openssl" => {
                let written = |at: usize| at > 0 && matches!(args[at - 1].as_str(), "-out" | "-keyout");
                self.any_file(rest.iter().enumerate().filter(|(at, _)| !written(*at)).map(|(_, word)| word))
            }
            // `getline` 으로 여는 파일은 프로그램 안에 적는다.
            "awk" | "gawk" | "mawk" if args.iter().any(|arg| arg.contains("getline")) => args.iter().any(|arg| key_in(&self.filled(arg)).is_some()),
            _ if is_pattern_reader(&name) => self.any_file(files_of(&name, &args).into_iter().map(|at| &rest[at])),
            _ if is_reader(&name) => self.any_file(rest),
            _ if is_interpreter(&name) => self.interpreter_reads(&name, rest, stage, before),
            _ if is_posix_shell(&name) => match args.iter().position(|arg| re!(r"^-[a-z]*c$").is_match(arg)) {
                Some(at) => args.get(at + 1).is_some_and(|script| self.reads_inner(script, Shell::Posix, None)),
                None => stage.texts.iter().any(|script| self.reads_inner(script, Shell::Posix, None)),
            },
            "powershell" | "pwsh" => {
                let script = after(re!(r"(?i)^-c(?:ommand)?$")).or_else(|| args.first().filter(|arg| !arg.starts_with('-')).map(|_| args.join(" ")));
                script.is_some_and(|script| self.reads_inner(&script, Shell::PowerShell, None))
            }
            "cmd" => after(re!(r"(?i)^//?[ck]$")).is_some_and(|script| self.reads_inner(&script, Shell::PowerShell, None)),
            "eval" | "iex" | "invoke-expression" => self.reads_inner(&args.join(" "), self.shell, None),
            _ if is_carrier(&name) => {
                // `ssh 호스트 'cat 파일'` 처럼 명령을 글 하나로 주기도 한다.
                let quoted = || args.iter().any(|arg| arg.contains(char::is_whitespace) && self.reads_inner(arg, Shell::Posix, None));
                let program = |word: &String| Some(executable(word, self.shell)).filter(|name| is_reader(name) || is_interpreter(name) || is_posix_shell(name));
                let Some((at, inner)) = rest.iter().enumerate().find_map(|(at, word)| Some((at, program(word)?))) else { return quoted() };
                let found = matches!(name.as_str(), "find" | "xargs") && is_reader(&inner) && (given || self.any_file(&rest[..at]));
                found || self.command_reads(&rest[at..], stage, before, false) || quoted()
            }
            _ => false,
        }
    }

    /// 인터프리터가 한 줄 코드·표준 입력의 코드로 개인키를 열거나, 스크립트에 그 경로를 넘기는지.
    fn interpreter_reads(&self, name: &str, words: &[String], stage: &Stage, before: &[Stage]) -> bool {
        let (mut is_code, mut started) = (false, false);
        for word in words {
            let arg = &plain(word, self.shell);
            if is_code {
                if arg.starts_with('-') {
                    continue;
                }
                if code_reads(name, arg) {
                    return true;
                }
                (is_code, started) = (false, true);
            } else if !started && (re!(r"^(?:-[A-Za-z]*[cep]|--eval|--print)$").is_match(arg) || (name == "deno" && arg == "eval")) {
                is_code = true;
            } else if let Some(code) = re!(r"^(?:--(?:eval|print)=|-c)([\s\S]+)$").captures(arg).filter(|_| !started) {
                if code_reads(name, &code[1]) {
                    return true;
                }
                started = true;
            } else {
                if self.any_file([word]) {
                    return true;
                }
                started |= !arg.starts_with('-');
            }
        }
        // 스크립트를 주지 않으면 표준 입력을 코드로 돌린다.
        let piped = before.last().into_iter().flat_map(|stage| &stage.words).map(|word| script_of(word, self.shell));
        !started && stage.texts.iter().cloned().chain(piped).any(|code| code_reads(name, &code))
    }
}

/// 읽기 도구의 입력에서 경로를 적는 칸.
fn paths_of(input: &Value) -> impl Iterator<Item = &str> {
    let is_path = |name: &str| matches!(name.replace('_', "").to_lowercase().as_str(), "filepath" | "path" | "paths" | "absolutepath" | "targetfile" | "file" | "files");
    let fields = input.as_object().into_iter().flatten().filter(move |(name, _)| is_path(name)).map(|(_, value)| value);
    fields.flat_map(|value| value.as_array().map_or(std::slice::from_ref(value), Vec::as_slice)).filter_map(Value::as_str)
}

/// 도구 호출이 개인키 파일의 본문을 읽는지.
pub fn reads_private_key(tool: &Tool) -> bool {
    match tool.name.to_lowercase().as_str() {
        "read" | "read_file" | "read_many_files" | "view" | "view_file" | "hashline_read" | "grep" => paths_of(&tool.input).any(is_key_path),
        "bash" | "powershell" | "shell" | "shell_command" | "exec_command" | "run_command" | "run_shell_command" | "run_terminal_command" | "run_terminal_cmd" => {
            shell_command(tool).is_some_and(|(command, shell)| Script { shell, depth: 0, names: HashMap::new() }.reads(&command))
        }
        _ => false,
    }
}
