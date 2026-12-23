// ds12a 계약 시험 1/3: `~/.codex/config.toml` 의 `[plugins]` 절 검증·깊은 중첩·모양/지원 안 함 오류. 순수 함수 시험이다.
// 편집·목록 11건은 ds12a2 의 codex_toml_edit 로 옮겼다. 구현 과제는 이 파일을 고칠 수 없다.
mod codex_edit_common;

use codex_edit_common::*;
use dotskills::host::codex_apply::toml_edit::list_codex_plugins;

#[test]
fn shape_and_unsupported_errors_table() {
    // (이름, 입력, 켤 키, 끌 키, 기대 오류 코드). 어느 행이든 바이트는 계획 단계에서 막힌다(new_bytes 를 내지 않는다).
    type RemoveCase<'a> = (&'a str, &'a str, Vec<&'a str>, Vec<&'a str>, &'a str);
    let rows: Vec<RemoveCase<'_>> = vec![
        ("plugins is a string", "plugins = \"x\"\n", vec!["a@m"], vec![], "toml-shape"),
        ("plugins is an array", "plugins = [1]\n", vec!["a@m"], vec![], "toml-shape"),
        ("plugins is a string with only off keys", "plugins = \"x\"\n", vec![], vec!["a@m"], "toml-shape"),
        ("target is not a table", "[plugins]\n\"a@m\" = true\n", vec!["a@m"], vec![], "toml-shape"),
        ("enabled is a string", "[plugins.\"a@m\"]\nenabled = \"yes\"\n", vec!["a@m"], vec![], "toml-shape"),
        ("enabled is a string for an off key", "[plugins.\"a@m\"]\nenabled = \"yes\"\n", vec![], vec!["a@m"], "toml-shape"),
        ("enabled is an integer", "[plugins.\"a@m\"]\nenabled = 1\n", vec!["a@m"], vec![], "toml-shape"),
        ("enabled is an array", "[plugins.\"a@m\"]\nenabled = [true]\n", vec!["a@m"], vec![], "toml-shape"),
        ("inline enabled is a string", "[plugins]\n\"a@m\" = { enabled = \"true\" }\n", vec!["a@m"], vec![], "toml-shape"),
        ("dotted enabled is an integer", "plugins.\"a@m\".enabled = 1\n", vec!["a@m"], vec![], "toml-shape"),
        ("array of tables", "[[plugins.\"a@m\"]]\nenabled = true\n", vec!["a@m"], vec![], "toml-shape"),
        ("dotted key without enabled cannot be edited", "[plugins]\n\"a@m\".x = 1\n", vec!["a@m"], vec![], "toml-unsupported"),
        ("root dotted key without enabled cannot be edited", "plugins.\"a@m\".x = 1\n", vec!["a@m"], vec![], "toml-unsupported"),
        ("same key in both sets", "[plugins.\"a@m\"]\nenabled = true\n", vec!["a@m"], vec!["a@m"], "toml-input"),
    ];
    let mut fails = Fails::default();
    for (name, input, on, off, code) in &rows {
        match plan_toml(Some(input.as_bytes()), on, off) {
            Ok(p) => fails.push(format!("[{name}] 오류여야 하는데 계획이 나왔다: {p:?}")),
            Err(e) => {
                if e.code != *code || e.message.is_empty() {
                    fails.push(format!("[{name}] 코드 {} (기대 {code}), 메시지 {:?}", e.code, e.message));
                }
            }
        }
    }
    // 파일이 없어도 두 집합이 겹치면 입력 오류다.
    match plan_toml(None, &["a@m"], &["a@m"]) {
        Ok(p) => fails.push(format!("[conflict without file] 오류여야 한다: {p:?}")),
        Err(e) => {
            if e.code != "toml-input" {
                fails.push(format!("[conflict without file] 코드 {}", e.code));
            }
        }
    }
    // 할 일이 없으면(두 집합이 비면) 모양이 이상해도 오류가 아니다(문법만 본다).
    match plan_toml(Some(b"plugins = \"x\"\n"), &[], &[]) {
        Ok(p) => {
            if p.new_bytes.is_some() {
                fails.push("[nothing to do] 바이트를 바꿨다".to_owned());
            }
        }
        Err(e) => fails.push(format!("[nothing to do] 오류: {e}")),
    }
    fails.finish();
}

