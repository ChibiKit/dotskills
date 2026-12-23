// ds12a3 계약 보충 1 (GPT 83-D 반려 P2): 줄바꿈 다수결이 교체될 기존 안쪽 줄까지 세면, 같은 문구를 다시 적용할 때 안쪽 줄 수가 바뀌어
// 다수결이 뒤집히고 `new_bytes: Some` 이 나온다(바깥 `outside\n` 4줄 + 마커 LF + 안쪽 `old\r\n` 8줄: 첫 호출은 안쪽을 CRLF 로, 둘째 호출은 LF 로).
// 결정: 기존 마커 쌍이 있으면 줄바꿈 다수결은 안쪽 줄(시작 마커 줄 끝 바로 뒤부터 끝 마커 줄 시작 앞까지)을 뺀 바이트에서 센다
// (마커 줄 자신의 줄바꿈은 센다). 마커가 없으면 파일 전체에서 센다. CRLF 줄 수 > LF 단독 줄 수일 때만 CRLF, 아니면 LF.
// 단독 CR 은 줄바꿈이 아니다. 새 안쪽 줄은 모두 이 줄바꿈이고 마커 줄과 바깥은 바이트 그대로다. 결과를 다시 적용하면 항상 변화 0.
// 표의 `§B` `§E` 는 마커, `§T` 는 한 줄 문구(`새 문구`)로 바꾸는 자리표시자다(시험 도우미 `w`). 기대 바이트는 손으로 계산한 리터럴이다.
mod codex_edit_common;

use codex_edit_common::*;
use dotskills::host::codex_apply::agents_md::plan_agents_block;

const BEGIN: &str = "<!-- dotskills:begin humanize-codex -->";
const END: &str = "<!-- dotskills:end humanize-codex -->";
const ONE: &str = "새 문구";
const THREE: &str = "첫째\n둘째\n셋째";

fn w(s: &str) -> String {
    s.replace("§B", BEGIN).replace("§E", END).replace("§T", ONE)
}

