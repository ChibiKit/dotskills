//! 홈을 한 번만 여는지 호출 구조로 본다.
use super::*;

// ---------------------------------------------------------------- (5) "한 번 연다" 를 호출 구조로

pub(super) struct FnBody {
    pub(super) name: String,
    pub(super) is_pub: bool,
    /// 본문 `{` 의 위치.
    pub(super) start: usize,
    /// 짝이 맞는 `}` 의 위치.
    pub(super) end: usize,
}

/// 소스를 함수 본문으로 쪼갠다(`impl` 안 메서드 포함). 본문이 없는 선언(`;` 로 끝남)은 건너뛴다.
/// 공개 여부는 앞 항목의 끝(`;`·`}`·`{`) 뒤부터 `fn` 앞까지에 단어 `pub` 이 있는지로 본다(`pub(crate)` 도 공개로 센다).
pub(super) fn fn_bodies(norm: &str) -> Vec<FnBody> {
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
pub(super) fn innermost(bodies: &[FnBody], pos: usize) -> Option<usize> {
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
pub(super) fn closure_spans(norm: &str, from: usize, to: usize) -> Vec<(usize, usize)> {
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
pub(super) fn inside_loop_or_closure(norm: &str, body: &FnBody, pos: usize) -> Option<&'static str> {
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

pub(super) fn is_definition(norm: &str, at: usize) -> bool {
    let t = norm[..at].trim_end();
    ends_with_word(t, "fn")
}

/// ① `open_ambient_dir(` 이 든 함수(그 본문)는 정확히 하나 — 그 이름을 `opener` 라 한다.
/// ② `opener` 를 부르는 모든 곳은 `pub fn` 본문 안이고, 본문 하나에서 최대 한 번이며, `for`·`while`·`loop` 블록이나 클로저 안이 아니다.
/// ③ `opener` 가 `pub fn` 이고 본문에서 `open_ambient_dir(` 만 부르는 구현(공개 함수가 직접 한 번 여는 구현)도 허용 — 이때 ② 는 그 안에서 `opener` 자신을 다시 부르지 않음만 본다.
pub(super) fn open_structure(norm: &str) -> Vec<String> {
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
pub(super) fn aux_ambient(src: &str) -> Vec<String> {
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
pub(super) fn aux_hand_rolled(src: &str) -> Vec<String> {
    const BANNED: &[&str] = &["store_link", "canonical_home", "starts_with(&canonical", "fn exists(", "fs::symlink_metadata("];
    let mut found = Vec::new();
    for needle in BANNED {
        for at in find_all(src, needle) {
            found.push(format!("hand: {needle} (줄 {})", line_of(src, at)));
        }
    }
    found
}
