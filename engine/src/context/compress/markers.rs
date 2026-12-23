//! 로그/테스트 출력의 오류 앵커와 스택트레이스 프레임 판별.

use regex::Regex;
use std::sync::OnceLock;

/// 소문자 변환 후 부분 문자열로 찾는 오류/경고 키워드.
const ERROR_KEYWORDS: &[&str] = &[
    "error",
    "failed",
    "fatal",
    "panic",
    "exception",
    "traceback",
    "assertionerror",
    "segfault",
    "오류",
    "실패",
];

fn exit_code_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"exit code [1-9]").expect("exit code regex"))
}

fn ts_error_re() -> &'static Regex {
    // TypeScript 진단: `TS2322:` 등
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"\bTS[0-9]+:").expect("ts error regex"))
}

/// 이 줄이 핵심 오류/경고 앵커인가.
pub fn is_error_anchor(line: &str) -> bool {
    let low = line.to_ascii_lowercase();
    if ERROR_KEYWORDS.iter().any(|k| low.contains(k)) {
        return true;
    }
    exit_code_re().is_match(line) || ts_error_re().is_match(line)
}

/// 이 앵커가 스택트레이스/패닉 블록을 여는가(뒤따르는 프레임을 더 보존해야 함).
pub fn opens_stack_block(line: &str) -> bool {
    let low = line.to_ascii_lowercase();
    low.contains("traceback")
        || low.contains("panicked")
        || low.contains("stack backtrace")
        || low.contains("stack trace")
}

/// 이 줄이 스택트레이스 프레임/연속 문맥으로 보이는가.
pub fn is_stack_frame(line: &str) -> bool {
    if line.trim().is_empty() {
        return false;
    }
    // 들여쓰기된 연속 줄
    if line.starts_with(' ') || line.starts_with('\t') {
        return true;
    }
    let t = line.trim_start();
    t.starts_with("at ")
        || t.starts_with("File \"")
        || t.starts_with("--> ")
        || t.starts_with("| ")
        || t.starts_with("= ")
        || t.starts_with("note:")
        || t.starts_with("caused by")
        || t.starts_with("Caused by")
}
