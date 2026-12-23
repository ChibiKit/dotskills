//! 콘텐츠 자동 판별: JSON / JSONL / 로그·테스트 / 일반 텍스트.

use super::config::CompressConfig;
use super::markers;
use super::scan;

type Span = (usize, usize);

/// 판별 결과. 배열/JSONL은 원소 바이트 스팬을 함께 싣는다.
pub enum Detected {
    /// 단일 JSON 값의 최상위(또는 대형) 배열 원소 스팬.
    Json(Vec<Span>),
    /// JSONL: 각 레코드 줄의 바이트 스팬.
    Jsonl(Vec<Span>),
    /// 오류/반복이 있는 로그·테스트 출력.
    Log,
    /// 일반 텍스트/문서 폴백.
    Text,
}

/// 줄 단위 바이트 스팬(줄바꿈 제외, 끝의 `\r`은 포함될 수 있음).
pub fn line_spans(raw: &str) -> Vec<Span> {
    let b = raw.as_bytes();
    let mut spans = Vec::new();
    let mut start = 0usize;
    for (i, &c) in b.iter().enumerate() {
        if c == b'\n' {
            spans.push((start, i));
            start = i + 1;
        }
    }
    if start < b.len() {
        spans.push((start, b.len()));
    }
    spans
}

fn jsonl_spans(raw: &str, cfg: &CompressConfig) -> Option<Vec<Span>> {
    let spans = line_spans(raw);
    let mut non_empty = Vec::new();
    for (s, e) in spans {
        let line = raw[s..e].trim();
        if !line.is_empty() {
            non_empty.push((s, e, line));
        }
    }
    if non_empty.len() < cfg.min_array_len {
        return None;
    }
    let mut parsed = 0usize;
    for (_, _, line) in &non_empty {
        // 레코드는 객체 또는 배열이어야 JSONL로 본다(평범한 숫자 나열은 제외).
        if let Ok(v) = serde_json::from_str::<serde_json::Value>(line) {
            if v.is_object() || v.is_array() {
                parsed += 1;
            }
        }
    }
    // 비어있지 않은 줄의 80% 이상이 JSON 레코드로 파싱되어야 한다.
    if parsed >= cfg.min_array_len && parsed * 100 >= non_empty.len() * 80 {
        Some(non_empty.into_iter().map(|(s, e, _)| (s, e)).collect())
    } else {
        None
    }
}

fn looks_like_log(raw: &str) -> bool {
    let mut has_error = false;
    let mut prev_key: Option<String> = None;
    let mut run = 1usize;
    for line in raw.lines() {
        if markers::is_error_anchor(line) {
            has_error = true;
            break;
        }
        let key = super::logs::normalize_line(line);
        if Some(&key) == prev_key.as_ref() {
            run += 1;
            if run >= 3 {
                return true; // 반복 줄이 접을 만큼 있으면 로그로 본다
            }
        } else {
            run = 1;
            prev_key = Some(key);
        }
    }
    has_error
}

/// 입력 콘텐츠 종류를 판별한다.
pub fn detect(raw: &str, cfg: &CompressConfig) -> Detected {
    if let Some(spans) = scan::find_primary_array(raw) {
        if spans.len() >= cfg.min_array_len {
            return Detected::Json(spans);
        }
    }
    if let Some(spans) = jsonl_spans(raw, cfg) {
        return Detected::Jsonl(spans);
    }
    if looks_like_log(raw) {
        Detected::Log
    } else {
        Detected::Text
    }
}
