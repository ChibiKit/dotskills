// ds11 계약 시험 2/4: settings.json 을 **글자 단위로** 보존하며 고치는 규칙(RF-2) · 파싱 불가/모양 오류 · 쓰기 실패 되돌림.
// 실제 HOME·저장소를 건드리지 않는다. 구현 과제는 이 파일을 고칠 수 없다.
#![allow(non_snake_case)]
mod apply_common;
mod common;

use apply_common::*;
use common::*;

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

fn run_text(tag: &str, input: &[u8]) -> (Ax, std::process::Output) {
    let ax = Ax::new(tag);
    write_bytes(&ax.settings(), input);
    let o = ax.apply(&[]);
    (ax, o)
}

#[test]
fn bom_crlf_preserved() {
    let ax = Ax::new("b1");
    let base = settings_base(&ax.home);
    let mut input = vec![0xef, 0xbb, 0xbf];
    input.extend(crlf(&base).bytes());
    input.extend(b"\r\n");
    write_bytes(&ax.settings(), &input);
    let o = ax.apply(&[]);
    assert_eq!(code(&o), 0, "{}", err(&o));
    let mut want = vec![0xef, 0xbb, 0xbf];
    want.extend(crlf(&settings_expected_lf(&ax.home)).bytes());
    want.extend(b"\r\n");
    assert_eq!(ax.settings_bytes(), want);
    // 두 번째 실행은 변화 0.
    let o = ax.apply(&[]);
    assert_eq!(code(&o), 0);
    assert_eq!(ax.settings_bytes(), want);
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
    for (name, t, suffix) in styles {
        let ax = Ax::new(&format!("b2-{name}"));
        let input = format!("{}{}", t(&settings_base(&ax.home)), suffix);
        write_text(&ax.settings(), &input);
        let o = ax.apply(&[]);
        assert_eq!(code(&o), 0, "{name}: {}", err(&o));
        let want = format!("{}{}", t(&settings_expected_lf(&ax.home)), suffix);
        assert_eq!(ax.settings_text(), want, "{name}");
    }
}

fn hooks_doc(h: &str, body: &str) -> String {
    let _ = h;
    format!("{{\"hooks\": {{{body}}}}}")
}

