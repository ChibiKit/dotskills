// ds12a 계약 시험 2/3: 전역 `~/.codex/AGENTS.md` 의 관리 블록(마커 한 쌍 안쪽) 편집(`plan_agents_block`). 순수 함수 시험이다.
// 기대 바이트는 문자열 리터럴로 직접 썼다. 표 안의 `§B` `§E` `§T` 는 시험 도우미 `w` 가 아래 세 상수로 바꾸는 자리표시자다
// (구현 함수를 다시 만든 것이 아니라 리터럴 안의 글자 바꿈일 뿐이다). 구현 과제는 이 파일을 고칠 수 없다.
mod codex_edit_common;

use codex_edit_common::*;
use dotskills::host::codex_apply::agents_md::plan_agents_block;
use std::time::{Duration, Instant};

const BEGIN: &str = "<!-- dotskills:begin humanize-codex -->";
const END: &str = "<!-- dotskills:end humanize-codex -->";
const TEXT: &str = "개발 과제에서는 humanize-korean 을 쓰지 않는다";

/// 자리표시자 `§B` `§E` `§T` 를 마커·관리 문구로 바꾼다.
fn w(s: &str) -> String {
    s.replace("§B", BEGIN).replace("§E", END).replace("§T", TEXT)
}

struct Row {
    name: &'static str,
    input: &'static str,
    text: &'static str,
    /// `None` = 바이트가 바뀌지 않는다(`new_bytes == None`).
    expect: Option<&'static str>,
}

const fn row(name: &'static str, input: &'static str, expect: Option<&'static str>) -> Row {
    Row { name, input, text: "§T", expect }
}

/// 행마다: ① 기대 바이트 ② 결과에 같은 입력을 다시 적용하면 변화 0 ③ 결과에 마커가 정확히 한 쌍.
fn run_rows(rows: &[Row]) {
    let mut fails = Fails::default();
    for r in rows {
        let input = w(r.input);
        let text = w(r.text);
        let plan = match plan_agents_block(Some(input.as_bytes()), &text) {
            Ok(p) => p,
            Err(e) => {
                fails.push(format!("[{}] 뜻밖의 오류: {e}", r.name));
                continue;
            }
        };
        match (&plan.new_bytes, r.expect.map(w)) {
            (None, None) => {}
            (Some(got), Some(want)) => {
                if got.as_slice() != want.as_bytes() {
                    fails.push(format!("[{}] 바이트가 다르다\n  기대 {:?}\n  실제 {:?}", r.name, want, String::from_utf8_lossy(got)));
                }
            }
            (Some(got), None) => fails.push(format!("[{}] 바뀌면 안 되는데 바뀌었다: {:?}", r.name, String::from_utf8_lossy(got))),
            (None, Some(want)) => fails.push(format!("[{}] 바뀌어야 하는데 new_bytes 가 None 이다(기대 {:?})", r.name, want)),
        }
        let out: Vec<u8> = plan.new_bytes.clone().unwrap_or_else(|| input.clone().into_bytes());
        let out_lossy = String::from_utf8_lossy(&out).into_owned();
        // 맨 앞 BOM 하나는 마커 줄 판정에서 보이지 않는다(명세).
        let out_text = out_lossy.strip_prefix('\u{feff}').unwrap_or(&out_lossy).to_owned();
        let marker_lines = |m: &str| out_text.lines().filter(|l| l.trim_matches(|c| c == ' ' || c == '\t') == m).count();
        if marker_lines(BEGIN) != 1 || marker_lines(END) != 1 {
            fails.push(format!("[{}] 결과의 마커가 한 쌍이 아니다: {:?}", r.name, out_text));
        }
        match plan_agents_block(Some(&out), &text) {
            Ok(again) => {
                if again.new_bytes.is_some() {
                    fails.push(format!("[{}] 두 번째 적용이 변화 0 이 아니다: {again:?}", r.name));
                }
            }
            Err(e) => fails.push(format!("[{}] 두 번째 적용이 오류: {e}", r.name)),
        }
    }
    fails.finish();
}

