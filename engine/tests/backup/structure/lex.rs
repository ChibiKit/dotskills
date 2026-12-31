//! 소스를 글자 단위로 다루는 도구: 주석·문자열 지우기, 정규화, 낱말과 괄호 찾기.
use super::*;

pub(super) fn is_ident(c: char) -> bool {
    c.is_alphanumeric() || c == '_'
}

pub(super) fn is_ident_byte(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_' || b >= 0x80
}

/// `//` 줄 주석 · `/* */` 블록 주석(중첩) · 문자열(`"…"`·`b"…"`·원시 `r#"…"#`) · 문자 리터럴(`'x'`·`'\n'`) 안의 글자를 지운다.
/// 줄바꿈은 남겨 위치가 크게 어긋나지 않게 한다. 라이프타임(`'a`)은 문자 리터럴이 아니므로 그대로 둔다.
pub(super) fn strip(src: &str) -> String {
    let c: Vec<char> = src.chars().collect();
    let mut out = String::with_capacity(src.len());
    let mut i = 0;
    while i < c.len() {
        let at = |k: usize| c.get(k).copied().unwrap_or('\0');
        if c[i] == '/' && at(i + 1) == '/' {
            while i < c.len() && c[i] != '\n' {
                i += 1;
            }
            continue;
        }
        if c[i] == '/' && at(i + 1) == '*' {
            let mut depth = 1;
            i += 2;
            while i < c.len() && depth > 0 {
                if c[i] == '/' && at(i + 1) == '*' {
                    depth += 1;
                    i += 2;
                } else if c[i] == '*' && at(i + 1) == '/' {
                    depth -= 1;
                    i += 2;
                } else {
                    if c[i] == '\n' {
                        out.push('\n');
                    }
                    i += 1;
                }
            }
            out.push(' ');
            continue;
        }
        // 원시 문자열: r"…" · r#"…"# · br#"…"#
        let prev_is_ident = i > 0 && is_ident(c[i - 1]) && !(c[i - 1] == 'b' && (i < 2 || !is_ident(c[i - 2])));
        if c[i] == 'r' && !prev_is_ident {
            let mut j = i + 1;
            let mut hashes = 0;
            while at(j) == '#' {
                hashes += 1;
                j += 1;
            }
            if at(j) == '"' {
                j += 1;
                loop {
                    if j >= c.len() {
                        i = j;
                        break;
                    }
                    if c[j] == '"' && (0..hashes).all(|k| at(j + 1 + k) == '#') {
                        i = j + 1 + hashes;
                        break;
                    }
                    if c[j] == '\n' {
                        out.push('\n');
                    }
                    j += 1;
                }
                out.push_str("\"\"");
                continue;
            }
        }
        if c[i] == '"' {
            i += 1;
            while i < c.len() && c[i] != '"' {
                if c[i] == '\\' {
                    i += 1;
                }
                if at(i) == '\n' {
                    out.push('\n');
                }
                i += 1;
            }
            i += 1;
            out.push_str("\"\"");
            continue;
        }
        if c[i] == '\'' {
            if at(i + 1) == '\\' {
                // '\n' · '\'' · '\u{…}'
                let mut j = i + 2;
                while j < c.len() && c[j] != '\'' {
                    j += 1;
                }
                i = j + 1;
                out.push_str("' '");
                continue;
            }
            if at(i + 2) == '\'' {
                i += 3;
                out.push_str("' '");
                continue;
            }
        }
        out.push(c[i]);
        i += 1;
    }
    out
}

/// 글자 위치(바이트)와 함께 `needle` 의 모든 등장. `needle` 이 식별자 글자로 시작하면 앞 글자가 식별자 글자가 아니어야 센다
/// (`cap_std::fs` 안의 `std::fs` 는 세지 않는다).
pub(super) fn find_all(src: &str, needle: &str) -> Vec<usize> {
    let boundary = needle.chars().next().is_some_and(is_ident);
    let mut hits = Vec::new();
    let mut from = 0;
    while let Some(pos) = src[from..].find(needle) {
        let at = from + pos;
        let before = src[..at].chars().next_back();
        if !(boundary && before.is_some_and(is_ident)) {
            hits.push(at);
        }
        from = at + needle.len();
    }
    hits
}

