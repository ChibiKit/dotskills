// ds12a3 계약 보충 2 (GPT 84-D 반려 P2): 삽입 때 관리 문구의 `\r\n` 이 `\n` 으로 바뀐 뒤 파일 줄바꿈으로 되돌려지므로, 원문에서는 닫히지 않던
// 줄 `` ```\r\r\n `` 이 LF 파일에서는 `` ```\r\n `` 으로 줄어 펜스를 닫는다. 그러면 마지막 백틱 줄이 새 펜스를 열어 끝 마커를 삼키고, 첫 호출은 Ok 인데
// 같은 문구를 다시 적용하면 `agents-markers` 로 깨진다(물결 펜스·LF 파일·기존 블록 입력도 같고, CRLF 파일은 줄 끝 CR 이 도로 붙어 정상).
// 결정: 첫 호출이 Ok 이면 그 결과 바이트에 같은 문구를 다시 적용했을 때 항상 Ok 이면서 `new_bytes == None` 이다. 실제로 삽입될 정규화 문구가
// 마커·펜스 구조를 깨는 입력은 첫 호출에서 `Err(agents-input)` 이다. 이미 Ok 이던 입력은 그대로 Ok 다. 구현 방식은 시험이 고르지 않는다.
// 표의 기대는 구현 소스를 손으로 따라가 정했다: 행마다 LF 파일(입력 없음·`a\n`·마커 쌍)과 CRLF 파일(`a\r\nb\r\n`)에서 삽입될 안쪽 바이트
// (`None` = 거절)를 적고, 둘레(`§B` `§E`, 마커 앞 빈 줄)는 `expected` 가 붙인다. `§B` `§E` 는 시험 도우미 `w` 가 마커로 바꾸는 자리표시자다.
mod codex_edit_common;

use codex_edit_common::*;
use dotskills::host::codex_apply::agents_md::plan_agents_block;

const BEGIN: &str = "<!-- dotskills:begin humanize-codex -->";
const END: &str = "<!-- dotskills:end humanize-codex -->";

fn w(s: &str) -> String {
    s.replace("§B", BEGIN).replace("§E", END)
}

/// 입력 파일 4종: 없음 / `a\n` / CRLF 파일 / 마커 쌍이 있는 문서(줄바꿈 LF).
fn inputs() -> Vec<(&'static str, Option<Vec<u8>>)> {
    vec![
        ("absent file", None),
        ("one lf line", Some(b"a\n".to_vec())),
        ("crlf file", Some(b"a\r\nb\r\n".to_vec())),
        ("marker pair", Some(w("§B\nold\n§E\n").into_bytes())),
    ]
}

/// 입력 `index`(위 순서)에 `body` 를 삽입한 기대 결과. 줄바꿈은 입력 3종이 LF, CRLF 파일만 CRLF 다.
fn expected(index: usize, body: &str) -> String {
    match index {
        1 => w(&format!("a\n\n§B\n{body}\n§E\n")),
        2 => w(&format!("a\r\nb\r\n\r\n§B\r\n{body}\r\n§E\r\n")),
        _ => w(&format!("§B\n{body}\n§E\n")),
    }
}

/// (이름, 문구, LF 파일에서 삽입될 안쪽 바이트 — None 이면 거절, CRLF 파일에서 삽입될 안쪽 바이트 — None 이면 거절)
type Row = (&'static str, &'static str, Option<&'static str>, Option<&'static str>);