#[test]
fn append_when_block_is_absent_table() {
    // 파일 없음: 블록만 든 새 파일(앞 빈 줄 없음, LF, 끝 개행 있음).
    let created = plan_agents_block(None, TEXT).expect("plan");
    assert_eq!(created.new_bytes.as_deref(), Some(w("§B\n§T\n§E\n").as_bytes()));
    run_rows(&[
        row("empty file", "", Some("§B\n§T\n§E\n")),
        row("bom only", "\u{feff}", Some("\u{feff}§B\n§T\n§E\n")),
        row("file ends with newline", "# mine\n", Some("# mine\n\n§B\n§T\n§E\n")),
        row("file ends without newline", "# mine", Some("# mine\n\n§B\n§T\n§E\n")),
        row("file already ends with a blank line", "# mine\n\n", Some("# mine\n\n§B\n§T\n§E\n")),
        row("crlf file", "a\r\nb\r\n", Some("a\r\nb\r\n\r\n§B\r\n§T\r\n§E\r\n")),
        row("crlf file without final newline", "a\r\nb", Some("a\r\nb\r\n\r\n§B\r\n§T\r\n§E\r\n")),
        row("crlf file already ending with a blank line", "a\r\n\r\n", Some("a\r\n\r\n§B\r\n§T\r\n§E\r\n")),
        row("lf majority with one crlf", "a\r\nb\nc\n", Some("a\r\nb\nc\n\n§B\n§T\n§E\n")),
        row("crlf majority with one lf", "a\r\nb\r\nc\n", Some("a\r\nb\r\nc\n\r\n§B\r\n§T\r\n§E\r\n")),
        row("tie goes to lf", "a\r\nb\n", Some("a\r\nb\n\n§B\n§T\n§E\n")),
        row("bom with crlf", "\u{feff}a\r\n", Some("\u{feff}a\r\n\r\n§B\r\n§T\r\n§E\r\n")),
        row("other managed block is left alone", "<!-- dotskills:begin other -->\nx\n<!-- dotskills:end other -->\n", Some("<!-- dotskills:begin other -->\nx\n<!-- dotskills:end other -->\n\n§B\n§T\n§E\n")),
        row("closed code fence before the end", "```\ncode\n```\n", Some("```\ncode\n```\n\n§B\n§T\n§E\n")),
        row("trailing spaces on the last line are kept", "keep  \t", Some("keep  \t\n\n§B\n§T\n§E\n")),
    ]);
}

#[test]
fn replace_inside_markers_keeps_outside_bytes_table() {
    run_rows(&[
        row("basic", "intro\n\n§B\nold\n§E\n\noutro\n", Some("intro\n\n§B\n§T\n§E\n\noutro\n")),
        row("several old lines and a blank line", "§B\nold1\nold2\n\n§E\n", Some("§B\n§T\n§E\n")),
        row("empty inside", "§B\n§E\n", Some("§B\n§T\n§E\n")),
        row("crlf file", "a\r\n§B\r\nold\r\n§E\r\nz\r\n", Some("a\r\n§B\r\n§T\r\n§E\r\nz\r\n")),
        row("marker line endings are outside bytes and inner lines follow the dominant ending", "a\r\n§B\nold\n§E\r\nz\r\n", Some("a\r\n§B\n§T\r\n§E\r\nz\r\n")),
        row("end marker is the last line without newline", "x\r\n§B\r\nold\r\n§E", Some("x\r\n§B\r\n§T\r\n§E")),
        row("block at the very start with bom", "\u{feff}§B\nold\n§E\n", Some("\u{feff}§B\n§T\n§E\n")),
        row("spaces and tabs around the marker lines are kept", " §B \t\nold\n\t§E  \n", Some(" §B \t\n§T\n\t§E  \n")),
        row("whitespace and missing final newline outside are kept", "  keep  \t\n§B\nold\n§E\n  keep2  ", Some("  keep  \t\n§B\n§T\n§E\n  keep2  ")),
        row("content after the block is untouched", "§B\nold\n§E\n# mine\n- a\n- b\n", Some("§B\n§T\n§E\n# mine\n- a\n- b\n")),
        row("old inside text contains a lookalike line", "§B\n<!-- not a marker -->\nold\n§E\n", Some("§B\n§T\n§E\n")),
        row("other managed blocks around are untouched", "<!-- dotskills:begin other -->\nx\n<!-- dotskills:end other -->\n§B\nold\n§E\n", Some("<!-- dotskills:begin other -->\nx\n<!-- dotskills:end other -->\n§B\n§T\n§E\n")),
        row("closed fence before the block is not a fence for the block", "```\nx\n```\n§B\nold\n§E\n", Some("```\nx\n```\n§B\n§T\n§E\n")),
        row("tilde fence closed by a longer fence", "~~~~\nx\n~~~~~\n§B\nold\n§E\n", Some("~~~~\nx\n~~~~~\n§B\n§T\n§E\n")),
        row("four space indent is not a fence", "    ```\n§B\nold\n§E\n", Some("    ```\n§B\n§T\n§E\n")),
        row("inner newline differing from the dominant ending is normalized", "a\r\nb\r\nc\r\n§B\n§T\n§E\r\n", Some("a\r\nb\r\nc\r\n§B\n§T\r\n§E\r\n")),
    ]);
}

