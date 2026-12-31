//! JSON·로그 압축기가 이상치를 바이트 그대로 남기는지 본다.
use super::*;

// ─────────────────────────────────────────────────────────────────────────────
// ① JSON SmartCrusher — 이상치 byte-for-byte 보존 + 60%+ 압축
// ─────────────────────────────────────────────────────────────────────────────

#[test]
fn json_array_preserves_anomaly_byte_for_byte_and_compresses() {
    let cfg = CompressConfig::default();

    // 120개 반복 JSON 배열. 67번째(인덱스 67)만 FATAL/error/status>=400 이상치.
    let mut items: Vec<serde_json::Value> = Vec::new();
    for i in 0..120 {
        if i == 67 {
            items.push(json!({
                "id": 67,
                "name": "node-67",
                "status": 500,
                "error": "FATAL: disk failure on node-67"
            }));
        } else {
            items.push(json!({ "id": i, "name": format!("node-{i}"), "status": 200 }));
        }
    }
    let raw = serde_json::to_string_pretty(&serde_json::Value::Array(items)).unwrap();
    let orig_len = raw.len();

    let run_id = "r_testjson";
    let summary = summarize(run_id, &raw, &cfg);

    // 이상치 항목의 원문 조각이 바이트 단위 그대로 살아남아야 한다.
    assert!(
        summary.contains("\"error\": \"FATAL: disk failure on node-67\""),
        "67번째 이상치 error 필드가 원문 그대로 보존되어야 한다:\n{summary}"
    );
    assert!(summary.contains("\"status\": 500"));
    assert!(summary.contains("⚠ 이상치"));
    assert!(summary.contains("similar items omitted"));
    assert!(summary.contains("dotskills context search --run r_testjson"));

    // 60%+ 압축(= 요약은 원문의 40% 미만).
    assert!(
        summary.len() * 10 < orig_len * 4,
        "60%+ 압축 실패: 요약 {}B / 원문 {}B",
        summary.len(),
        orig_len
    );
}

#[test]
fn json_object_with_large_array_field_is_crushed() {
    let cfg = CompressConfig::default();
    let mut rows: Vec<serde_json::Value> = Vec::new();
    for i in 0..60 {
        rows.push(json!({ "k": i, "ok": true }));
    }
    rows[40] = json!({ "k": 40, "ok": false }); // 불리언 성공 플래그 false → 이상치
    let raw = serde_json::to_string(&json!({
        "total": 60,
        "page": 1,
        "items": rows
    }))
    .unwrap();

    let summary = summarize("r_obj", &raw, &cfg);
    assert!(summary.contains("스키마"));
    assert!(summary.contains("\"ok\":false"));
    assert!(summary.contains("⚠ 이상치"));
}