/// `.method()` 호출의 받는 식이 경로(`Path`/`PathBuf`)로 보이는 것의 위치. 메타데이터·파일 종류(`meta.is_dir()`)는 세지 않는다.
pub(super) fn path_receiver_calls(src: &str, method: &str) -> Vec<usize> {
    const PATH_CALLS: &[&str] = &["join", "new", "parent", "to_path_buf", "as_path", "backups_dir", "canonicalize"];
    const PATH_NAMES: &[&str] = &["path", "p", "abs", "home", "dir", "parent", "ancestor", "backups", "stage", "tmp", "full", "target", "root", "blobs"];
    let needle = format!(".{method}()");
    let mut hits = Vec::new();
    for at in find_all(src, &needle) {
        let head: Vec<char> = src[..at].trim_end().chars().collect();
        let mut end = head.len();
        let mut called = false;
        if end > 0 && head[end - 1] == ')' {
            // 호출 결과: 짝이 맞는 `(` 앞의 이름을 본다.
            let mut depth = 0;
            while end > 0 {
                end -= 1;
                match head[end] {
                    ')' => depth += 1,
                    '(' => {
                        depth -= 1;
                        if depth == 0 {
                            break;
                        }
                    }
                    _ => {}
                }
            }
            called = true;
        }
        let mut start = end;
        while start > 0 && is_ident(head[start - 1]) {
            start -= 1;
        }
        let name: String = head[start..end].iter().collect::<String>().to_lowercase();
        let pathish = if called {
            PATH_CALLS.contains(&name.as_str())
        } else {
            PATH_NAMES.contains(&name.as_str()) || name.ends_with("path") || name.ends_with("_dir") || name.ends_with("_abs")
        };
        if pathish {
            hits.push(at);
        }
    }
    hits
}

pub(super) fn line_of(src: &str, at: usize) -> usize {
    src[..at].matches('\n').count() + 1
}

/// 모듈 파일의 판정 순서: 루트(`backup.rs`·`backup/mod.rs`)가 먼저, 나머지는 이름순.
pub(super) fn module_order(name: &str) -> (u8, String) {
    let root = name == "backup.rs" || name == "backup/mod.rs";
    (if root { 0 } else { 1 }, name.to_owned())
}

/// `dir` 아래 모든 `.rs` 파일을 (`src` 기준 상대 이름, 원문)으로 모은다. 하위 폴더도 따라가 숨은 파일을 놓치지 않는다. 읽기 실패는 panic.
pub(super) fn collect_rs(src_root: &Path, dir: &Path, out: &mut Vec<(String, String)>) {
    let mut entries: Vec<_> = std::fs::read_dir(dir).unwrap_or_else(|e| panic!("{}: {e}", dir.display())).map(|e| e.unwrap_or_else(|e| panic!("{}: {e}", dir.display())).path()).collect();
    entries.sort();
    for path in entries {
        if path.is_dir() {
            collect_rs(src_root, &path, out);
        } else if path.extension().is_some_and(|x| x == "rs") {
            let rel = path.strip_prefix(src_root).unwrap_or(&path).to_string_lossy().replace('\\', "/");
            let text = std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
            out.push((rel, text));
        }
    }
}

/// 디스크의 백업 모듈 파일 전부: `src/backup.rs` 와 `src/backup/` 아래 모든 `.rs`. 하나도 없으면 panic(지금처럼 없는 파일은 실패).
pub(super) fn module_files() -> Vec<(String, String)> {
    let src_root = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let mut out = Vec::new();
    let single = src_root.join("backup.rs");
    if single.exists() {
        let text = std::fs::read_to_string(&single).unwrap_or_else(|e| panic!("{}: {e}", single.display()));
        out.push(("backup.rs".to_owned(), text));
    }
    let folder = src_root.join("backup");
    if folder.is_dir() {
        collect_rs(&src_root, &folder, &mut out);
    }
    if out.is_empty() {
        panic!("{}: 백업 모듈 파일(backup.rs 또는 backup/mod.rs)이 없다", single.display());
    }
    out.sort_by_key(|(n, _)| module_order(n));
    out
}

/// 모듈의 모든 파일을 정해진 순서(루트 먼저, 나머지 이름순)로 `\n` 으로 이어 붙인 하나의 소스. 단일 `backup.rs` 면 그 파일 그대로다.
pub(super) fn raw_backup_source() -> String {
    let files = module_files();
    files.iter().map(|(_, t)| t.as_str()).collect::<Vec<_>>().join("\n")
}

