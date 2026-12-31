// ds11a1 계약 시험 1/3: settings.json 읽기·검증·계획(플러그인·훅 판정)·글자 단위 편집. 순수 함수 호출만 한다.
// 원본 ds11a 의 apply_settings_bytes.rs 사례를 함수 단위로 옮겼다(같은 입력·같은 기대 바이트). 구현 과제는 이 파일을 고칠 수 없다.
#![allow(non_snake_case)]

use crate::apply_common::{bs_json, fwd as fwd_path, msys, settings_base, settings_expected_lf};
use dotskills::host::claude_apply::settings_edit::{
    hook_is_removed, hook_text, normalize_path, plan_settings, split_command_tokens, validate_settings,
};
use crate::settings_edit_common::*;

mod hooks;

// ---- 공백만 바꾸는 변환(제거 규칙과 교환 가능해야 한다: 변환(기대) == 기대(변환)) ----

fn crlf(s: &str) -> String {
    s.replace('\n', "\r\n")
}
fn cr_only(s: &str) -> String {
    s.replace('\n', "\r")
}
fn tabify(s: &str) -> String {
    let mut out = String::new();
    for (i, line) in s.split('\n').enumerate() {
        if i > 0 {
            out.push('\n');
        }
        let n = line.len() - line.trim_start_matches(' ').len();
        out.push_str(&"\t".repeat(n / 2));
        out.push_str(&line[n..]);
    }
    out
}
fn indent4(s: &str) -> String {
    let mut out = String::new();
    for (i, line) in s.split('\n').enumerate() {
        if i > 0 {
            out.push('\n');
        }
        let n = line.len() - line.trim_start_matches(' ').len();
        out.push_str(&" ".repeat(n * 2));
        out.push_str(&line[n..]);
    }
    out
}
/// JSON 공백(스페이스 · 탭 · CR · LF)을 문자열 밖에서 모두 지운다.
fn minify(s: &str) -> String {
    let (mut out, mut in_str, mut esc) = (String::new(), false, false);
    for c in s.chars() {
        if in_str {
            out.push(c);
            if esc {
                esc = false;
            } else if c == '\\' {
                esc = true;
            } else if c == '"' {
                in_str = false;
            }
        } else if c == '"' {
            in_str = true;
            out.push(c);
        } else if !matches!(c, ' ' | '\t' | '\r' | '\n') {
            out.push(c);
        }
    }
    out
}

fn base_actions(env: &Env) -> Vec<String> {
    vec![
        "enable-plugin superpowers@claude-plugins-official".to_owned(),
        "disable-plugin rogue@evil-market".to_owned(),
        format!("remove-hook UserPromptSubmit node {}\\.claude\\hooks\\humanize-korean-hook.js", env.home),
        format!("remove-hook UserPromptSubmit node {}\\.claude\\hooks\\parallel-work-hook.js", env.home),
    ]
}

#[test]
fn bom_crlf_preserved() {
    let env = Env::new();
    let home = fake_home();
    let mut input = vec![0xef, 0xbb, 0xbf];
    input.extend(crlf(&settings_base(&home)).bytes());
    input.extend(b"\r\n");
    let p = plan_ok(&input, &env);
    let mut want = vec![0xef, 0xbb, 0xbf];
    want.extend(crlf(&settings_expected_lf(&home)).bytes());
    want.extend(b"\r\n");
    assert_eq!(p.new_bytes.as_deref(), Some(&want[..]));
    assert_eq!(p.actions, base_actions(&env));
    // 결과로 다시 계획하면 변화 0.
    let p2 = plan_ok(&want, &env);
    assert_eq!(p2.new_bytes, None);
    assert!(p2.actions.is_empty());
}

#[test]
fn whitespace_styles_preserved() {
    type T = fn(&str) -> String;
    let styles: Vec<(&str, T, &str)> = vec![
        ("tabs", tabify, ""),
        ("four-space", indent4, "\n"),
        ("minified", minify, ""),
        ("minified-newline", minify, "\n"),
        ("cr-only", cr_only, "\r"),
        ("lf-trailing-blank-lines", |s| s.to_owned(), "\n\n\n"),
        ("crlf-no-trailing", crlf, ""),
    ];
    let env = Env::new();
    let home = fake_home();
    for (name, t, suffix) in styles {
        let input = format!("{}{}", t(&settings_base(&home)), suffix);
        let want = format!("{}{}", t(&settings_expected_lf(&home)), suffix);
        let p = plan_ok(input.as_bytes(), &env);
        assert_eq!(p.new_bytes.map(|b| String::from_utf8(b).unwrap()), Some(want), "{name}");
        assert_eq!(p.actions, base_actions(&env), "{name}");
    }
}

