// ds11c1r 계약 시험 3/3: 백업 모듈 소스의 구조를 글자로 고정한다(정적 검사 7건, Windows·Linux 공통, 파일 시스템은 읽기만).
// 행동으로는 증명할 수 없는 "주변 권한 호출 없음"(R2) · "홈은 정확히 한 번 연다"(R1) · "손으로 만든 링크·경로 검사 없음" ·
// "임시 파일은 cap-tempfile 로 만들고 0600 으로 좁힌 뒤에만 `replace` 로 게시한다" · "손으로 만든 임시 이름 없음"을 소스 글자로 본다.
// 의존성 고정(cap-std·cap-tempfile 은 `[dependencies]`, tempfile 은 `[dev-dependencies]`)도 여기서 본다.
//
// GPT 98-D-PRE 의 우회(별칭 import · 공백으로 쪼갠 경로 · 한 번만 적힌 헬퍼를 두 번 호출 · `Dir::open_parent_dir`)는 모두 한 부류 — "`Dir` 핸들 밖으로 나가는 호출이 소스에 있다" — 의 변형이다.
// 그래서 반례 하나씩 막지 않고 검사를 부류로 올렸다: (1) 정규화기 (2) `use` 해석기 (3) 외부 이름 허용 목록 (4) `cap_std` 바깥으로 나가는 길 금지 (5) "한 번 연다"를 호출 지점이 아니라 호출 구조로 (6) 검사 도구 자체 시험.
// 검사 도구 자체를 나쁜 소스 모음으로 시험한다(`structure_checker_catches_every_bypass_form`): 나쁜 것은 반드시 걸리고 좋은 것은 반드시 통과한다.
// 모든 새 검사는 주석·문자열을 지우고 정규화한 소스(`check_source`) 위에서 한다. 기존 검사식(`BANNED` 목록 등)은 `check_source` 안의 보조 검사로 남아 있다.
//
// GPT 99-D-PRE2 의 시험 쪽 지적(2번·3번)도 같은 방식으로 부류째 닫았다(각 부류의 서로 다른 철자 둘 이상을 `structure_checker_catches_every_bypass_form` 의 나쁜 소스에, 대조를 좋은 소스에 넣었다):
//  - 경로의 주변 권한 메서드(`method:`) — 이름 추측이 아니라 허용 목록. 금지 집합 {exists·try_exists·is_dir·is_file·is_symlink·metadata·symlink_metadata·read_dir·read_link·canonicalize} 에서
//    UFCS(`Path::read_dir(p)`·`std::path::Path::metadata(p)`)는 무조건 금지, 인자 없는 `.m()` 는 받는 식이 파일 종류·파일 핸들 이름일 때만 통과(`p.metadata()`·`x.read_link()`·`dir.join(..).is_symlink()` 는 걸린다). 인자 있는 `Dir` 메서드는 통과.
//  - 매크로(`macro:`)·FFI(`ffi:`) — 정규화가 `include !(..)` 의 공백을 지운다. {include·include_str·include_bytes·env·option_env·asm·global_asm·concat_idents} 매크로와 소스 전체의 `unsafe`·`extern`·`#[link`·`#[path`·`#[macro_use` 를 막는다.
//  - 홈 열기의 반복(`open:`) — `open_ambient_dir(` 직접 호출 지점도 opener 호출과 같은 규칙(반복문·클로저 밖)으로 본다.
//  - 임시 파일 권한 순서(`perm:`) — `new → set_permissions(0o600)? → 첫 쓰기 → replace`. 쓴 뒤 chmod · `let _ =`/`.ok()`/`unwrap_or` 로 삼킨 결과 · 없음 · 다른 모드는 빨강이다.
//
// 정직한 한계(실행당 횟수는 정적으로 증명할 수 없다): "홈을 한 번 연다"는 호출 구조로 본다 — `open_ambient_dir(` 이 든 함수(`opener`)가 하나뿐이고, `opener` 를 부르는 곳은 모두
// 공개 함수 본문 안이며 본문 하나에서 최대 한 번이고 반복문·클로저 안이 아니다. 공개 함수가 비공개 도우미를 거쳐 `opener` 를 간접으로 여러 번 부르는 길이나 재귀는 이 검사가 못 본다.
// 그 호출 경로는 Claude 코드 읽기 검수의 필수 항목이다. `opener` 가 `open` 처럼 흔한 이름이면 같은 이름의 메서드 호출(`dir.open(..)`)도 호출로 세어 오탐할 수 있다(고유한 이름을 쓴다).
// 허용 목록 규칙으로 막는 것: `crate::backup::` 밖의 `crate::`·루트(`mod.rs`/`backup.rs`)의 `super::`·`super::super`·인라인 `mod x { }`·`extern crate`·`macro_rules!`, `std` 의 파일 시스템·환경·프로세스·OS 하위 경로.
// 백업 모듈은 `backup.rs` 한 파일이거나 `backup/` 아래 평평한 하위 모듈이다(1회차 BLOCKED: 851줄이 800줄 한도 초과). 모든 파일에 같은 성질을 적용한다.
// 파일 단위 규칙(`use:`·`path:`·`forbidden:`·`method:`·`macro:`·`ffi:`·`ambient:`·`hand:`·`escape:`)은 파일마다, 모듈 전체 규칙(`open:`·`perm:`·`ambient_authority()` 개수)은 이어 붙인 소스에서 판정한다. 구조 위반은 `module:`.
//
// 후보(dt/ds11c1 ebb35c8)에서 읽기로 본 바(실행한 것이 아니다): 후보는 `std::fs`·`store_link`·`canonical_home`·고정 임시 이름 `manifest.json.tmp` 를 쓰고 `cap_tempfile` 이 없으므로
// `backup_source_has_no_ambient_filesystem_access`·`..._opens_the_home_exactly_once`(`open_ambient_dir(` 가 0번)·`..._no_hand_rolled_link_or_path_checks`·`..._publishes_temp_files_only_after_setting_private_mode`·`..._uses_cap_tempfile_...` 5건이 빨강이다.
// `cargo_manifest_pins_cap_std_exactly`(Cargo.toml 의 고정은 계약에 이미 있음)와 `structure_checker_catches_every_bypass_form`(소스를 읽지 않는 도구 시험)은 후보에서도 초록이다.
// 새로 닫은 부류(`method:`·`macro:`·`ffi:`·`perm:`)는 후보에서 따로 빨강을 더하지 않는다 — 후보는 이미 위 5건에서 빨강이다(`std::fs`·`.exists()` 등). 새 부류의 정확성은 소스를 읽지 않는 자체 시험이 지킨다.
// 총 7건(이름·건수 불변: 새 시험을 만들지 않고 한 시험이 모음으로 돈다).
// 일반 사용자 실행은 소스 폴더를 못 읽을 수 있다(환경: 구조 시험은 root 또는 이 PC 에서 본다).
// 구현 과제는 이 파일을 고칠 수 없다.
#![allow(dead_code)]
use std::collections::BTreeSet;
use std::path::Path;

fn is_ident(c: char) -> bool {
    c.is_alphanumeric() || c == '_'
}

fn is_ident_byte(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_' || b >= 0x80
}