/// (이름, 입력 파일, 관리 문구, 기대 결과 바이트)
fn table() -> Vec<(&'static str, String, &'static str, String)> {
    let outside4_lf = "outside\n".repeat(4);
    let outside4_crlf = "outside\r\n".repeat(4);
    vec![
        // ① GPT 재현: 바깥·마커 LF 6줄, 안쪽 CRLF 8줄 → 안쪽은 세지 않으므로 LF.
        (
            "gpt repro: inner crlf rows do not outvote lf outside",
            w(&format!("{outside4_lf}§B\n{}§E\n", "old\r\n".repeat(8))),
            ONE,
            w(&format!("{outside4_lf}§B\n§T\n§E\n")),
        ),
        // ② 반대 방향: 바깥·마커 CRLF 6줄, 안쪽 LF 8줄 → CRLF.
        (
            "reverse: inner lf rows do not outvote crlf outside",
            w(&format!("{outside4_crlf}§B\r\n{}§E\r\n", "old\n".repeat(8))),
            THREE,
            w(&format!("{outside4_crlf}§B\r\n첫째\r\n둘째\r\n셋째\r\n§E\r\n")),
        ),
        // ③ 동률: 바깥+마커 CRLF 2(a, §E) = LF 2(§B, z), 안쪽 CRLF 10줄은 세지 않음 → LF.
        (
            "tie outside the inner lines falls back to lf",
            w(&format!("a\r\n§B\n{}§E\r\nz\n", "old\r\n".repeat(10))),
            ONE,
            w("a\r\n§B\n§T\n§E\r\nz\n"),
        ),
        // ④ 안쪽이 비어 있음: CRLF 3줄(x, §B, §E) → CRLF.
        (
            "empty inner with crlf markers",
            w("x\r\n§B\r\n§E\r\n"),
            THREE,
            w("x\r\n§B\r\n첫째\r\n둘째\r\n셋째\r\n§E\r\n"),
        ),
        // ⑤ 끝 마커가 마지막 줄이고 줄바꿈 없음: LF 2(a, §B), 안쪽 CRLF 3줄은 세지 않음 → LF, 끝 마커 줄은 줄바꿈 없이 그대로.
        (
            "end marker last line without newline",
            w("a\n§B\nold\r\nold\r\nold\r\n§E"),
            ONE,
            w("a\n§B\n§T\n§E"),
        ),
        // ⑥ 마커 줄만 CRLF: LF 3(a b c) > CRLF 2(§B §E) → LF. 마커 줄의 CRLF 는 그대로.
        (
            "crlf only on marker lines while lf dominates",
            w("a\nb\nc\n§B\r\nold\r\n§E\r\n"),
            THREE,
            w("a\nb\nc\n§B\r\n첫째\n둘째\n셋째\n§E\r\n"),
        ),
        // ⑦ 안쪽 혼합, 바깥은 CRLF 우세: CRLF 3(a b §E) > LF 1(§B) → CRLF. 시작 마커 줄의 LF 는 그대로.
        (
            "mixed inner lines with crlf outside",
            w("a\r\nb\r\n§B\nold\nx\r\ny\n§E\r\n"),
            THREE,
            w("a\r\nb\r\n§B\n첫째\r\n둘째\r\n셋째\r\n§E\r\n"),
        ),
        // ⑧ 마커 앞뒤 둘 다 바깥: CRLF 3(a, §E, z) > LF 1(§B) → CRLF.
        (
            "outside before and after the markers",
            w("a\r\n§B\nold\n§E\r\nz\r\n"),
            ONE,
            w("a\r\n§B\n§T\r\n§E\r\nz\r\n"),
        ),
        // ⑨ 단독 CR 은 줄바꿈이 아니다: LF 3(`a\rb`, §B, §E), CRLF 0 → LF.
        (
            "lone cr is not a line ending",
            w("a\rb\n§B\nold\r\nold\r\n§E\n"),
            ONE,
            w("a\rb\n§B\n§T\n§E\n"),
        ),
    ]
}