#[test]
fn element_removal_comma_rules() {
    // 규칙(명세 "글자 단위 편집"): 요소(배열 원소·객체 멤버)를 뒤에서 앞으로 하나씩 지운다.
    //  앞 형제가 있으면 [앞 형제 값 끝, 이 요소 끝) 을, 없고 뒤 형제가 있으면 [이 요소 시작, 뒤 형제 시작) 을 지운다.
    //  배열이 비게 되면 배열 대신 그 부모(이벤트 멤버 · 훅 그룹 원소)를 같은 규칙으로 지운다. `hooks` 객체가 비면 `{}` 로 둔다.
    let env = Env::new();
    let h = fwd_path(&fake_home());
    let p = format!("{{\"type\": \"command\", \"command\": \"node \\\"{h}/.claude/hooks/parallel-work-hook.js\\\"\"}}"); // 제거 대상
    let g = format!("{{\"type\": \"command\", \"command\": \"node \\\"{h}/.claude/hooks/github-rate-hook.js\\\"\"}}"); // 유지
    let grp = |x: &str| format!("{{\"hooks\": [{x}]}}");
    let (gp, gg) = (grp(&p), grp(&g));
    let cases: Vec<(&str, String, String)> = vec![
        ("first", hooks_doc(&format!("\"E\": [{gp}, {gg}, {gg}]")), hooks_doc(&format!("\"E\": [{gg}, {gg}]"))),
        ("middle", hooks_doc(&format!("\"E\": [{gg}, {gp}, {gg}]")), hooks_doc(&format!("\"E\": [{gg}, {gg}]"))),
        ("last", hooks_doc(&format!("\"E\": [{gg}, {gg}, {gp}]")), hooks_doc(&format!("\"E\": [{gg}, {gg}]"))),
        ("first-and-last", hooks_doc(&format!("\"E\": [{gp}, {gg}, {gp}]")), hooks_doc(&format!("\"E\": [{gg}]"))),
        ("adjacent-pair-at-end", hooks_doc(&format!("\"E\": [{gg}, {gp}, {gp}]")), hooks_doc(&format!("\"E\": [{gg}]"))),
        ("adjacent-pair-at-start", hooks_doc(&format!("\"E\": [{gp}, {gp}, {gg}]")), hooks_doc(&format!("\"E\": [{gg}]"))),
        ("sole-element-removes-event", hooks_doc(&format!("\"E\": [{gp}]")), "{\"hooks\": {}}".to_owned()),
        (
            "event-first-of-two",
            hooks_doc(&format!("\"E1\": [{gp}], \"E2\": [{gg}]")),
            hooks_doc(&format!("\"E2\": [{gg}]")),
        ),
        (
            "event-last-of-two",
            hooks_doc(&format!("\"E1\": [{gg}], \"E2\": [{gp}]")),
            hooks_doc(&format!("\"E1\": [{gg}]")),
        ),
        (
            "event-middle-of-three",
            hooks_doc(&format!("\"E1\": [{gg}], \"E2\": [{gp}], \"E3\": [{gg}]")),
            hooks_doc(&format!("\"E1\": [{gg}], \"E3\": [{gg}]")),
        ),
        (
            "all-events-removed",
            hooks_doc(&format!("\"E1\": [{gp}], \"E2\": [{gp}]")),
            "{\"hooks\": {}}".to_owned(),
        ),
        (
            "hook-inside-group-first",
            hooks_doc(&format!("\"E\": [{{\"hooks\": [{p}, {g}]}}]")),
            hooks_doc(&format!("\"E\": [{{\"hooks\": [{g}]}}]")),
        ),
        (
            "hook-inside-group-last",
            hooks_doc(&format!("\"E\": [{{\"hooks\": [{g}, {p}]}}]")),
            hooks_doc(&format!("\"E\": [{{\"hooks\": [{g}]}}]")),
        ),
        (
            "all-hooks-of-group-removed-removes-group",
            hooks_doc(&format!("\"E\": [{gg}, {{\"matcher\": \"M\", \"hooks\": [{p}, {p}]}}]")),
            hooks_doc(&format!("\"E\": [{gg}]")),
        ),
        (
            "group-with-members-after-hooks-key",
            hooks_doc(&format!("\"E\": [{{\"hooks\": [{p}], \"matcher\": \"M\"}}, {gg}]")),
            hooks_doc(&format!("\"E\": [{gg}]")),
        ),
        (
            // 이상한 공백: 요소 앞뒤의 공백·줄바꿈·탭은 지우는 구간 밖이면 그대로 남는다.
            "odd-whitespace",
            format!("{{\"hooks\": {{\"E\": [ {gg} ,\n\t{gp}  ,\n\t{gg} ]}}}}"),
            format!("{{\"hooks\": {{\"E\": [ {gg}  ,\n\t{gg} ]}}}}"),
        ),
        (
            "odd-whitespace-first",
            format!("{{\"hooks\": {{\"E\": [ {gp} ,\n\t{gg}  ]}}}}"),
            format!("{{\"hooks\": {{\"E\": [ {gg}  ]}}}}"),
        ),
        (
            "sole-element-with-inner-whitespace",
            format!("{{\"hooks\": {{ \"E\": [ \n {gp} \n ] \n}}}}"),
            "{\"hooks\": {}}".to_owned(),
        ),
        (
            "whitespace-around-colon-and-comma-in-event-members",
            format!("{{\"hooks\": {{\"E1\" : [{gg}] ,\n\"E2\"\t:\t[{gp}]\n}}}}"),
            format!("{{\"hooks\": {{\"E1\" : [{gg}]\n}}}}"),
        ),
    ];
    for (name, input, want) in cases {
        let plan = plan_ok(input.as_bytes(), &env);
        let got = String::from_utf8(plan.new_bytes.expect(name)).unwrap();
        assert_eq!(got, want, "{name}");
        assert!(plan.actions.iter().all(|a| a.starts_with("remove-hook ")), "{name}: {:?}", plan.actions);
        assert_eq!(plan.actions.len(), input.matches("parallel-work-hook").count(), "{name}");
    }
}