const TABLE: &[Row] = &[
    // 닫는 줄 끝의 CR 둘: 원문에서는 닫히지 않지만 LF 로 정규화되면 닫혀 마지막 줄이 새 펜스를 연다 → LF 파일은 거절.
    ("backtick closer with two CR", "```\nx\n```\r\r\n```", None, Some("```\r\nx\r\n```\r\r\n```")),
    ("tilde closer with two CR", "~~~\nx\n~~~\r\r\n~~~", None, Some("~~~\r\nx\r\n~~~\r\r\n~~~")),
    ("closer with spaces then two CR", "```\nx\n```  \r\r\n```", None, Some("```\r\nx\r\n```  \r\r\n```")),
    ("longer closer with two CR", "````\nx\n`````\r\r\n`````", None, Some("````\r\nx\r\n`````\r\r\n`````")),
    ("three space indent closer with two CR", "   ```\nx\n   ```\r\r\n   ```", None, Some("   ```\r\nx\r\n   ```\r\r\n   ```")),
    (
        "two fences each with a two CR closer",
        "```\nx\n```\r\r\n```\ny\n```\r\r\n```",
        None,
        Some("```\r\nx\r\n```\r\r\n```\r\ny\r\n```\r\r\n```"),
    ),
    (
        "sentence then info string fence with two CR closer",
        "see:\n```rust\nfn main() {}\n```\r\r\n```",
        None,
        Some("see:\r\n```rust\r\nfn main() {}\r\n```\r\r\n```"),
    ),
    // 닫는 줄 끝의 CR 셋·넷: 정규화 뒤에도 CR 이 남아 닫히지 않으므로 어느 파일에서나 안정 → 성공.
    (
        "backtick closer with three CR stays stable",
        "```\nx\n```\r\r\r\n```",
        Some("```\nx\n```\r\r\n```"),
        Some("```\r\nx\r\n```\r\r\r\n```"),
    ),
    (
        "tilde closer with three CR stays stable",
        "~~~\nx\n~~~\r\r\r\n~~~",
        Some("~~~\nx\n~~~\r\r\n~~~"),
        Some("~~~\r\nx\r\n~~~\r\r\r\n~~~"),
    ),
    (
        "backtick closer with four CR stays stable",
        "```\nx\n```\r\r\r\r\n```",
        Some("```\nx\n```\r\r\r\n```"),
        Some("```\r\nx\r\n```\r\r\r\r\n```"),
    ),
    // 여는 줄 끝의 CR 둘은 열기에 영향이 없다 → 성공.
    ("two CR after the opener is harmless", "```\r\r\nx\n```", Some("```\r\nx\n```"), Some("```\r\r\nx\r\n```")),
    // 원문에서 이미 끝이 열린 펜스(앞쪽 줄의 CR 이 둘이어도 닫는 줄 뒤에 열기가 하나 더 있다) → 어느 파일에서나 거절.
    ("two CR opener then closed then reopened", "```\r\r\nx\n```\n```", None, None),
    ("tilde two CR opener then closed then reopened", "~~~\r\r\nx\n~~~\n~~~", None, None),
    ("single CR closer then reopened", "```\nx\n```\r\n```", None, None),
];

#[test]
fn texts_that_swallow_the_end_marker_after_normalization_are_rejected_table() {
    assert!(TABLE.len() >= 12, "표가 너무 작다: {}", TABLE.len());
    let mut fails = Fails::default();
    for (name, text, lf_body, crlf_body) in TABLE {
        for (index, (input_name, input)) in inputs().into_iter().enumerate() {
            let body = if index == 2 { crlf_body } else { lf_body };
            match (plan_agents_block(input.as_deref(), text), body) {
                (Ok(p), Some(body)) => {
                    let want = expected(index, body);
                    if p.new_bytes.as_deref() != Some(want.as_bytes()) {
                        fails.push(format!(
                            "[{name} / {input_name}] 바이트가 다르다\n  기대 {:?}\n  실제 {:?}",
                            want,
                            p.new_bytes.as_deref().map(String::from_utf8_lossy)
                        ));
                    }
                }
                (Ok(p), None) => fails.push(format!("[{name} / {input_name}] agents-input 오류여야 하는데 계획이 나왔다: {p:?}")),
                (Err(e), None) => {
                    if e.code != "agents-input" || e.message.is_empty() {
                        fails.push(format!("[{name} / {input_name}] 코드 {} (기대 agents-input), 메시지 {:?}", e.code, e.message));
                    }
                }
                (Err(e), Some(_)) => fails.push(format!("[{name} / {input_name}] 성공해야 하는데 오류: {e}")),
            }
        }
    }
    fails.finish();
}

/// 격자 문구: 펜스 글자 × 펜스 줄 수(한 번/두 번 열고 닫기) × 여는 줄 끝 CR 수 × 안쪽 줄 끝 CR 수 × 닫는 줄 끝 CR 수 × 줄바꿈(LF/CRLF).
/// 줄 끝 = CR 반복 + 줄바꿈. 마지막 닫는 줄에는 줄 끝이 없다. 한 번 열고 닫기에서는 닫는 줄 CR 수가 쓰이지 않아 중복을 뺀다(중복을 뺀 문구 248개 × 입력 5종 = 1,240).
fn grid_texts() -> Vec<String> {
    let mut texts = Vec::new();
    for fence in ["```", "~~~"] {
        for blocks in [1usize, 2] {
            for open_cr in 0..4usize {
                for body_cr in 0..4usize {
                    for close_cr in 0..4usize {
                        for newline in ["\n", "\r\n"] {
                            let end = |cr: usize| format!("{}{newline}", "\r".repeat(cr));
                            let mut text = String::new();
                            for block in 0..blocks {
                                text.push_str(fence);
                                text.push_str(&end(open_cr));
                                text.push_str(if block == 0 { "x" } else { "y" });
                                text.push_str(&end(body_cr));
                                text.push_str(fence);
                                if block + 1 < blocks {
                                    text.push_str(&end(close_cr));
                                }
                            }
                            texts.push(text);
                        }
                    }
                }
            }
        }
    }
    // 한 번 열고 닫기에서는 닫는 줄 CR 수가 쓰이지 않으므로 중복을 없앤다.
    texts.sort();
    texts.dedup();
    texts
}