#[test]
fn element_removal_comma_rules() {
    // 규칙(명세 "settings 쓰기"): 요소(배열 원소·객체 멤버)를 뒤에서 앞으로 하나씩 지운다.
    //  앞 형제가 있으면 [앞 형제 값 끝, 이 요소 끝) 을, 없고 뒤 형제가 있으면 [이 요소 시작, 뒤 형제 시작) 을 지운다.
    //  배열이 비게 되면 배열 대신 그 부모(이벤트 멤버 · 훅 그룹 원소)를 같은 규칙으로 지운다. `hooks` 객체가 비면 `{}` 로 둔다.
    let ax = Ax::new("b3");
    let h = fwd(&ax.home);
    let p = format!("{{\"type\": \"command\", \"command\": \"node \\\"{h}/.claude/hooks/parallel-work-hook.js\\\"\"}}"); // 제거 대상
    let g = format!("{{\"type\": \"command\", \"command\": \"node \\\"{h}/.claude/hooks/github-rate-hook.js\\\"\"}}"); // 유지
    let grp = |x: &str| format!("{{\"hooks\": [{x}]}}");
    let (gp, gg) = (grp(&p), grp(&g));
    let cases: Vec<(&str, String, String)> = vec![
        ("first", hooks_doc(&h, &format!("\"E\": [{gp}, {gg}, {gg}]")), hooks_doc(&h, &format!("\"E\": [{gg}, {gg}]"))),
        ("middle", hooks_doc(&h, &format!("\"E\": [{gg}, {gp}, {gg}]")), hooks_doc(&h, &format!("\"E\": [{gg}, {gg}]"))),
        ("last", hooks_doc(&h, &format!("\"E\": [{gg}, {gg}, {gp}]")), hooks_doc(&h, &format!("\"E\": [{gg}, {gg}]"))),
        ("first-and-last", hooks_doc(&h, &format!("\"E\": [{gp}, {gg}, {gp}]")), hooks_doc(&h, &format!("\"E\": [{gg}]"))),
        ("adjacent-pair-at-end", hooks_doc(&h, &format!("\"E\": [{gg}, {gp}, {gp}]")), hooks_doc(&h, &format!("\"E\": [{gg}]"))),
        ("sole-element-removes-event", hooks_doc(&h, &format!("\"E\": [{gp}]")), "{\"hooks\": {}}".to_owned()),
        (
            "event-first-of-two",
            hooks_doc(&h, &format!("\"E1\": [{gp}], \"E2\": [{gg}]")),
            hooks_doc(&h, &format!("\"E2\": [{gg}]")),
        ),
        (
            "event-last-of-two",
            hooks_doc(&h, &format!("\"E1\": [{gg}], \"E2\": [{gp}]")),
            hooks_doc(&h, &format!("\"E1\": [{gg}]")),
        ),
        (
            "hook-inside-group-first",
            hooks_doc(&h, &format!("\"E\": [{{\"hooks\": [{p}, {g}]}}]")),
            hooks_doc(&h, &format!("\"E\": [{{\"hooks\": [{g}]}}]")),
        ),
        (
            "hook-inside-group-last",
            hooks_doc(&h, &format!("\"E\": [{{\"hooks\": [{g}, {p}]}}]")),
            hooks_doc(&h, &format!("\"E\": [{{\"hooks\": [{g}]}}]")),
        ),
        (
            "all-hooks-of-group-removed-removes-group",
            hooks_doc(&h, &format!("\"E\": [{gg}, {{\"matcher\": \"M\", \"hooks\": [{p}, {p}]}}]")),
            hooks_doc(&h, &format!("\"E\": [{gg}]")),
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
    ];
    for (name, input, want) in cases {
        let ax = Ax::new(&format!("b3-{name}"));
        // 같은 문서를 이 Ax 의 홈 경로로 다시 만든다(경로가 시험마다 다르다).
        let h2 = fwd(&ax.home);
        let (input, want) = (input.replace(&h, &h2), want.replace(&h, &h2));
        // 계약 정정(ds11a3, 2026-11-09): 정본 `superpowers` 는 `enabledPlugins` 에 이미 켜져 있어야 `apply` 가 종료 0 이다
        // (명세: 플러그인은 있는 `false` 키만 `true` 로 바꾸고 새 키를 만들지 않는다). 각 문서의 첫 `{` 바로 뒤에 같은 멤버를
        // 입력·기대 양쪽에 넣어, 시험 대상(쉼표 규칙)은 그대로 두고 그 멤버는 바이트 불변이어야 함을 함께 확인한다.
        let pre = "\"enabledPlugins\": {\"superpowers@claude-plugins-official\": true}, ";
        let (input, want) = (input.replacen('{', &format!("{{{pre}"), 1), want.replacen('{', &format!("{{{pre}"), 1));
        write_text(&ax.settings(), &input);
        let o = ax.apply(&[]);
        assert_eq!(code(&o), 0, "{name}: {}", err(&o));
        assert_eq!(ax.settings_text(), want, "{name}");
    }
}

#[test]
fn other_values_and_big_files_byte_identical() {
    // 바꾸지 않는 부분은 숫자 표기·이스케이프·키 순서·비 ASCII·원문 U+2028/U+0085/NBSP 까지 같은 바이트여야 한다.
    let pad = "x".repeat(1_500_000);
    let doc = |rogue: &str, sp: &str| {
        format!(
            "{{\"n1\": 1.0, \"n2\": 1e3, \"n3\": 12345678901234567890, \"n4\": -0, \"n5\": 0.10,\n \"s1\": \"caf\\u00e9 \\/ \\\"q\\\" \\\\ \\u2028 end\",\n \"s2\": \"한글 \u{a0} \u{2028} \u{85} raw\", \"z\": {{\"b\": 1, \"a\": 2}}, \"arr\": [3, 2, 1],\n \"pad\": \"{pad}\",\n \"enabledPlugins\": {{\"rogue@x\": {rogue}, \"superpowers@claude-plugins-official\": {sp}}}, \"hooks\": {{}}, \"tail\": null}}"
        )
    };
    let (ax, o) = run_text("b4", doc("true", "false").as_bytes());
    assert_eq!(code(&o), 0, "{}", err(&o));
    assert_eq!(ax.settings_text(), doc("false", "true"));
    // 이미 정본과 같은 문서는 한 글자도 바뀌지 않는다(수정 시각도 그대로).
    let mtime = std::fs::metadata(ax.settings()).unwrap().modified().unwrap();
    let o = ax.apply(&[]);
    assert_eq!(code(&o), 0);
    assert_eq!(ax.settings_text(), doc("false", "true"));
    assert_eq!(std::fs::metadata(ax.settings()).unwrap().modified().unwrap(), mtime);
}

#[test]
fn unparseable_and_shape_errors_write_nothing() {
    let invalid_utf8: Vec<u8> = b"{\"a\": \"\xff\"}".to_vec();
    let cases: Vec<(&str, Vec<u8>, &str)> = vec![
        ("empty-file", b"".to_vec(), "settings-unparseable"),
        ("bom-only", vec![0xef, 0xbb, 0xbf], "settings-unparseable"),
        ("open-brace", b"{".to_vec(), "settings-unparseable"),
        ("trailing-comma", b"{\"a\": 1,}".to_vec(), "settings-unparseable"),
        ("trailing-garbage", b"{\"a\": 1} x".to_vec(), "settings-unparseable"),
        ("comment", b"// c\n{}".to_vec(), "settings-unparseable"),
        ("single-quotes", b"{'a': 1}".to_vec(), "settings-unparseable"),
        ("nan", b"{\"a\": NaN}".to_vec(), "settings-unparseable"),
        ("leading-zero", b"{\"a\": 01}".to_vec(), "settings-unparseable"),
        ("bad-escape", b"{\"a\": \"\\u12\"}".to_vec(), "settings-unparseable"),
        ("raw-tab-in-string", b"{\"a\": \"x\ty\"}".to_vec(), "settings-unparseable"),
        ("invalid-utf8", invalid_utf8, "settings-unparseable"),
        ("array-root", b"[]".to_vec(), "settings-shape"),
        ("string-root", b"\"x\"".to_vec(), "settings-shape"),
        ("plugins-array", b"{\"enabledPlugins\": []}".to_vec(), "settings-shape"),
        ("plugins-null", b"{\"enabledPlugins\": null}".to_vec(), "settings-shape"),
        ("plugin-value-string", b"{\"enabledPlugins\": {\"a@b\": \"true\"}}".to_vec(), "settings-shape"),
        ("hooks-array", b"{\"hooks\": []}".to_vec(), "settings-shape"),
        ("event-object", b"{\"hooks\": {\"E\": {}}}".to_vec(), "settings-shape"),
        ("group-number", b"{\"hooks\": {\"E\": [1]}}".to_vec(), "settings-shape"),
        ("group-hooks-object", b"{\"hooks\": {\"E\": [{\"hooks\": {}}]}}".to_vec(), "settings-shape"),
        ("group-without-hooks", b"{\"hooks\": {\"E\": [{\"matcher\": \"x\"}]}}".to_vec(), "settings-shape"),
        ("hook-number", b"{\"hooks\": {\"E\": [{\"hooks\": [1]}]}}".to_vec(), "settings-shape"),
        ("hook-command-number", b"{\"hooks\": {\"E\": [{\"hooks\": [{\"type\": \"command\", \"command\": 5}]}]}}".to_vec(), "settings-shape"),
        ("hook-args-string", b"{\"hooks\": {\"E\": [{\"hooks\": [{\"type\": \"command\", \"command\": \"node\", \"args\": \"x\"}]}]}}".to_vec(), "settings-shape"),
        ("hook-args-number-element", b"{\"hooks\": {\"E\": [{\"hooks\": [{\"type\": \"command\", \"command\": \"node\", \"args\": [1]}]}]}}".to_vec(), "settings-shape"),
    ];
    for (name, bytes, want) in cases {
        for mode in [&[][..], &["--dry-run"][..]] {
            let ax = Ax::new(&format!("b5-{name}-{}", mode.len()));
            write_bytes(&ax.settings(), &bytes);
            let before = ax.home_tree();
            let o = ax.apply(mode);
            assert_eq!(code(&o), 1, "{name} {mode:?}: stdout={}", text(&o.stdout));
            assert!(has_error_code(&o, want), "{name} {mode:?}: {}", err(&o));
            assert_eq!(ax.home_tree(), before, "{name} {mode:?}: 아무것도 쓰면 안 된다(스킬 이동·백업·잠금 포함)");
        }
    }
}

#[test]
fn non_json_whitespace_and_duplicate_keys_are_unparseable() {
    // JSON 공백은 스페이스·탭·CR·LF 뿐이다. 다른 공백은 문자열 밖에서 오류, 안에서는 그대로 보존한다(앞 시험).
    // 같은 객체의 중복 키(이스케이프로 같아지는 것 포함)는 정본 로더(ds01)와 같이 오류다.
    let cases: Vec<(&str, String)> = vec![
        ("nbsp-between-tokens", "{\"a\":\u{a0}1}".into()),
        ("u2028-between-tokens", "{\"a\":\u{2028}1}".into()),
        ("u0085-between-tokens", "{\"a\":\u{85}1}".into()),
        ("bom-in-the-middle", "{\"a\":\u{feff}1}".into()),
        ("formfeed", "{\"a\":\u{c}1}".into()),
        ("dup-top-level", "{\"a\": 1, \"a\": 2}".into()),
        ("dup-by-escape", "{\"a\": 1, \"\\u0061\": 2}".into()),
        ("dup-in-enabled-plugins", "{\"enabledPlugins\": {\"x@y\": true, \"x@y\": false}}".into()),
        ("dup-in-hook", "{\"hooks\": {\"E\": [{\"hooks\": [{\"type\": \"command\", \"type\": \"command\", \"command\": \"node a\"}]}]}}".into()),
        ("dup-nested-unrelated", "{\"z\": {\"k\": 1, \"k\": 2}}".into()),
    ];
    for (name, doc) in cases {
        let ax = Ax::new(&format!("b6-{name}"));
        write_text(&ax.settings(), &doc);
        let before = ax.home_tree();
        let o = ax.apply(&[]);
        assert_eq!(code(&o), 1, "{name}");
        assert!(has_error_code(&o, "settings-unparseable"), "{name}: {}", err(&o));
        assert_eq!(ax.home_tree(), before, "{name}");
    }
}

#[test]
fn settings_absent_is_ok_and_not_created() {
    // settings.json 이 없으면 빈 설정으로 본다: 스킬 정리는 하고 파일은 만들지 않는다. (superpowers 정본 항목이 없는 정본으로 시험)
    let ax = Ax::new("b7");
    let mut a = active_json();
    a["skills"].as_object_mut().unwrap().remove("superpowers");
    write_text(&ax.repo.join("active.json"), &serde_json::to_string_pretty(&a).unwrap());
    std::fs::remove_file(ax.settings()).unwrap();
    let o = ax.apply(&[]);
    assert_eq!(code(&o), 0, "{}", err(&o));
    assert!(!ax.settings().exists(), "settings.json 을 새로 만들었다");
    assert!(!ax.skills().join("heretic").exists());
    assert!(ax.archive().join("heretic").exists());
    assert!(!lines(&o).iter().any(|l| l.contains("plugin") || l.contains("hook")), "{:?}", lines(&o));
}

#[test]
fn readonly_settings_write_failed_rolls_back() {
    // 읽기 전용 속성 파일은 바꾸지 않는다: write-failed 로 1, 다른 변경(스킬 이동·설치)은 하나도 남지 않는다.
    let ax = Ax::new("b8");
    let original_permissions = std::fs::metadata(ax.settings()).unwrap().permissions();
    let mut perm = original_permissions.clone();
    perm.set_readonly(true);
    std::fs::set_permissions(ax.settings(), perm).unwrap();
    let before = ax.home_tree();
    let o = ax.apply(&[]);
    std::fs::set_permissions(ax.settings(), original_permissions).unwrap();
    assert_eq!(code(&o), 1, "{}", text(&o.stdout));
    assert!(has_error_code(&o, "write-failed"), "{}", err(&o));
    assert_eq!(ax.home_tree(), before);
    assert!(!ax.lock().exists());
}

#[cfg(windows)]
#[test]
fn midway_failure_rolls_back_everything() {
    // 보관 단계 중간에서 실패하면(한 스킬 폴더 안 파일을 다른 프로세스가 독점으로 열어 둠) 앞서 한 모든 일을 되돌린다:
    // 설정·설치·앞서 옮긴 폴더가 원래대로, 새 백업은 남기지 않고, 잠금도 푼다. 오류 코드 apply-failed.
    use std::os::windows::fs::OpenOptionsExt;
    let ax = Ax::new("b9");
    let held = ax.skills().join("youtube-research/SKILL.md"); // 보관 순서상 마지막 → heretic·synced 는 먼저 옮겨진다
    let before = ax.home_tree();
    let guard = std::fs::OpenOptions::new().read(true).share_mode(0).open(&held).unwrap();
    let o = ax.apply(&[]);
    drop(guard);
    assert_eq!(code(&o), 1, "{}", text(&o.stdout));
    assert!(has_error_code(&o, "apply-failed"), "{}", err(&o));
    assert_eq!(ax.home_tree(), before, "되돌리지 못한 것이 있다");
    assert!(!ax.lock().exists());
    // 잠금이 풀린 뒤 다시 하면 정상으로 끝난다.
    let o = ax.apply(&[]);
    assert_eq!(code(&o), 0, "{}", err(&o));
    assert!(ax.drifts().is_empty());
}