#[test]
fn pretty_printed_removal_and_cascade() {
    let env = Env::new();
    let h = fwd_path(&fake_home());
    let r = cmd_hook(&format!("node \"{h}/.claude/hooks/parallel-work-hook.js\""));
    let k = cmd_hook(&format!("node \"{h}/.claude/hooks/github-rate-hook.js\""));
    let pretty = |events: &str| format!("{{\n  \"hooks\": {{\n{events}\n  }},\n  \"theme\": \"dark\"\n}}\n");
    let ev = |name: &str, hook: &str| format!("    \"{name}\": [\n      {{\n        \"hooks\": [\n          {hook}\n        ]\n      }}\n    ]");
    let ev2 = |first: &str, second: &str| {
        format!("    \"E\": [\n      {{\n        \"hooks\": [\n          {first}{second}\n        ]\n      }}\n    ]")
    };
    let cases: Vec<(&str, String, String)> = vec![
        (
            "sole-event-cascades-to-empty-hooks-object",
            pretty(&ev("Stop", &r)),
            "{\n  \"hooks\": {},\n  \"theme\": \"dark\"\n}\n".to_owned(),
        ),
        (
            "first-event-of-two",
            pretty(&format!("{},\n{}", ev("A", &r), ev("B", &k))),
            pretty(&ev("B", &k)),
        ),
        (
            "last-event-of-two",
            pretty(&format!("{},\n{}", ev("A", &k), ev("B", &r))),
            pretty(&ev("A", &k)),
        ),
        (
            "multiline-hook-array-first",
            pretty(&ev2(&format!("{r},\n          "), &k)),
            pretty(&ev2("", &k)),
        ),
        (
            "multiline-hook-array-last",
            pretty(&ev2(&format!("{k},\n          "), &r)),
            pretty(&ev2("", &k)),
        ),
    ];
    for (name, input, want) in cases {
        let got = result_text(input.as_bytes(), &env);
        assert_eq!(got, want, "{name}");
    }
}

#[test]
fn plugin_and_hook_edits_compose_in_either_order() {
    // 값 한 글자 늘어나는 편집(false→true)과 구간 삭제가 한 문서에 섞여도 위치가 어긋나지 않는다(뒤에서 앞으로 적용).
    let env = Env::new();
    let h = fwd_path(&fake_home());
    let r = cmd_hook(&format!("node \"{h}/.claude/hooks/parallel-work-hook.js\""));
    let k = cmd_hook(&format!("node \"{h}/.claude/hooks/github-rate-hook.js\""));
    let plugins_in = "\"enabledPlugins\": {\"rogue@m\": true, \"superpowers@m\": false}";
    let plugins_out = "\"enabledPlugins\": {\"rogue@m\": false, \"superpowers@m\": true}";
    let hooks_in = format!("\"hooks\": {{\"E\": [{{\"hooks\": [{r}, {k}]}}]}}");
    let hooks_out = format!("\"hooks\": {{\"E\": [{{\"hooks\": [{k}]}}]}}");
    let want_actions = vec![
        "disable-plugin rogue@m".to_owned(),
        "enable-plugin superpowers@m".to_owned(),
        format!("remove-hook E node \"{h}/.claude/hooks/parallel-work-hook.js\""),
    ];
    for (name, a, b, want) in [
        ("plugins-then-hooks", plugins_in.to_owned(), hooks_in.clone(), format!("{{{plugins_out}, {hooks_out}}}")),
        ("hooks-then-plugins", hooks_in.clone(), plugins_in.to_owned(), format!("{{{hooks_out}, {plugins_out}}}")),
    ] {
        let input = format!("{{{a}, {b}}}");
        let plan = plan_ok(input.as_bytes(), &env);
        assert_eq!(String::from_utf8(plan.new_bytes.unwrap()).unwrap(), want, "{name}");
        assert_eq!(plan.actions, want_actions, "{name}");
    }
}