fn grid_inputs() -> Vec<Option<Vec<u8>>> {
    vec![
        None,
        Some(b"a\n".to_vec()),
        Some(b"a\r\nb\r\n".to_vec()),
        Some(w("§B\nold\n§E\n").into_bytes()),
        Some(w("§B\r\nold\r\n§E\r\n").into_bytes()),
    ]
}

#[test]
fn first_ok_implies_a_stable_reapply_across_the_cr_grid() {
    let mut violations: Vec<String> = Vec::new();
    let mut total = 0usize;
    let mut oks = 0usize;
    let mut rejects = 0usize;
    for text in grid_texts() {
        for input in grid_inputs() {
            total += 1;
            match plan_agents_block(input.as_deref(), &text) {
                Ok(first) => {
                    oks += 1;
                    let out = first.new_bytes.unwrap_or_else(|| input.clone().unwrap_or_default());
                    match plan_agents_block(Some(&out), &text) {
                        Ok(again) if again.new_bytes.is_none() => {}
                        other => violations.push(format!(
                            "입력 {:?} 문구 {:?} → 첫 결과 {:?} → 재적용 {:?}",
                            input.as_deref().map(String::from_utf8_lossy),
                            text,
                            String::from_utf8_lossy(&out),
                            other
                        )),
                    }
                }
                Err(e) => {
                    rejects += 1;
                    if e.code != "agents-input" {
                        violations.push(format!("입력 {:?} 문구 {:?} → 거절 코드 {} (기대 agents-input)", input.as_deref().map(String::from_utf8_lossy), text, e.code));
                    }
                }
            }
        }
    }
    assert!(total >= 1000, "격자가 너무 작다: {total}");
    assert!(oks > 0 && rejects > 0, "성공 {oks}건·거절 {rejects}건 — 격자가 한쪽으로 치우쳤다");
    assert!(
        violations.is_empty(),
        "첫 호출이 Ok 인데 재적용이 Ok·변화 0 이 아니거나, 거절 코드가 agents-input 이 아닌 경우 {}건 / 전체 {total}건. 처음 8건:\n{}",
        violations.len(),
        violations.iter().take(8).cloned().collect::<Vec<_>>().join("\n")
    );
}

#[test]
fn ordinary_texts_still_apply_and_are_stable() {
    let texts: &[(&str, &str)] = &[
        ("one line", "새 문구"),
        ("several lines", "첫째\n둘째\n셋째"),
        ("several lines with crlf", "첫째\r\n둘째\r\n셋째"),
        ("closed backtick fence", "```\ncode\n```"),
        ("closed tilde fence", "~~~\ncode\n~~~"),
        ("fence letters inside a sentence", "a ``` b"),
        ("four space indented fence letters", "    ```\ncode"),
        ("closed fence with an info string", "```rust\nx\n```"),
    ];
    let mut fails = Fails::default();
    for (name, text) in texts {
        for (input_name, input) in inputs() {
            let first = match plan_agents_block(input.as_deref(), text) {
                Ok(p) => p,
                Err(e) => {
                    fails.push(format!("[{name} / {input_name}] 뜻밖의 오류: {e}"));
                    continue;
                }
            };
            let Some(out) = first.new_bytes else {
                fails.push(format!("[{name} / {input_name}] 첫 호출이 변화 0 이다(쓰기가 있어야 한다)"));
                continue;
            };
            match plan_agents_block(Some(&out), text) {
                Ok(again) => {
                    if again.new_bytes.is_some() {
                        fails.push(format!("[{name} / {input_name}] 재적용이 변화 0 이 아니다: {again:?}"));
                    }
                }
                Err(e) => fails.push(format!("[{name} / {input_name}] 첫 호출은 Ok 였는데 결과를 다시 적용하면 오류: {e} (결과 {:?})", String::from_utf8_lossy(&out))),
            }
        }
    }
    fails.finish();
}
