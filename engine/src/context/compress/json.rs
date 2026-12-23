//! JSON SmartCrusher: 대형 배열(JSON/JSONL)을 스키마 요약 + 앞/뒤 샘플 +
//! **이상치 항목 바이트 단위 보존**으로 압축한다.

use super::config::CompressConfig;
use super::{footer, header};
use serde_json::{Map, Value};
use std::collections::BTreeMap;

type Span = (usize, usize);

/// 오류/경고를 나타내는 필드 키(소문자 정확 일치).
const ERROR_KEYS: &[&str] = &[
    "error",
    "err",
    "fail",
    "failed",
    "fatal",
    "exception",
    "panic",
    "traceback",
    "warning",
    "warn",
];

/// HTTP/종료 상태를 나타내는 필드 키.
const STATUS_KEYS: &[&str] = &[
    "status",
    "statuscode",
    "status_code",
    "code",
    "httpstatus",
    "http_status",
    "responsecode",
    "response_code",
    "exitcode",
    "exit_code",
];

/// 참이면 성공을 뜻하는 불리언 필드 키(= false 이면 이상치).
const OK_KEYS: &[&str] = &[
    "ok",
    "success",
    "succeeded",
    "passed",
    "healthy",
    "valid",
];

/// 심각도/레벨 필드 키.
const LEVEL_KEYS: &[&str] = &["level", "severity", "loglevel", "log_level"];

fn is_truthy_error(val: &Value) -> bool {
    match val {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64().map(|f| f != 0.0).unwrap_or(true),
        Value::String(s) => {
            let sl = s.trim().to_ascii_lowercase();
            !sl.is_empty() && !matches!(sl.as_str(), "ok" | "none" | "false" | "success" | "0" | "null")
        }
        Value::Array(a) => !a.is_empty(),
        Value::Object(o) => !o.is_empty(),
    }
}

fn is_bad_status(val: &Value) -> bool {
    match val {
        Value::Number(n) => n.as_f64().map(|f| f >= 400.0).unwrap_or(false),
        Value::String(s) => {
            let sl = s.trim().to_ascii_lowercase();
            if matches!(sl.as_str(), "failed" | "error" | "ko" | "ng" | "fail" | "fatal") {
                return true;
            }
            sl.parse::<i64>().map(|v| v >= 400).unwrap_or(false)
        }
        Value::Bool(b) => !*b, // status:false
        _ => false,
    }
}

/// 필드 값만으로 판단하는 이상치(오류/상태/불리언/레벨).
fn field_anomaly(obj: &Map<String, Value>) -> bool {
    for (k, val) in obj {
        let kl = k.to_ascii_lowercase();
        if ERROR_KEYS.contains(&kl.as_str()) && is_truthy_error(val) {
            return true;
        }
        if STATUS_KEYS.contains(&kl.as_str()) && is_bad_status(val) {
            return true;
        }
        if OK_KEYS.contains(&kl.as_str()) && matches!(val, Value::Bool(false)) {
            return true;
        }
        if LEVEL_KEYS.contains(&kl.as_str()) {
            if let Value::String(s) = val {
                let sl = s.trim().to_ascii_lowercase();
                if matches!(
                    sl.as_str(),
                    "error" | "fatal" | "critical" | "crit" | "warn" | "warning" | "panic"
                ) {
                    return true;
                }
            }
        }
    }
    false
}

struct KeyStats {
    count: BTreeMap<String, usize>,
    null_count: BTreeMap<String, usize>,
    n_objects: usize,
}

fn collect_key_stats(parsed: &[Option<Value>]) -> KeyStats {
    let mut count = BTreeMap::new();
    let mut null_count = BTreeMap::new();
    let mut n_objects = 0usize;
    for item in parsed.iter().flatten() {
        if let Some(obj) = item.as_object() {
            n_objects += 1;
            for (k, v) in obj {
                *count.entry(k.clone()).or_insert(0) += 1;
                if v.is_null() {
                    *null_count.entry(k.clone()).or_insert(0) += 1;
                }
            }
        }
    }
    KeyStats {
        count,
        null_count,
        n_objects,
    }
}

/// 희귀 키(다른 항목에 거의 없음)나 외톨이 null을 가진 구조적 이상치인가.
fn structural_anomaly(obj: &Map<String, Value>, stats: &KeyStats) -> bool {
    if stats.n_objects < 5 {
        return false;
    }
    for (k, v) in obj {
        let c = stats.count.get(k).copied().unwrap_or(0);
        if c == 1 {
            return true; // 오직 이 항목에만 있는 키
        }
        if v.is_null() {
            let nc = stats.null_count.get(k).copied().unwrap_or(0);
            if nc == 1 && c >= 5 {
                return true; // 다수가 값이 있는데 이 항목만 null
            }
        }
    }
    false
}