#[test]
fn unparseable_and_shape_errors() {
    let env = Env::new();
    let invalid_utf8: Vec<u8> = b"{\"a\": \"\xff\"}".to_vec();
    let cases: Vec<(&str, Vec<u8>, &str)> = vec![
        ("empty-file", b"".to_vec(), "settings-unparseable"),
        ("bom-only", vec![0xef, 0xbb, 0xbf], "settings-unparseable"),
        ("whitespace-only", b"  \n\t\r\n".to_vec(), "settings-unparseable"),
        ("open-brace", b"{".to_vec(), "settings-unparseable"),
        ("trailing-comma", b"{\"a\": 1,}".to_vec(), "settings-unparseable"),
        ("trailing-garbage", b"{\"a\": 1} x".to_vec(), "settings-unparseable"),
        ("comment", b"// c\n{}".to_vec(), "settings-unparseable"),
        ("block-comment", b"/* c */{}".to_vec(), "settings-unparseable"),
        ("single-quotes", b"{'a': 1}".to_vec(), "settings-unparseable"),
        ("nan", b"{\"a\": NaN}".to_vec(), "settings-unparseable"),
        ("infinity", b"{\"a\": Infinity}".to_vec(), "settings-unparseable"),
        ("leading-zero", b"{\"a\": 01}".to_vec(), "settings-unparseable"),
        ("minus-leading-zero", b"{\"a\": -01}".to_vec(), "settings-unparseable"),
        ("bad-escape", b"{\"a\": \"\\u12\"}".to_vec(), "settings-unparseable"),
        ("bad-hex-escape", b"{\"a\": \"\\u00zg\"}".to_vec(), "settings-unparseable"),
        ("unknown-escape", b"{\"a\": \"\\q\"}".to_vec(), "settings-unparseable"),
        ("raw-tab-in-string", b"{\"a\": \"x\ty\"}".to_vec(), "settings-unparseable"),
        ("raw-newline-in-string", b"{\"a\": \"x\ny\"}".to_vec(), "settings-unparseable"),
        ("raw-0x1f-in-string", b"{\"a\": \"x\x1fy\"}".to_vec(), "settings-unparseable"),
        ("unclosed-string", b"{\"a\": \"x}".to_vec(), "settings-unparseable"),
        ("invalid-utf8", invalid_utf8, "settings-unparseable"),
        ("lone-continuation-byte", b"{\"a\": \"\x80\"}".to_vec(), "settings-unparseable"),
        ("overlong-utf8", b"{\"a\": \"\xc0\x80\"}".to_vec(), "settings-unparseable"),
        ("utf8-encoded-surrogate", b"{\"a\": \"\xed\xa0\x80\"}".to_vec(), "settings-unparseable"),
        ("truncated-utf8", b"{\"a\": \"\xe2\x82\"}".to_vec(), "settings-unparseable"),
        ("double-bom", vec![0xef, 0xbb, 0xbf, 0xef, 0xbb, 0xbf, b'{', b'}'], "settings-unparseable"),
        ("utf16le-bom", vec![0xff, 0xfe, b'{', 0, b'}', 0], "settings-unparseable"),
        ("nul-after-document", b"{}\0".to_vec(), "settings-unparseable"),
        ("plus-number", b"{\"a\": +1}".to_vec(), "settings-unparseable"),
        ("dot-five", b"{\"a\": .5}".to_vec(), "settings-unparseable"),
        ("trailing-dot", b"{\"a\": 1.}".to_vec(), "settings-unparseable"),
        ("bare-exponent", b"{\"a\": 1e}".to_vec(), "settings-unparseable"),
        ("minus-alone", b"{\"a\": -}".to_vec(), "settings-unparseable"),
        ("hex-number", b"{\"a\": 0x10}".to_vec(), "settings-unparseable"),
        ("truncated-literal", b"{\"a\": tru}".to_vec(), "settings-unparseable"),
        ("capital-literal", b"{\"a\": True}".to_vec(), "settings-unparseable"),
        ("unquoted-key", b"{a: 1}".to_vec(), "settings-unparseable"),
        ("number-key", b"{1: 2}".to_vec(), "settings-unparseable"),
        ("missing-colon", b"{\"a\" 1}".to_vec(), "settings-unparseable"),
        ("missing-comma", b"{\"a\": 1 \"b\": 2}".to_vec(), "settings-unparseable"),
        ("double-comma", b"{\"a\": 1,, \"b\": 2}".to_vec(), "settings-unparseable"),
        ("leading-comma", b"{, \"a\": 1}".to_vec(), "settings-unparseable"),
        ("empty-value", b"{\"a\": }".to_vec(), "settings-unparseable"),
        ("array-trailing-comma", b"{\"a\": [1,]}".to_vec(), "settings-unparseable"),
        ("array-missing-comma", b"{\"a\": [1 2]}".to_vec(), "settings-unparseable"),
        ("close-mismatch", b"{\"a\": [1}".to_vec(), "settings-unparseable"),
        ("extra-close", b"{\"a\": 1}}".to_vec(), "settings-unparseable"),
        ("two-documents", b"{}{}".to_vec(), "settings-unparseable"),
        ("array-root", b"[]".to_vec(), "settings-shape"),
        ("string-root", b"\"x\"".to_vec(), "settings-shape"),
        ("null-root", b"null".to_vec(), "settings-shape"),
        ("number-root", b"1".to_vec(), "settings-shape"),
        ("true-root", b"true".to_vec(), "settings-shape"),
        ("plugins-array", b"{\"enabledPlugins\": []}".to_vec(), "settings-shape"),
        ("plugins-null", b"{\"enabledPlugins\": null}".to_vec(), "settings-shape"),
        ("plugin-value-string", b"{\"enabledPlugins\": {\"a@b\": \"true\"}}".to_vec(), "settings-shape"),
        ("plugin-value-string-false", b"{\"enabledPlugins\": {\"a@b\": \"false\"}}".to_vec(), "settings-shape"),
        ("plugin-value-null", b"{\"enabledPlugins\": {\"a@b\": null}}".to_vec(), "settings-shape"),
        ("plugin-value-number", b"{\"enabledPlugins\": {\"a@b\": 1}}".to_vec(), "settings-shape"),
        ("hooks-array", b"{\"hooks\": []}".to_vec(), "settings-shape"),
        ("hooks-null", b"{\"hooks\": null}".to_vec(), "settings-shape"),
        ("event-object", b"{\"hooks\": {\"E\": {}}}".to_vec(), "settings-shape"),
        ("event-null", b"{\"hooks\": {\"E\": null}}".to_vec(), "settings-shape"),
        ("group-number", b"{\"hooks\": {\"E\": [1]}}".to_vec(), "settings-shape"),
        ("group-null", b"{\"hooks\": {\"E\": [null]}}".to_vec(), "settings-shape"),
        ("group-array", b"{\"hooks\": {\"E\": [[]]}}".to_vec(), "settings-shape"),
        ("group-hooks-object", b"{\"hooks\": {\"E\": [{\"hooks\": {}}]}}".to_vec(), "settings-shape"),
        ("group-without-hooks", b"{\"hooks\": {\"E\": [{\"matcher\": \"x\"}]}}".to_vec(), "settings-shape"),
        ("hook-number", b"{\"hooks\": {\"E\": [{\"hooks\": [1]}]}}".to_vec(), "settings-shape"),
        ("hook-null", b"{\"hooks\": {\"E\": [{\"hooks\": [null]}]}}".to_vec(), "settings-shape"),
        ("hook-command-number", b"{\"hooks\": {\"E\": [{\"hooks\": [{\"type\": \"command\", \"command\": 5}]}]}}".to_vec(), "settings-shape"),
        ("hook-command-null", b"{\"hooks\": {\"E\": [{\"hooks\": [{\"type\": \"command\", \"command\": null}]}]}}".to_vec(), "settings-shape"),
        ("hook-command-missing-args-only", b"{\"hooks\": {\"E\": [{\"hooks\": [{\"type\": \"command\", \"args\": [\"x\"]}]}]}}".to_vec(), "settings-shape"),
        ("hook-args-string", b"{\"hooks\": {\"E\": [{\"hooks\": [{\"type\": \"command\", \"command\": \"node\", \"args\": \"x\"}]}]}}".to_vec(), "settings-shape"),
        ("hook-args-null", b"{\"hooks\": {\"E\": [{\"hooks\": [{\"type\": \"command\", \"command\": \"node\", \"args\": null}]}]}}".to_vec(), "settings-shape"),
        ("hook-args-object", b"{\"hooks\": {\"E\": [{\"hooks\": [{\"type\": \"command\", \"command\": \"node\", \"args\": {}}]}]}}".to_vec(), "settings-shape"),
        ("hook-args-number-element", b"{\"hooks\": {\"E\": [{\"hooks\": [{\"type\": \"command\", \"command\": \"node\", \"args\": [1]}]}]}}".to_vec(), "settings-shape"),
        ("hook-args-nested-array-element", b"{\"hooks\": {\"E\": [{\"hooks\": [{\"type\": \"command\", \"command\": \"node\", \"args\": [[\"x\"]]}]}]}}".to_vec(), "settings-shape"),
        // 모양 오류는 훅 판정 대상이 아닌 이벤트·그룹에서도 난다(문서 전체를 검사한다).
        ("shape-error-in-second-event", b"{\"hooks\": {\"A\": [], \"B\": [1]}}".to_vec(), "settings-shape"),
        ("shape-error-in-second-group", b"{\"hooks\": {\"A\": [{\"hooks\": []}, {\"hooks\": 1}]}}".to_vec(), "settings-shape"),
    ];
    for (name, bytes, want) in cases {
        let e = plan_err(&bytes, &env);
        assert_eq!(e.code, want, "{name}: {e}");
        assert!(!e.message.is_empty(), "{name}: 메시지가 비었다");
        let v = validate_settings(&bytes).expect_err(name);
        assert_eq!(v.code, want, "{name} (validate_settings)");
    }
}