#[test]
fn same_content_is_unchanged_table() {
    run_rows(&[
        row("lf", "x\n\n§B\n§T\n§E\n", None),
        row("crlf", "x\r\n\r\n§B\r\n§T\r\n§E\r\n", None),
        row("no final newline", "x\n\n§B\n§T\n§E", None),
        row("bom", "\u{feff}§B\n§T\n§E\n", None),
        row("spaces around markers", "  §B\t\n§T\n §E \n", None),
        row("block only", "§B\n§T\n§E\n", None),
    ]);
    // 바뀐 뒤에는 어떤 입력이든 두 번째 적용이 변화 0 이다(run_rows 가 모든 행에서 이미 확인한다). 여기서는 같은 바이트가 정말 그대로 나오는지 한 번 더 본다.
    let text = w("x\r\n\r\n§B\r\n§T\r\n§E\r\n");
    let first = plan_agents_block(Some(text.as_bytes()), TEXT).expect("plan");
    assert_eq!(first.new_bytes, None);
}

#[test]
fn marker_anomalies_are_errors_table() {
    // 어느 행이든 `agents-markers` 이고 메시지가 비어 있지 않다(바이트는 계획 단계에서 막힌다 — new_bytes 를 내지 않는다).
    let rows: Vec<(&str, &str)> = vec![
        ("begin only", "§B\nold\n"),
        ("end only", "old\n§E\n"),
        ("reversed order", "§E\nx\n§B\n"),
        ("two complete pairs", "§B\na\n§E\n§B\nb\n§E\n"),
        ("two begins and one end", "§B\n§B\nx\n§E\n"),
        ("one begin and two ends", "§B\nx\n§E\n§E\n"),
        ("pair inside a backtick fence", "```\n§B\nold\n§E\n```\n"),
        ("pair inside a tilde fence", "~~~\n§B\nx\n§E\n~~~\n"),
        ("begin outside and end inside a fence", "§B\nx\n```\n§E\n```\n"),
        ("fence never closed before the block", "```\ncode\n§B\nx\n§E\n"),
        ("indented fence with an info string", "  ```md\n§B\nx\n§E\n  ```\n"),
        ("crlf fence", "```\r\n§B\r\nx\r\n§E\r\n```\r\n"),
        ("backtick fence is not closed by tildes", "```\nx\n~~~\n§B\nold\n§E\n"),
        ("fence opened inside the block swallows the end marker", "§B\n```\nold\n§E\n"),
        ("single marker inside a fence", "```\n§B\n```\n"),
    ];
    let mut fails = Fails::default();
    for (name, input) in &rows {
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
fn marker_lookalikes_are_not_markers_table() {
    // 줄 전체(앞뒤 스페이스·탭을 뗀 것)가 마커와 정확히 같아야 마커다. 그 밖은 평범한 글이라 블록이 없는 것으로 보고 파일 끝에 덧붙인다.
    run_rows(&[
        row("marker quoted inside a sentence", "Use `§B` to start.\n", Some("Use `§B` to start.\n\n§B\n§T\n§E\n")),
        row("upper case marker", "<!-- DOTSKILLS:BEGIN HUMANIZE-CODEX -->\nx\n<!-- DOTSKILLS:END HUMANIZE-CODEX -->\n", Some("<!-- DOTSKILLS:BEGIN HUMANIZE-CODEX -->\nx\n<!-- DOTSKILLS:END HUMANIZE-CODEX -->\n\n§B\n§T\n§E\n")),
        row("fullwidth colon", "<!-- dotskills\u{ff1a}begin humanize-codex -->\nx\n", Some("<!-- dotskills\u{ff1a}begin humanize-codex -->\nx\n\n§B\n§T\n§E\n")),
        row("two spaces inside the comment", "<!--  dotskills:begin humanize-codex -->\nx\n", Some("<!--  dotskills:begin humanize-codex -->\nx\n\n§B\n§T\n§E\n")),
        row("longer block name", "<!-- dotskills:begin humanize-codex2 -->\nx\n<!-- dotskills:end humanize-codex2 -->\n", Some("<!-- dotskills:begin humanize-codex2 -->\nx\n<!-- dotskills:end humanize-codex2 -->\n\n§B\n§T\n§E\n")),
        row("text after the marker on the same line", "§B extra\nx\n§E extra\n", Some("§B extra\nx\n§E extra\n\n§B\n§T\n§E\n")),
        row("text before the marker on the same line", "- §B\nx\n- §E\n", Some("- §B\nx\n- §E\n\n§B\n§T\n§E\n")),
        row("non breaking space is not trimmed", "\u{a0}§B\nx\n\u{a0}§E\n", Some("\u{a0}§B\nx\n\u{a0}§E\n\n§B\n§T\n§E\n")),
        row("single comment about markers", "<!-- dotskills: managed by tool -->\n", Some("<!-- dotskills: managed by tool -->\n\n§B\n§T\n§E\n")),
    ]);
}

#[test]
fn invalid_input_errors_table() {
    // 파일 바이트: UTF-8 이 아니거나 NUL 이 있으면 `agents-encoding`(블록이 멀쩡해도).
    let rows: Vec<(&str, Vec<u8>)> = vec![
        ("invalid utf-8", b"# x\n\xFF\n".to_vec()),
        ("invalid utf-8 inside a valid block", [BEGIN.as_bytes(), b"\n\xFFold\n", END.as_bytes(), b"\n"].concat()),
        ("overlong utf-8", b"\xC0\xAF\n".to_vec()),
        ("truncated utf-8", b"a\xE2\x82".to_vec()),
        ("utf-8 encoded surrogate", b"\xED\xA0\x80\n".to_vec()),
        ("utf-16 le bom", b"\xFF\xFEa\0b\0".to_vec()),
        ("utf-16 be bom", b"\xFE\xFF\0a".to_vec()),
        ("nul in the middle", b"a\0b\n".to_vec()),
        ("nul after bom", b"\xEF\xBB\xBF\0".to_vec()),
        ("nul inside a valid block", format!("{BEGIN}\nold\0\n{END}\n").into_bytes()),
    ];
    let mut fails = Fails::default();
    for (name, bytes) in &rows {
        match plan_agents_block(Some(bytes), TEXT) {
            Ok(p) => fails.push(format!("[{name}] 오류여야 하는데 계획이 나왔다: {p:?}")),
            Err(e) => {
                if e.code != "agents-encoding" || e.message.is_empty() {
                    fails.push(format!("[{name}] 코드 {} (기대 agents-encoding), 메시지 {:?}", e.code, e.message));
                }
            }
        }
    }
    // 관리 문구: 비어 있거나 공백뿐이거나 NUL 이 있거나 마커를 품으면 `agents-input`(파일이 없어도, 있어도).
    let bad_texts = ["", "   ", "\n", " \t\r\n", "a\0b", BEGIN, END, "앞 <!-- dotskills:begin humanize-codex --> 뒤", "x\n<!-- dotskills:end humanize-codex -->\ny"];
    for text in bad_texts {
        for bytes in [None, Some(&b""[..]), Some(&b"# x\n"[..])] {
            match plan_agents_block(bytes, text) {
                Ok(p) => fails.push(format!("[text {text:?}] 오류여야 하는데 계획이 나왔다: {p:?}")),
                Err(e) => {
                    if e.code != "agents-input" || e.message.is_empty() {
                        fails.push(format!("[text {text:?}] 코드 {} (기대 agents-input)", e.code));
                    }
                }
            }
        }
    }
    fails.finish();
}

#[test]
fn unicode_and_multiline_text_table() {
    run_rows(&[
        Row { name: "multi line text in an lf file", input: "a\n", text: "첫째 줄\n둘째 줄", expect: Some("a\n\n§B\n첫째 줄\n둘째 줄\n§E\n") },
        Row { name: "multi line text in a crlf file", input: "a\r\n", text: "첫째 줄\n둘째 줄", expect: Some("a\r\n\r\n§B\r\n첫째 줄\r\n둘째 줄\r\n§E\r\n") },
        Row { name: "crlf inside the text follows the file ending", input: "a\n", text: "첫째 줄\r\n둘째 줄", expect: Some("a\n\n§B\n첫째 줄\n둘째 줄\n§E\n") },
        Row { name: "trailing newlines of the text are dropped", input: "a\n", text: "§T\n\n\r\n", expect: Some("a\n\n§B\n§T\n§E\n") },
        Row { name: "blank line inside the text is kept", input: "§B\nold\n§E\n", text: "위\n\n아래", expect: Some("§B\n위\n\n아래\n§E\n") },
        Row { name: "replace with a different text", input: "§B\n§T\n§E\n", text: "다른 문구", expect: Some("§B\n다른 문구\n§E\n") },
        Row { name: "leading spaces in the text are kept", input: "a\n", text: "  들여쓴 줄", expect: Some("a\n\n§B\n  들여쓴 줄\n§E\n") },
        Row { name: "text that looks like a fence is kept as is", input: "a\n", text: "```\n코드\n```", expect: Some("a\n\n§B\n```\n코드\n```\n§E\n") },
        row("hangul and emoji outside the block", "# 제목 ✅ 😀 e\u{301}\n§B\nold\n§E\n끝 ✅\n", Some("# 제목 ✅ 😀 e\u{301}\n§B\n§T\n§E\n끝 ✅\n")),
        row("line separators that are not newlines are kept", "a\u{2028}b\u{85}c\u{a0}d\n§B\nold\n§E\n", Some("a\u{2028}b\u{85}c\u{a0}d\n§B\n§T\n§E\n")),
        row("lone carriage return is not a line break", "a\rb\n§B\nold\n§E\n", Some("a\rb\n§B\n§T\n§E\n")),
        row("zero width and replacement characters outside the block", "\u{200b}\u{fffd}\n§B\nold\n§E\n", Some("\u{200b}\u{fffd}\n§B\n§T\n§E\n")),
        row("second bom is an ordinary character", "\u{feff}\u{feff}x\n", Some("\u{feff}\u{feff}x\n\n§B\n§T\n§E\n")),
    ]);
}

#[test]
fn big_files_are_fast_and_linear() {
    // 줄 수만 개: 가운데 블록을 바꾼다. 한도는 느슨하다 — 줄마다 문서를 다시 만드는 제곱 시간을 잡으려는 것이다.
    fn edit_middle(lines: usize) -> Duration {
        let head: String = (0..lines / 2).map(|i| format!("line {i} 한글 {}\r\n", "x".repeat(40))).collect();
        let tail: String = (lines / 2..lines).map(|i| format!("line {i} 한글 {}\r\n", "y".repeat(40))).collect();
        let input = format!("{head}{BEGIN}\r\nold one\r\nold two\r\n{END}\r\n{tail}");
        let want = format!("{head}{BEGIN}\r\n{TEXT}\r\n{END}\r\n{tail}");
        let started = Instant::now();
        let plan = plan_agents_block(Some(input.as_bytes()), TEXT).expect("plan");
        let elapsed = started.elapsed();
        assert!(plan.new_bytes.as_deref() == Some(want.as_bytes()), "큰 문서의 결과가 기대와 다르다(줄 {lines})");
        elapsed
    }
    let small = edit_middle(20_000).min(edit_middle(20_000));
    // 제곱 시간은 매번 똑같이 느리므로 최솟값으로 재도 잡힌다. 한 번만 재면 병렬 부하가 섞인다.
    let big = edit_middle(80_000).min(edit_middle(80_000)).min(edit_middle(80_000));
    assert!(big < Duration::from_secs(20), "너무 느리다: {big:?}");
    assert!(big.as_secs_f64() < 10.0 * small.as_secs_f64().max(0.05), "선형이 아니다: 2만 줄 {small:?}, 8만 줄 {big:?}");
    // 코드 펜스가 수십만 개: 모두 닫혀 있고 블록은 그 뒤에 있다.
    let fences: String = (0..100_000).map(|_| "```\nx\n```\n").collect();
    let input = format!("{fences}{BEGIN}\nold\n{END}\n");
    let started = Instant::now();
    let plan = plan_agents_block(Some(input.as_bytes()), TEXT).expect("plan");
    assert!(started.elapsed() < Duration::from_secs(20), "펜스가 많은 문서가 너무 느리다: {:?}", started.elapsed());
    assert!(plan.new_bytes.as_deref() == Some(format!("{fences}{BEGIN}\n{TEXT}\n{END}\n").as_bytes()));
    // 개행 없는 3 MB 한 줄: 파일 끝에 덧붙인다.
    let long_line = "z".repeat(3_000_000);
    let started = Instant::now();
    let plan = plan_agents_block(Some(long_line.as_bytes()), TEXT).expect("plan");
    assert!(started.elapsed() < Duration::from_secs(20), "긴 한 줄이 너무 느리다: {:?}", started.elapsed());
    assert!(plan.new_bytes.as_deref() == Some(format!("{long_line}\n\n{BEGIN}\n{TEXT}\n{END}\n").as_bytes()));
}
