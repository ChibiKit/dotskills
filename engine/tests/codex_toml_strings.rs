// ds12a2 계약 보충 1(Claude 반례 축) 시험 3건: 여러 줄 문자열 닫는 따옴표 3~5개, 하위 표만 있는 키, 여러 줄 인라인 표. 순수 함수 시험이다.
// 닫는 구분자는 따옴표 연속(3~5개)의 마지막 세 개이고 앞의 1~2개는 문자열 내용이다. 기대 바이트는 손으로 계산해 문자열 리터럴로 직접 썼다.
// 구현 과제는 이 파일을 고칠 수 없다.
mod codex_edit_common;

use codex_edit_common::*;
use dotskills::host::codex_apply::toml_edit::{list_codex_plugins, plan_codex_plugins, PluginsInput};
use std::collections::BTreeSet;

/// `Case` 에 "결과의 `[plugins]` 목록(파일 순서, 키와 enabled)"을 더한 행.
struct Row {
    name: &'static str,
    input: &'static str,
    on: &'static [&'static str],
    off: &'static [&'static str],
    expect: Option<&'static str>,
    changed: &'static [&'static str],
    listed: &'static [(&'static str, Option<bool>)],
}

const A_TRUE: &[(&str, Option<bool>)] = &[("a@m", Some(true))];

/// 행마다 `run_cases`(기대 바이트·바뀐 키·TOML 유효·두 번째 적용 변화 0)와 목록 검사(결과 바이트의 `list_codex_plugins` 가 모든 키를 파일 순서로 낸다)를 한다.
fn check_rows(rows: &[Row]) {
    let cases: Vec<Case> = rows
        .iter()
        .map(|r| Case { name: r.name, input: r.input, on: r.on, off: r.off, expect: r.expect, changed: r.changed })
        .collect();
    let mut fails = Fails::default();
    for r in rows {
        let Ok(plan) = plan_toml(Some(r.input.as_bytes()), r.on, r.off) else { continue };
        let out: Vec<u8> = plan.new_bytes.unwrap_or_else(|| r.input.as_bytes().to_vec());
        let want: Vec<(String, Option<bool>)> = r.listed.iter().map(|(k, e)| ((*k).to_owned(), *e)).collect();
        match list_codex_plugins(Some(&out)) {
            Ok(got) => {
                let got: Vec<(String, Option<bool>)> = got.into_iter().map(|e| (e.key, e.enabled)).collect();
                if got != want {
                    fails.push(format!("[{}] 목록이 다르다: 기대 {want:?} 실제 {got:?}\n  결과 {:?}", r.name, String::from_utf8_lossy(&out)));
                }
            }
            Err(e) => fails.push(format!("[{}] 결과의 목록이 오류: {e}", r.name)),
        }
    }
    let table = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| run_cases(&cases)));
    if let Err(payload) = table {
        let text = payload.downcast_ref::<String>().cloned().or_else(|| payload.downcast_ref::<&str>().map(|s| (*s).to_owned())).unwrap_or_default();
        fails.push(format!("표 시험 실패: {text}"));
    }
    fails.finish();
}