#[test]
fn non_json_whitespace_and_duplicate_keys_are_unparseable() {
    // JSON 공백은 스페이스·탭·CR·LF 뿐이다. 다른 공백은 문자열 밖에서 오류, 안에서는 그대로 보존한다(아래 grammar 시험).
    // 같은 객체의 중복 키(이스케이프로 같아지는 것 포함)는 오류다.
    let env = Env::new();
    let cases: Vec<(&str, String)> = vec![
        ("nbsp-between-tokens", "{\"a\":\u{a0}1}".into()),
        ("u2028-between-tokens", "{\"a\":\u{2028}1}".into()),
        ("u2029-between-tokens", "{\"a\":\u{2029}1}".into()),
        ("u0085-between-tokens", "{\"a\":\u{85}1}".into()),
        ("bom-in-the-middle", "{\"a\":\u{feff}1}".into()),
        ("formfeed", "{\"a\":\u{c}1}".into()),
        ("vertical-tab", "{\"a\":\u{b}1}".into()),
        ("ideographic-space", "{\"a\":\u{3000}1}".into()),
        ("nbsp-before-document", "\u{a0}{}".into()),
        ("nbsp-after-document", "{}\u{a0}".into()),
        ("u0085-after-document", "{}\u{85}".into()),
        ("dup-top-level", "{\"a\": 1, \"a\": 2}".into()),
        ("dup-by-escape", "{\"a\": 1, \"\\u0061\": 2}".into()),
        ("dup-by-escape-reversed", "{\"\\u0061\": 1, \"a\": 2}".into()),
        ("dup-by-slash-escape", "{\"a/b\": 1, \"a\\/b\": 2}".into()),
        ("dup-by-surrogate-pair-escape", "{\"\u{1f600}\": 1, \"\\ud83d\\ude00\": 2}".into()),
        ("dup-lone-surrogate", "{\"\\ud800\": 1, \"\\ud800\": 2}".into()),
        ("dup-in-enabled-plugins", "{\"enabledPlugins\": {\"x@y\": true, \"x@y\": false}}".into()),
        ("dup-in-hook", "{\"hooks\": {\"E\": [{\"hooks\": [{\"type\": \"command\", \"type\": \"command\", \"command\": \"node a\"}]}]}}".into()),
        ("dup-event-name", "{\"hooks\": {\"E\": [], \"E\": []}}".into()),
        ("dup-nested-unrelated", "{\"z\": {\"k\": 1, \"k\": 2}}".into()),
        ("dup-inside-array-element", "{\"z\": [{\"k\": 1}, {\"k\": 1, \"k\": 2}]}".into()),
        ("dup-empty-key", "{\"\": 1, \"\": 2}".into()),
    ];
    for (name, doc) in cases {
        let e = plan_err(doc.as_bytes(), &env);
        assert_eq!(e.code, "settings-unparseable", "{name}: {e}");
    }
}

