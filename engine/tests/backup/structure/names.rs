//! `use` 와 경로가 허용 목록 안의 이름만 쓰는지 본다.
use super::*;

// ---------------------------------------------------------------- (2) `use` 해석기

/// 정규화한 소스의 모든 `use` 문의 (키워드 시작, `;` 위치). `pub use`·함수 안의 `use` 도 센다.
pub(super) fn use_spans(norm: &str) -> Vec<(usize, usize)> {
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

pub(super) fn join_path(prefix: &str, rest: &str) -> String {
    if prefix.is_empty() {
        rest.to_owned()
    } else if rest.is_empty() {
        prefix.to_owned()
    } else {
        format!("{prefix}::{rest}")
    }
}

/// 중괄호 밖(깊이 0)의 쉼표로 나눈다.
pub(super) fn split_top_level(s: &str) -> Vec<&str> {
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
pub(super) fn expand_use(tree: &str, prefix: &str, out: &mut Vec<(String, Option<String>)>) {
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
pub(super) fn use_paths(norm: &str, spans: &[(usize, usize)]) -> Vec<(String, Option<String>)> {
    let mut out = Vec::new();
    for &(at, end) in spans {
        expand_use(norm[at + 3..end].trim(), "", &mut out);
    }
    out
}

// ---------------------------------------------------------------- (3) 외부 이름 허용 목록

/// `std`(`core`·`alloc`) 아래 허용 하위 경로. 그 밖(`fs`·`env`·`os`·`process`·`net`·`thread` …)은 금지.
pub(super) const STD_ALLOWED: &[&str] = &[
    "collections", "io", "path", "fmt", "str", "string", "vec", "time", "error", "result", "option", "convert", "ops", "cmp", "mem", "iter", "borrow", "hash", "num", "char", "ffi", "marker", "default", "boxed",
    "rc", "sync", "cell", "slice", "array", "any", "clone",
];
/// `std::io` 안에서 허용하는 이름(그 밖은 걸러 사람에게 보이게 한다).
pub(super) const IO_ALLOWED: &[&str] = &["Error", "ErrorKind", "Read", "Write", "Result", "Seek", "SeekFrom", "BufRead", "Cursor", "self"];
/// 파일 시스템을 만지지 않는 외부 크레이트. (계약 지시문은 `cap_std`·`cap_tempfile`·`serde_json`·`sha2` 넷을 들었지만, 백업 id 의 시각 글자(`NNNNNNNN-YYYYMMDDTHHMMSSZ`)를 만드는
/// 후보의 `chrono::Utc::now()` 가 같은 모양으로 계속 필요하므로 `chrono` 를 더했다 — 문서와 코드가 다른 곳으로 최종 보고에 적는다.)
pub(super) const EXTERNAL_CRATES: &[&str] = &["cap_std", "cap_tempfile", "serde_json", "sha2", "chrono"];
pub(super) const PRIMITIVES: &[&str] = &["u8", "u16", "u32", "u64", "u128", "usize", "i8", "i16", "i32", "i64", "i128", "isize", "f32", "f64", "bool", "char", "str"];

pub(super) fn std_segs_violation(segs: &[&str]) -> Option<String> {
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
pub(super) struct ModCtx {
    /// 루트(`mod.rs`)에서 `mod <이름>;` 으로 선언된 하위 모듈 이름들(본문 경로의 첫 성분으로 허용).
    pub(super) declared: BTreeSet<String>,
    /// 이 파일이 루트(`backup/mod.rs`·`backup.rs`)인가. 아니면 `backup/` 바로 아래 형제 파일이다.
    pub(super) is_root: bool,
}

/// `crate::`·`super::` 로 시작하는 경로의 판정. 하위 모듈 구조가 없으면(`ctx` 가 `None`) 둘 다 금지.
/// 구조가 있으면: `crate::backup::…`(모듈 안쪽) 허용, 그 밖의 `crate::…`(`crate::host`·`crate::util`) 금지,
/// `super::` 는 루트가 아닌 형제 파일에서 한 단계만(그 `super` 는 backup 모듈 자신) 허용하고 `super::super` 와 루트의 `super::` 는 금지.
pub(super) fn crate_super_violation(segs: &[&str], ctx: Option<&ModCtx>) -> Option<String> {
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
pub(super) fn use_violation(full: &str, ctx: Option<&ModCtx>) -> Option<String> {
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
pub(super) fn body_path_violations(body: &str, imported: &BTreeSet<String>, ctx: Option<&ModCtx>) -> Vec<String> {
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
pub(super) fn attr_spans(norm: &str) -> Vec<(usize, usize)> {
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
pub(super) fn forbidden_constructs_with(norm: &str, allow_decl: bool) -> (Vec<String>, Vec<String>) {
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

pub(super) const ESCAPE_NAMES: &[&str] = &[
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

pub(super) fn escape_violations(norm: &str, literals: &str) -> Vec<String> {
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
pub(super) fn authority_violations(norm: &str) -> Vec<String> {
    let authority = find_all(norm, "ambient_authority(").len();
    if authority > 1 {
        return vec![format!("escape: ambient_authority() 가 {authority}번 있다(모듈 전체에서 한 번만 허용)")];
    }
    Vec::new()
}