/// `//` 줄 주석 · `/* */` 블록 주석(중첩) · 문자열(`"…"`·`b"…"`·원시 `r#"…"#`) · 문자 리터럴(`'x'`·`'\n'`) 안의 글자를 지운다.
/// 줄바꿈은 남겨 위치가 크게 어긋나지 않게 한다. 라이프타임(`'a`)은 문자 리터럴이 아니므로 그대로 둔다.
fn strip(src: &str) -> String {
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
fn find_all(src: &str, needle: &str) -> Vec<usize> {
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
fn path_receiver_calls(src: &str, method: &str) -> Vec<usize> {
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

fn line_of(src: &str, at: usize) -> usize {
    src[..at].matches('\n').count() + 1
}

/// 모듈 파일의 판정 순서: 루트(`backup.rs`·`backup/mod.rs`)가 먼저, 나머지는 이름순.
fn module_order(name: &str) -> (u8, String) {
    let root = name == "backup.rs" || name == "backup/mod.rs";
    (if root { 0 } else { 1 }, name.to_owned())
}

/// `dir` 아래 모든 `.rs` 파일을 (`src` 기준 상대 이름, 원문)으로 모은다. 하위 폴더도 따라가 숨은 파일을 놓치지 않는다. 읽기 실패는 panic.
fn collect_rs(src_root: &Path, dir: &Path, out: &mut Vec<(String, String)>) {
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
fn module_files() -> Vec<(String, String)> {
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
fn raw_backup_source() -> String {
    let files = module_files();
    files.iter().map(|(_, t)| t.as_str()).collect::<Vec<_>>().join("\n")
}

/// 디스크의 모듈을 `check_module` 로 판정한 위반 목록.
fn check_real_module() -> Vec<String> {
    let files = module_files();
    let refs: Vec<(&str, &str)> = files.iter().map(|(n, t)| (n.as_str(), t.as_str())).collect();
    check_module(&refs)
}

fn backup_source() -> String {
    let stripped = strip(&raw_backup_source());
    assert!(stripped.contains("pub fn restore"), "주석·문자열을 지운 뒤에도 소스의 코드가 남아 있어야 한다");
    stripped
}

/// 줄 전체가 `//` 주석인 줄만 뺀 원본(문자열 리터럴을 보려는 검사용). 설명 주석에 적힌 이름이 걸리지 않게 한다.
fn literals_of(raw: &str) -> String {
    raw.lines().filter(|l| !l.trim_start().starts_with("//")).collect::<Vec<_>>().join("\n")
}

/// 주석을 지우지 않은 원본 소스(문자열 리터럴을 보려는 검사용).
fn backup_source_with_literals() -> String {
    literals_of(&raw_backup_source())
}

fn strip_sanity() {
    let sample = "let a = \"std::fs\"; // std::fs\n/* std::env:: /* nested */ std::fs */ let b = r#\"fs::write(\"#; let c = '\"'; let d: &'static str = \"\\\"std::fs\"; fs::keep();";
    let cleaned = strip(sample);
    assert!(!cleaned.contains("std::fs") && !cleaned.contains("std::env") && !cleaned.contains("fs::write("), "{cleaned}");
    assert!(cleaned.contains("fs::keep()") && cleaned.contains("'static"), "{cleaned}");
}

// ---------------------------------------------------------------- (1) 정규화기

/// 뒤에 `::` 가 오면 "경로의 시작"이 아니라 "선행 `::`" 인 키워드들(`use ::std::fs` · `return ::std::fs::read(p)` …).
const KEYWORDS_BEFORE_PATH: &[&str] = &[
    "use", "return", "in", "as", "let", "mut", "dyn", "impl", "where", "for", "else", "match", "if", "while", "move", "ref", "pub", "break", "yield", "unsafe", "const", "static", "type",
];

/// 주석·문자열을 지운 소스를 정규화한다: `::` 앞뒤의 공백·개행을 지우고, 식별자 사이 여러 공백을 하나로 줄이고,
/// `r#ident` 의 `r#` 를 떼고, `::std::` 의 선행 `::` 를 뗀다(앞 토큰이 경로 성분이면 구분자 `::`, 아니면 선행 `::`).
fn normalize(stripped: &str) -> String {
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

fn normalize_sanity() {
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
fn word_positions(s: &str, word: &str) -> Vec<usize> {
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

fn skip_ws(b: &[u8], mut i: usize) -> usize {
    while i < b.len() && b[i].is_ascii_whitespace() {
        i += 1;
    }
    i
}

/// `b[open]` 의 여는 괄호(`(`·`[`·`{`)와 짝이 맞는 닫는 괄호의 위치. 주석·문자열은 이미 지워진 소스를 받는다.
fn matching(b: &[u8], open: usize) -> Option<usize> {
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

fn ends_with_word(s: &str, word: &str) -> bool {
    s.ends_with(word) && !s[..s.len() - word.len()].chars().next_back().is_some_and(is_ident)
}

fn snippet(s: &str, at: usize) -> String {
    s[at..].chars().take(48).collect()
}

fn blank_spans(s: &str, spans: &[(usize, usize)]) -> String {
    let mut bytes = s.as_bytes().to_vec();
    for &(a, e) in spans {
        let last = e.min(bytes.len().saturating_sub(1));
        for byte in bytes.iter_mut().take(last + 1).skip(a) {
            *byte = b' ';
        }
    }
    String::from_utf8(bytes).unwrap_or_default()
}

// ---------------------------------------------------------------- (2) `use` 해석기

/// 정규화한 소스의 모든 `use` 문의 (키워드 시작, `;` 위치). `pub use`·함수 안의 `use` 도 센다.
fn use_spans(norm: &str) -> Vec<(usize, usize)> {
    let b = norm.as_bytes();
    let mut spans = Vec::new();
    for at in word_positions(norm, "use") {
        let mut depth = 0i32;
        let mut end = None;
        let mut j = at + 3;
        while j < b.len() {
            match b[j] {
                b'{' => depth += 1,
                b'}' => depth -= 1,
                b';' if depth <= 0 => {
                    end = Some(j);
                    break;
                }
                _ => {}
            }
            j += 1;
        }
        if let Some(end) = end {
            spans.push((at, end));
        }
    }
    spans
}

fn join_path(prefix: &str, rest: &str) -> String {
    if prefix.is_empty() {
        rest.to_owned()
    } else if rest.is_empty() {
        prefix.to_owned()
    } else {
        format!("{prefix}::{rest}")
    }
}

/// 중괄호 밖(깊이 0)의 쉼표로 나눈다.
fn split_top_level(s: &str) -> Vec<&str> {
    let mut parts = Vec::new();
    let mut depth = 0i32;
    let mut from = 0;
    for (i, ch) in s.char_indices() {
        match ch {
            '{' => depth += 1,
            '}' => depth -= 1,
            ',' if depth == 0 => {
                parts.push(&s[from..i]);
                from = i + 1;
            }
            _ => {}
        }
    }
    parts.push(&s[from..]);
    parts
}

/// 중괄호 묶음(`{}` 중첩 · `self` · `*` · `as`)을 펼쳐 (전체 경로, as 별칭) 목록에 더한다.
fn expand_use(tree: &str, prefix: &str, out: &mut Vec<(String, Option<String>)>) {
    let t = tree.trim();
    if t.is_empty() {
        return;
    }
    if let Some(open) = t.find('{') {
        let head = t[..open].trim().trim_end_matches("::");
        let new_prefix = join_path(prefix, head);
        let close = t.rfind('}').unwrap_or(t.len());
        let inner = if close > open { &t[open + 1..close] } else { "" };
        for part in split_top_level(inner) {
            expand_use(part, &new_prefix, out);
        }
        return;
    }
    let (path, alias) = match t.rsplit_once(" as ") {
        Some((p, a)) => (p.trim(), Some(a.trim().to_owned())),
        None => (t, None),
    };
    let full = if path == "self" { prefix.to_owned() } else { join_path(prefix, path) };
    out.push((full, alias));
}

/// 모든 `use` 문을 읽어 펼친다. 예: `use std::{fs as io_fs, io::{self, Write}};` → `std::fs`(별칭 io_fs) · `std::io` · `std::io::Write`. 글롭 `use std::fs::*;` 는 `std::fs::*`.
fn use_paths(norm: &str, spans: &[(usize, usize)]) -> Vec<(String, Option<String>)> {
    let mut out = Vec::new();
    for &(at, end) in spans {
        expand_use(norm[at + 3..end].trim(), "", &mut out);
    }
    out
}

// ---------------------------------------------------------------- (3) 외부 이름 허용 목록

/// `std`(`core`·`alloc`) 아래 허용 하위 경로. 그 밖(`fs`·`env`·`os`·`process`·`net`·`thread` …)은 금지.
const STD_ALLOWED: &[&str] = &[
    "collections", "io", "path", "fmt", "str", "string", "vec", "time", "error", "result", "option", "convert", "ops", "cmp", "mem", "iter", "borrow", "hash", "num", "char", "ffi", "marker", "default", "boxed",
    "rc", "sync", "cell", "slice", "array", "any", "clone",
];
/// `std::io` 안에서 허용하는 이름(그 밖은 걸러 사람에게 보이게 한다).
const IO_ALLOWED: &[&str] = &["Error", "ErrorKind", "Read", "Write", "Result", "Seek", "SeekFrom", "BufRead", "Cursor", "self"];
/// 파일 시스템을 만지지 않는 외부 크레이트. (계약 지시문은 `cap_std`·`cap_tempfile`·`serde_json`·`sha2` 넷을 들었지만, 백업 id 의 시각 글자(`NNNNNNNN-YYYYMMDDTHHMMSSZ`)를 만드는
/// 후보의 `chrono::Utc::now()` 가 같은 모양으로 계속 필요하므로 `chrono` 를 더했다 — 문서와 코드가 다른 곳으로 최종 보고에 적는다.)
const EXTERNAL_CRATES: &[&str] = &["cap_std", "cap_tempfile", "serde_json", "sha2", "chrono"];
const PRIMITIVES: &[&str] = &["u8", "u16", "u32", "u64", "u128", "usize", "i8", "i16", "i32", "i64", "i128", "isize", "f32", "f64", "bool", "char", "str"];

fn std_segs_violation(segs: &[&str]) -> Option<String> {
    if segs.len() < 2 || segs[1].is_empty() {
        return Some(format!("`{}` 자체를 이름(별칭)으로 들일 수 없다", segs[0]));
    }
    if !STD_ALLOWED.contains(&segs[1]) {
        return Some(format!("{}::{} 는 허용 목록에 없다", segs[0], segs[1]));
    }
    if segs[1] == "io" && segs.len() >= 3 && !IO_ALLOWED.contains(&segs[2]) {
        return Some(format!("{}::io::{} 는 허용 목록에 없다", segs[0], segs[2]));
    }
    None
}

/// 파일 하나가 속한 모듈 안의 자리. `None` 이면 단일 `backup.rs`(하위 모듈 없음)로 본다.
struct ModCtx {
    /// 루트(`mod.rs`)에서 `mod <이름>;` 으로 선언된 하위 모듈 이름들(본문 경로의 첫 성분으로 허용).
    declared: BTreeSet<String>,
    /// 이 파일이 루트(`backup/mod.rs`·`backup.rs`)인가. 아니면 `backup/` 바로 아래 형제 파일이다.
    is_root: bool,
}

/// `crate::`·`super::` 로 시작하는 경로의 판정. 하위 모듈 구조가 없으면(`ctx` 가 `None`) 둘 다 금지.
/// 구조가 있으면: `crate::backup::…`(모듈 안쪽) 허용, 그 밖의 `crate::…`(`crate::host`·`crate::util`) 금지,
/// `super::` 는 루트가 아닌 형제 파일에서 한 단계만(그 `super` 는 backup 모듈 자신) 허용하고 `super::super` 와 루트의 `super::` 는 금지.
fn crate_super_violation(segs: &[&str], ctx: Option<&ModCtx>) -> Option<String> {
    let first = segs[0];
    let Some(ctx) = ctx else {
        return Some(format!("`{first}::` 경로는 쓸 수 없다"));
    };
    if first == "crate" {
        if segs.get(1) == Some(&"backup") {
            return None;
        }
        return Some("`crate::` 경로는 `crate::backup::…`(모듈 안쪽)만 쓸 수 있다(밖의 파일 도우미로 감춘 호출을 닫는다)".to_owned());
    }
    if ctx.is_root {
        return Some("`super::` 는 루트(mod.rs·backup.rs)에서 쓸 수 없다(backup 모듈 밖을 가리킨다)".to_owned());
    }
    if segs.get(1) == Some(&"super") {
        return Some("`super::super` 는 쓸 수 없다(한 단계만 허용)".to_owned());
    }
    None
}

/// `use` 로 들인 경로 하나의 첫 성분 판정. `ctx` 가 있으면 선언된 하위 모듈 이름(`use manifest::Entry`)도 허용한다.
fn use_violation(full: &str, ctx: Option<&ModCtx>) -> Option<String> {
    let segs: Vec<&str> = full.split("::").collect();
    let first = segs[0];
    match first {
        "std" | "core" | "alloc" => std_segs_violation(&segs),
        "crate" | "super" => crate_super_violation(&segs, ctx),
        "self" => None,
        f if EXTERNAL_CRATES.contains(&f) => None,
        f if ctx.is_some_and(|c| c.declared.contains(f)) => None,
        // 파일 안의 타입·열거형(`use Node::*`)은 대문자로 시작한다.
        f if f.chars().next().is_some_and(|c| c.is_uppercase()) => None,
        f => Some(format!("허용 목록에 없는 외부 이름 `{f}`")),
    }
}

/// 본문(use 문·속성을 비운 정규화 소스)의 경로 표현식 판정. 경로의 시작(앞이 `:`·`.`·`'` 이 아닌 식별자 + 바로 뒤 `::`)의 첫 성분을 본다.
fn body_path_violations(body: &str, imported: &BTreeSet<String>, ctx: Option<&ModCtx>) -> Vec<String> {
    let b = body.as_bytes();
    let mut found = Vec::new();
    let mut i = 0;
    while i < b.len() {
        if !is_ident_byte(b[i]) {
            i += 1;
            continue;
        }
        let start = i;
        while i < b.len() && is_ident_byte(b[i]) {
            i += 1;
        }
        let first_ok = b[start].is_ascii_alphabetic() || b[start] == b'_';
        let prev = if start == 0 { b' ' } else { b[start - 1] };
        if !first_ok || prev == b':' || prev == b'.' || prev == b'\'' {
            continue;
        }
        if !(b.get(i) == Some(&b':') && b.get(i + 1) == Some(&b':')) {
            continue;
        }
        let mut segs: Vec<&str> = vec![&body[start..i]];
        let mut k = i;
        while b.get(k) == Some(&b':') && b.get(k + 1) == Some(&b':') && b.get(k + 2).is_some_and(|c| c.is_ascii_alphabetic() || *c == b'_') {
            let s = k + 2;
            let mut e = s;
            while e < b.len() && is_ident_byte(b[e]) {
                e += 1;
            }
            segs.push(&body[s..e]);
            k = e;
        }
        let first = segs[0];
        let verdict: Option<String> = match first {
            "std" | "core" | "alloc" => std_segs_violation(&segs),
            "crate" | "super" => crate_super_violation(&segs, ctx),
            "self" | "Self" => None,
            f if EXTERNAL_CRATES.contains(&f) => None,
            f if f.chars().next().is_some_and(|c| c.is_uppercase()) => None,
            f if PRIMITIVES.contains(&f) => None,
            f if imported.contains(f) => None,
            f => Some(format!("허용 목록에 없는 경로 첫 성분 `{f}` (허용한 외부 이름도, `use` 로 들인 이름도 아니다)")),
        };
        if let Some(why) = verdict {
            found.push(format!("path: {} ... {why}", snippet(body, start)));
        }
    }
    found
}

/// `#[...]`·`#![...]` 속성의 (`#` 위치, `]` 위치). 속성 안의 `clippy::...`·`cfg(...)` 가 경로로 보이지 않게 비우려고 쓴다.
fn attr_spans(norm: &str) -> Vec<(usize, usize)> {
    let b = norm.as_bytes();
    let mut spans = Vec::new();
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'#' {
            let mut j = i + 1;
            if b.get(j) == Some(&b'!') {
                j += 1;
            }
            if b.get(j) == Some(&b'[') {
                if let Some(close) = matching(b, j) {
                    spans.push((i, close));
                    i = close;
                }
            }
        }
        i += 1;
    }
    spans
}

/// 금지 구성: 본문이 있는 `mod x { }` · (루트가 아닌 파일의) `mod x;` · `extern crate` · `macro_rules!`(다른 모듈의 도우미를 부르는 길과 매크로로 감춘 호출을 닫는다).
/// `allow_decl` 이 참(루트 파일)이면 본문 없는 `mod <이름>;` 선언은 허용하고, 그 이름들을 두 번째 값으로 돌려준다(거짓이면 선언도 위반이다).
/// 접두사(`pub`·`pub(crate)`·`pub(super)`)는 `mod` 앞이라 영향이 없다.
fn forbidden_constructs_with(norm: &str, allow_decl: bool) -> (Vec<String>, Vec<String>) {
    let b = norm.as_bytes();
    let mut v = Vec::new();
    let mut decls = Vec::new();
    for at in word_positions(norm, "mod") {
        let n = skip_ws(b, at + 3);
        if b.get(n).is_some_and(|c| c.is_ascii_alphabetic() || *c == b'_') {
            let mut e = n;
            while e < b.len() && is_ident_byte(b[e]) {
                e += 1;
            }
            if b.get(skip_ws(b, e)) == Some(&b';') {
                decls.push(norm[n..e].to_owned());
                if allow_decl {
                    continue;
                }
            }
            v.push(format!("forbidden: 인라인 mod 선언이나 루트가 아닌 파일의 mod 선언은 쓸 수 없다(하위 모듈은 루트의 `mod 이름;` 만 허용한다): {}", snippet(norm, at)));
        }
    }
    for at in word_positions(norm, "extern") {
        let n = skip_ws(b, at + 6);
        if norm[n..].starts_with("crate") {
            v.push(format!("forbidden: extern crate 는 쓸 수 없다: {}", snippet(norm, at)));
        }
    }
    for at in word_positions(norm, "macro_rules") {
        v.push(format!("forbidden: macro_rules! 는 쓸 수 없다(매크로로 감춘 호출을 못 본다): {}", snippet(norm, at)));
    }
    (v, decls)
}

// ---------------------------------------------------------------- (4) `cap_std` 안의 바깥으로 나가는 길

const ESCAPE_NAMES: &[&str] = &[
    "open_parent_dir",
    "open_ambient_dir_nofollow",
    "open_ambient_file",
    "from_std_file",
    "from_raw_fd",
    "from_raw_handle",
    "into_raw_fd",
    "as_raw_fd",
    "AsRawFd",
    "rustix",
    "libc",
    "windows_sys",
    "cap_primitives",
    "include_str",
    "include_bytes",
];

fn escape_violations(norm: &str, literals: &str) -> Vec<String> {
    let mut v = Vec::new();
    for name in ESCAPE_NAMES {
        for at in word_positions(norm, name) {
            v.push(format!("escape: `{name}` 는 Dir 핸들 밖으로 나가는 길이다: {}", snippet(norm, at)));
        }
    }
    for at in find_all(norm, "include!") {
        v.push(format!("escape: include! 는 쓸 수 없다: {}", snippet(norm, at)));
    }
    for needle in ["/proc/", "/dev/"] {
        if literals.contains(needle) {
            v.push(format!("escape: 문자열에 `{needle}` 가 있다"));
        }
    }
    v
}

/// `ambient_authority(` 가 둘 이상이면 위반. 모듈이 여러 파일이면 이어 붙인 소스 전체에서 센다(파일마다 한 번씩이면 합쳐 둘이다).
fn authority_violations(norm: &str) -> Vec<String> {
    let authority = find_all(norm, "ambient_authority(").len();
    if authority > 1 {
        return vec![format!("escape: ambient_authority() 가 {authority}번 있다(모듈 전체에서 한 번만 허용)")];
    }
    Vec::new()
}

// ---------------------------------------------------------------- (5) "한 번 연다" 를 호출 구조로

struct FnBody {
    name: String,
    is_pub: bool,
    /// 본문 `{` 의 위치.
    start: usize,
    /// 짝이 맞는 `}` 의 위치.
    end: usize,
}

/// 소스를 함수 본문으로 쪼갠다(`impl` 안 메서드 포함). 본문이 없는 선언(`;` 로 끝남)은 건너뛴다.
/// 공개 여부는 앞 항목의 끝(`;`·`}`·`{`) 뒤부터 `fn` 앞까지에 단어 `pub` 이 있는지로 본다(`pub(crate)` 도 공개로 센다).
fn fn_bodies(norm: &str) -> Vec<FnBody> {
    let b = norm.as_bytes();
    let mut out = Vec::new();
    for at in word_positions(norm, "fn") {
        let name_start = skip_ws(b, at + 2);
        let mut i = name_start;
        while i < b.len() && is_ident_byte(b[i]) {
            i += 1;
        }
        if i == name_start {
            continue;
        }
        let name = norm[name_start..i].to_owned();
        let mut depth = 0i32;
        let mut open = None;
        let mut j = i;
        while j < b.len() {
            match b[j] {
                b'(' | b'[' => depth += 1,
                b')' | b']' => depth -= 1,
                b'{' if depth <= 0 => {
                    open = Some(j);
                    break;
                }
                b';' if depth <= 0 => break,
                _ => {}
            }
            j += 1;
        }
        let Some(open) = open else { continue };
        let Some(close) = matching(b, open) else { continue };
        let cut = norm[..at].rfind([';', '}', '{']).map_or(0, |p| p + 1);
        let is_pub = !word_positions(&norm[cut..at], "pub").is_empty();
        out.push(FnBody { name, is_pub, start: open, end: close });
    }
    out
}

/// `pos` 를 품은 가장 안쪽 함수 본문의 번호.
fn innermost(bodies: &[FnBody], pos: usize) -> Option<usize> {
    let mut best: Option<usize> = None;
    for (k, f) in bodies.iter().enumerate() {
        if f.start < pos && pos < f.end {
            match best {
                Some(bk) if bodies[bk].start >= f.start => {}
                _ => best = Some(k),
            }
        }
    }
    best
}

/// `from..to` 안의 클로저(`|..| 식` · `move |..| { }`)의 (시작, 끝). `|` 앞이 여는 자리(`(`·`,`·`=`·`{`·`;`·`[`·`:`·`move`·`return`)일 때만 클로저로 본다.
fn closure_spans(norm: &str, from: usize, to: usize) -> Vec<(usize, usize)> {
    let b = norm.as_bytes();
    let mut spans = Vec::new();
    let mut i = from;
    while i < to && i < b.len() {
        if b[i] != b'|' {
            i += 1;
            continue;
        }
        let before = norm[..i].trim_end();
        let starts = match before.chars().next_back() {
            None => true,
            Some('(') | Some(',') | Some('=') | Some('{') | Some(';') | Some('[') | Some(':') => true,
            Some(_) => ends_with_word(before, "move") || ends_with_word(before, "return"),
        };
        if !starts {
            i += 1;
            continue;
        }
        let params_end = if b.get(i + 1) == Some(&b'|') {
            i + 1
        } else {
            match norm[i + 1..].find('|') {
                Some(p) => i + 1 + p,
                None => {
                    i += 1;
                    continue;
                }
            }
        };
        let mut k = skip_ws(b, params_end + 1);
        if b.get(k) == Some(&b'-') && b.get(k + 1) == Some(&b'>') {
            match norm[k..].find('{') {
                Some(p) => k += p,
                None => {
                    i += 1;
                    continue;
                }
            }
        }
        let end = if b.get(k) == Some(&b'{') {
            matching(b, k).unwrap_or(to)
        } else {
            let mut depth = 0i32;
            let mut j = k;
            while j < b.len() {
                match b[j] {
                    b'(' | b'[' | b'{' => depth += 1,
                    b')' | b']' | b'}' => {
                        if depth == 0 {
                            break;
                        }
                        depth -= 1;
                    }
                    b',' | b';' if depth == 0 => break,
                    _ => {}
                }
                j += 1;
            }
            j
        };
        spans.push((i, end));
        i = params_end + 1;
    }
    spans
}

/// `pos` 가 `body` 안의 `for`·`while`·`loop` 블록이나 클로저 안인가.
fn inside_loop_or_closure(norm: &str, body: &FnBody, pos: usize) -> Option<&'static str> {
    let b = norm.as_bytes();
    for kw in ["for", "while", "loop"] {
        for at in word_positions(norm, kw) {
            if at <= body.start || at >= pos {
                continue;
            }
            let after = skip_ws(b, at + kw.len());
            if b.get(after) == Some(&b'<') {
                continue; // `for<'a>` 고차 경계
            }
            let mut depth = 0i32;
            let mut open = None;
            let mut j = after;
            while j < b.len() {
                match b[j] {
                    b'(' | b'[' => depth += 1,
                    b')' | b']' => depth -= 1,
                    b'{' if depth <= 0 => {
                        open = Some(j);
                        break;
                    }
                    b';' if depth <= 0 => break,
                    _ => {}
                }
                j += 1;
            }
            if let Some(open) = open {
                if let Some(close) = matching(b, open) {
                    if open < pos && pos < close {
                        return Some("반복문");
                    }
                }
            }
        }
    }
    for (a, z) in closure_spans(norm, body.start, body.end) {
        if a < pos && pos <= z {
            return Some("클로저");
        }
    }
    None
}

fn is_definition(norm: &str, at: usize) -> bool {
    let t = norm[..at].trim_end();
    ends_with_word(t, "fn")
}

/// ① `open_ambient_dir(` 이 든 함수(그 본문)는 정확히 하나 — 그 이름을 `opener` 라 한다.
/// ② `opener` 를 부르는 모든 곳은 `pub fn` 본문 안이고, 본문 하나에서 최대 한 번이며, `for`·`while`·`loop` 블록이나 클로저 안이 아니다.
/// ③ `opener` 가 `pub fn` 이고 본문에서 `open_ambient_dir(` 만 부르는 구현(공개 함수가 직접 한 번 여는 구현)도 허용 — 이때 ② 는 그 안에서 `opener` 자신을 다시 부르지 않음만 본다.
fn open_structure(norm: &str) -> Vec<String> {
    let mut found = Vec::new();
    let bodies = fn_bodies(norm);
    let b = norm.as_bytes();
    let opens = find_all(norm, "open_ambient_dir(");
    // 직접 호출 지점에도 opener 호출과 같은 규칙: 반복문·클로저 안에서 `open_ambient_dir(` 를 부르면 홈을 여러 번 연다.
    for &at in &opens {
        if let Some(k) = innermost(&bodies, at) {
            if let Some(what) = inside_loop_or_closure(norm, &bodies[k], at) {
                found.push(format!("open: `{}` 가 {what} 안에서 open_ambient_dir( 을 직접 부른다", bodies[k].name));
            }
        }
    }
    let mut openers: Vec<usize> = Vec::new();
    for &at in &opens {
        match innermost(&bodies, at) {
            Some(k) => {
                if !openers.contains(&k) {
                    openers.push(k);
                }
            }
            None => found.push("open: open_ambient_dir( 이 함수 밖에 있다".to_owned()),
        }
    }
    if openers.len() > 1 {
        let names: Vec<&str> = openers.iter().map(|&k| bodies[k].name.as_str()).collect();
        found.push(format!("open: open_ambient_dir( 이 든 함수가 {}개다(하나여야 한다): {names:?}", openers.len()));
        return found;
    }
    let Some(&opener_idx) = openers.first() else { return found };
    if opens.len() > 1 {
        found.push(format!("open: open_ambient_dir( 이 `{}` 안에 {}번 있다(한 번이어야 한다)", bodies[opener_idx].name, opens.len()));
    }
    let name = bodies[opener_idx].name.clone();
    let mut per_body: std::collections::BTreeMap<usize, usize> = std::collections::BTreeMap::new();
    for at in word_positions(norm, &name) {
        let after = skip_ws(b, at + name.len());
        if b.get(after) != Some(&b'(') || is_definition(norm, at) {
            continue;
        }
        let Some(k) = innermost(&bodies, at) else {
            found.push(format!("open: opener `{name}` 호출이 함수 밖에 있다: {}", snippet(norm, at)));
            continue;
        };
        if k == opener_idx {
            found.push(format!("open: opener `{name}` 이 자기 자신을 다시 부른다"));
            continue;
        }
        *per_body.entry(k).or_insert(0) += 1;
        if !bodies[k].is_pub {
            found.push(format!("open: 공개되지 않은 함수 `{}` 가 opener `{name}` 을 부른다", bodies[k].name));
        }
        if let Some(what) = inside_loop_or_closure(norm, &bodies[k], at) {
            found.push(format!("open: `{}` 가 {what} 안에서 opener `{name}` 을 부른다", bodies[k].name));
        }
    }
    for (k, n) in per_body {
        if n > 1 {
            found.push(format!("open: `{}` 가 opener `{name}` 을 {n}번 부른다(한 번이어야 한다)", bodies[k].name));
        }
    }
    found
}

// ---------------------------------------------------------------- 보조 검사(기존 검사식)

/// 경로로 파일 시스템을 여는 표준 라이브러리 경로와 함수(주석·문자열을 지운 소스, 줄 번호가 의미 있다).
fn aux_ambient(src: &str) -> Vec<String> {
    const BANNED: &[&str] = &[
        "std::fs",
        "use std::fs",
        "std::os::unix::fs::symlink",
        "std::os::windows::fs",
        "std::env::",
        ".exists()",
        ".canonicalize(",
        "fs::canonicalize",
        "fs::read_dir",
        "fs::metadata",
        "fs::symlink_metadata",
        "fs::rename",
        "fs::remove",
        "fs::create_dir",
        "fs::write",
        "fs::read(",
        // 경로 위의 인자 없는 메서드(`Dir` 의 같은 이름 메서드는 경로 인자를 받는다)
        ".read_dir()",
        ".symlink_metadata()",
        ".try_exists()",
    ];
    let mut found = Vec::new();
    for needle in BANNED {
        for at in find_all(src, needle) {
            found.push(format!("ambient: {needle} (줄 {})", line_of(src, at)));
        }
    }
    for method in ["is_dir", "is_file"] {
        for at in path_receiver_calls(src, method) {
            found.push(format!("ambient: Path 위의 .{method}() (줄 {})", line_of(src, at)));
        }
    }
    found
}

/// 후보(ds11c1 5회차)가 경로 문자열로 여는 검사에 쓴 이름들. 홈 밖·링크 이탈은 `Dir` 가 막는 것이지 우리가 검사하는 것이 아니다.
fn aux_hand_rolled(src: &str) -> Vec<String> {
    const BANNED: &[&str] = &["store_link", "canonical_home", "starts_with(&canonical", "fn exists(", "fs::symlink_metadata("];
    let mut found = Vec::new();
    for needle in BANNED {
        for at in find_all(src, needle) {
            found.push(format!("hand: {needle} (줄 {})", line_of(src, at)));
        }
    }
    found
}

// ---------------------------------------------------------------- (7) 경로의 주변 권한 메서드 허용 목록 · 매크로 · FFI · 임시 파일 권한 순서

/// 경로(`Path`/`PathBuf`)에 붙이면 주변 권한으로 파일 시스템에 닿는 메서드들. `Dir` 의 같은 이름 메서드는 경로 인자를 받으므로 인자 없는 호출만 본다.
const AMBIENT_METHODS: &[&str] = &["exists", "try_exists", "is_dir", "is_file", "is_symlink", "metadata", "symlink_metadata", "read_dir", "read_link", "canonicalize"];
/// 파일 종류·메타데이터에 붙는 메서드와, 그 받는 식으로 허용하는 이름(변수) · 호출 결과.
const KIND_METHODS: &[&str] = &["is_dir", "is_file", "is_symlink"];
const KIND_NAMES: &[&str] = &["meta", "md", "m", "ft", "file_type", "kind", "metadata"];
const KIND_CALLS: &[&str] = &["file_type", "metadata"];
/// `.metadata()` 의 받는 식으로 허용하는 파일 핸들 이름 · 호출 결과(`temp.as_file().metadata()`).
const HANDLE_NAMES: &[&str] = &["file", "f", "fh", "handle", "temp", "tmp"];
const HANDLE_CALLS: &[&str] = &["as_file", "as_file_mut"];

/// 이름 `name` 의 `word` 앞에 `.` 이 있고 뒤에 `(` 가 오는 호출의 (점 위치, 여는 괄호 위치). 점·괄호 사이 공백은 건너뛴다.
fn method_calls(norm: &str, name: &str) -> Vec<(usize, usize)> {
    let b = norm.as_bytes();
    let mut out = Vec::new();
    for at in word_positions(norm, name) {
        let head = norm[..at].trim_end();
        if !head.ends_with('.') || head.ends_with("..") {
            continue;
        }
        let open = skip_ws(b, at + name.len());
        if b.get(open) != Some(&b'(') {
            continue;
        }
        out.push((head.len() - 1, open));
    }
    out
}

/// 점(`dot`) 앞 받는 식의 마지막 식별자와, 그것이 호출 결과(`x.f()` 의 `f`)인지. 끝의 `?` 는 건너뛴다.
fn receiver_of(norm: &str, dot: usize) -> (String, bool) {
    let head: Vec<char> = norm[..dot].trim_end().chars().collect();
    let mut end = head.len();
    while end > 0 && (head[end - 1] == '?' || head[end - 1].is_whitespace()) {
        end -= 1;
    }
    let mut called = false;
    if end > 0 && head[end - 1] == ')' {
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
        while end > 0 && head[end - 1].is_whitespace() {
            end -= 1;
        }
        called = true;
    }
    let mut start = end;
    while start > 0 && is_ident(head[start - 1]) {
        start -= 1;
    }
    (head[start..end].iter().collect::<String>(), called)
}

fn allowed_receiver(name: &str, called: bool, names: &[&str], calls: &[&str]) -> bool {
    if called {
        calls.contains(&name)
    } else {
        names.contains(&name)
    }
}

/// 경로의 주변 권한 메서드는 허용 목록 방식으로 막는다(이름 추측이 아니다).
/// (1) UFCS 형태 `Path::<m>(` · `PathBuf::<m>(` · `std::path::Path::<m>(` 는 무조건 금지.
/// (2) 인자 없는 `.<m>()` 는 받는 식이 허용 이름일 때만 통과한다: `is_dir`·`is_file`·`is_symlink` 는 메타데이터·파일 종류(`meta`·`md`·`m`·`ft`·`file_type`·`kind`·`metadata`, 또는 `.file_type()`·`.metadata()` 결과),
///     `.metadata()` 는 파일 핸들(`file`·`f`·`fh`·`handle`·`temp`·`tmp`, 또는 `.as_file()`·`.as_file_mut()` 결과). 그 밖의 받는 식(`p.metadata()`·`x.read_link()`·`path.exists()`)은 이름이 무엇이든 금지.
/// 인자가 있는 `Dir` 메서드(`dir.metadata("a")`·`dir.read_dir(".")`)는 이 규칙에 걸리지 않는다.
fn ambient_method_violations(norm: &str) -> Vec<String> {
    let b = norm.as_bytes();
    let mut v = Vec::new();
    for m in AMBIENT_METHODS {
        for ty in ["Path", "PathBuf"] {
            let needle = format!("{ty}::{m}");
            for at in find_all(norm, &needle) {
                let open = skip_ws(b, at + needle.len());
                if b.get(open) == Some(&b'(') {
                    v.push(format!("method: {ty}::{m}(..) 는 주변 권한으로 경로를 연다(UFCS 형태): {}", snippet(norm, at)));
                }
            }
        }
        for (dot, open) in method_calls(norm, m) {
            let close = skip_ws(b, open + 1);
            if b.get(close) != Some(&b')') {
                continue; // 인자가 있는 호출(`Dir` 메서드)
            }
            let (name, called) = receiver_of(norm, dot);
            let ok = if KIND_METHODS.contains(m) {
                allowed_receiver(&name, called, KIND_NAMES, KIND_CALLS)
            } else if *m == "metadata" {
                allowed_receiver(&name, called, HANDLE_NAMES, HANDLE_CALLS)
            } else {
                false
            };
            if !ok {
                let shape = if called { "()" } else { "" };
                v.push(format!("method: .{m}() 의 받는 식 `{name}{shape}` 은 허용 목록(파일 종류·파일 핸들)에 없다: {}", snippet(norm, dot)));
            }
        }
    }
    v
}

/// 파일이나 주변 환경을 여는 매크로. 정규화가 식별자와 `!` 사이 공백을 지우므로 `include !("x.rs")` 도 걸린다.
const BANNED_MACROS: &[&str] = &["include", "include_str", "include_bytes", "env", "option_env", "asm", "global_asm", "concat_idents"];

fn macro_violations(norm: &str) -> Vec<String> {
    let b = norm.as_bytes();
    let mut v = Vec::new();
    for name in BANNED_MACROS {
        for at in word_positions(norm, name) {
            let bang = skip_ws(b, at + name.len());
            if b.get(bang) != Some(&b'!') {
                continue;
            }
            let open = skip_ws(b, bang + 1);
            if matches!(b.get(open).copied(), Some(b'(') | Some(b'[') | Some(b'{')) {
                v.push(format!("macro: `{name}!` 는 파일·환경을 여는 매크로다: {}", snippet(norm, at)));
            }
        }
    }
    v
}

/// C FFI 와 원시 시스템 호출을 부류째 닫는다: `unsafe` · `extern`(블록·`extern "C"`·`extern crate` 모두) 은 소스 전체에서 금지,
/// 속성 `#[link` · `#[path` · `#[macro_use`(`#![..]`·`cfg_attr` 안의 같은 이름 포함)도 금지.
fn ffi_violations(norm: &str) -> Vec<String> {
    let b = norm.as_bytes();
    let mut v = Vec::new();
    for w in ["unsafe", "extern"] {
        for at in word_positions(norm, w) {
            v.push(format!("ffi: `{w}` 는 소스 전체에서 쓸 수 없다(C FFI·원시 시스템 호출): {}", snippet(norm, at)));
        }
    }
    for (i, &c) in b.iter().enumerate() {
        if c != b'#' {
            continue;
        }
        let mut j = skip_ws(b, i + 1);
        if b.get(j) == Some(&b'!') {
            j = skip_ws(b, j + 1);
        }
        if b.get(j) != Some(&b'[') {
            continue;
        }
        let Some(close) = matching(b, j) else { continue };
        let inner = &norm[j..=close];
        for w in ["link", "path", "macro_use"] {
            if !word_positions(inner, w).is_empty() {
                v.push(format!("ffi: 속성 `{w}` 는 쓸 수 없다: {}", snippet(norm, i)));
            }
        }
    }
    v
}

/// `b[close]`(호출의 닫는 괄호) 바로 뒤에서 결과가 전파되는가: `?` · `.expect(..)` · `.unwrap()`, 또는 `.map_err(..)` 를 거친 그것들.
/// `let _ =`(뒤에 `;`) · `.ok()` · `.unwrap_or(..)` · `.is_err()` 처럼 결과를 버리거나 삼키면 거짓이다.
fn result_propagated(b: &[u8], close: usize) -> bool {
    let mut i = close + 1;
    loop {
        i = skip_ws(b, i);
        if b.get(i) == Some(&b'?') {
            return true;
        }
        if b.get(i) != Some(&b'.') {
            return false;
        }
        let name_start = skip_ws(b, i + 1);
        let mut e = name_start;
        while e < b.len() && is_ident_byte(b[e]) {
            e += 1;
        }
        let name = std::str::from_utf8(&b[name_start..e]).unwrap_or("");
        let open = skip_ws(b, e);
        if b.get(open) != Some(&b'(') {
            return false;
        }
        match name {
            "expect" | "unwrap" => return true,
            "map_err" => match matching(b, open) {
                Some(c) => i = c + 1,
                None => return false,
            },
            _ => return false,
        }
    }
}

/// 임시 파일에 바이트를 쓰는 토큰(단어): 첫 등장이 권한 설정보다 앞서면 안 된다.
const WRITE_WORDS: &[&str] = &["write_all", "write_fmt", "flush", "to_writer", "to_writer_pretty"];
/// `.set_permissions(..)` 의 받는 식으로 허용하는 핸들(호출 결과는 `HANDLE_CALLS`).
const PERM_HANDLES: &[&str] = &["file", "f", "fh", "handle"];

/// R5a 순서 "권한 설정 성공 → 첫 쓰기 → 게시": 각 `TempFile::new*(` 마다 같은 함수 본문 안 첫 단일 인자 `.replace(` 앞까지의 구간에서
/// ① `as_file()` 핸들의 `set_permissions(..0o600..)` 가 있고 ② 그 결과가 전파되고(`?`·`.expect(`·`.unwrap(`·`.map_err(..)?`) ③ 쓰기 토큰의 첫 등장이 그 호출보다 뒤여야 한다.
fn temp_publish_violations(norm: &str) -> Vec<String> {
    let b = norm.as_bytes();
    let bodies = fn_bodies(norm);
    let mut v = Vec::new();
    for at in find_all(norm, "TempFile::new") {
        let mut name_end = at + "TempFile::new".len();
        while name_end < b.len() && is_ident_byte(b[name_end]) {
            name_end += 1;
        }
        if b.get(skip_ws(b, name_end)) != Some(&b'(') {
            continue;
        }
        let Some(k) = innermost(&bodies, at) else {
            v.push(format!("perm: TempFile::new 가 함수 밖에 있다: {}", snippet(norm, at)));
            continue;
        };
        let body_end = bodies[k].end;
        let publish = method_calls(&norm[..body_end], "replace").into_iter().find(|&(dot, open)| dot > at && !has_top_level_comma(norm, open));
        let Some((replace_dot, _)) = publish else {
            v.push(format!("perm: 같은 함수 안에 TempFile::new 뒤의 .replace(이름) 게시가 없다: {}", snippet(norm, at)));
            continue;
        };
        let section = &norm[at..replace_dot];
        let sb = section.as_bytes();
        // 조건을 모두 채운 가장 이른 set_permissions 위치.
        let mut good: Option<usize> = None;
        for (dot, open) in method_calls(section, "set_permissions") {
            let (name, called) = receiver_of(section, dot);
            let on_handle = allowed_receiver(&name, called, PERM_HANDLES, HANDLE_CALLS);
            let Some(close) = matching(sb, open) else { continue };
            let mode_ok = !word_positions(&section[open..=close], "0o600").is_empty();
            if on_handle && mode_ok && result_propagated(sb, close) && good.is_none() {
                good = Some(dot);
            }
        }
        // 쓰기 토큰의 첫 등장.
        let mut writes: Vec<usize> = Vec::new();
        for w in WRITE_WORDS {
            writes.extend(word_positions(section, w));
        }
        for w in ["write", "copy"] {
            for p in word_positions(section, w) {
                if sb.get(skip_ws(sb, p + w.len())) == Some(&b'(') {
                    writes.push(p);
                }
            }
        }
        for w in ["write", "writeln"] {
            for p in word_positions(section, w) {
                if sb.get(skip_ws(sb, p + w.len())) == Some(&b'!') {
                    writes.push(p);
                }
            }
        }
        for p in word_positions(section, "as_file_mut") {
            // `temp.as_file_mut().set_permissions(..)` 의 받는 식은 쓰기가 아니다.
            let open = skip_ws(sb, p + "as_file_mut".len());
            if sb.get(open) == Some(&b'(') {
                if let Some(close) = matching(sb, open) {
                    let q = skip_ws(sb, close + 1);
                    if sb.get(q) == Some(&b'.') && section[skip_ws(sb, q + 1)..].starts_with("set_permissions") {
                        continue;
                    }
                }
            }
            writes.push(p);
        }
        let first_write = writes.into_iter().min();
        match (good, first_write) {
            (None, _) => v.push(format!(
                "perm: TempFile::new 와 .replace( 사이에 전파되는(`?`·expect·unwrap) `as_file()` 핸들의 set_permissions(..0o600..) 가 없다(`let _ =`·`.ok()`·`unwrap_or`·다른 모드는 아니다): {}",
                snippet(norm, at)
            )),
            (Some(p), Some(w)) if w < p => v.push(format!("perm: 첫 쓰기가 set_permissions(0o600) 보다 앞이다(권한 설정 성공 → 첫 쓰기 순서여야 한다): {}", snippet(norm, at))),
            _ => {}
        }
    }
    v
}

// ---------------------------------------------------------------- 검사 묶음

/// (1)~(5) 와 보조 검사를 한 번에 돌려 위반 목록을 돌려준다. 위반 한 줄은 종류 표지로 시작한다:
/// `ambient:` · `hand:` (기존 보조 검사) · `use:` · `path:` · `forbidden:` · `escape:` · `open:` · `method:` · `macro:` · `ffi:` · `perm:`. 빈 목록이면 통과다.
/// 입력은 주석·문자열을 지우지 않은 원본 소스다(이 함수가 지운다). `open_ambient_dir(`·`ambient_authority()` 가 정확히 하나인지는 여기서 보지 않는다
/// (둘 이상만 위반; 정확히 하나는 `backup_source_opens_the_home_exactly_once` 가 센다).
fn check_source(raw: &str) -> Vec<String> {
    let mut v = file_violations(raw, None);
    v.extend(whole_violations(&normalize(&strip(raw))));
    v
}

/// 파일 하나에 적용하는 규칙(`ambient:`·`hand:`·`use:`·`path:`·`forbidden:`·`escape:`·`method:`·`macro:`·`ffi:`).
/// `ctx` 가 `None` 이면 단일 `backup.rs` 규칙(하위 모듈·`crate::`·`super::` 모두 금지), 있으면 모듈 안의 한 파일 규칙이다.
/// 파일끼리 `use` 로 들인 이름을 섞지 않는다(한 파일의 별칭이 다른 파일의 본문 경로를 통과시키지 못한다).
fn file_violations(raw: &str, ctx: Option<&ModCtx>) -> Vec<String> {
    let stripped = strip(raw);
    let norm = normalize(&stripped);
    let mut v = Vec::new();
    v.extend(aux_ambient(&stripped));
    v.extend(aux_hand_rolled(&stripped));
    let uses = use_spans(&norm);
    let mut imported: BTreeSet<String> = BTreeSet::new();
    if let Some(c) = ctx {
        // 선언된 하위 모듈 이름은 `use` 로 들인 이름과 같은 취급(본문 경로의 첫 성분으로 허용).
        imported.extend(c.declared.iter().cloned());
    }
    for (full, alias) in use_paths(&norm, &uses) {
        if let Some(why) = use_violation(&full, ctx) {
            v.push(format!("use: {full} ... {why}"));
        }
        let name = alias.unwrap_or_else(|| full.rsplit("::").next().unwrap_or("").to_owned());
        if !name.is_empty() && name != "*" {
            imported.insert(name);
        }
    }
    let mut blank = uses.clone();
    blank.extend(attr_spans(&norm));
    let body = blank_spans(&norm, &blank);
    v.extend(body_path_violations(&body, &imported, ctx));
    v.extend(forbidden_constructs_with(&norm, ctx.is_some_and(|c| c.is_root)).0);
    v.extend(escape_violations(&norm, &literals_of(raw)));
    v.extend(ambient_method_violations(&norm));
    v.extend(macro_violations(&norm));
    v.extend(ffi_violations(&norm));
    v
}

/// 모듈 전체(이어 붙인 정규화 소스)에서 판정하는 규칙: 홈 열기 호출 구조(`open:`) · `ambient_authority(` 개수(`escape:`) · 임시 파일 권한 순서(`perm:`).
/// 함수 이름이 파일을 가로질러 하나로 합쳐지므로 홈 열기 함수는 모듈 전체에서 하나여야 한다.
fn whole_violations(norm: &str) -> Vec<String> {
    let mut v = authority_violations(norm);
    v.extend(open_structure(norm));
    v.extend(temp_publish_violations(norm));
    v
}

/// 모듈 파일 이름이 가리키는 자리: 단일 루트 · `mod.rs` 루트 · `backup/` 바로 아래 형제(이름) · 그 밖(하위 폴더·모듈 밖).
enum Slot {
    RootSingle,
    RootMod,
    Sibling(String),
    Other,
}

/// 파일 이름은 `src` 기준 상대 경로다: `backup.rs` · `backup/mod.rs` · `backup/<이름>.rs`.
fn slot_of(name: &str) -> Slot {
    if name == "backup.rs" {
        return Slot::RootSingle;
    }
    if name == "backup/mod.rs" {
        return Slot::RootMod;
    }
    if let Some(rest) = name.strip_prefix("backup/") {
        if let Some(stem) = rest.strip_suffix(".rs") {
            if !stem.is_empty() && !stem.contains('/') {
                return Slot::Sibling(stem.to_owned());
            }
        }
    }
    Slot::Other
}

/// 백업 모듈의 모든 파일(`(src 기준 상대 이름, 원문)`)을 판정한다. 순수 함수: 디스크를 읽지 않는다.
/// 모양은 두 가지뿐이다 — 단일 `backup.rs`(= `check_source` 와 결과가 같다), 또는 `backup/mod.rs` + 같은 폴더의 형제 파일들.
/// 구조 위반(`module:`): `backup.rs` 와 `backup/` 동시 존재 · 루트 없음 · 하위 폴더·모듈 밖 파일 · 루트가 선언한 `mod x;` 의 파일 없음 · 어디서도 선언되지 않은 고아 형제 파일.
/// 파일 단위 규칙은 파일마다, 홈 열기·권한 순서·`ambient_authority(` 개수는 이어 붙인 소스(루트 먼저, 나머지 이름순)에서 본다.
fn check_module(files: &[(&str, &str)]) -> Vec<String> {
    if files.len() == 1 && files[0].0 == "backup.rs" {
        return check_source(files[0].1);
    }
    let mut ordered: Vec<(&str, &str)> = files.to_vec();
    ordered.sort_by_key(|(n, _)| module_order(n));
    let mut v = Vec::new();
    let roots: Vec<&(&str, &str)> = ordered.iter().filter(|(n, _)| matches!(slot_of(n), Slot::RootSingle | Slot::RootMod)).collect();
    if roots.is_empty() {
        v.push("module: 루트(backup.rs 또는 backup/mod.rs)가 없다".to_owned());
    }
    if roots.len() > 1 {
        v.push("module: backup.rs 와 backup/mod.rs 가 함께 있다(둘 중 하나여야 한다, 컴파일러도 거절한다)".to_owned());
    }
    // 루트들이 선언한 하위 모듈 이름.
    let mut declared: BTreeSet<String> = BTreeSet::new();
    for (_, raw) in &roots {
        let (_, names) = forbidden_constructs_with(&normalize(&strip(raw)), true);
        declared.extend(names);
    }
    let mut siblings: BTreeSet<String> = BTreeSet::new();
    for (name, _) in &ordered {
        match slot_of(name) {
            Slot::Sibling(stem) => {
                siblings.insert(stem);
            }
            Slot::Other => v.push(format!("module: {name} 은 허용된 자리가 아니다(평평한 backup/<이름>.rs 만 허용, 하위 폴더·모듈 밖 파일 금지)")),
            _ => {}
        }
    }
    for d in &declared {
        if !siblings.contains(d) {
            v.push(format!("module: `mod {d};` 로 선언했지만 backup/{d}.rs 파일이 없다"));
        }
    }
    for s in &siblings {
        if !declared.contains(s) {
            v.push(format!("module: backup/{s}.rs 는 어느 파일에서도 `mod {s};` 로 선언되지 않았다(고아 파일, 컴파일되지 않는 곳에 숨길 수 있다)"));
        }
    }
    // 파일 단위 규칙.
    for (name, raw) in &ordered {
        let is_root = matches!(slot_of(name), Slot::RootSingle | Slot::RootMod);
        let ctx = ModCtx { declared: declared.clone(), is_root };
        for item in file_violations(raw, Some(&ctx)) {
            v.push(format!("{item} [파일: {name}]"));
        }
    }
    // 모듈 전체 규칙: 주석·문자열을 파일마다 지운 뒤 이어 붙여 정규화한다(한 파일의 열린 주석이 다음 파일을 삼키지 못하게).
    let joined = ordered.iter().map(|(_, raw)| strip(raw)).collect::<Vec<_>>().join("\n");
    v.extend(whole_violations(&normalize(&joined)));
    v
}

fn tagged(all: Vec<String>, tags: &[&str]) -> Vec<String> {
    all.into_iter().filter(|v| tags.iter().any(|t| v.starts_with(t))).collect()
}

// ---------------------------------------------------------------- 시험

#[test]
fn cargo_manifest_pins_cap_std_exactly() {
    let text = std::fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("Cargo.toml")).expect("Cargo.toml");
    let mut section = String::new();
    let (mut cap_std, mut cap_tempfile, mut tempfile) = (false, false, false);
    for line in text.lines() {
        let line = line.trim();
        if line.starts_with('[') {
            section = line.to_owned();
            continue;
        }
        let compact: String = line.chars().filter(|c| !c.is_whitespace()).collect();
        if section == "[dependencies]" && compact == "cap-std=\"=4.0.3\"" {
            cap_std = true;
        }
        if section == "[dependencies]" && compact == "cap-tempfile=\"=4.0.3\"" {
            cap_tempfile = true;
        }
        if section == "[dev-dependencies]" && compact == "tempfile=\"=3.27.0\"" {
            tempfile = true;
        }
    }
    assert!(cap_std, "[dependencies] 에 cap-std = \"=4.0.3\" 이 있어야 한다");
    assert!(cap_tempfile, "[dependencies] 에 cap-tempfile = \"=4.0.3\" 이 있어야 한다");
    assert!(tempfile, "[dev-dependencies] 에 tempfile = \"=3.27.0\" 이 있어야 한다");
}

#[test]
fn backup_source_has_no_ambient_filesystem_access() {
    // 기존 `BANNED` 보조 검사(`ambient:`) + 외부 이름 허용 목록·별칭 추적·`cap_std` 바깥으로 나가는 길 금지(`use:`·`path:`·`forbidden:`·`escape:`).
    strip_sanity();
    // 경로의 주변 권한 메서드(`method:`)·파일을 여는 매크로(`macro:`)·FFI(`ffi:`)도 여기서 본다.
    // 모듈의 모든 파일에 적용한다(`module:` 은 모듈 구조 위반: 고아 파일·하위 폴더·없는 모듈 파일·`backup.rs` 와 `backup/` 동시 존재).
    let found = tagged(check_real_module(), &["ambient:", "use:", "path:", "forbidden:", "escape:", "method:", "macro:", "ffi:", "module:"]);
    assert!(found.is_empty(), "주변 권한으로 파일 시스템에 닿거나 Dir 핸들 밖으로 나가는 코드가 있다: {found:#?}");
}

#[test]
fn backup_source_opens_the_home_exactly_once() {
    let src = backup_source();
    assert_eq!(find_all(&src, "open_ambient_dir(").len(), 1, "open_ambient_dir( 는 정확히 한 군데에만 있어야 한다");
    assert_eq!(find_all(&src, "ambient_authority()").len(), 1, "ambient_authority() 는 정확히 한 군데에만 있어야 한다");
    // 호출 구조: opener 하나, 호출은 공개 함수 본문에서 최대 한 번, 반복문·클로저 밖.
    let found = tagged(check_real_module(), &["open:"]);
    assert!(found.is_empty(), "홈을 여는 호출 구조가 규칙을 어긴다: {found:#?}");
}

#[test]
fn backup_source_has_no_hand_rolled_link_or_path_checks() {
    // 후보(ds11c1 5회차)가 경로 문자열로 여는 검사에 쓴 이름들. 홈 밖·링크 이탈은 `Dir` 가 막는 것이지 우리가 검사하는 것이 아니다.
    let found = tagged(check_real_module(), &["hand:"]);
    assert!(found.is_empty(), "손으로 만든 링크·경로 검사의 흔적이 있다: {found:#?}");
}

/// `src[open..]` 의 `(` 바로 뒤부터 짝이 맞는 `)` 까지 최상위에 쉼표가 있는지. `.replace(a, b)` 같은 문자열 치환(인자 둘)과
/// `TempFile::replace(self, name)`(인자 하나)을 가르는 데 쓴다. 문자열·주석은 이미 지워진 소스를 받는다.
fn has_top_level_comma(src: &str, open: usize) -> bool {
    let mut depth = 0;
    for ch in src[open..].chars() {
        match ch {
            '(' | '[' | '{' => depth += 1,
            ')' | ']' | '}' => {
                depth -= 1;
                if depth <= 0 {
                    return false;
                }
            }
            ',' if depth == 1 => return true,
            _ => {}
        }
    }
    false
}

#[test]
fn backup_source_publishes_temp_files_only_after_setting_private_mode() {
    // cap-tempfile 의 임시 파일 기본 모드는 `0666 & !umask` 다. 계약은 0600 이므로 만든 직후·바이트를 쓰기 전·게시(`replace`) 앞에서
    // `set_permissions(0o600)` 으로 좁혀야 한다. 게시 뒤에 좁히면 그 사이 다른 사용자가 열 수 있다(대표 결함 D6').
    // 행동으로는 게시 순간의 창을 잡을 수 없으므로 순서를 글자로 고정한다: `TempFile::new(` → (`set_permissions` + `0o600`) → `.replace(`.
    // 본 검사는 이 시험 끝의 `perm:` 검사(R5a)다: 권한 설정이 성공(전파)해야 하고 첫 쓰기가 그 뒤여야 한다. 아래 앞 절은 보조(존재만 본다).
    // 유닉스 전용 코드(`#[cfg(unix)]` 안)도 글자로 센다. 인자가 둘인 `.replace(a, b)`(문자열 치환)는 게시가 아니므로 건너뛴다.
    let src = backup_source();
    let news = find_all(&src, "TempFile::new(");
    assert!(!news.is_empty(), "TempFile::new( 로 임시 파일을 만들어야 한다");
    let publishes: Vec<usize> = find_all(&src, ".replace(")
        .into_iter()
        .filter(|&at| !has_top_level_comma(&src, at + ".replace".len()))
        .collect();
    assert!(!publishes.is_empty(), "임시 파일을 .replace( 로 게시해야 한다");
    let mut bad = Vec::new();
    for at in publishes {
        let Some(&made) = news.iter().rev().find(|&&n| n < at) else {
            bad.push(format!(".replace( 줄 {} 앞에 TempFile::new( 가 없다", line_of(&src, at)));
            continue;
        };
        let between = &src[made..at];
        for needle in ["0o600", "set_permissions"] {
            if !between.contains(needle) {
                bad.push(format!(
                    "줄 {} 의 .replace( 앞, 줄 {} 의 TempFile::new( 와의 사이에 {needle} 가 없다(만들고 → 권한 → 게시 순서)",
                    line_of(&src, at),
                    line_of(&src, made)
                ));
            }
        }
    }
    assert!(bad.is_empty(), "{bad:?}");
    // R5a: 권한 설정 성공 → 첫 쓰기 → 게시.
    let order = tagged(check_real_module(), &["perm:"]);
    assert!(order.is_empty(), "임시 파일의 권한 설정이 첫 쓰기보다 앞서 성공해야 한다: {order:#?}");
}

#[test]
fn backup_source_uses_cap_tempfile_not_hand_rolled_temp_names() {
    // 고정 임시 이름(`manifest.json.tmp`)이 앞선 실패의 잔해·같은 이름의 폴더·링크로 재시도를 막던 부류(94-D P2)를,
    // 이름이 무작위인 cap-tempfile 로 바꿔 구조째 없앤다. 손으로 임시 이름을 만든 흔적이 다시 생기면 그 부류가 돌아온 것이다.
    let src = backup_source();
    assert!(
        !find_all(&src, "use cap_tempfile").is_empty() || !find_all(&src, "cap_tempfile::").is_empty(),
        "cap_tempfile 을 써야 한다(use cap_tempfile 또는 cap_tempfile::)"
    );
    let mut found = Vec::new();
    if src.contains("tmp_name") {
        found.push("tmp_name (줄 ".to_owned() + &line_of(&src, src.find("tmp_name").unwrap()).to_string() + ")");
    }
    // 문자열 리터럴은 주석·문자열을 지운 소스에서는 보이지 않으므로, 줄 주석만 뺀 원본에서 본다.
    let literals = backup_source_with_literals();
    for needle in [".tmp\"", "with_extension(\"tmp\")", "manifest.json.tmp"] {
        if let Some(at) = literals.find(needle) {
            found.push(format!("{needle} (원본 줄 {})", line_of(&literals, at)));
        }
    }
    assert!(found.is_empty(), "손으로 만든 임시 이름의 흔적이 있다: {found:?}");
}

// ---------------------------------------------------------------- (6) 검사 도구 자체 시험

#[test]
fn structure_checker_catches_every_bypass_form() {
    // 나쁜 소스 모음(부류마다 서로 다른 철자 둘 이상)은 반드시 걸리고(기대한 종류 표지로), 좋은 소스 모음은 반드시 통과한다.
    // 소스는 컴파일되는 코드일 필요가 없다. 어느 원소가 틀렸는지 메시지에 인덱스와 이름을 적는다.
    strip_sanity();
    normalize_sanity();
    // 이름 · 소스 · 기대(Some(종류 표지) = 그 종류의 위반이 걸려야 한다 / None = 위반이 하나도 없어야 한다)
    let cases: Vec<(&str, &str, Option<&str>)> = vec![
        // ---- 나쁜 것: 별칭 import
        ("별칭 import: use std::{fs as io_fs}", r###"use std::{fs as io_fs};
fn f(p: &Path) { let _ = io_fs::read(p); }"###, Some("use:")),
        ("별칭 import: use std::fs as f", r###"use std::fs as f;
fn g(p: &Path) { let _ = f::read(p); }"###, Some("use:")),
        // ---- 나쁜 것: 공백·개행으로 쪼갠 경로
        ("쪼갠 경로: 공백 std :: fs :: read", r###"fn f(p: &Path) { let _ = std :: fs :: read(p); }"###, Some("path:")),
        ("쪼갠 경로: 개행 std\\n::fs\\n::write", r###"fn f(p: &Path, b: &[u8]) {
    let _ = std
        ::fs
        ::write(p, b);
}"###, Some("path:")),
        // ---- 나쁜 것: 중괄호 중첩·글롭·self
        ("중첩·글롭: use std::{io::{self}, fs::*}", r###"use std::{io::{self}, fs::*};"###, Some("use:")),
        ("중첩: use std::{fs::{File}}", r###"use std::{fs::{File}};"###, Some("use:")),
        // ---- 나쁜 것: 루트 별칭
        ("루트 별칭: extern crate std as s", r###"extern crate std as s;
fn f() {}"###, Some("forbidden:")),
        ("루트 별칭: use std as s", r###"use std as s;"###, Some("use:")),
        ("루트 별칭: use std::{self as s}", r###"use std::{self as s};"###, Some("use:")),
        // ---- 나쁜 것: 선행 ::
        ("선행 ::: ::std::fs::read", r###"fn f(p: &Path) { let _ = ::std::fs::read(p); }"###, Some("path:")),
        ("선행 ::: use ::std::fs", r###"use ::std::fs;"###, Some("use:")),
        // ---- 나쁜 것: use 없이 맨 모듈 이름
        ("맨 모듈 이름: fs::read", r###"fn f(p: &Path) { let _ = fs::read(p); }"###, Some("path:")),
        ("맨 모듈 이름: env::var", r###"fn f() { let _ = env::var("A"); }"###, Some("path:")),
        ("맨 모듈 이름: process::exit", r###"fn f() { process::exit(1); }"###, Some("path:")),
        // ---- 나쁜 것: 다른 모듈을 통한 접근
        ("다른 모듈: crate::state::write_atomic", r###"fn f(p: &Path, b: &[u8]) { crate::state::write_atomic(p, b); }"###, Some("path:")),
        ("다른 모듈: super::x::y", r###"fn f() { super::x::y(); }"###, Some("path:")),
        ("다른 모듈: mod 선언", r###"mod helper { pub fn w() {} }"###, Some("forbidden:")),
        // ---- 나쁜 것: 매크로 숨김
        ("매크로 숨김: macro_rules! 안의 std::fs", r###"macro_rules! m { () => { std::fs::read("x") }; }"###, Some("forbidden:")),
        ("매크로 숨김: include_str!", r###"fn f() { let _s = include_str!("a"); }"###, Some("escape:")),
        // ---- 나쁜 것: 바깥으로 나가는 cap_std 길
        ("cap_std 바깥: open_parent_dir", r###"fn f(dir: &Dir) { let _ = dir.open_parent_dir(ambient_authority()); }"###, Some("escape:")),
        ("cap_std 바깥: Dir::from_std_file", r###"fn f(f: File) { let _ = Dir::from_std_file(f); }"###, Some("escape:")),
        // ---- 나쁜 것: 원시 핸들
        ("원시 핸들: use std::os::fd::FromRawFd", r###"use std::os::fd::FromRawFd;"###, Some("use:")),
        ("원시 핸들: libc::open", r###"fn f() { unsafe { libc::open(); } }"###, Some("escape:")),
        // ---- 나쁜 것: 열기 구조 위반
        ("열기 구조: 헬퍼를 한 공개 함수에서 두 번", r###"use cap_std::{ambient_authority, fs::Dir};
use std::{io, path::Path};
fn open(p: &Path) -> io::Result<Dir> { Dir::open_ambient_dir(p, ambient_authority()) }
pub fn run(p: &Path) -> io::Result<()> { let _a = open(p)?; let _b = open(p)?; Ok(()) }"###, Some("open:")),
        ("열기 구조: 비공개 함수에서 호출", r###"use cap_std::{ambient_authority, fs::Dir};
use std::{io, path::Path};
fn open(p: &Path) -> io::Result<Dir> { Dir::open_ambient_dir(p, ambient_authority()) }
fn run(p: &Path) -> io::Result<()> { let _a = open(p)?; Ok(()) }"###, Some("open:")),
        ("열기 구조: for 루프 안에서 호출", r###"use cap_std::{ambient_authority, fs::Dir};
use std::{io, path::{Path, PathBuf}};
fn open(p: &Path) -> io::Result<Dir> { Dir::open_ambient_dir(p, ambient_authority()) }
pub fn run(ps: &[PathBuf]) -> io::Result<()> { for p in ps { let _d = open(p)?; } Ok(()) }"###, Some("open:")),
        ("열기 구조: 클로저 안에서 호출", r###"use cap_std::{ambient_authority, fs::Dir};
use std::{io, path::{Path, PathBuf}};
fn open(p: &Path) -> io::Result<Dir> { Dir::open_ambient_dir(p, ambient_authority()) }
pub fn run(ps: &[PathBuf]) { let _all: Vec<_> = ps.iter().map(|p| open(p)).collect(); }"###, Some("open:")),
        ("열기 구조: open_ambient_dir 을 두 함수에 적음", r###"use cap_std::{ambient_authority, fs::Dir};
use std::{io, path::Path};
pub fn a(p: &Path) -> io::Result<Dir> { Dir::open_ambient_dir(p, ambient_authority()) }
pub fn b(p: &Path) -> io::Result<Dir> { Dir::open_ambient_dir(p, ambient_authority()) }"###, Some("open:")),
        ("열기 구조: 한 공개 함수가 직접 두 번", r###"use cap_std::{ambient_authority, fs::Dir};
use std::{io, path::Path};
pub fn run(p: &Path) -> io::Result<()> {
    let _a = Dir::open_ambient_dir(p, ambient_authority())?;
    let _b = Dir::open_ambient_dir(p, ambient_authority())?;
    Ok(())
}"###, Some("open:")),
        // ---- 나쁜 것: 경로의 주변 권한 메서드(부류: 허용 목록 밖의 받는 식 · UFCS)
        ("주변 메서드: Path::read_dir(p) UFCS", r###"use std::path::Path;
fn f(p: &Path) { let _ = Path::read_dir(p); }"###, Some("method:")),
        ("주변 메서드: std::path::Path::metadata(p) UFCS", r###"fn f(p: &std::path::Path) { let _ = std::path::Path::metadata(p); }"###, Some("method:")),
        ("주변 메서드: PathBuf::exists(p) UFCS", r###"use std::path::PathBuf;
fn f(p: &PathBuf) -> bool { PathBuf::exists(p) }"###, Some("method:")),
        ("주변 메서드: p.metadata()", r###"use std::path::Path;
fn f(p: &Path) -> bool { p.metadata().is_ok() }"###, Some("method:")),
        ("주변 메서드: x.read_link()", r###"use std::path::Path;
fn f(x: &Path) { let _ = x.read_link(); }"###, Some("method:")),
        ("주변 메서드: path.exists()", r###"use std::path::Path;
fn f(path: &Path) -> bool { path.exists() }"###, Some("method:")),
        ("주변 메서드: dir.join(..).is_symlink()", r###"use std::path::Path;
fn f(dir: &Path) -> bool { dir.join("a").is_symlink() }"###, Some("method:")),
        ("주변 메서드: 줄을 바꾼 entry.path().try_exists()", r###"use std::path::Path;
fn f(entry: &Path) -> bool {
    entry
        .join("a")
        . try_exists()
        .unwrap_or(false)
}"###, Some("method:")),
        // ---- 나쁜 것: 파일·환경을 여는 매크로 (식별자와 `!` 사이 공백·개행 포함)
        ("매크로: include !(\"helper.rs\")", r###"fn f() { let _s = include !("helper.rs"); }"###, Some("macro:")),
        ("매크로: include_str  !(\"a\")", r###"fn f() { let _s = include_str  !("a"); }"###, Some("macro:")),
        ("매크로: 개행으로 쪼갠 include_bytes", r###"fn f() {
    let _s = include_bytes
        !
        ("a");
}"###, Some("macro:")),
        ("매크로: env!(\"HOME\")", r###"fn f() { let _h = env!("HOME"); }"###, Some("macro:")),
        ("매크로: option_env !(\"HOME\")", r###"fn f() { let _h = option_env !("HOME"); }"###, Some("macro:")),
        // ---- 나쁜 것: C FFI · 원시 시스템 호출 (소스 전체에서 unsafe·extern·#[link·#[path·#[macro_use 금지)
        ("FFI: extern \"C\" 블록", r###"extern "C" { fn system(c: *const i8) -> i32; }"###, Some("ffi:")),
        ("FFI: unsafe 블록", r###"fn f() { unsafe { let _x = 1; } }"###, Some("ffi:")),
        ("FFI: #[link(name = \"c\")]", r###"#[link(name = "c")]
fn f() {}"###, Some("ffi:")),
        ("FFI: #[path = ..]", r###"#[path = "other.rs"]
fn f() {}"###, Some("ffi:")),
        ("FFI: # [macro_use] (공백)", r###"# [macro_use]
fn f() {}"###, Some("ffi:")),
        // ---- 나쁜 것: 홈 열기의 반복 (opener 를 거치지 않고 공개 함수가 직접 부르는 경우)
        ("열기 구조(직접): for 루프 안에서 open_ambient_dir", r###"use cap_std::{ambient_authority, fs::Dir};
use std::{io, path::PathBuf};
pub fn run(ps: &[PathBuf]) -> io::Result<()> { for p in ps { let _d = Dir::open_ambient_dir(p, ambient_authority())?; } Ok(()) }"###, Some("open:")),
        ("열기 구조(직접): while 안에서 open_ambient_dir", r###"use cap_std::{ambient_authority, fs::Dir};
use std::{io, path::PathBuf};
pub fn run(ps: &[PathBuf]) -> io::Result<()> {
    let mut it = ps.iter();
    while let Some(p) = it.next() { let _d = Dir::open_ambient_dir(p, ambient_authority())?; }
    Ok(())
}"###, Some("open:")),
        ("열기 구조(직접): 클로저 안에서 open_ambient_dir", r###"use cap_std::{ambient_authority, fs::Dir};
use std::path::PathBuf;
pub fn run(ps: &[PathBuf]) { let _all: Vec<_> = ps.iter().map(|p| Dir::open_ambient_dir(p, ambient_authority())).collect(); }"###, Some("open:")),
        // ---- 나쁜 것: R5a 순서 위반 (권한 설정 성공 → 첫 쓰기 → 게시)
        ("임시 파일 권한: 쓴 뒤에 chmod", r###"use cap_std::fs::{Dir, Permissions};
use cap_tempfile::TempFile;
use std::io::{self, Write};
pub fn publish(dir: &Dir, bytes: &[u8]) -> io::Result<()> {
    let mut temp = TempFile::new(dir)?;
    temp.write_all(bytes)?;
    temp.as_file().set_permissions(Permissions::from_mode(0o600))?;
    temp.replace("manifest.json")?;
    Ok(())
}"###, Some("perm:")),
        ("임시 파일 권한: let _ = 로 결과 무시", r###"use cap_std::fs::{Dir, Permissions};
use cap_tempfile::TempFile;
use std::io::{self, Write};
pub fn publish(dir: &Dir, bytes: &[u8]) -> io::Result<()> {
    let mut temp = TempFile::new(dir)?;
    let _ = temp.as_file().set_permissions(Permissions::from_mode(0o600));
    temp.write_all(bytes)?;
    temp.replace("manifest.json")?;
    Ok(())
}"###, Some("perm:")),
        ("임시 파일 권한: .ok() 로 결과 삼킴", r###"use cap_std::fs::{Dir, Permissions};
use cap_tempfile::TempFile;
use std::io::{self, Write};
pub fn publish(dir: &Dir, bytes: &[u8]) -> io::Result<()> {
    let mut temp = TempFile::new(dir)?;
    temp.as_file().set_permissions(Permissions::from_mode(0o600)).ok();
    temp.write_all(bytes)?;
    temp.replace("manifest.json")?;
    Ok(())
}"###, Some("perm:")),
        ("임시 파일 권한: unwrap_or 로 결과 삼킴", r###"use cap_std::fs::{Dir, Permissions};
use cap_tempfile::TempFile;
use std::io::{self, Write};
pub fn publish(dir: &Dir, bytes: &[u8]) -> io::Result<()> {
    let mut temp = TempFile::new(dir)?;
    temp.as_file().set_permissions(Permissions::from_mode(0o600)).unwrap_or(());
    temp.write_all(bytes)?;
    temp.replace("manifest.json")?;
    Ok(())
}"###, Some("perm:")),
        ("임시 파일 권한: set_permissions 없음", r###"use cap_std::fs::Dir;
use cap_tempfile::TempFile;
use std::io::{self, Write};
pub fn publish(dir: &Dir, bytes: &[u8]) -> io::Result<()> {
    let mut temp = TempFile::new(dir)?;
    temp.write_all(bytes)?;
    temp.replace("manifest.json")?;
    Ok(())
}"###, Some("perm:")),
        ("임시 파일 권한: 모드가 0o600 이 아님", r###"use cap_std::fs::{Dir, Permissions};
use cap_tempfile::TempFile;
use std::io::{self, Write};
pub fn publish(dir: &Dir, bytes: &[u8]) -> io::Result<()> {
    let mut temp = TempFile::new(dir)?;
    temp.as_file().set_permissions(Permissions::from_mode(0o644))?;
    temp.write_all(bytes)?;
    temp.replace("manifest.json")?;
    Ok(())
}"###, Some("perm:")),
        // ---- 좋은 것
        ("좋은 것: cap_std 메서드", r###"use cap_std::fs::{Dir, OpenOptions};
fn f(dir: &Dir) -> bool {
    dir.symlink_metadata("a").is_ok() && dir.read_dir(".").is_ok() && dir.rename("a", dir, "b").is_ok()
}"###, None),
        ("좋은 것: 허용한 std 하위 경로", r###"use std::{collections::BTreeMap, io::{self, Write}, path::{Component, Path, PathBuf}};
fn f(m: &mut BTreeMap<String, u8>, w: &mut dyn Write) -> io::Result<()> { m.clear(); w.flush() }"###, None),
        ("좋은 것: 주석·문자열 안의 std::fs", r###"// std::fs::read(p)
/* use std::fs; */
fn f() {
    let _s = "std::fs::read(p)";
    let _t = r##"fs::write("##;
}"###, None),
        ("좋은 것: 메타데이터의 is_dir", r###"use cap_std::fs::Metadata;
fn f(meta: &Metadata) -> bool { meta.is_dir() && meta.is_file() }"###, None),
        ("좋은 것: 공개 함수 둘이 각자 한 번 opener 를 부름", r###"use cap_std::{ambient_authority, fs::Dir};
use std::{io, path::Path};
fn open(p: &Path) -> io::Result<Dir> { Dir::open_ambient_dir(p, ambient_authority()) }
pub fn a(p: &Path) -> io::Result<()> { let _d = open(p)?; Ok(()) }
pub fn b(p: &Path) -> io::Result<()> { let _d = open(p)?; Ok(()) }"###, None),
        ("좋은 것: 공개 함수가 직접 한 번 엶", r###"use cap_std::{ambient_authority, fs::Dir};
use std::{io, path::Path};
pub fn snapshot(p: &Path) -> io::Result<()> { let _d = Dir::open_ambient_dir(p, ambient_authority())?; Ok(()) }"###, None),
        ("좋은 것: 속성·원시 타입 경로", r###"#[allow(clippy::needless_return)]
#[cfg(unix)]
fn f() -> u64 {
    let a = u64::MAX;
    let _s: Vec<String> = ["a"].iter().map(str::to_owned).collect::<Vec<_>>();
    a
}"###, None),
        // ---- 좋은 것 (대조): 허용 목록 안의 받는 식 · 인자 있는 Dir 메서드
        ("좋은 것: 메타데이터·파일 핸들·인자 있는 Dir 메서드", r###"use cap_std::fs::{Dir, File, Metadata};
use std::io;
fn f(meta: &Metadata, dir: &Dir, file: &File) -> io::Result<bool> {
    let size = file.metadata()?.len();
    let a = dir.metadata("a")?.is_dir();
    let b = dir.read_dir(".").is_ok();
    Ok(meta.is_dir() && a && b && size > 0)
}"###, None),
        ("좋은 것: 파일 종류 호출 결과의 is_dir", r###"use cap_std::fs::DirEntry;
use std::io;
fn f(entry: &DirEntry) -> io::Result<bool> { Ok(entry.file_type()?.is_dir() || entry.file_type()?.is_symlink()) }"###, None),
        ("좋은 것: as_file().set_permissions(0o600)? → write_all → replace", r###"use cap_std::fs::{Dir, Permissions};
use cap_tempfile::TempFile;
use std::io::{self, Write};
pub fn publish(dir: &Dir, bytes: &[u8]) -> io::Result<()> {
    let mut temp = TempFile::new(dir)?;
    temp.as_file().set_permissions(Permissions::from_mode(0o600))?;
    temp.write_all(bytes)?;
    temp.replace("manifest.json")?;
    Ok(())
}"###, None),
        ("좋은 것: as_file_mut().set_permissions(..).map_err(..)? 가 첫 쓰기보다 앞", r###"use cap_std::fs::{Dir, Permissions};
use cap_tempfile::TempFile;
use std::io::{self, Write};
pub fn publish(dir: &Dir, bytes: &[u8]) -> io::Result<()> {
    let mut temp = TempFile::new(dir)?;
    temp.as_file_mut().set_permissions(Permissions::from_mode(0o600)).map_err(io::Error::from)?;
    temp.write_all(bytes)?;
    temp.replace("manifest.json")?;
    Ok(())
}"###, None),
        ("좋은 것: if !(..) 와 != 는 매크로가 아님", r###"fn f(a: u8, b: u8) -> bool { if !(a == b) && a != b { return !(a > b); } false }"###, None),
    ];
    let mut problems = Vec::new();
    for (idx, (name, src, want)) in cases.iter().enumerate() {
        let found = check_source(src);
        // 회귀: 단일 `backup.rs` 로 `check_module` 에 넣어도 결과가 같아야 한다.
        let as_module = check_module(&[("backup.rs", src)]);
        if as_module != found {
            problems.push(format!("[{idx}] {name}: 단일 backup.rs 의 check_module 결과가 check_source 와 다르다: {as_module:?} vs {found:?}"));
        }
        match want {
            Some(tag) => {
                if !found.iter().any(|v| v.starts_with(*tag)) {
                    problems.push(format!("[{idx}] {name}: 나쁜 소스인데 `{tag}` 위반이 안 걸렸다 (걸린 것: {found:?})"));
                }
            }
            None => {
                if !found.is_empty() {
                    problems.push(format!("[{idx}] {name}: 좋은 소스인데 걸렸다: {found:?}"));
                }
            }
        }
    }
    problems.extend(module_shape_problems());
    assert!(problems.is_empty(), "{problems:#?}");
}

/// 모듈 형태 모음(`check_module`, 순수 함수): 이름 · 가짜 파일 모음(`src` 기준 상대 이름, 원문) · 반드시 걸려야 하는 종류 표지들(비어 있으면 위반이 하나도 없어야 한다).
/// 파일 이름은 `backup.rs` · `backup/mod.rs` · `backup/<이름>.rs`. 반환값은 어긋난 곳의 설명 목록.
fn module_shape_problems() -> Vec<String> {
    // 반복되는 조각.
    const OPENER_FILE: &str = r###"use cap_std::{ambient_authority, fs::Dir};
use std::{io, path::Path};
pub(super) fn opener(p: &Path) -> io::Result<Dir> { Dir::open_ambient_dir(p, ambient_authority()) }"###;
    const PLAIN_FILE: &str = r###"use std::collections::BTreeMap;
pub fn load() -> BTreeMap<String, u8> { BTreeMap::new() }"###;
    const OPEN_A: &str = r###"use cap_std::{ambient_authority, fs::Dir};
use std::{io, path::Path};
pub fn a(p: &Path) -> io::Result<Dir> { Dir::open_ambient_dir(p, ambient_authority()) }"###;
    const OPEN_B: &str = r###"use cap_std::{ambient_authority, fs::Dir};
use std::{io, path::Path};
pub fn b(p: &Path) -> io::Result<Dir> { Dir::open_ambient_dir(p, ambient_authority()) }"###;
    const CALL_IN_FOR: &str = r###"mod fsops;
use std::{io, path::PathBuf};
pub fn restore(ps: &[PathBuf]) -> io::Result<()> { for p in ps { let _d = fsops::opener(p)?; } Ok(()) }"###;
    const CALL_IN_CLOSURE: &str = r###"mod fsops;
use std::path::PathBuf;
pub fn restore(ps: &[PathBuf]) { let _all: Vec<_> = ps.iter().map(|p| fsops::opener(p)).collect(); }"###;
    const CALL_TWICE: &str = r###"mod fsops;
use std::{io, path::Path};
pub fn restore(p: &Path) -> io::Result<()> { let _a = fsops::opener(p)?; let _b = fsops::opener(p)?; Ok(()) }"###;
    const CALL_ONCE: &str = r###"mod fsops;
use std::{io, path::Path};
pub fn restore(p: &Path) -> io::Result<()> { let _d = fsops::opener(p)?; Ok(()) }"###;
    const WRITE_THEN_CHMOD: &str = r###"use cap_std::fs::{Dir, Permissions};
use cap_tempfile::TempFile;
use std::io::{self, Write};
pub fn publish(dir: &Dir, bytes: &[u8]) -> io::Result<()> {
    let mut temp = TempFile::new(dir)?;
    temp.write_all(bytes)?;
    temp.as_file().set_permissions(Permissions::from_mode(0o600))?;
    temp.replace("manifest.json")?;
    Ok(())
}"###;
    const MACRO_WRITE_THEN_CHMOD: &str = r###"use cap_std::fs::{Dir, Permissions};
use cap_tempfile::TempFile;
use std::io::{self, Write};
pub fn publish(dir: &Dir) -> io::Result<()> {
    let mut temp = TempFile::new(dir)?;
    write!(temp, "{}", 1)?;
    temp.as_file().set_permissions(Permissions::from_mode(0o600))?;
    temp.replace("manifest.json")?;
    Ok(())
}"###;
    const CHMOD_THEN_WRITE: &str = r###"use cap_std::fs::{Dir, Permissions};
use cap_tempfile::TempFile;
use std::io::{self, Write};
pub fn publish(dir: &Dir, bytes: &[u8]) -> io::Result<()> {
    let mut temp = TempFile::new(dir)?;
    temp.as_file().set_permissions(Permissions::from_mode(0o600))?;
    temp.write_all(bytes)?;
    temp.replace("manifest.json")?;
    Ok(())
}"###;

    // (이름, 파일 모음, 반드시 걸려야 하는 표지들 — 비면 좋은 모음)
    type BoundaryCase<'a> = (&'a str, Vec<(&'a str, &'a str)>, Vec<&'a str>);
    let cases: Vec<BoundaryCase<'_>> = vec![
        // ---- 나쁜 것 (가) 인라인 mod
        ("(가) 인라인 mod: 루트의 mod x { }", vec![("backup/mod.rs", "mod x { pub fn f() {} }")], vec!["forbidden:"]),
        ("(가) 인라인 mod: 형제의 pub mod helper { }", vec![("backup/mod.rs", "mod fsops;"), ("backup/fsops.rs", "pub mod helper { pub fn w() {} }")], vec!["forbidden:"]),
        // ---- (나) 파일이 없는 mod 선언
        ("(나) 없는 모듈 파일: mod missing;", vec![("backup/mod.rs", "mod missing;")], vec!["module:"]),
        ("(나) 없는 모듈 파일: pub(crate) mod gone; (다른 형제는 있음)", vec![("backup/mod.rs", "mod fsops;\npub(crate) mod gone;"), ("backup/fsops.rs", PLAIN_FILE)], vec!["module:"]),
        // ---- (다) 형제의 crate::host · crate::util
        ("(다) 형제의 use crate::host::x;", vec![("backup/mod.rs", "mod fsops;"), ("backup/fsops.rs", "use crate::host::x;")], vec!["use:"]),
        ("(다) 형제의 use crate::{host::x};", vec![("backup/mod.rs", "mod fsops;"), ("backup/fsops.rs", "use crate::{host::x};")], vec!["use:"]),
        ("(다) 형제의 본문 crate::util::read(p)", vec![("backup/mod.rs", "mod fsops;"), ("backup/fsops.rs", "pub fn f(p: u8) { crate::util::read(p); }")], vec!["path:"]),
        ("(다) 루트의 본문 crate::host::write(p)", vec![("backup/mod.rs", "pub fn f(p: u8) { crate::host::write(p); }")], vec!["path:"]),
        // ---- (라) super::super
        ("(라) 형제의 use super::super::x;", vec![("backup/mod.rs", "mod fsops;"), ("backup/fsops.rs", "use super::super::x;")], vec!["use:"]),
        ("(라) 형제의 본문 super::super::x::f()", vec![("backup/mod.rs", "mod fsops;"), ("backup/fsops.rs", "pub fn g() { super::super::x::f(); }")], vec!["path:"]),
        // ---- (마) 루트의 super
        ("(마) 루트의 use super::x;", vec![("backup/mod.rs", "use super::x;")], vec!["use:"]),
        ("(마) 루트의 본문 super::x::f()", vec![("backup/mod.rs", "pub fn restore() { super::x::f(); }")], vec!["path:"]),
        // ---- (바) 형제에 숨은 std::fs
        ("(바) 형제의 std::fs::read(p)", vec![("backup/mod.rs", "mod fsops;"), ("backup/fsops.rs", "pub fn f(p: &Path) { let _ = std::fs::read(p); }")], vec!["path:", "ambient:"]),
        ("(바) 형제의 use std::{fs as io_fs}", vec![("backup/mod.rs", "mod fsops;"), ("backup/fsops.rs", "use std::{fs as io_fs};\npub fn f(p: &Path) { let _ = io_fs::read(p); }")], vec!["use:"]),
        ("(바) 형제의 공백으로 쪼갠 std :: fs :: write", vec![("backup/mod.rs", "mod fsops;"), ("backup/fsops.rs", "pub fn f(p: &Path) { let _ = std\n    ::fs\n    ::write(p, b); }")], vec!["path:"]),
        // ---- (사) 고아 파일
        ("(사) 고아: 어디서도 선언되지 않은 형제", vec![("backup/mod.rs", "mod fsops;"), ("backup/fsops.rs", PLAIN_FILE), ("backup/extra.rs", PLAIN_FILE)], vec!["module:"]),
        ("(사) 고아: 루트(mod.rs)가 없는 형제들", vec![("backup/fsops.rs", PLAIN_FILE)], vec!["module:"]),
        // ---- (아) 하위 폴더
        ("(아) 하위 폴더: backup/sub/x.rs", vec![("backup/mod.rs", "mod sub;"), ("backup/sub/x.rs", PLAIN_FILE)], vec!["module:"]),
        ("(아) 하위 폴더: sub/x.rs (모듈 밖 이름)", vec![("backup/mod.rs", "mod fsops;"), ("backup/fsops.rs", PLAIN_FILE), ("sub/x.rs", PLAIN_FILE)], vec!["module:"]),
        // ---- (자) open_ambient_dir 가 두 파일에 한 번씩 → 아래 `two_opens` 에서 따로 본다(open: 과 escape: 둘 다)
        // ---- (차) 다른 파일의 opener 를 반복문·클로저·두 번 부름
        ("(차) 반복문 안에서 fsops::opener(p)", vec![("backup/mod.rs", CALL_IN_FOR), ("backup/fsops.rs", OPENER_FILE)], vec!["open:"]),
        ("(차) 클로저 안에서 fsops::opener(p)", vec![("backup/mod.rs", CALL_IN_CLOSURE), ("backup/fsops.rs", OPENER_FILE)], vec!["open:"]),
        ("(차) 한 공개 함수가 fsops::opener(p) 를 두 번", vec![("backup/mod.rs", CALL_TWICE), ("backup/fsops.rs", OPENER_FILE)], vec!["open:"]),
        // ---- (카) 형제에서 쓴 뒤 chmod
        ("(카) 형제: write_all 뒤 set_permissions", vec![("backup/mod.rs", "mod fsops;"), ("backup/fsops.rs", WRITE_THEN_CHMOD)], vec!["perm:"]),
        ("(카) 형제: write! 뒤 set_permissions", vec![("backup/mod.rs", "mod fsops;"), ("backup/fsops.rs", MACRO_WRITE_THEN_CHMOD)], vec!["perm:"]),
        // ---- (타) backup.rs 와 backup/mod.rs 동시 존재
        ("(타) backup.rs 와 backup/mod.rs", vec![("backup.rs", PLAIN_FILE), ("backup/mod.rs", PLAIN_FILE)], vec!["module:"]),
        ("(타) backup.rs 와 backup/mod.rs 와 형제", vec![("backup.rs", "mod fsops;"), ("backup/mod.rs", "mod fsops;"), ("backup/fsops.rs", PLAIN_FILE)], vec!["module:"]),
        // ---- 좋은 것
        (
            "좋은 모듈: mod.rs(mod 둘 + fsops::opener 한 번) · fsops.rs(use super::·use crate::backup::· 홈 한 번) · manifest.rs(serde_json·sha2·std::collections)",
            vec![
                ("backup/mod.rs", "mod manifest;\nmod fsops;\nuse std::{io, path::Path};\npub fn restore(p: &Path) -> io::Result<()> {\n    let _d = fsops::opener(p)?;\n    let _m: Vec<manifest::Entry> = Vec::new();\n    let _l = manifest::load();\n    Ok(())\n}"),
                (
                    "backup/fsops.rs",
                    "use super::manifest::Entry;\nuse crate::backup::manifest::Entry as Wire;\nuse cap_std::{ambient_authority, fs::Dir};\nuse std::{io, path::Path};\npub(super) fn opener(p: &Path) -> io::Result<Dir> { Dir::open_ambient_dir(p, ambient_authority()) }\npub(super) fn count(e: &[Entry], w: &[Wire]) -> usize { e.len() + w.len() }",
                ),
                (
                    "backup/manifest.rs",
                    "use serde_json::Value;\nuse sha2::{Digest, Sha256};\nuse std::collections::BTreeMap;\npub struct Entry { pub name: String }\npub fn load() -> BTreeMap<String, Value> { BTreeMap::new() }",
                ),
            ],
            vec![],
        ),
        (
            "좋은 모듈: pub mod · pub(crate) mod · self::fsops::opener · use super::* · 임시 파일 권한 순서",
            vec![
                ("backup/mod.rs", "pub mod manifest;\npub(crate) mod fsops;\nuse std::{io, path::Path};\npub fn restore(p: &Path) -> io::Result<()> {\n    let _d = self::fsops::opener(p)?;\n    Ok(())\n}"),
                ("backup/fsops.rs", "use super::*;\nuse cap_std::{ambient_authority, fs::{Dir, Permissions}};\nuse cap_tempfile::TempFile;\nuse std::io::{self, Write};\npub(super) fn opener(p: &Path) -> io::Result<Dir> { Dir::open_ambient_dir(p, ambient_authority()) }\npub(super) fn publish(dir: &Dir, bytes: &[u8]) -> io::Result<()> {\n    let mut temp = TempFile::new(dir)?;\n    temp.as_file().set_permissions(Permissions::from_mode(0o600))?;\n    temp.write_all(bytes)?;\n    temp.replace(\"manifest.json\")?;\n    Ok(())\n}"),
                ("backup/manifest.rs", "use serde_json::Value;\npub fn parse(s: &str) -> Option<Value> { serde_json::from_str(s).ok() }"),
            ],
            vec![],
        ),
        ("좋은 모듈: 단일 backup.rs(기존 좋은 소스 그대로)", vec![("backup.rs", CHMOD_THEN_WRITE)], vec![]),
        ("좋은 모듈: 단일 backup.rs(공개 함수가 직접 한 번 엶)", vec![("backup.rs", OPEN_A)], vec![]),
        ("좋은 모듈: opener 를 한 번만 부르는 공개 함수(CALL_ONCE)", vec![("backup/mod.rs", CALL_ONCE), ("backup/fsops.rs", OPENER_FILE)], vec![]),
    ];
    let mut problems = Vec::new();
    for (idx, (name, files, want)) in cases.iter().enumerate() {
        let found = check_module(files);
        if want.is_empty() {
            if !found.is_empty() {
                problems.push(format!("[모듈 {idx}] {name}: 좋은 모듈인데 걸렸다: {found:?}"));
            }
        } else {
            for tag in want {
                if !found.iter().any(|v| v.starts_with(*tag)) {
                    problems.push(format!("[모듈 {idx}] {name}: 나쁜 모듈인데 `{tag}` 위반이 안 걸렸다 (걸린 것: {found:?})"));
                }
            }
        }
    }
    // (자) 홈 열기가 두 파일에 한 번씩: open: 과 escape:(ambient_authority 가 합쳐 둘) 둘 다 걸려야 한다. 철자 둘.
    let two_opens: Vec<(&str, Vec<(&str, &str)>)> = vec![
        ("(자) 홈 열기: mod.rs 와 형제에 한 번씩", vec![("backup/mod.rs", OPEN_B), ("backup/fsops.rs", OPEN_A)]),
        ("(자) 홈 열기: 형제 둘에 한 번씩", vec![("backup/mod.rs", "mod fsops;\nmod manifest;"), ("backup/fsops.rs", OPEN_A), ("backup/manifest.rs", OPEN_B)]),
    ];
    for (name, files) in &two_opens {
        // mod.rs 에 선언이 없는 첫 철자는 `module:`(고아)도 걸리지만 여기서 보는 것은 open:·escape: 이다.
        let found = check_module(files);
        for tag in ["open:", "escape:"] {
            if !found.iter().any(|v| v.starts_with(tag)) {
                problems.push(format!("[모듈] {name}: `{tag}` 위반이 안 걸렸다 (걸린 것: {found:?})"));
            }
        }
    }
    problems
}