#[test]
fn unparseable_wins_over_shape() {
    let env = Env::new();
    for (name, doc) in [
        ("dup-key-and-hooks-array", "{\"hooks\": [], \"a\": 1, \"a\": 2}"),
        ("trailing-garbage-and-plugins-array", "{\"enabledPlugins\": []} x"),
        ("nbsp-and-array-root", "[]\u{a0}"),
        ("dup-key-deep-and-bad-hook", "{\"hooks\": {\"E\": [{\"hooks\": [1]}]}, \"z\": {\"k\": 1, \"k\": 2}}"),
    ] {
        let e = plan_err(doc.as_bytes(), &env);
        assert_eq!(e.code, "settings-unparseable", "{name}: {e}");
    }
}

#[test]
fn grammar_valid_documents_accepted_unchanged() {
    // RFC 8259 로는 올바른 문서는 모양이 맞으면 오류 없이 받고 한 글자도 바꾸지 않는다(new_bytes == None).
    let env = Env::new();
    let cases: Vec<(&str, Vec<u8>)> = vec![
        ("empty-object", b"{}".to_vec()),
        ("spaced-object", b" {  } ".to_vec()),
        ("all-json-whitespace", b"\t\r\n {\r\n}\r\n".to_vec()),
        ("cr-only-whitespace", b"\r{\r\"a\"\r:\r1\r}\r".to_vec()),
        ("bom-then-object", b"\xef\xbb\xbf{}".to_vec()),
        ("huge-exponent", b"{\"a\":1e400}".to_vec()),
        ("number-spellings", b"{\"a\":-0.0e-0,\"b\":123456789012345678901234567890,\"c\":1E+2,\"d\":0.1e1,\"e\":-0}".to_vec()),
        ("lone-surrogate-escape", b"{\"a\":\"\\ud800\"}".to_vec()),
        ("distinct-lone-surrogate-keys", b"{\"\\ud800\":1,\"\\ud801\":2}".to_vec()),
        ("same-key-in-sibling-objects", b"{\"a\":{\"a\":1},\"b\":{\"a\":2}}".to_vec()),
        ("keys-differing-in-case", b"{\"a\":1,\"A\":2}".to_vec()),
        ("same-key-in-array-elements", b"{\"x\":[{\"k\":1},{\"k\":2}]}".to_vec()),
        ("escape-zoo", b"{\"a\":\"\\u0000 \\u001f \\\" \\\\ \\/ \\b\\f\\n\\r\\t\"}".to_vec()),
        ("escaped-quote-and-backslash-keys", b"{\"\\\"\":1,\"\\\\\":2}".to_vec()),
        ("raw-non-json-whitespace-inside-strings", "{\"a\":\"\u{a0}\u{2028}\u{2029}\u{85}\u{feff}\u{3000}\"}".as_bytes().to_vec()),
        ("raw-del-and-emoji-in-string", "{\"a\":\"\u{7f}\u{1f600} 한글\"}".as_bytes().to_vec()),
        ("literals-and-nesting", b"{\"a\":true,\"b\":false,\"c\":null,\"d\":[],\"e\":[[],[{}]]}".to_vec()),
        ("empty-containers-of-interest", b"{\"enabledPlugins\":{},\"hooks\":{}}".to_vec()),
        ("empty-event-array-untouched", b"{\"hooks\":{\"E\":[]}}".to_vec()),
        ("empty-group-hooks-untouched", b"{\"hooks\":{\"E\":[{\"hooks\":[]}]}}".to_vec()),
        ("unknown-members-everywhere", b"{\"x\":1,\"hooks\":{\"E\":[{\"hooks\":[],\"y\":2}],\"F\":[]},\"enabledPlugins\":{\"a@b\":true}}".to_vec()),
        ("trailing-blank-lines", b"{\"a\":\"x\"}\n\n\n".to_vec()),
    ];
    // enabledPlugins 에 켜진 키가 있으면 정본 밖이라 꺼진다 — 이 시험은 변화 없는 문서만 쓴다.
    for (name, bytes) in cases {
        if name == "unknown-members-everywhere" {
            continue; // 아래에서 따로 확인(a@b 는 정본 밖이라 꺼진다)
        }
        let p = plan_ok(&bytes, &env);
        assert_eq!(p.new_bytes, None, "{name}");
        assert!(p.actions.is_empty(), "{name}: {:?}", p.actions);
        validate_settings(&bytes).unwrap_or_else(|e| panic!("{name}: {e}"));
    }
    let p = plan_ok(b"{\"x\":1,\"hooks\":{\"E\":[{\"hooks\":[],\"y\":2}],\"F\":[]},\"enabledPlugins\":{\"a@b\":true}}", &env);
    assert_eq!(
        String::from_utf8(p.new_bytes.unwrap()).unwrap(),
        "{\"x\":1,\"hooks\":{\"E\":[{\"hooks\":[],\"y\":2}],\"F\":[]},\"enabledPlugins\":{\"a@b\":false}}"
    );
}