#[test]
fn invalid_documents_are_unparseable_table() {
    // 각 입력은 켤 키가 있든, 끌 키만 있든, 아무것도 없든 `toml-unparseable` 이다(검증은 항상 먼저). 계획은 쓰지 않으므로 파일은 그대로다.
    let rows: Vec<(&str, Vec<u8>)> = vec![
        ("unterminated header", b"[plugins\"a@m\"\nenabled = true\n".to_vec()),
        ("missing value", b"a = \n".to_vec()),
        ("two assignments on one line", b"a = 1 b = 2\n".to_vec()),
        ("duplicate table", b"[plugins.\"a@m\"]\nenabled = true\n[plugins.\"a@m\"]\nenabled = false\n".to_vec()),
        ("duplicate table with another spelling", b"[plugins.\"a@m\"]\nenabled = true\n[plugins.'a@m']\nenabled = false\n".to_vec()),
        ("duplicate key in a table", b"[plugins.\"a@m\"]\nenabled = true\nenabled = false\n".to_vec()),
        ("duplicate root key", b"a = 1\na = 2\n".to_vec()),
        ("table redefined after dotted keys", b"plugins.\"a@m\".enabled = true\n[plugins.\"a@m\"]\nenabled = false\n".to_vec()),
        ("double bom", b"\xEF\xBB\xBF\xEF\xBB\xBF[plugins]\n".to_vec()),
        ("garbage after bom", b"\xEF\xBB\xBF@@@\n".to_vec()),
        ("nul after bom", b"\xEF\xBB\xBF\0".to_vec()),
        ("nul in the middle", b"a = 1\0\n".to_vec()),
        ("nul in a comment", b"# c\0\n".to_vec()),
        ("invalid utf-8 in a string", b"a = \"\xFF\"\n".to_vec()),
        ("overlong utf-8", b"a = \"\xC0\xAF\"\n".to_vec()),
        ("truncated utf-8", b"a = \"\xE2\x82\"\n".to_vec()),
        ("utf-8 encoded surrogate", b"a = \"\xED\xA0\x80\"\n".to_vec()),
        ("utf-16 le bom", b"\xFF\xFEa\0=\x001\0".to_vec()),
        ("utf-16 be bom", b"\xFE\xFF\0a".to_vec()),
        ("lone surrogate escape", b"a = \"\\uD800\"\n".to_vec()),
        ("raw control character in a string", b"a = \"\x01\"\n".to_vec()),
        ("raw control character in a header key", b"[plugins.\"a\x01@m\"]\n".to_vec()),
        ("invalid byte inside a plugin key", b"[plugins.\"\xFF@m\"]\nenabled = false\n".to_vec()),
        ("lone surrogate escape inside a plugin key", b"[plugins.\"\\uD800@m\"]\nenabled = false\n".to_vec()),
    ];
    let mut fails = Fails::default();
    for (name, bytes) in &rows {
        for (on, off) in [(&["a@m"][..], &[][..]), (&[][..], &["a@m"][..]), (&[][..], &[][..])] {
            match plan_toml(Some(bytes), on, off) {
                Ok(p) => fails.push(format!("[{name}] on={on:?} off={off:?}: 오류여야 하는데 계획이 나왔다: {p:?}")),
                Err(e) => {
                    if e.code != "toml-unparseable" || e.message.is_empty() {
                        fails.push(format!("[{name}] on={on:?} off={off:?}: 코드 {} (기대 toml-unparseable), 메시지 {:?}", e.code, e.message));
                    }
                }
            }
        }
        match list_codex_plugins(Some(bytes)) {
            Ok(v) => fails.push(format!("[{name}] list 도 오류여야 한다: {v:?}")),
            Err(e) => {
                if e.code != "toml-unparseable" {
                    fails.push(format!("[{name}] list 코드 {}", e.code));
                }
            }
        }
    }
    fails.finish();
}

#[test]
fn deep_nesting_does_not_overflow_the_stack() {
    // 깊이 10만 배열과 인라인 표. 올바른 TOML 이다. 계획이 끝까지 돌아와야 하고(스택 1 MiB 스레드), 받아들이면 `[plugins]` 편집이 맞아야 하며,
    // 거부하면 `toml-unparseable` 이어야 한다. 재귀로 스택을 넘기면 안 된다.
    let depth = 100_000;
    let docs = [
        format!("x = {}{}\n[plugins.\"a@m\"]\nenabled = false\n", "[".repeat(depth), "]".repeat(depth)),
        format!("x = {}1{}\n[plugins.\"a@m\"]\nenabled = false\n", "{a=".repeat(depth), "}".repeat(depth)),
    ];
    for doc in docs {
        let want_tail = "[plugins.\"a@m\"]\nenabled = true\n";
        let handle = std::thread::Builder::new()
            .stack_size(1 << 20)
            .spawn(move || plan_toml(Some(doc.as_bytes()), &["a@m"], &[]))
            .expect("spawn");
        let result = handle.join().expect("스택을 넘겼거나 패닉했다");
        match result {
            Ok(plan) => {
                let got = String::from_utf8(plan.new_bytes.expect("받아들였다면 켜져야 한다")).expect("utf-8");
                assert!(got.ends_with(want_tail), "깊은 문서의 편집 결과가 틀렸다");
            }
            Err(e) => assert_eq!(e.code, "toml-unparseable"),
        }
    }
}
