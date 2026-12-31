//! 경로 메서드·매크로·FFI·임시 파일 공개 순서를 본다.
use super::*;

// ---------------------------------------------------------------- (7) 경로의 주변 권한 메서드 허용 목록 · 매크로 · FFI · 임시 파일 권한 순서

/// 경로(`Path`/`PathBuf`)에 붙이면 주변 권한으로 파일 시스템에 닿는 메서드들. `Dir` 의 같은 이름 메서드는 경로 인자를 받으므로 인자 없는 호출만 본다.
pub(super) const AMBIENT_METHODS: &[&str] = &["exists", "try_exists", "is_dir", "is_file", "is_symlink", "metadata", "symlink_metadata", "read_dir", "read_link", "canonicalize"];
/// 파일 종류·메타데이터에 붙는 메서드와, 그 받는 식으로 허용하는 이름(변수) · 호출 결과.
pub(super) const KIND_METHODS: &[&str] = &["is_dir", "is_file", "is_symlink"];
pub(super) const KIND_NAMES: &[&str] = &["meta", "md", "m", "ft", "file_type", "kind", "metadata"];
pub(super) const KIND_CALLS: &[&str] = &["file_type", "metadata"];
/// `.metadata()` 의 받는 식으로 허용하는 파일 핸들 이름 · 호출 결과(`temp.as_file().metadata()`).
pub(super) const HANDLE_NAMES: &[&str] = &["file", "f", "fh", "handle", "temp", "tmp"];
pub(super) const HANDLE_CALLS: &[&str] = &["as_file", "as_file_mut"];

/// 이름 `name` 의 `word` 앞에 `.` 이 있고 뒤에 `(` 가 오는 호출의 (점 위치, 여는 괄호 위치). 점·괄호 사이 공백은 건너뛴다.
pub(super) fn method_calls(norm: &str, name: &str) -> Vec<(usize, usize)> {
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
pub(super) fn receiver_of(norm: &str, dot: usize) -> (String, bool) {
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

pub(super) fn allowed_receiver(name: &str, called: bool, names: &[&str], calls: &[&str]) -> bool {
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
pub(super) fn ambient_method_violations(norm: &str) -> Vec<String> {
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
pub(super) const BANNED_MACROS: &[&str] = &["include", "include_str", "include_bytes", "env", "option_env", "asm", "global_asm", "concat_idents"];

pub(super) fn macro_violations(norm: &str) -> Vec<String> {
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
pub(super) fn ffi_violations(norm: &str) -> Vec<String> {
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
pub(super) fn result_propagated(b: &[u8], close: usize) -> bool {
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
pub(super) const WRITE_WORDS: &[&str] = &["write_all", "write_fmt", "flush", "to_writer", "to_writer_pretty"];
/// `.set_permissions(..)` 의 받는 식으로 허용하는 핸들(호출 결과는 `HANDLE_CALLS`).
pub(super) const PERM_HANDLES: &[&str] = &["file", "f", "fh", "handle"];

/// R5a 순서 "권한 설정 성공 → 첫 쓰기 → 게시": 각 `TempFile::new*(` 마다 같은 함수 본문 안 첫 단일 인자 `.replace(` 앞까지의 구간에서
/// ① `as_file()` 핸들의 `set_permissions(..0o600..)` 가 있고 ② 그 결과가 전파되고(`?`·`.expect(`·`.unwrap(`·`.map_err(..)?`) ③ 쓰기 토큰의 첫 등장이 그 호출보다 뒤여야 한다.
pub(super) fn temp_publish_violations(norm: &str) -> Vec<String> {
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
