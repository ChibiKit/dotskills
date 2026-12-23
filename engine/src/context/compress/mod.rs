//! context-mode 압축 파이프라인.
//!
//! 콘텐츠를 자동 판별해 전용 압축기로 보낸다:
//! - JSON/JSONL 대형 배열 → [`json`] SmartCrusher(스키마 요약 + 샘플 + 이상치 원문 보존)
//! - 오류/반복이 있는 로그·테스트 → [`logs`](스택트레이스 원문 보존 + 반복 접기)
//! - 그 외 일반 텍스트 → [`text`] 폴백(앞/뒤 스니펫, 하위 호환)
//!
//! 어떤 경로든 머리글(`[context-mode] 출력 압축됨 ...`)과 FTS5 검색 안내를 포함해
//! 기존 훅/플러그인 출력 계약을 지킨다.

pub mod config;
mod detect;
mod json;
mod logs;
mod markers;
mod scan;
mod text;

pub use config::CompressConfig;

use crate::context::store::floor_char_boundary;

/// 모든 압축 결과 공통 머리글.
fn header(run_id: &str, orig_bytes: usize, orig_lines: usize, kind: &str) -> String {
    format!(
        "[context-mode] 출력 압축됨 ({orig_bytes}B, {orig_lines}줄 → 요약, {kind}) | run_id: {run_id}\n"
    )
}

/// 모든 압축 결과 공통 꼬리글(FTS5 원문 조회 안내).
fn footer(run_id: &str) -> String {
    format!("원문 검색: dotskills context search --run {run_id} \"<키워드>\"")
}

/// 문자열을 최대 바이트로 안전하게(문자 경계) 절삭한다.
fn truncate_bytes(s: &str, max_bytes: usize) -> String {
    if s.len() <= max_bytes {
        s.to_string()
    } else {
        let end = floor_char_boundary(s, max_bytes);
        format!("{}...", &s[..end])
    }
}

/// 원문 출력을 콘텐츠 종류에 맞는 압축 요약으로 바꾼다.
pub fn summarize(run_id: &str, raw: &str, cfg: &CompressConfig) -> String {
    let orig_bytes = raw.len();
    let orig_lines = raw.lines().count().max(1);
    match detect::detect(raw, cfg) {
        detect::Detected::Json(spans) => json::compress_array(run_id, raw, &spans, cfg),
        detect::Detected::Jsonl(spans) => json::compress_jsonl(run_id, raw, &spans, cfg),
        detect::Detected::Log => logs::compress(run_id, raw, cfg, orig_bytes, orig_lines),
        detect::Detected::Text => text::compress(run_id, raw, cfg, orig_bytes, orig_lines),
    }
}