/// 디스크의 모듈을 `check_module` 로 판정한 위반 목록.
pub(super) fn check_real_module() -> Vec<String> {
    let files = module_files();
    let refs: Vec<(&str, &str)> = files.iter().map(|(n, t)| (n.as_str(), t.as_str())).collect();
    check_module(&refs)
}

pub(super) fn backup_source() -> String {
    let stripped = strip(&raw_backup_source());
    assert!(stripped.contains("pub fn restore"), "주석·문자열을 지운 뒤에도 소스의 코드가 남아 있어야 한다");
    stripped
}

/// 줄 전체가 `//` 주석인 줄만 뺀 원본(문자열 리터럴을 보려는 검사용). 설명 주석에 적힌 이름이 걸리지 않게 한다.
pub(super) fn literals_of(raw: &str) -> String {
    raw.lines().filter(|l| !l.trim_start().starts_with("//")).collect::<Vec<_>>().join("\n")
}

/// 주석을 지우지 않은 원본 소스(문자열 리터럴을 보려는 검사용).
pub(super) fn backup_source_with_literals() -> String {
    literals_of(&raw_backup_source())
}

pub(super) fn strip_sanity() {
    let sample = "let a = \"std::fs\"; // std::fs\n/* std::env:: /* nested */ std::fs */ let b = r#\"fs::write(\"#; let c = '\"'; let d: &'static str = \"\\\"std::fs\"; fs::keep();";
    let cleaned = strip(sample);
    assert!(!cleaned.contains("std::fs") && !cleaned.contains("std::env") && !cleaned.contains("fs::write("), "{cleaned}");
    assert!(cleaned.contains("fs::keep()") && cleaned.contains("'static"), "{cleaned}");
}

// ---------------------------------------------------------------- (1) 정규화기

/// 뒤에 `::` 가 오면 "경로의 시작"이 아니라 "선행 `::`" 인 키워드들(`use ::std::fs` · `return ::std::fs::read(p)` …).
pub(super) const KEYWORDS_BEFORE_PATH: &[&str] = &[
    "use", "return", "in", "as", "let", "mut", "dyn", "impl", "where", "for", "else", "match", "if", "while", "move", "ref", "pub", "break", "yield", "unsafe", "const", "static", "type",
];

/// 주석·문자열을 지운 소스를 정규화한다: `::` 앞뒤의 공백·개행을 지우고, 식별자 사이 여러 공백을 하나로 줄이고,
/// `r#ident` 의 `r#` 를 떼고, `::std::` 의 선행 `::` 를 뗀다(앞 토큰이 경로 성분이면 구분자 `::`, 아니면 선행 `::`).
pub(super) fn normalize(stripped: &str) -> String {
    let c: Vec<char> = stripped.chars().collect();
    let mut out = String::with_capacity(stripped.len());
    let mut i = 0;
    while i < c.len() {
        let ch = c[i];
        let next = c.get(i + 1).copied().unwrap_or('\0');
        if ch == 'r' && next == '#' && c.get(i + 2).is_some_and(|n| n.is_alphabetic() || *n == '_') && !out.chars().next_back().is_some_and(is_ident) {
            i += 2;
            continue;
        }
        if ch.is_whitespace() {
            while i < c.len() && c[i].is_whitespace() {
                i += 1;
            }
            if !out.is_empty() && !out.ends_with(' ') {
                out.push(' ');
            }
            continue;
        }
        if ch == ':' && next == ':' {
            let had_space = out.ends_with(' ');
            let before = out.trim_end();
            let word: String = before.chars().rev().take_while(|x| is_ident(*x)).collect::<Vec<char>>().into_iter().rev().collect();
            let continues = match before.chars().next_back() {
                None => false,
                Some(p) if is_ident(p) => !(had_space && KEYWORDS_BEFORE_PATH.contains(&word.as_str())),
                Some('>') => !(before.ends_with("->") || before.ends_with("=>")),
                Some(')') | Some(']') => true,
                Some(_) => false,
            };
            i += 2;
            while i < c.len() && c[i].is_whitespace() {
                i += 1;
            }
            if continues {
                while out.ends_with(' ') {
                    out.pop();
                }
                out.push_str("::");
            }
            continue;
        }
        // 매크로 호출 `이름 !(…)`: 식별자와 `!` 사이의 공백·개행을 지운다(`include !("x.rs")` → `include!("x.rs")`).
        // 키워드 뒤(`if !(a)`)이거나 `!=` 같은 연산자는 건드리지 않는다.
        if ch == '!' {
            let mut j = i + 1;
            while j < c.len() && c[j].is_whitespace() {
                j += 1;
            }
            if matches!(c.get(j).copied(), Some('(') | Some('[') | Some('{')) {
                let word: String = out.trim_end().chars().rev().take_while(|x| is_ident(*x)).collect::<Vec<char>>().into_iter().rev().collect();
                if !word.is_empty() && !KEYWORDS_BEFORE_PATH.contains(&word.as_str()) {
                    while out.ends_with(' ') {
                        out.pop();
                    }
                }
                out.push('!');
                i = j;
                continue;
            }
        }
        out.push(ch);
        i += 1;
    }
    out
}