fn is_anomaly(item: &Value, stats: &KeyStats) -> bool {
    match item {
        Value::Object(obj) => field_anomaly(obj) || structural_anomaly(obj, stats),
        Value::String(s) => super::markers::is_error_anchor(s),
        _ => false,
    }
}

/// 스키마 요약 줄(키와 등장 횟수 상위 N개).
fn schema_line(n: usize, stats: &KeyStats) -> String {
    let mut keys: Vec<(&String, &usize)> = stats.count.iter().collect();
    keys.sort_by(|a, b| b.1.cmp(a.1).then(a.0.cmp(b.0)));
    let shown: Vec<String> = keys
        .iter()
        .take(12)
        .map(|(k, c)| format!("{k}({c})"))
        .collect();
    if shown.is_empty() {
        format!("스키마: {n}개 항목 (스칼라 배열)\n")
    } else {
        format!("스키마: {n}개 항목, 키: {}\n", shown.join(", "))
    }
}

/// 공통 압축 본체. `elems`는 각 원소의 원문 문자열(바이트 단위 보존 대상).
fn crush(run_id: &str, kind: &str, elems: &[&str], cfg: &CompressConfig) -> String {
    let n = elems.len();
    let parsed: Vec<Option<Value>> = elems
        .iter()
        .map(|s| serde_json::from_str::<Value>(s).ok())
        .collect();
    let stats = collect_key_stats(&parsed);

    let anomaly: Vec<bool> = parsed
        .iter()
        .map(|p| p.as_ref().map(|v| is_anomaly(v, &stats)).unwrap_or(false))
        .collect();

    // 보존 집합: 앞 샘플 ∪ 뒤 샘플 ∪ 이상치(상한 적용).
    let mut emit = vec![false; n];
    let head = cfg.json_sample.min(n);
    emit[..head].fill(true);
    let tail_start = n.saturating_sub(cfg.json_sample);
    emit[tail_start..].fill(true);
    let mut anomaly_kept = 0usize;
    let mut anomaly_dropped = 0usize;
    for i in 0..n {
        if anomaly[i] {
            if anomaly_kept < cfg.max_anomalies {
                emit[i] = true;
                anomaly_kept += 1;
            } else if !emit[i] {
                anomaly_dropped += 1;
            }
        }
    }

    let orig_bytes = elems.iter().map(|s| s.len()).sum::<usize>();
    let orig_lines = n;
    let mut out = header(run_id, orig_bytes, orig_lines, kind);
    out.push_str(&schema_line(n, &stats));
    if anomaly_kept > 0 {
        out.push_str(&format!("이상치 {anomaly_kept}건 자동 보존(원문 그대로):\n"));
    }

    let mut pending = 0usize;
    let flush = |pending: &mut usize, out: &mut String| {
        if *pending > 0 {
            out.push_str(&format!(
                "  ... ({} similar items omitted — use `dotskills context search --run {} <query>`)\n",
                *pending, run_id
            ));
            *pending = 0;
        }
    };
    for i in 0..n {
        if emit[i] {
            flush(&mut pending, &mut out);
            let label = if anomaly[i] { "⚠ 이상치" } else { "샘플" };
            out.push_str(&format!("[#{i}] {label}\n"));
            // 바이트 단위 원문 보존: 바깥 공백만 정리하고 원소 내용은 그대로.
            out.push_str(elems[i].trim());
            out.push('\n');
        } else {
            pending += 1;
        }
    }
    flush(&mut pending, &mut out);

    if anomaly_dropped > 0 {
        out.push_str(&format!(
            "  (이상치 {anomaly_dropped}건이 상한을 넘어 생략됨 — context search 로 조회)\n"
        ));
    }

    out.push_str(&footer(run_id));
    out
}

/// 단일 JSON 값의 배열 원소 스팬을 압축한다.
pub fn compress_array(run_id: &str, raw: &str, spans: &[Span], cfg: &CompressConfig) -> String {
    let elems: Vec<&str> = spans.iter().map(|&(s, e)| &raw[s..e]).collect();
    crush(run_id, "json", &elems, cfg)
}

/// JSONL 레코드 줄들을 압축한다.
pub fn compress_jsonl(run_id: &str, raw: &str, spans: &[Span], cfg: &CompressConfig) -> String {
    let elems: Vec<&str> = spans.iter().map(|&(s, e)| raw[s..e].trim_end()).collect();
    crush(run_id, "jsonl", &elems, cfg)
}