#[test]
fn shape_scope_non_command_hooks_are_unconstrained() {
    // type 이 정확히 "command"(문자열)인 훅만 command/args 를 검사한다. 그 밖의 훅은 건드리지도 검사하지도 않는다 — 영역 안이어도 남는다.
    let env = Env::new();
    let h = fwd_path(&fake_home());
    let zone = format!("node {h}/.claude/hooks/parallel-work-hook.js");
    let hooks = [
        "{\"type\": \"prompt\", \"command\": 5, \"args\": \"x\"}".to_owned(),
        "{\"type\": \"http\", \"url\": \"u\"}".to_owned(),
        "{\"command\": \"node x\"}".to_owned(),
        "{\"type\": 5, \"command\": 5}".to_owned(),
        "{\"type\": \"Command\", \"command\": 5}".to_owned(),
        "{\"type\": null}".to_owned(),
        "{}".to_owned(),
        format!("{{\"type\": \"prompt\", \"command\": \"{zone}\"}}"),
        format!("{{\"command\": \"{zone}\"}}"),
        "{\"type\": \"command\", \"command\": \"\", \"args\": []}".to_owned(),
        "{\"type\": \"command\", \"command\": \"node\", \"extra\": [1, {\"a\": null}]}".to_owned(),
    ];
    let doc = hooks_doc(&format!("\"E\": [{{\"hooks\": [{}]}}]", hooks.join(", ")));
    let p = plan_ok(doc.as_bytes(), &env);
    assert_eq!(p.new_bytes, None);
    assert!(p.actions.is_empty(), "{:?}", p.actions);
}

#[test]
fn plugin_rules_table() {
    let doc = |body: &str| format!("{{\"model\": \"opus\", \"enabledPlugins\": {{{body}}}, \"theme\": \"dark\"}}");
    let dflt: &[&str] = &["codemap", "dual-track", "heretic"];
    // (이름, enabledPlugins 본문, 홈 스킬 폴더 이름들, 기대 본문, 기대 동작 줄)
    #[allow(clippy::type_complexity)]
    let cases: Vec<(&str, &str, &[&str], &str, Vec<&str>)> = vec![
        (
            "enable-first-false-key-only",
            "\"a@x\": false, \"superpowers@m1\": false, \"superpowers@m2\": false",
            dflt,
            "\"a@x\": false, \"superpowers@m1\": true, \"superpowers@m2\": false",
            vec!["enable-plugin superpowers@m1"],
        ),
        ("disable-not-in-canon", "\"rogue@m\": true", dflt, "\"rogue@m\": false", vec!["disable-plugin rogue@m"]),
        (
            "name-compare-is-case-insensitive-and-line-keeps-original-key",
            "\"SuperPowers@M\": false, \"ROGUE@m\": true",
            dflt,
            "\"SuperPowers@M\": true, \"ROGUE@m\": false",
            vec!["enable-plugin SuperPowers@M", "disable-plugin ROGUE@m"],
        ),
        (
            "key-without-at-sign-is-whole-name",
            "\"superpowers\": false, \"zzz\": true",
            dflt,
            "\"superpowers\": true, \"zzz\": false",
            vec!["enable-plugin superpowers", "disable-plugin zzz"],
        ),
        (
            "name-is-everything-before-the-last-at-sign",
            "\"github@claude@x\": true, \"superpowers@a@b\": false",
            dflt,
            "\"github@claude@x\": false, \"superpowers@a@b\": false",
            vec!["disable-plugin github@claude@x"],
        ),
        (
            "another-key-already-on-true-first",
            "\"superpowers@m1\": true, \"superpowers@m2\": false",
            dflt,
            "\"superpowers@m1\": true, \"superpowers@m2\": false",
            vec![],
        ),
        (
            "another-key-already-on-true-later",
            "\"superpowers@m1\": false, \"superpowers@m2\": true",
            dflt,
            "\"superpowers@m1\": false, \"superpowers@m2\": true",
            vec![],
        ),
        (
            "same-named-skills-folder-counts-as-on",
            "\"superpowers@m\": false",
            &["superpowers"],
            "\"superpowers@m\": false",
            vec![],
        ),
        ("folder-of-another-name-does-not-count", "\"superpowers@m\": false", &["superpowers-x", "super"], "\"superpowers@m\": true", vec!["enable-plugin superpowers@m"]),
        ("outside-canon-already-false", "\"rogue@m\": false", dflt, "\"rogue@m\": false", vec![]),
        ("inside-canon-already-true", "\"superpowers@m\": true", dflt, "\"superpowers@m\": true", vec![]),
        ("canon-name-with-capital-key-already-true", "\"GITHUB@x\": true", dflt, "\"GITHUB@x\": true", vec![]),
        (
            "actions-in-file-order",
            "\"zz@a\": true, \"superpowers@a\": false, \"yy@b\": true",
            dflt,
            "\"zz@a\": false, \"superpowers@a\": true, \"yy@b\": false",
            vec!["disable-plugin zz@a", "enable-plugin superpowers@a", "disable-plugin yy@b"],
        ),
        (
            "escaped-key-line-shows-decoded-key",
            "\"super\\u0070owers@m\": false",
            dflt,
            "\"super\\u0070owers@m\": true",
            vec!["enable-plugin superpowers@m"],
        ),
        (
            "compact-and-spacious-value-positions",
            "\"rogue@m\":true,\"superpowers@m\"  :\n\tfalse\n",
            dflt,
            "\"rogue@m\":false,\"superpowers@m\"  :\n\ttrue\n",
            vec!["disable-plugin rogue@m", "enable-plugin superpowers@m"],
        ),
        (
            "empty-and-trailing-at-names",
            "\"\": true, \"@m\": true, \"superpowers@\": false",
            dflt,
            "\"\": false, \"@m\": false, \"superpowers@\": true",
            vec!["disable-plugin ", "disable-plugin @m", "enable-plugin superpowers@"],
        ),
        (
            "false-sibling-of-disabled-name-untouched",
            "\"rogue@a\": true, \"rogue@b\": false",
            dflt,
            "\"rogue@a\": false, \"rogue@b\": false",
            vec!["disable-plugin rogue@a"],
        ),
        ("canon-name-folder-github", "\"github@official\": false", &["github"], "\"github@official\": false", vec![]),
        ("non-ascii-key", "\"한글@m\": true", dflt, "\"한글@m\": false", vec!["disable-plugin 한글@m"]),
        ("canon-name-without-any-key-adds-nothing", "\"rogue@m\": false", dflt, "\"rogue@m\": false", vec![]),
    ];
    for (name, body, dirs, want_body, want_actions) in cases {
        let env = Env::new().with_dirs(dirs);
        let input = doc(body);
        let want = doc(want_body);
        let p = plan_ok(input.as_bytes(), &env);
        assert_eq!(p.actions, want_actions.iter().map(|s| (*s).to_owned()).collect::<Vec<_>>(), "{name}");
        if input == want {
            assert_eq!(p.new_bytes, None, "{name}");
        } else {
            assert_eq!(p.new_bytes.map(|b| String::from_utf8(b).unwrap()), Some(want), "{name}");
        }
    }
    // enabledPlugins 가 없거나 비어 있으면 아무것도 더하지 않는다.
    for doc in ["{}", "{\"enabledPlugins\": {}}"] {
        let p = plan_ok(doc.as_bytes(), &Env::new());
        assert_eq!((p.actions.len(), p.new_bytes), (0, None), "{doc}");
    }
}