#[test]
fn jsonl_logs_preserve_error_record_and_fold_rest() {
    let cfg = CompressConfig::default();
    let mut raw = String::new();
    for i in 0..100 {
        if i == 73 {
            raw.push_str(r#"{"ts":73,"level":"error","msg":"connection refused"}"#);
        } else {
            raw.push_str(&format!(r#"{{"ts":{i},"level":"info","msg":"heartbeat"}}"#));
        }
        raw.push('\n');
    }
    let summary = summarize("r_jsonl", &raw, &cfg);
    assert!(
        summary.contains(r#"{"ts":73,"level":"error","msg":"connection refused"}"#),
        "JSONL 오류 레코드가 원문 그대로 보존되어야 한다:\n{summary}"
    );
    assert!(summary.contains("jsonl"));
    assert!(summary.contains("similar items omitted"));
}

// ─────────────────────────────────────────────────────────────────────────────
// ② 로그·테스트·스택트레이스 — 원문 보존 + 반복 접기
// ─────────────────────────────────────────────────────────────────────────────

#[test]
fn log_preserves_panic_stacktrace_and_folds_ok_lines() {
    let cfg = CompressConfig::default();
    let mut raw = String::new();
    for i in 0..30 {
        raw.push_str(&format!("   Compiling crate_{i} v0.1.0\n"));
    }
    raw.push_str("running 150 tests\n");
    for i in 0..150 {
        raw.push_str(&format!("test suite::case_{i} ... ok\n"));
    }
    raw.push_str("test suite::bad_case ... FAILED\n");
    raw.push('\n');
    raw.push_str("thread 'main' panicked at 'assertion failed: left == right', src/lib.rs:42:5\n");
    raw.push_str("   0: std::panicking::begin_panic\n");
    raw.push_str("   1: core::panicking::panic_fmt\n");
    raw.push_str("   2: suite::bad_case\n");
    raw.push_str("note: run with `RUST_BACKTRACE=full` for a verbose backtrace\n");
    let orig_len = raw.len();

    let summary = summarize("r_log", &raw, &cfg);

    // 패닉 줄과 스택 프레임이 원문 그대로 보존.
    assert!(
        summary.contains("thread 'main' panicked at 'assertion failed: left == right', src/lib.rs:42:5"),
        "패닉 줄 원문 보존 실패:\n{summary}"
    );
    assert!(summary.contains("0: std::panicking::begin_panic"));
    assert!(summary.contains("FAILED"));
    // 반복 ok/Compiling 라인은 접힘.
    assert!(summary.contains("similar lines omitted"), "반복 줄 접기 실패:\n{summary}");
    // 압축 효과.
    assert!(summary.len() < orig_len, "요약이 원문보다 작아야 한다");
    assert!(summary.len() * 2 < orig_len, "최소 50% 이상 압축되어야 한다");
}

#[test]
fn log_typescript_and_exit_code_anchors_preserved() {
    let cfg = CompressConfig::default();
    let mut raw = String::new();
    for i in 0..40 {
        raw.push_str(&format!("[12:00:{:02}] INFO building bundle chunk\n", i % 60));
    }
    raw.push_str("src/app.ts(10,5): error TS2322: Type 'string' is not assignable to type 'number'.\n");
    raw.push_str("Process finished with exit code 2\n");
    let summary = summarize("r_ts", &raw, &cfg);
    assert!(summary.contains("TS2322"), "TS 오류 앵커 보존 실패:\n{summary}");
    assert!(summary.contains("exit code 2"));
}

// ─────────────────────────────────────────────────────────────────────────────
// ③ 안전 폴백 — 깨진 JSON·비UTF8 경계·빈 입력·소형 출력
// ─────────────────────────────────────────────────────────────────────────────

#[test]
fn broken_json_degrades_to_safe_fallback_without_panic() {
    let cfg = CompressConfig::default();
    // 잘린 JSON 배열(닫히지 않음). 스캐너가 실패 → 텍스트/로그 폴백.
    let mut raw = String::from("[\n");
    for i in 0..50 {
        raw.push_str(&format!("  {{\"id\": {i}, \"v\": \"x\"}},\n"));
    }
    raw.push_str("  {\"id\": 50, \"v\": \"truncated"); // 잘림
    let summary = summarize("r_broken", &raw, &cfg);
    assert!(summary.contains("[context-mode] 출력 압축됨"));
    assert!(summary.contains("dotskills context search --run r_broken"));
}

#[test]
fn multibyte_lines_do_not_panic_on_truncation() {
    // 한글(3바이트) 경계에서 절삭되도록 line_max_bytes를 작게 설정.
    let cfg = CompressConfig {
        line_max_bytes: 20,
        ..CompressConfig::default()
    };
    let long_korean = "가".repeat(300); // 900바이트
    let mut raw = String::new();
    for _ in 0..40 {
        raw.push_str(&long_korean);
        raw.push('\n');
    }
    // 패닉 없이 완료되어야 한다.
    let summary = summarize("r_mb", &raw, &cfg);
    assert!(summary.contains("[context-mode] 출력 압축됨"));
    assert!(!summary.is_empty());
}

#[test]
fn empty_input_is_safe() {
    let cfg = CompressConfig::default();
    let summary = summarize("r_empty", "", &cfg);
    assert!(summary.contains("[context-mode] 출력 압축됨"));
    assert!(summary.contains("dotskills context search --run r_empty"));
}

#[test]
fn small_array_below_threshold_uses_text_fallback() {
    let cfg = CompressConfig::default();
    // min_array_len(8) 미만이면 JSON 크러셔를 쓰지 않는다.
    let raw = r#"[{"a":1},{"a":2},{"a":3}]"#;
    let summary = summarize("r_small", raw, &cfg);
    assert!(summary.contains("[context-mode] 출력 압축됨"));
    // text 폴백이므로 "스키마" 요약 줄은 없어야 한다.
    assert!(!summary.contains("스키마"));
}

// ─────────────────────────────────────────────────────────────────────────────
// 성능/안전 — 대용량 입력에서 패닉 없이 완료
// ─────────────────────────────────────────────────────────────────────────────

#[test]
fn large_inputs_complete_quickly_without_panic() {
    use std::time::Instant;
    let cfg = CompressConfig::default();

    // ~2MB JSON 배열
    let mut items: Vec<serde_json::Value> = Vec::with_capacity(40000);
    for i in 0..40000 {
        items.push(json!({ "id": i, "name": "row-value", "status": 200 }));
    }
    let big_json = serde_json::to_string(&serde_json::Value::Array(items)).unwrap();
    assert!(big_json.len() > 1_000_000);
    let t0 = Instant::now();
    let s1 = summarize("r_perf_json", &big_json, &cfg);
    let json_ms = t0.elapsed().as_millis();
    assert!(s1.contains("스키마"));

    // ~2MB 로그
    let big_log = "   Compiling crate v0.1.0 (some/very/long/path/to/package)\n".repeat(35000);
    assert!(big_log.len() > 1_000_000);
    let t1 = Instant::now();
    let s2 = summarize("r_perf_log", &big_log, &cfg);
    let log_ms = t1.elapsed().as_millis();
    assert!(s2.contains("similar lines omitted"));

    // 디버그 빌드 기준 넉넉한 상한(릴리스는 훨씬 빠름). 패닉 없이 완료가 핵심.
    assert!(json_ms < 8000, "JSON 압축이 너무 느림: {json_ms}ms");
    assert!(log_ms < 8000, "로그 압축이 너무 느림: {log_ms}ms");
}