#[test]
fn newline_vote_ignores_the_inner_lines_being_replaced_table() {
    let mut fails = Fails::default();
    for (name, input, text, want) in table() {
        match plan_agents_block(Some(input.as_bytes()), text) {
            Ok(p) => {
                if p.new_bytes.as_deref() != Some(want.as_bytes()) {
                    fails.push(format!(
                        "[{name}] 바이트가 다르다\n  입력 {:?}\n  기대 {:?}\n  실제 {:?}",
                        input,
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

/// `i` 번째 줄의 줄바꿈: kind 0 = LF만, 1 = CRLF만, 2 = 번갈아(짝수 줄 LF, 홀수 줄 CRLF).
fn ending(kind: usize, i: usize) -> &'static str {
    match kind {
        0 => "\n",
        1 => "\r\n",
        _ => {
            if i.is_multiple_of(2) {
                "\n"
            } else {
                "\r\n"
            }
        }
    }
}

fn lines(prefix: &str, count: usize, kind: usize) -> String {
    (0..count).map(|i| format!("{prefix}{i}{}", ending(kind, i))).collect()
}

/// 마커 있는 입력: 바깥 앞 + 시작 마커 줄 + 안쪽 + 끝 마커 줄 + 바깥 뒤.
fn marked_input(pre: (usize, usize), marker: (&str, &str), inner: (usize, usize), post: usize, post_kind: usize) -> String {
    format!(
        "{}{BEGIN}{}{}{END}{}{}",
        lines("outside", pre.0, pre.1),
        marker.0,
        lines("old", inner.0, inner.1),
        marker.1,
        lines("after", post, post_kind)
    )
}

#[test]
fn reapply_changes_nothing_across_the_newline_grid() {
    let mut violations: Vec<String> = Vec::new();
    let mut total = 0usize;
    let mut check = |input: Vec<u8>, text: &str| {
        total += 1;
        let first = match plan_agents_block(Some(&input), text) {
            Ok(p) => p,
            Err(_) => return,
        };
        let out = first.new_bytes.unwrap_or_else(|| input.clone());
        match plan_agents_block(Some(&out), text) {
            Ok(again) if again.new_bytes.is_none() => {}
            other => violations.push(format!("입력 {:?} 문구 {:?} → 첫 결과 {:?} → 재적용 {:?}", String::from_utf8_lossy(&input), text, String::from_utf8_lossy(&out), other)),
        }
    };
    let markers = [("\n", "\n"), ("\r\n", "\r\n"), ("\n", "\r\n")];
    for text in [ONE, THREE] {
        for pre in [0usize, 1, 2, 4] {
            for pre_kind in 0..3 {
                for marker in markers {
                    for inner_count in [0usize, 1, 3, 8] {
                        for inner_kind in 0..3 {
                            for post in [0usize, 2] {
                                let input = marked_input((pre, pre_kind), marker, (inner_count, inner_kind), post, pre_kind);
                                check(input.into_bytes(), text);
                            }
                        }
                    }
                }
            }
        }
        // 마커 없는 격자: 줄 수 {0,1,3} × 줄바꿈 {LF, CRLF, 번갈아, 마지막 줄 줄바꿈 없음}.
        for count in [0usize, 1, 3] {
            for kind in 0..4 {
                let mut body = lines("plain", count, kind.min(2));
                if kind == 3 {
                    body = lines("plain", count, 0);
                    body = body.trim_end_matches('\n').to_owned();
                }
                check(body.into_bytes(), text);
            }
        }
    }
    assert!(total >= 1700, "격자가 너무 작다: {total}");
    assert!(
        violations.is_empty(),
        "재적용이 변화 0 이 아닌 입력 {}건 / 전체 {total}건. 처음 8건:\n{}",
        violations.len(),
        violations.iter().take(8).cloned().collect::<Vec<_>>().join("\n")
    );
}

#[test]
fn swapping_the_inner_endings_never_changes_the_output() {
    // 바깥 구성 4가지: (앞 줄 수, 앞 줄바꿈), 마커 줄바꿈, 뒤 줄 수, 뒤 줄바꿈.
    type OutsideCase<'a> = ((usize, usize), (&'a str, &'a str), usize, usize);
    let outsides: [OutsideCase<'_>; 4] = [
        ((4, 0), ("\n", "\n"), 0, 0),
        ((4, 1), ("\r\n", "\r\n"), 0, 0),
        ((2, 2), ("\n", "\r\n"), 2, 0),
        ((1, 0), ("\r\n", "\r\n"), 2, 1),
    ];
    let mut fails = Fails::default();
    for (index, (pre, marker, post, post_kind)) in outsides.into_iter().enumerate() {
        for text in [ONE, THREE] {
            for inner_count in [3usize, 8] {
                let mut outputs: Vec<(usize, Option<Vec<u8>>)> = Vec::new();
                for inner_kind in 0..3 {
                    let input = marked_input(pre, marker, (inner_count, inner_kind), post, post_kind);
                    match plan_agents_block(Some(input.as_bytes()), text) {
                        Ok(p) => outputs.push((inner_kind, p.new_bytes)),
                        Err(e) => fails.push(format!("[바깥 {index} / {text:?} / 안쪽 {inner_count}줄 종류 {inner_kind}] 뜻밖의 오류: {e}")),
                    }
                }
                if let Some((_, first)) = outputs.first() {
                    for (kind, got) in &outputs {
                        if got != first {
                            fails.push(format!(
                                "[바깥 {index} / {text:?} / 안쪽 {inner_count}줄] 안쪽 종류 {kind} 의 결과가 종류 0 과 다르다\n  종류 0 {:?}\n  종류 {kind} {:?}",
                                first.as_deref().map(String::from_utf8_lossy),
                                got.as_deref().map(String::from_utf8_lossy)
                            ));
                        }
                    }
                }
            }
        }
    }
    fails.finish();
}