#[test]
fn multiline_string_terminators_with_extra_quotes_table() {
    check_rows(&[
        // 문자열이 `enabled` 앞 키의 값
        Row { name: "dq4 before enabled", input: "[plugins.\"a@m\"]\nnote = \"\"\"x\"\"\"\"\nenabled = false\n", on: &["a@m"], off: &[], expect: Some("[plugins.\"a@m\"]\nnote = \"\"\"x\"\"\"\"\nenabled = true\n"), changed: &["a@m"], listed: A_TRUE },
        Row { name: "dq5 before enabled", input: "[plugins.\"a@m\"]\nnote = \"\"\"x\"\"\"\"\"\nenabled = false\n", on: &["a@m"], off: &[], expect: Some("[plugins.\"a@m\"]\nnote = \"\"\"x\"\"\"\"\"\nenabled = true\n"), changed: &["a@m"], listed: A_TRUE },
        Row { name: "literal 4 before enabled", input: "[plugins.\"a@m\"]\nnote = '''x''''\nenabled = false\n", on: &["a@m"], off: &[], expect: Some("[plugins.\"a@m\"]\nnote = '''x''''\nenabled = true\n"), changed: &["a@m"], listed: A_TRUE },
        Row { name: "literal 5 before enabled", input: "[plugins.\"a@m\"]\nnote = '''x'''''\nenabled = false\n", on: &["a@m"], off: &[], expect: Some("[plugins.\"a@m\"]\nnote = '''x'''''\nenabled = true\n"), changed: &["a@m"], listed: A_TRUE },
        Row { name: "extra quote right after the opening", input: "[plugins.\"a@m\"]\nnote = \"\"\"\"x\"\"\"\nenabled = false\n", on: &["a@m"], off: &[], expect: Some("[plugins.\"a@m\"]\nnote = \"\"\"\"x\"\"\"\nenabled = true\n"), changed: &["a@m"], listed: A_TRUE },
        Row { name: "line ending backslash then dq4", input: "[plugins.\"a@m\"]\nnote = \"\"\"\nfirst \\\n   second\"\"\"\"\nenabled = false\n", on: &["a@m"], off: &[], expect: Some("[plugins.\"a@m\"]\nnote = \"\"\"\nfirst \\\n   second\"\"\"\"\nenabled = true\n"), changed: &["a@m"], listed: A_TRUE },
        Row { name: "literal lines with quotes inside then literal 4", input: "[plugins.\"a@m\"]\nnote = '''\nit's \"q\"\nend''''\nenabled = false\n", on: &["a@m"], off: &[], expect: Some("[plugins.\"a@m\"]\nnote = '''\nit's \"q\"\nend''''\nenabled = true\n"), changed: &["a@m"], listed: A_TRUE },
        Row { name: "quote pairs inside a plain terminator", input: "[plugins.\"a@m\"]\nnote = \"\"\"a \"\"b\"\" c\"\"\"\nenabled = false\n", on: &["a@m"], off: &[], expect: Some("[plugins.\"a@m\"]\nnote = \"\"\"a \"\"b\"\" c\"\"\"\nenabled = true\n"), changed: &["a@m"], listed: A_TRUE },
        Row { name: "comment with brackets after dq4", input: "[plugins.\"a@m\"]\nnote = \"\"\"x\"\"\"\" # c ] [\nenabled = false\n", on: &["a@m"], off: &[], expect: Some("[plugins.\"a@m\"]\nnote = \"\"\"x\"\"\"\" # c ] [\nenabled = true\n"), changed: &["a@m"], listed: A_TRUE },
        Row { name: "off after dq4", input: "[plugins.\"a@m\"]\nnote = \"\"\"x\"\"\"\"\nenabled = true\n", on: &[], off: &["a@m"], expect: Some("[plugins.\"a@m\"]\nnote = \"\"\"x\"\"\"\"\nenabled = false\n"), changed: &["a@m"], listed: &[("a@m", Some(false))] },
        // 문자열이 표 안 마지막 키-값 뒤이고 enabled 가 없다: 삽입 위치는 문자열 끝 뒤
        Row { name: "last key dq4 without enabled", input: "[plugins.\"a@m\"]\nnote = \"\"\"x\"\"\"\"\n", on: &["a@m"], off: &[], expect: Some("[plugins.\"a@m\"]\nnote = \"\"\"x\"\"\"\"\nenabled = true\n"), changed: &["a@m"], listed: A_TRUE },
        Row { name: "last key literal 5 then another table", input: "[plugins.\"a@m\"]\nnote = '''x'''''\n\n[windows]\nsandbox = \"e\"\n", on: &["a@m"], off: &[], expect: Some("[plugins.\"a@m\"]\nnote = '''x'''''\nenabled = true\n\n[windows]\nsandbox = \"e\"\n"), changed: &["a@m"], listed: A_TRUE },
        Row { name: "last key dq5 at end of file without newline", input: "[plugins.\"a@m\"]\nnote = \"\"\"x\"\"\"\"\"", on: &["a@m"], off: &[], expect: Some("[plugins.\"a@m\"]\nnote = \"\"\"x\"\"\"\"\"\nenabled = true"), changed: &["a@m"], listed: A_TRUE },
        Row { name: "multi line dq4 last key then trailing comment", input: "[plugins.\"a@m\"]\nnote = \"\"\"\nl1\nl2\"\"\"\"\n# tail\n", on: &["a@m"], off: &[], expect: Some("[plugins.\"a@m\"]\nnote = \"\"\"\nl1\nl2\"\"\"\"\nenabled = true\n# tail\n"), changed: &["a@m"], listed: A_TRUE },
        // 문자열이 다른 표 안에 있고 뒤 표를 켠다
        Row { name: "dq4 in an earlier table", input: "[windows]\nsandbox = \"\"\"x\"\"\"\"\n\n[plugins.\"a@m\"]\nenabled = false\n", on: &["a@m"], off: &[], expect: Some("[windows]\nsandbox = \"\"\"x\"\"\"\"\n\n[plugins.\"a@m\"]\nenabled = true\n"), changed: &["a@m"], listed: A_TRUE },
        Row { name: "dq4 in an earlier plugin table", input: "[plugins.\"a@m\"]\nnote = \"\"\"x\"\"\"\"\n\n[plugins.\"b@m\"]\nenabled = false\n", on: &["b@m"], off: &[], expect: Some("[plugins.\"a@m\"]\nnote = \"\"\"x\"\"\"\"\n\n[plugins.\"b@m\"]\nenabled = true\n"), changed: &["b@m"], listed: &[("a@m", None), ("b@m", Some(true))] },
        Row { name: "file order is kept in the list", input: "[plugins.\"b@m\"]\nnote = '''x''''\nenabled = true\n\n[plugins.\"a@m\"]\nenabled = false\n", on: &["a@m"], off: &[], expect: Some("[plugins.\"b@m\"]\nnote = '''x''''\nenabled = true\n\n[plugins.\"a@m\"]\nenabled = true\n"), changed: &["a@m"], listed: &[("b@m", Some(true)), ("a@m", Some(true))] },
        // 문자열이 점 키 표·점 키 앞
        Row { name: "dq4 before a plugins table with dotted keys", input: "note = \"\"\"x\"\"\"\"\n\n[plugins]\n\"a@m\".enabled = false\n\"b@m\".enabled = true\n", on: &["a@m"], off: &["b@m"], expect: Some("note = \"\"\"x\"\"\"\"\n\n[plugins]\n\"a@m\".enabled = true\n\"b@m\".enabled = false\n"), changed: &["a@m", "b@m"], listed: &[("a@m", Some(true)), ("b@m", Some(false))] },
        Row { name: "literal 5 before a root dotted key", input: "note = '''x'''''\nplugins.\"a@m\".enabled = false\n", on: &["a@m"], off: &[], expect: Some("note = '''x'''''\nplugins.\"a@m\".enabled = true\n"), changed: &["a@m"], listed: A_TRUE },
        Row { name: "dq4 as a dotted key value before its enabled", input: "[plugins]\n\"a@m\".note = \"\"\"x\"\"\"\"\n\"a@m\".enabled = false\n", on: &["a@m"], off: &[], expect: Some("[plugins]\n\"a@m\".note = \"\"\"x\"\"\"\"\n\"a@m\".enabled = true\n"), changed: &["a@m"], listed: A_TRUE },
        // 새 표 덧붙이기(문자열이 파일 끝)
        Row { name: "append after dq4", input: "note = \"\"\"x\"\"\"\"\n", on: &["a@m"], off: &[], expect: Some("note = \"\"\"x\"\"\"\"\n\n[plugins.\"a@m\"]\nenabled = true\n"), changed: &["a@m"], listed: A_TRUE },
        Row { name: "append after literal 5 without final newline", input: "note = '''x'''''", on: &["a@m"], off: &[], expect: Some("note = '''x'''''\n\n[plugins.\"a@m\"]\nenabled = true\n"), changed: &["a@m"], listed: A_TRUE },
    ]);
}