#[test]
fn plan_action_lines_and_order() {
    // 동작 줄: 이벤트·훅은 파일 순서(알파벳 순 아님), 훅 글자 = command + 공백 + args 를 공백으로 이은 것(JSON 을 푼 원문), 접두어 없음.
    let env = Env::new();
    let (h, hb) = (fwd_path(&fake_home()), env.home.clone());
    let r1 = cmd_args_hook("node", &[format!("{hb}\\.claude\\hooks\\a-hook.js").as_str(), "--flag"]);
    let k1 = cmd_hook(&format!("node \"{h}/.claude/hooks/github-rate-hook.js\""));
    let r2 = cmd_hook(&format!("bash \"{h}/.claude/hooks/b.sh\""));
    let p = format!("{{\"type\": \"prompt\", \"command\": \"node {h}/.claude/hooks/zz.js\"}}");
    let n = format!("{{\"command\": \"node {h}/.claude/hooks/zz.js\"}}");
    let input = hooks_doc(&format!(
        "\"Stop\": [{{\"hooks\": [{r1}, {k1}]}}], \"PreToolUse\": [{{\"matcher\": \"Bash\", \"hooks\": [{p}, {r2}, {n}]}}]"
    ));
    let want = hooks_doc(&format!(
        "\"Stop\": [{{\"hooks\": [{k1}]}}], \"PreToolUse\": [{{\"matcher\": \"Bash\", \"hooks\": [{p}, {n}]}}]"
    ));
    let plan = plan_ok(input.as_bytes(), &env);
    assert_eq!(
        plan.actions,
        vec![
            format!("remove-hook Stop node {hb}\\.claude\\hooks\\a-hook.js --flag"),
            format!("remove-hook PreToolUse bash \"{h}/.claude/hooks/b.sh\""),
        ]
    );
    assert_eq!(String::from_utf8(plan.new_bytes.unwrap()).unwrap(), want);
    // 같은 훅이 여러 이벤트에 있으면 이벤트마다 한 줄씩이다.
    let r = cmd_hook(&format!("node \"{h}/.claude/hooks/x-hook.js\""));
    let input = hooks_doc(&format!("\"B\": [{{\"hooks\": [{r}]}}], \"A\": [{{\"hooks\": [{r}]}}]"));
    let plan = plan_ok(input.as_bytes(), &env);
    let line = format!("node \"{h}/.claude/hooks/x-hook.js\"");
    assert_eq!(plan.actions, vec![format!("remove-hook B {line}"), format!("remove-hook A {line}")]);
    assert_eq!(String::from_utf8(plan.new_bytes.unwrap()).unwrap(), "{\"hooks\": {}}");
}

#[test]
fn settings_absent_plan_is_empty() {
    // 파일이 없으면 빈 설정으로 본다: 동작 줄도 새 바이트도 없다(만들지 않는다).
    let p = plan_settings(None, &Env::new().input()).expect("absent is ok");
    assert!(p.actions.is_empty());
    assert_eq!(p.new_bytes, None);
}

#[test]
fn idempotent_second_plan_is_empty() {
    let env = Env::new();
    let home = fake_home();
    let first = plan_ok(settings_base(&home).as_bytes(), &env);
    let out = first.new_bytes.expect("first plan changes");
    assert_eq!(String::from_utf8(out.clone()).unwrap(), settings_expected_lf(&home));
    let second = plan_ok(&out, &env);
    assert_eq!(second.new_bytes, None);
    assert!(second.actions.is_empty());
}
