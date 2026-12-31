//! JS 훅과 글자 하나까지 같은 답을 내기 위한 글 다루기. 공백의 뜻과 길이 세는 법을 JS 에 맞춘다.
use sha2::{Digest, Sha256};

/// 정규식 안에서 쓰는 JS `\s`. Rust 의 `\s` 는 U+0085 를 넣고 U+FEFF 를 뺀다.
pub const SPACE: &str = r"[\t-\r \x{a0}\x{1680}\x{2000}-\x{200a}\x{2028}\x{2029}\x{202f}\x{205f}\x{3000}\x{feff}]";

pub fn is_space(c: char) -> bool {
    matches!(c, '\t'..='\r' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'..='\u{200a}'
        | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}')
}

pub fn trim(text: &str) -> &str {
    text.trim_matches(is_space)
}

/// 이어진 공백을 하나로.
pub fn collapse(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut spaced = false;
    for c in text.chars() {
        let space = is_space(c);
        if !space {
            out.push(c);
        } else if !spaced {
            out.push(' ');
        }
        spaced = space;
    }
    out
}

pub fn one_line(text: &str) -> String {
    trim(&collapse(text)).to_owned()
}

/// 한 줄로 만들어 `limit` 글자까지.
pub fn shorten(text: &str, limit: usize) -> String {
    let line = one_line(text);
    if line.chars().count() <= limit {
        return line;
    }
    line.chars().take(limit.saturating_sub(1)).chain(['…']).collect()
}

/// UTF-16 으로 센 자리를 바이트 자리로. 글자 가운데면 그 앞이다.
pub fn utf16_index(text: &str, units: usize) -> usize {
    let mut seen = 0;
    for (at, c) in text.char_indices() {
        seen += c.len_utf16();
        if seen > units {
            return at;
        }
    }
    text.len()
}

pub fn hash(text: &str, length: usize) -> String {
    let mut hex: String = Sha256::digest(text).iter().map(|b| format!("{b:02x}")).collect();
    hex.truncate(length);
    hex
}

/// 빈 글을 빼고 빈 줄로 잇는다.
pub fn join(blocks: &[&str]) -> String {
    let shown: Vec<_> = blocks.iter().copied().filter(|b| !trim(b).is_empty()).collect();
    shown.join("\n\n")
}
