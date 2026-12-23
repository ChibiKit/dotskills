// ds12a 계약 보충 2 (GPT 79-D 반려 P2): 마커가 하나도 없고 파일 끝이 닫히지 않은 코드 펜스 안이면, 관리 블록을 덧붙이지 않고
// 쓰기 계획 전에 `agents-markers` 로 거절한다. 덧붙이면 블록이 펜스 안에 들어가 다음 적용이 "펜스 안 마커" 오류로 깨지기 때문이다
// (명세: 닫히지 않은 펜스는 파일 끝까지 간다). 성공한 결과는 항상 다시 적용했을 때 `new_bytes == None` 이어야 한다.
// 표의 `§B` `§E` `§T` 는 시험 도우미 `w` 가 마커·관리 문구로 바꾸는 자리표시자다(codex_agents_md.rs 와 같다). 구현 과제는 이 파일을 고칠 수 없다.
mod codex_edit_common;

use codex_edit_common::*;
use dotskills::host::codex_apply::agents_md::plan_agents_block;

const BEGIN: &str = "<!-- dotskills:begin humanize-codex -->";
const END: &str = "<!-- dotskills:end humanize-codex -->";
const TEXT: &str = "개발 과제에서는 humanize-korean 을 쓰지 않는다";

fn w(s: &str) -> String {
    s.replace("§B", BEGIN).replace("§E", END).replace("§T", TEXT)
}

/// 마커 없음 + 끝이 열린 펜스 → `agents-markers`.
const REJECTED: &[(&str, &str)] = &[
    ("backtick fence left open", "```\ncode\n"),
    ("tilde fence left open", "~~~\ncode\n"),
    ("three space indent and crlf", "   ```\r\ncode\r\n"),
    ("four backticks", "````\ncode\n"),
    ("info string and no final newline", "text\n```rust\ncode"),
    ("backtick fence is not closed by tildes", "```\nx\n~~~\n"),
    ("fence after a bom", "\u{feff}```\ncode\n"),
];

/// 성공해야 하는 입력과 결과 바이트(리터럴).
const ACCEPTED: &[(&str, &str, &str)] = &[
    ("closed fence", "```\ncode\n```\n", "```\ncode\n```\n\n§B\n§T\n§E\n"),
    ("tilde fence closed by a longer fence", "~~~~\nx\n~~~~~\n", "~~~~\nx\n~~~~~\n\n§B\n§T\n§E\n"),
    ("four space indent is not a fence", "    ```\ncode\n", "    ```\ncode\n\n§B\n§T\n§E\n"),
    ("closed fence with an info string", "```rust\nx\n```\n", "```rust\nx\n```\n\n§B\n§T\n§E\n"),
    ("fence lookalike in the middle of a sentence", "a ``` b\n", "a ``` b\n\n§B\n§T\n§E\n"),
];

#[test]
fn open_fence_without_markers_is_rejected_before_planning_table() {
    let mut fails = Fails::default();
    for (name, input) in REJECTED {
        let input = w(input);
        for text in [TEXT, "다른 문구"] {
            match plan_agents_block(Some(input.as_bytes()), text) {
                Ok(p) => fails.push(format!("[{name}] 오류여야 하는데 계획이 나왔다: {p:?}")),
                Err(e) => {
                    if e.code != "agents-markers" || e.message.is_empty() {
                        fails.push(format!("[{name}] 코드 {} (기대 agents-markers), 메시지 {:?}", e.code, e.message));
                    }
                }
            }
        }
    }
    fails.finish();
}

#[test]
fn closed_or_lookalike_fences_still_succeed_with_exact_bytes_table() {
    let mut fails = Fails::default();
    for (name, input, expect) in ACCEPTED {
        let input = w(input);
        let want = w(expect);
        match plan_agents_block(Some(input.as_bytes()), TEXT) {
            Ok(p) => {
                if p.new_bytes.as_deref() != Some(want.as_bytes()) {
                    fails.push(format!(
                        "[{name}] 바이트가 다르다\n  기대 {:?}\n  실제 {:?}",
                        want,
                        p.new_bytes.as_deref().map(String::from_utf8_lossy)
                    ));
                }
            }
            Err(e) => fails.push(format!("[{name}] 뜻밖의 오류: {e}")),
        }
    }
    fails.finish();
}

#[test]
fn every_successful_result_can_be_applied_again_without_change_table() {
    // 위 두 표의 모든 입력 + 빈 입력(None·빈 바이트) + "a\n" + 마커 쌍. 첫 호출이 Ok 이면 결과로 두 번째 호출이 Ok 이고 new_bytes == None.
    // 첫 호출이 Err 이면 두 번째는 필요 없다. 첫 호출 Ok 뒤에 두 번째가 Err 이면 실패다.
    let mut inputs: Vec<(String, Option<Vec<u8>>)> = vec![
        ("absent file".to_owned(), None),
        ("empty bytes".to_owned(), Some(Vec::new())),
        ("one plain line".to_owned(), Some(b"a\n".to_vec())),
        ("marker pair".to_owned(), Some(w("§B\nold\n§E\n").into_bytes())),
    ];
    for (name, input) in REJECTED {
        inputs.push(((*name).to_owned(), Some(w(input).into_bytes())));
    }
    for (name, input, _) in ACCEPTED {
        inputs.push(((*name).to_owned(), Some(w(input).into_bytes())));
    }
    let mut fails = Fails::default();
    for (name, input) in &inputs {
        let first = match plan_agents_block(input.as_deref(), TEXT) {
            Ok(p) => p,
            Err(_) => continue,
        };
        let out: Vec<u8> = match (&first.new_bytes, input) {
            (Some(bytes), _) => bytes.clone(),
            (None, Some(original)) => original.clone(),
            (None, None) => {
                fails.push(format!("[{name}] 파일이 없는데 new_bytes 가 None 이다"));
                continue;
            }
        };
        match plan_agents_block(Some(&out), TEXT) {
            Ok(again) => {
                if again.new_bytes.is_some() {
                    fails.push(format!("[{name}] 두 번째 적용이 변화 0 이 아니다: {again:?}"));
                }
            }
            Err(e) => fails.push(format!("[{name}] 첫 호출은 Ok 였는데 결과를 다시 적용하면 오류: {e} (결과 {:?})", String::from_utf8_lossy(&out))),
        }
    }
    fails.finish();
}
