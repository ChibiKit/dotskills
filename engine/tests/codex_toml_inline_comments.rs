// ds12a2 계약 보충 2(Claude 반례 축, 2회차 검수) 시험 2건: 여러 줄 인라인 표 안의 주석(쉼표·닫는 중괄호·등호·따옴표가 든 주석)이 `enabled` 를 가리면,
// 꺼야 하는 키가 `Ok(변화 없음)` 으로 조용히 남는다(목록에는 계속 켜짐). 주석은 `#` 부터 줄 끝까지이며 문자열 안의 `#` 은 주석이 아니다.
// 결정: 주석이 있는 여러 줄 인라인 표의 `enabled` 값 뒤집기를 지원한다. 위치를 못 찾는 드문 문자열 모양은 `toml-unsupported` 로 시끄럽게 실패해도 되지만
// `Ok` 이면서 원하는 상태가 아닌 채로 남아서는 안 된다(조용한 무동작 금지). 기대 바이트는 손으로 계산해 문자열 리터럴로 직접 썼다. 구현 과제는 이 파일을 고칠 수 없다.
mod codex_edit_common;

use codex_edit_common::*;
use dotskills::host::codex_apply::toml_edit::list_codex_plugins;

#[test]
fn comments_inside_multiline_inline_tables_do_not_hide_enabled_table() {
    let cases = [
        Case { name: "comma in a comment before enabled, off", input: "[plugins]\n\"a@m\" = {\n  # one, two\n  enabled = true,\n}\n", on: &[], off: &["a@m"], expect: Some("[plugins]\n\"a@m\" = {\n  # one, two\n  enabled = false,\n}\n"), changed: &["a@m"] },
        Case { name: "comma in a comment before enabled, on", input: "[plugins]\n\"a@m\" = {\n  # one, two\n  enabled = false,\n}\n", on: &["a@m"], off: &[], expect: Some("[plugins]\n\"a@m\" = {\n  # one, two\n  enabled = true,\n}\n"), changed: &["a@m"] },
        Case { name: "closing brace in a comment", input: "[plugins]\n\"a@m\" = {\n  # }\n  enabled = true,\n}\n", on: &[], off: &["a@m"], expect: Some("[plugins]\n\"a@m\" = {\n  # }\n  enabled = false,\n}\n"), changed: &["a@m"] },
        Case { name: "equals and comma in a comment", input: "[plugins]\n\"a@m\" = {\n  # x = 1, y\n  enabled = true\n}\n", on: &[], off: &["a@m"], expect: Some("[plugins]\n\"a@m\" = {\n  # x = 1, y\n  enabled = false\n}\n"), changed: &["a@m"] },
        Case { name: "quotes in a comment", input: "[plugins]\n\"a@m\" = {\n  # it's \"q\", ok\n  enabled = false,\n}\n", on: &["a@m"], off: &[], expect: Some("[plugins]\n\"a@m\" = {\n  # it's \"q\", ok\n  enabled = true,\n}\n"), changed: &["a@m"] },
        Case { name: "comment after a value on the same line", input: "[plugins]\n\"a@m\" = {\n  x = 1, # keep, this }\n  enabled = true, # last, one }\n}\n", on: &[], off: &["a@m"], expect: Some("[plugins]\n\"a@m\" = {\n  x = 1, # keep, this }\n  enabled = false, # last, one }\n}\n"), changed: &["a@m"] },
        Case { name: "comment in a crlf file", input: "[plugins]\r\n\"a@m\" = {\r\n  # one, two }\r\n  enabled = true,\r\n}\r\n", on: &[], off: &["a@m"], expect: Some("[plugins]\r\n\"a@m\" = {\r\n  # one, two }\r\n  enabled = false,\r\n}\r\n"), changed: &["a@m"] },
        Case { name: "hash inside a string is not a comment", input: "[plugins]\n\"a@m\" = {\n  note = \"a # b, c\",\n  enabled = true\n}\n", on: &[], off: &["a@m"], expect: Some("[plugins]\n\"a@m\" = {\n  note = \"a # b, c\",\n  enabled = false\n}\n"), changed: &["a@m"] },
        Case { name: "comment next to a one line table of another key", input: "[plugins]\n\"a@m\" = {\n  # c, d }\n  enabled = false,\n}\n\"b@m\" = { enabled = true }\n", on: &["a@m"], off: &["b@m"], expect: Some("[plugins]\n\"a@m\" = {\n  # c, d }\n  enabled = true,\n}\n\"b@m\" = { enabled = false }\n"), changed: &["a@m", "b@m"] },
        Case { name: "already right with a comment", input: "[plugins]\n\"a@m\" = {\n  # c, d }\n  enabled = true,\n}\n", on: &["a@m"], off: &[], expect: None, changed: &[] },
        Case { name: "already off with a comment", input: "[plugins]\n\"a@m\" = {\n  # c, d }\n  enabled = false,\n}\n", on: &[], off: &["a@m"], expect: None, changed: &[] },
    ];
    run_cases(&cases);
}

#[test]
fn an_unlocatable_enabled_is_never_a_silent_no_op() {
    // 위치를 못 찾으면 `toml-unsupported` 로 실패해도 된다. 성공(`Ok`)이면 결과 바이트의 목록이 요청한 상태여야 한다.
    let docs: [(&str, &str); 4] = [
        ("triple basic string with a quote and a comma", "[plugins]\n\"a@m\" = {\n  note = \"\"\" a \" b, c \"\"\",\n  enabled = true\n}\n"),
        ("triple literal string with a quote and a comma", "[plugins]\n\"a@m\" = {\n  note = ''' a ' b, c ''',\n  enabled = true\n}\n"),
        ("comment with a triple quote", "[plugins]\n\"a@m\" = {\n  # \"\"\" x, y\n  enabled = true\n}\n"),
        ("comment with an unbalanced quote", "[plugins]\n\"a@m\" = {\n  # it's, ok\n  enabled = true\n}\n"),
    ];
    let mut fails = Fails::default();
    for (name, doc) in docs {
        for (want, on, off) in [(false, &[][..], &["a@m"][..]), (true, &["a@m"][..], &[][..])] {
            // 시작 상태가 요청과 같으면 변화가 없는 것이 맞으므로, 반대 상태의 문서로 바꿔 시험한다.
            let input = if want { doc.replace("enabled = true", "enabled = false") } else { doc.to_owned() };
            match plan_toml(Some(input.as_bytes()), on, off) {
                Ok(plan) => {
                    let out: Vec<u8> = plan.new_bytes.unwrap_or_else(|| input.as_bytes().to_vec());
                    match list_codex_plugins(Some(&out)) {
                        Ok(entries) => {
                            let got: Vec<(String, Option<bool>)> = entries.into_iter().map(|e| (e.key, e.enabled)).collect();
                            if got != vec![("a@m".to_owned(), Some(want))] {
                                fails.push(format!("[{name} want {want}] Ok 인데 상태가 요청과 다르다(조용한 무동작): {got:?}\n  결과 {:?}", String::from_utf8_lossy(&out)));
                            }
                        }
                        Err(e) => fails.push(format!("[{name} want {want}] 결과의 목록이 오류: {}", e.code)),
                    }
                }
                Err(e) => {
                    if e.code != "toml-unsupported" {
                        fails.push(format!("[{name} want {want}] 오류 코드가 toml-unsupported 가 아니다: {}", e.code));
                    }
                }
            }
        }
    }
    fails.finish();
}