#[test]
fn sub_table_only_key_and_multiline_inline_flip_table() {
    // 결정 2: 하위 표로만 정의된 키는 '표가 없는 키'다(on → 파일 끝에 덧붙이기, off → 이미 꺼진 것).
    check_rows(&[
        Row { name: "sub table only on appends a header table", input: "[plugins.\"a@m\".extra]\nx = 1\n", on: &["a@m"], off: &[], expect: Some("[plugins.\"a@m\".extra]\nx = 1\n\n[plugins.\"a@m\"]\nenabled = true\n"), changed: &["a@m"], listed: A_TRUE },
        Row { name: "sub table only off is already off", input: "[plugins.\"a@m\".extra]\nx = 1\n", on: &[], off: &["a@m"], expect: None, changed: &[], listed: &[("a@m", None)] },
        Row { name: "sub table only on in a crlf file", input: "[plugins.\"a@m\".extra]\r\nx = 1\r\n", on: &["a@m"], off: &[], expect: Some("[plugins.\"a@m\".extra]\r\nx = 1\r\n\r\n[plugins.\"a@m\"]\r\nenabled = true\r\n"), changed: &["a@m"], listed: A_TRUE },
        Row { name: "sub table only on in a crlf file without final newline", input: "[plugins.\"a@m\".extra]\r\nx = 1", on: &["a@m"], off: &[], expect: Some("[plugins.\"a@m\".extra]\r\nx = 1\r\n\r\n[plugins.\"a@m\"]\r\nenabled = true\r\n"), changed: &["a@m"], listed: A_TRUE },
        Row { name: "sub table only followed by another table", input: "[plugins.\"a@m\".extra]\nx = 1\n\n[windows]\nsandbox = \"e\"\n", on: &["a@m"], off: &[], expect: Some("[plugins.\"a@m\".extra]\nx = 1\n\n[windows]\nsandbox = \"e\"\n\n[plugins.\"a@m\"]\nenabled = true\n"), changed: &["a@m"], listed: A_TRUE },
        Row { name: "sub table only between other tables", input: "[windows]\nx = 1\n\n[plugins.\"a@m\".extra]\ny = 2\n\n[mcp_servers.z]\ncommand = \"c\"\n", on: &["a@m"], off: &[], expect: Some("[windows]\nx = 1\n\n[plugins.\"a@m\".extra]\ny = 2\n\n[mcp_servers.z]\ncommand = \"c\"\n\n[plugins.\"a@m\"]\nenabled = true\n"), changed: &["a@m"], listed: A_TRUE },
        Row { name: "sub table only when the file already ends with a blank line", input: "[plugins.\"a@m\".extra]\nx = 1\n\n", on: &["a@m"], off: &[], expect: Some("[plugins.\"a@m\".extra]\nx = 1\n\n[plugins.\"a@m\"]\nenabled = true\n"), changed: &["a@m"], listed: A_TRUE },
        Row { name: "two sub tables of one key add one header", input: "[plugins.\"a@m\".one]\nx = 1\n[plugins.\"a@m\".two]\ny = 2\n", on: &["a@m"], off: &[], expect: Some("[plugins.\"a@m\".one]\nx = 1\n[plugins.\"a@m\".two]\ny = 2\n\n[plugins.\"a@m\"]\nenabled = true\n"), changed: &["a@m"], listed: A_TRUE },
        Row { name: "flip of a header table and append of a sub table only key", input: "[plugins.\"b@m\"]\nenabled = false\n\n[plugins.\"a@m\".extra]\nx = 1\n", on: &["a@m", "b@m"], off: &[], expect: Some("[plugins.\"b@m\"]\nenabled = true\n\n[plugins.\"a@m\".extra]\nx = 1\n\n[plugins.\"a@m\"]\nenabled = true\n"), changed: &["a@m", "b@m"], listed: &[("b@m", Some(true)), ("a@m", Some(true))] },
        Row { name: "off for the sub table only key and a flip for another key", input: "[plugins.\"a@m\".extra]\nx = 1\n\n[plugins.\"b@m\"]\nenabled = true\n", on: &[], off: &["a@m", "b@m"], expect: Some("[plugins.\"a@m\".extra]\nx = 1\n\n[plugins.\"b@m\"]\nenabled = false\n"), changed: &["b@m"], listed: &[("a@m", None), ("b@m", Some(false))] },
        Row { name: "two sub table only keys are appended sorted but listed in file order", input: "[plugins.\"b@m\".e]\nx = 1\n\n[plugins.\"a@m\".e]\nx = 2\n", on: &["b@m", "a@m"], off: &[], expect: Some("[plugins.\"b@m\".e]\nx = 1\n\n[plugins.\"a@m\".e]\nx = 2\n\n[plugins.\"a@m\"]\nenabled = true\n\n[plugins.\"b@m\"]\nenabled = true\n"), changed: &["a@m", "b@m"], listed: &[("b@m", Some(true)), ("a@m", Some(true))] },
        // 결정 3: 여러 줄 인라인 표의 `enabled` 값 뒤집기는 지원한다.
        Row { name: "multi line inline table on", input: "[plugins]\n\"a@m\" = {\n  enabled = false,\n}\n", on: &["a@m"], off: &[], expect: Some("[plugins]\n\"a@m\" = {\n  enabled = true,\n}\n"), changed: &["a@m"], listed: A_TRUE },
        Row { name: "multi line inline table off with other keys", input: "[plugins]\n\"a@m\" = {\n  x = 1,\n  enabled = true,\n  y = 2\n}\n", on: &[], off: &["a@m"], expect: Some("[plugins]\n\"a@m\" = {\n  x = 1,\n  enabled = false,\n  y = 2\n}\n"), changed: &["a@m"], listed: &[("a@m", Some(false))] },
        Row { name: "root dotted multi line inline table without trailing comma", input: "plugins.\"a@m\" = {\n  enabled = false\n}\n", on: &["a@m"], off: &[], expect: Some("plugins.\"a@m\" = {\n  enabled = true\n}\n"), changed: &["a@m"], listed: A_TRUE },
        Row { name: "multi line inline table next to a one line one", input: "[plugins]\n\"a@m\" = {\n  enabled = false,\n}\n\"b@m\" = { enabled = true }\n", on: &["a@m"], off: &[], expect: Some("[plugins]\n\"a@m\" = {\n  enabled = true,\n}\n\"b@m\" = { enabled = true }\n"), changed: &["a@m"], listed: &[("a@m", Some(true)), ("b@m", Some(true))] },
        Row { name: "multi line inline table in a crlf file", input: "[plugins]\r\n\"a@m\" = {\r\n  enabled = false,\r\n}\r\n", on: &["a@m"], off: &[], expect: Some("[plugins]\r\n\"a@m\" = {\r\n  enabled = true,\r\n}\r\n"), changed: &["a@m"], listed: A_TRUE },
        Row { name: "multi line inline table already right", input: "[plugins]\n\"a@m\" = {\n  enabled = true,\n}\n", on: &["a@m"], off: &[], expect: None, changed: &[], listed: A_TRUE },
        Row { name: "multi line inline table without enabled and off is already off", input: "[plugins]\n\"a@m\" = {\n  x = 1,\n}\n", on: &[], off: &["a@m"], expect: None, changed: &[], listed: &[("a@m", None)] },
    ]);
    // `enabled` 가 없는 여러 줄 인라인 표에 줄을 끼워야 하는 경우만 계속 `toml-unsupported`(후행 쉼표가 있든 없든).
    for (name, input) in [
        ("multi line inline table without enabled, trailing comma", "[plugins]\n\"a@m\" = {\n  x = 1,\n}\n"),
        ("multi line inline table without enabled, no trailing comma", "[plugins]\n\"a@m\" = {\n  x = 1\n}\n"),
    ] {
        let err = plan_toml(Some(input.as_bytes()), &["a@m"], &[]).expect_err(name);
        assert_eq!(err.code, "toml-unsupported", "[{name}]");
        assert!(!err.message.is_empty(), "[{name}] 메시지가 비었다");
    }
}

