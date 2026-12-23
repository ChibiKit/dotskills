// ds12a 계약 보충 3 (Claude 반례 축 P2): 관리 문구(text) 자신이 닫히지 않은 코드 펜스를 품으면, 끝 마커가 문구의 열린 펜스에 삼켜져
// 같은 결과를 다시 적용할 때 `agents-markers` 로 깨진다. 결정: 문구를 파일과 같은 펜스 규칙(0~3칸 들여쓴 뒤 같은 글자 세 개 이상으로 열고,
// 같은 글자 같거나 긴 길이에 뒤가 공백뿐인 줄이 닫음; 4칸 이상 들여쓴 줄은 펜스 아님)으로 훑어, 문구의 끝이 열린 펜스 안이면
// `Err(agents-input)` 로 거절한다(검사 순서: 입력 → 인코딩 → 마커; 입력 파일이 없어도 같다). 닫힌 펜스·펜스처럼 보이는 문장 가운데 글자·
// 4칸 들여쓴 펜스 글자는 종전대로 성공하고, 성공한 결과는 같은 문구로 다시 적용하면 `new_bytes == None` 이다.
// 표의 `§B` `§E` 는 시험 도우미 `w` 가 마커로 바꾸는 자리표시자다(codex_agents_md.rs 와 같다). 구현 과제는 이 파일을 고칠 수 없다.
mod codex_edit_common;

use codex_edit_common::*;
use dotskills::host::codex_apply::agents_md::plan_agents_block;

const BEGIN: &str = "<!-- dotskills:begin humanize-codex -->";
const END: &str = "<!-- dotskills:end humanize-codex -->";

fn w(s: &str) -> String {
    s.replace("§B", BEGIN).replace("§E", END)
}

/// 입력 파일 4종: 없음 / "a\n" / 닫힌 펜스 문서 / 마커 쌍이 있는 문서.
fn rejected_inputs() -> Vec<(&'static str, Option<Vec<u8>>)> {
    vec![
        ("absent file", None),
        ("one plain line", Some(b"a\n".to_vec())),
        ("closed fence document", Some(b"```\nx\n```\n".to_vec())),
        ("marker pair", Some(w("§B\nold\n§E\n").into_bytes())),
    ]
}

/// 관리 문구의 끝이 열린 펜스 안 → `agents-input`.
const REJECTED_TEXTS: &[(&str, &str)] = &[
    ("backtick fence left open", "```\ncode"),
    ("tilde fence left open with a trailing newline", "~~~\nx\n"),
    ("three space indent and crlf", "   ```\r\ncode\r\n"),
    ("opened by four and closed by three", "````\ncode\n```\n"),
    ("info string after a sentence", "intro\n```rust\nfn main() {}"),
    ("backtick fence is not closed by tildes", "```\nx\n~~~\n"),
];

/// 성공해야 하는 문구와, 입력 파일이 없을 때 / "a\n" 일 때의 결과 바이트(리터럴).
const ACCEPTED_TEXTS: &[(&str, &str, &str, &str)] = &[
    (
        "closed backtick fence",
        "```\ncode\n```",
        "§B\n```\ncode\n```\n§E\n",
        "a\n\n§B\n```\ncode\n```\n§E\n",
    ),
    (
        "tilde fence closed by a longer fence",
        "~~~~\nx\n~~~~~",
        "§B\n~~~~\nx\n~~~~~\n§E\n",
        "a\n\n§B\n~~~~\nx\n~~~~~\n§E\n",
    ),
    (
        "four space indent is not a fence",
        "    ```\ncode",
        "§B\n    ```\ncode\n§E\n",
        "a\n\n§B\n    ```\ncode\n§E\n",
    ),
    (
        "fence lookalike in the middle of a sentence",
        "a ``` b",
        "§B\na ``` b\n§E\n",
        "a\n\n§B\na ``` b\n§E\n",
    ),
    (
        "closed fence with an info string",
        "```rust\nx\n```",
        "§B\n```rust\nx\n```\n§E\n",
        "a\n\n§B\n```rust\nx\n```\n§E\n",
    ),
];

#[test]
fn text_ending_inside_an_open_fence_is_rejected_for_every_input_table() {
    let mut fails = Fails::default();
    for (text_name, text) in REJECTED_TEXTS {
        for (input_name, input) in rejected_inputs() {
            match plan_agents_block(input.as_deref(), text) {
                Ok(p) => fails.push(format!("[{text_name} / {input_name}] 오류여야 하는데 계획이 나왔다: {p:?}")),
                Err(e) => {
                    if e.code != "agents-input" || e.message.is_empty() {
                        fails.push(format!("[{text_name} / {input_name}] 코드 {} (기대 agents-input), 메시지 {:?}", e.code, e.message));
                    }
                }
            }
        }
    }
    fails.finish();
}

#[test]
fn text_with_closed_or_lookalike_fences_still_succeeds_with_exact_bytes_table() {
    let mut fails = Fails::default();
    for (name, text, expect_absent, expect_line) in ACCEPTED_TEXTS {
        let inputs: [(&str, Option<&[u8]>, String); 2] = [
            ("absent file", None, w(expect_absent)),
            ("one plain line", Some(&b"a\n"[..]), w(expect_line)),
        ];
        for (input_name, input, want) in inputs {
            match plan_agents_block(input, text) {
                Ok(p) => {
                    if p.new_bytes.as_deref() != Some(want.as_bytes()) {
                        fails.push(format!(
                            "[{name} / {input_name}] 바이트가 다르다\n  기대 {:?}\n  실제 {:?}",
                            want,
                            p.new_bytes.as_deref().map(String::from_utf8_lossy)
                        ));
                    }
                }
                Err(e) => fails.push(format!("[{name} / {input_name}] 뜻밖의 오류: {e}")),
            }
        }
    }
    fails.finish();
}

#[test]
fn every_successful_text_can_be_applied_again_without_change_table() {
    // 정상 표의 모든 (파일, 문구) 쌍: 첫 호출 결과로 같은 문구를 다시 적용하면 Ok 이고 new_bytes == None.
    let mut fails = Fails::default();
    for (name, text, _, _) in ACCEPTED_TEXTS {
        let inputs: [(&str, Option<&[u8]>); 2] = [("absent file", None), ("one plain line", Some(&b"a\n"[..]))];
        for (input_name, input) in inputs {
            let first = match plan_agents_block(input, text) {
                Ok(p) => p,
                Err(e) => {
                    fails.push(format!("[{name} / {input_name}] 첫 호출이 오류: {e}"));
                    continue;
                }
            };
            let out = match first.new_bytes {
                Some(bytes) => bytes,
                None => {
                    fails.push(format!("[{name} / {input_name}] 첫 호출이 변화 0 이다(새 파일·평문 입력이라 쓰기가 있어야 한다)"));
                    continue;
                }
            };
            match plan_agents_block(Some(&out), text) {
                Ok(again) => {
                    if again.new_bytes.is_some() {
                        fails.push(format!("[{name} / {input_name}] 두 번째 적용이 변화 0 이 아니다: {again:?}"));
                    }
                }
                Err(e) => fails.push(format!("[{name} / {input_name}] 첫 호출은 Ok 였는데 결과를 다시 적용하면 오류: {e} (결과 {:?})", String::from_utf8_lossy(&out))),
            }
        }
    }
    fails.finish();
}
