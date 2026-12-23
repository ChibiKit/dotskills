// ds12a2 계약 보충 3(GPT 86-D 반려 P2 2건) 시험 2건: 목록(`list_codex_plugins`)이 주석을 구조로 읽는 결함, 배열 표 머리글(`[[plugins."k"]]`) 항목 누락.
// 목록은 파일 순서로 모든 `[plugins]` 항목을 낸다(표가 아닌 배열 표 항목은 `enabled: None`). 주석은 `#` 부터 줄 끝이며 문자열 안의 `#` 은 주석이 아니다.
// 기대 목록은 손으로 계산했다. 구현 과제는 이 파일을 고칠 수 없다.
mod codex_edit_common;

use codex_edit_common::*;
use dotskills::host::codex_apply::toml_edit::list_codex_plugins;

fn listed(input: &str) -> Result<Vec<(String, Option<bool>)>, String> {
    list_codex_plugins(Some(input.as_bytes())).map(|v| v.into_iter().map(|e| (e.key, e.enabled)).collect()).map_err(|e| e.code.to_owned())
}

fn want(items: &[(&str, Option<bool>)]) -> Result<Vec<(String, Option<bool>)>, String> {
    Ok(items.iter().map(|(k, e)| ((*k).to_owned(), *e)).collect())
}

type PluginListCase<'a> = (&'a str, &'a str, &'a [(&'a str, Option<bool>)]);

#[test]
fn comments_never_change_the_listed_entries_table() {
    let rows: [PluginListCase<'_>; 10] = [
        ("closing brace comment inside a root inline plugins table", "plugins = {\n# }\n\"z@m\" = { enabled = true },\n\"a@m\" = { enabled = false },\n}\n", &[("z@m", Some(true)), ("a@m", Some(false))]),
        ("comma comment inside a root inline plugins table", "plugins = {\n  # one, two\n  \"z@m\" = { enabled = true },\n  \"a@m\" = { enabled = false }\n}\n", &[("z@m", Some(true)), ("a@m", Some(false))]),
        ("equals comment inside a root inline plugins table", "plugins = {\n  # x = 1, y\n  \"z@m\" = { enabled = true },\n}\n", &[("z@m", Some(true))]),
        ("quote comment inside a root inline plugins table", "plugins = {\n  # it's \"q\", }\n  \"z@m\" = { enabled = true },\n  \"a@m\" = { enabled = false },\n}\n", &[("z@m", Some(true)), ("a@m", Some(false))]),
        ("comment after a value inside the inline table", "plugins = {\n  \"z@m\" = { enabled = true }, # keep, }\n  \"a@m\" = { enabled = false }, # last = }\n}\n", &[("z@m", Some(true)), ("a@m", Some(false))]),
        ("crlf comment inside a root inline plugins table", "plugins = {\r\n  # }\r\n  \"z@m\" = { enabled = true },\r\n  \"a@m\" = { enabled = false },\r\n}\r\n", &[("z@m", Some(true)), ("a@m", Some(false))]),
        ("equals only comment is not a key", "[plugins]\n# = ignored\n\"a@m\".enabled = true\n\"#\".enabled = false\n", &[("a@m", Some(true)), ("#", Some(false))]),
        ("comment that looks like a key path", "[plugins]\n# \"b@m\".enabled = true\n\"a@m\".enabled = false\n", &[("a@m", Some(false))]),
        ("comment lines between header tables", "# top = 1\n[plugins.\"z@m\"]\n# enabled = false\nenabled = true # tail = }\n\n# [plugins.\"x@m\"]\n[plugins.\"a@m\"]\nenabled = false\n", &[("z@m", Some(true)), ("a@m", Some(false))]),
        ("hash inside a string is not a comment", "[plugins]\n\"a#b@m\".enabled = true\n\"c@m\".note = \"x # y = z\"\n", &[("a#b@m", Some(true)), ("c@m", None)]),
    ];
    let mut fails = Fails::default();
    for (name, input, items) in rows {
        let got = listed(input);
        let expected = want(items);
        if got != expected {
            fails.push(format!("[{name}] 목록이 다르다: 기대 {expected:?} 실제 {got:?}"));
        }
    }
    fails.finish();
}

#[test]
fn array_of_tables_headers_are_listed_in_file_order_table() {
    let rows: [PluginListCase<'_>; 7] = [
        ("two array tables", "[[plugins.\"z@m\"]]\nenabled = true\n[[plugins.\"a@m\"]]\nenabled = false\n", &[("z@m", None), ("a@m", None)]),
        ("array table between header tables", "[plugins.\"b@m\"]\nenabled = true\n[[plugins.\"z@m\"]]\nenabled = false\n[plugins.\"a@m\"]\nenabled = false\n", &[("b@m", Some(true)), ("z@m", None), ("a@m", Some(false))]),
        ("same array table twice is one entry", "[[plugins.\"z@m\"]]\nx = 1\n[[plugins.\"z@m\"]]\nx = 2\n", &[("z@m", None)]),
        ("array table with a sub table", "[[plugins.\"z@m\"]]\nx = 1\n[plugins.\"z@m\".extra]\ny = 2\n[plugins.\"a@m\"]\nenabled = true\n", &[("z@m", None), ("a@m", Some(true))]),
        ("array table in a crlf file", "[[plugins.\"z@m\"]]\r\nenabled = true\r\n[plugins.\"a@m\"]\r\nenabled = false\r\n", &[("z@m", None), ("a@m", Some(false))]),
        ("array table after a dotted key", "[plugins]\n\"c@m\".enabled = true\n[[plugins.\"z@m\"]]\nx = 1\n", &[("c@m", Some(true)), ("z@m", None)]),
        ("array table with a comment line", "# [[plugins.\"x@m\"]]\n[[plugins.\"z@m\"]] # tail ]]\nx = 1\n", &[("z@m", None)]),
    ];
    let mut fails = Fails::default();
    for (name, input, items) in rows {
        let got = listed(input);
        let expected = want(items);
        if got != expected {
            fails.push(format!("[{name}] 목록이 다르다: 기대 {expected:?} 실제 {got:?}"));
        }
    }
    fails.finish();
}