type SmallResult = (Result<Option<Vec<u8>>, &'static str>, Result<Vec<(String, Option<bool>)>, &'static str>);

/// 256 KiB 스택 스레드에서 계획(켜기 집합 `on`)과 목록을 돌린다. 스택을 넘기면 프로세스가 죽으므로 시험이 실패한다.
fn on_small_stack(doc: String, on: &'static [&'static str]) -> SmallResult {
    let handle = std::thread::Builder::new()
        .stack_size(256 * 1024)
        .spawn(move || {
            let on: BTreeSet<String> = on.iter().map(|s| (*s).to_owned()).collect();
            let off = BTreeSet::new();
            let plan = plan_codex_plugins(Some(doc.as_bytes()), &PluginsInput { on: &on, off: &off }).map(|p| p.new_bytes).map_err(|e| e.code);
            let list = list_codex_plugins(Some(doc.as_bytes())).map(|v| v.into_iter().map(|e| (e.key, e.enabled)).collect()).map_err(|e| e.code);
            (plan, list)
        })
        .expect("spawn");
    handle.join().expect("스택을 넘겼거나 패닉했다")
}

#[test]
fn deep_nesting_after_extra_quote_terminators_is_rejected_on_a_small_stack() {
    // 구현의 깊은 중첩 한도는 128 이고 `toml` 1.1.6 파서 자체의 재귀 한도는 80 이다. 둘 다 넘는 깊이(200 이상)만 거절을 기대하고,
    // 한도 안(40)은 정상 수용과 올바른 결과를 기대한다. 따옴표 4~5개로 끝나는 여러 줄 문자열이 앞에 있어도 깊이를 세야 한다.
    let strings = [
        ("dq4", "\"\"\"x\"\"\"\""),
        ("dq5", "\"\"\"x\"\"\"\"\""),
        ("literal 4", "'''x''''"),
        ("literal 5", "'''x'''''"),
    ];
    let mut fails = Fails::default();
    for (label, string) in strings {
        for depth in [200usize, 5_000, 100_000] {
            let doc = format!("a = {string}\nb = {}{}\n", "[".repeat(depth), "]".repeat(depth));
            let (plan, list) = on_small_stack(doc, &["a@m"]);
            if plan != Err("toml-unparseable") {
                fails.push(format!("[{label} depth {depth}] plan 이 toml-unparseable 이 아니다: {:?}", plan.map(|b| b.map(|v| v.len()))));
            }
            if list != Err("toml-unparseable") {
                fails.push(format!("[{label} depth {depth}] list 가 toml-unparseable 이 아니다: {list:?}"));
            }
        }
        // 대조군: 한도 안 깊이는 받아들이고 `[plugins]` 편집이 맞다.
        let depth = 40;
        let doc = format!("a = {string}\nb = {}{}\n\n[plugins.\"a@m\"]\nenabled = false\n", "[".repeat(depth), "]".repeat(depth));
        let want = doc.replace("enabled = false", "enabled = true");
        let (plan, list) = on_small_stack(doc, &["a@m"]);
        match plan {
            Ok(Some(bytes)) => {
                if bytes != want.as_bytes() {
                    fails.push(format!("[{label} depth {depth}] 편집 결과가 기대와 다르다: {:?}", String::from_utf8_lossy(&bytes)));
                }
            }
            other => fails.push(format!("[{label} depth {depth}] 받아들여 켜야 한다: {:?}", other.map(|b| b.map(|v| v.len())))),
        }
        if list != Ok(vec![("a@m".to_owned(), Some(false))]) {
            fails.push(format!("[{label} depth {depth}] list 가 다르다: {list:?}"));
        }
    }
    fails.finish();
}