pub(super) fn normalize_sanity() {
    assert_eq!(normalize("std :: fs :: read(p)"), "std::fs::read(p)");
    assert_eq!(normalize("std\n::fs\n::write(p, b)"), "std::fs::write(p, b)");
    assert_eq!(normalize("let a = ::std::fs::read(p);"), "let a = std::fs::read(p);");
    assert_eq!(normalize("use ::std::fs;"), "use std::fs;");
    assert_eq!(normalize("let x: ::std::string::String;"), "let x: std::string::String;");
    assert_eq!(normalize("fn f() -> ::std::io::Result<()> {}"), "fn f() -> std::io::Result<()> {}");
    assert_eq!(normalize("Vec<u8>::new()"), "Vec<u8>::new()");
    assert_eq!(normalize("r#try  +  r#match"), "try + match");
    assert_eq!(normalize("include  !(\"x\")"), "include!(\"x\")");
    assert_eq!(normalize("include\n!\n(\"x\")"), "include!(\"x\")");
    assert_eq!(normalize("a != b"), "a != b");
    assert_eq!(normalize("if !(a) {}"), "if !(a) {}");
}

// ---------------------------------------------------------------- 바이트 도구

/// `word` 가 앞뒤 모두 식별자 경계인 곳의 위치.
pub(super) fn word_positions(s: &str, word: &str) -> Vec<usize> {
    let b = s.as_bytes();
    let mut hits = Vec::new();
    let mut from = 0;
    while let Some(pos) = s[from..].find(word) {
        let at = from + pos;
        let end = at + word.len();
        let before_ok = at == 0 || !is_ident_byte(b[at - 1]);
        let after_ok = end >= b.len() || !is_ident_byte(b[end]);
        if before_ok && after_ok {
            hits.push(at);
        }
        from = end;
    }
    hits
}

pub(super) fn skip_ws(b: &[u8], mut i: usize) -> usize {
    while i < b.len() && b[i].is_ascii_whitespace() {
        i += 1;
    }
    i
}

/// `b[open]` 의 여는 괄호(`(`·`[`·`{`)와 짝이 맞는 닫는 괄호의 위치. 주석·문자열은 이미 지워진 소스를 받는다.
pub(super) fn matching(b: &[u8], open: usize) -> Option<usize> {
    let mut depth = 0i32;
    for (k, &c) in b.iter().enumerate().skip(open) {
        match c {
            b'(' | b'[' | b'{' => depth += 1,
            b')' | b']' | b'}' => {
                depth -= 1;
                if depth == 0 {
                    return Some(k);
                }
            }
            _ => {}
        }
    }
    None
}

pub(super) fn ends_with_word(s: &str, word: &str) -> bool {
    s.ends_with(word) && !s[..s.len() - word.len()].chars().next_back().is_some_and(is_ident)
}

pub(super) fn snippet(s: &str, at: usize) -> String {
    s[at..].chars().take(48).collect()
}

pub(super) fn blank_spans(s: &str, spans: &[(usize, usize)]) -> String {
    let mut bytes = s.as_bytes().to_vec();
    for &(a, e) in spans {
        let last = e.min(bytes.len().saturating_sub(1));
        for byte in bytes.iter_mut().take(last + 1).skip(a) {
            *byte = b' ';
        }
    }
    String::from_utf8(bytes).unwrap_or_default()
}
