// ds12a2 계약 보충 4(GPT 87-D 반려 P2, 예외 5회차) 시험 3건: 문자열 값 안의 따옴표·중괄호·쉼표·등호·`#`·가짜 항목·가짜 머리글 텍스트가 구조로 읽히는 부류.
// 성질: 유효한 TOML 문서에서 `list_codex_plugins` 의 결과(키와 `enabled`)는 실제 TOML 해석의 값 의미와 같고, 비플러그인 키(`note`)의 문자열이 무엇이든 목록·편집에 영향이 없다.
// 반례 하나(`note = """ a " }, x """`)가 아니라 문자열 조각 표 × 문서 틀 표 × 줄 끝(LF/CRLF)의 곱으로 부류 전체를 고정한다. 구현 과제는 이 파일을 고칠 수 없다.
//
// 읽는 법: 문서 틀(`Frame`)은 손으로 쓴 템플릿이다. `¶` 는 줄바꿈, `{V}` 는 문자열 조각(값 부분), `{S}` 는 조각 뒤 같은 줄 주석(없으면 빈 문자열),
// `{I}` 는 인라인 표 안에서 쉼표 뒤(주석이 있으면 ` # …` 와 줄바꿈 하나, 없으면 공백 하나). CRLF 판은 완성된 문서 전체의 `\n` 을 `\r\n` 으로 바꾼 것이다.
// 기대 목록·기대 켜짐 값은 틀마다 아래에 리터럴로 고정했다(조각과 무관). 구현 로직을 다시 구현한 것은 없다.
mod codex_edit_common;

use codex_edit_common::*;
use dotskills::host::codex_apply::toml_edit::{list_codex_plugins, plan_codex_plugins, PluginsInput};
use std::collections::BTreeSet;

type Listed = &'static [(&'static str, Option<bool>)];

/// 문자열 조각 표. 한 줄 = `이름|||값(문서에 들어가는 TOML 텍스트)|||값 뒤 주석(없으면 빈칸)|||toml 이 읽은 note 의 기대 값`.
/// `¶` = 줄바꿈, `␣` = 공백(앞뒤 공백을 눈에 보이게 한다). 값 안의 `\n` 은 TOML 이스케이프 두 글자 그대로다.
const PIECE_TABLE: &str = r###"
basic brace|||"x}"||||||x}
basic comma and equals|||"a, b = c"||||||a, b = c
basic hash|||"# not a comment"||||||# not a comment
basic brackets|||"[x] [[y]]"||||||[x] [[y]]
basic escaped quotes|||"say \"hi\" }"||||||say "hi" }
basic escaped backslash at the end|||"back\\"||||||back\
basic unicode escape of a closing brace|||"¤u007D"||||||}
basic unicode escape of a quote|||"¤u0022 }, x ¤u0022"||||||" }, x "
basic newline escape|||"line\nbreak }"||||||line¶break }
basic fake entry text|||"\"fake@m\" = { enabled = true }"||||||"fake@m" = { enabled = true }
basic fake header text|||"[plugins.\"fake@m\"]"||||||[plugins."fake@m"]
literal quotes and brace|||'say "hi" }'||||||say "hi" }
literal hash brace comma equals|||'# } , ='||||||# } , =
literal backslash at the end|||'\'||||||\
literal fake entry text|||'"fake@m" = { enabled = true }'||||||"fake@m" = { enabled = true }
literal fake header text|||'[plugins."fake@m"]'||||||[plugins."fake@m"]
multiline basic 87-D repro|||""" a " }, x """||||||␣a " }, x␣
multiline basic four closing quotes|||"""x""""||||||x"
multiline basic five closing quotes|||"""x"""""||||||x""
multiline basic quote right after the opening|||""""x"""||||||"x
multiline basic starting on the next line|||"""¶line1 }¶line2, # not comment¶"""||||||line1 }¶line2, # not comment¶
multiline basic line ending backslash|||"""first \¶   second }"""||||||first second }
multiline basic quote pairs inside|||"""a ""b"" }"""||||||a ""b"" }
multiline basic fake entry text|||"""x }, "fake@m" = { enabled = true }"""||||||x }, "fake@m" = { enabled = true }
multiline basic fake header lines|||"""¶[plugins."fake@m"]¶enabled = true¶"""||||||[plugins."fake@m"]¶enabled = true¶
multiline literal 87-D repro|||''' a ' }, x '''||||||␣a ' }, x␣
multiline literal four closing quotes|||'''x''''||||||x'
multiline literal five closing quotes|||'''x'''''||||||x''
multiline literal quote right after the opening|||''''x'''||||||'x
multiline literal starting on the next line with fake entry|||'''¶line1 }¶"fake@m" = { enabled = true }¶'''||||||line1 }¶"fake@m" = { enabled = true }¶
multiline literal quote pairs inside|||'''a ''b'' }'''||||||a ''b'' }
multiline literal backslash at the end|||'''x\'''||||||x\
multiline literal fake header lines|||'''¶[plugins."fake@m"]¶'''||||||[plugins."fake@m"]¶
comment with a closing brace after a string|||"x"|||# }|||x
comment with an unclosed fake entry after a string|||"x"|||# "fake@m" = {|||x
comment after a string that holds a hash|||"x # y"|||# }, [plugins."fake@m"]|||x # y
comment after a multiline basic four quote closing|||"""x""""|||# }|||x"
comment with triple quotes after a literal|||'x'|||# """ ,|||x
comment after a multiline literal five quote closing|||'''x'''''|||# ] [|||x''
"###;

struct Piece {
    label: String,
    value: String,
    comment: String,
    decoded: String,
}

fn pieces() -> Vec<Piece> {
    PIECE_TABLE
        .lines()
        .filter(|line| !line.is_empty())
        .map(|line| {
            let f: Vec<&str> = line.split("|||").collect();
            assert_eq!(f.len(), 4, "조각 표 한 줄은 필드가 넷이어야 한다: {line}");
            Piece { label: f[0].to_owned(), value: f[1].replace('¶', "\n").replace("¤u", "\\u"), comment: f[2].to_owned(), decoded: f[3].replace('¶', "\n").replace('␣', " ") }
        })
        .collect()
}

/// 문서 틀. `false_doc` 은 `a@m` 이 꺼진 판, `true_doc` 은 같은 문서에서 `a@m` 의 값 토큰만 `true` 로 바뀐 판이다(손으로 쓴 두 템플릿).
struct Frame {
    name: &'static str,
    false_doc: &'static str,
    true_doc: &'static str,
    /// `false_doc` 의 기대 목록(파일 순서)과 `true_doc` 의 기대 목록.
    listed_false: Listed,
    listed_true: Listed,
    /// toml 해석에서 `z@m` 의 `enabled`.
    z_enabled: Option<bool>,
    /// 켜기가 값 토큰 뒤집기로 되는 틀인가. 최상위 `plugins = {…}` 인라인 표는 규칙 7 에 따라 편집이 `toml-unsupported` 다.
    flip_supported: bool,
}

const Z_ON_A_OFF: Listed = &[("z@m", Some(true)), ("a@m", Some(false))];
const Z_ON_A_ON: Listed = &[("z@m", Some(true)), ("a@m", Some(true))];
const Z_NONE_A_OFF: Listed = &[("z@m", None), ("a@m", Some(false))];
const Z_NONE_A_ON: Listed = &[("z@m", None), ("a@m", Some(true))];

const FRAMES: [Frame; 5] = [
    Frame {
        name: "a root inline plugins table",
        false_doc: "plugins = { \"z@m\" = { note = {V},{I}enabled = true }, \"a@m\" = { enabled = false } }¶",
        true_doc: "plugins = { \"z@m\" = { note = {V},{I}enabled = true }, \"a@m\" = { enabled = true } }¶",
        listed_false: Z_ON_A_OFF,
        listed_true: Z_ON_A_ON,
        z_enabled: Some(true),
        flip_supported: false,
    },
    Frame {
        name: "b plugins table with inline entries",
        false_doc: "[plugins]¶\"z@m\" = { note = {V},{I}enabled = true }¶\"a@m\" = { enabled = false }¶",
        true_doc: "[plugins]¶\"z@m\" = { note = {V},{I}enabled = true }¶\"a@m\" = { enabled = true }¶",
        listed_false: Z_ON_A_OFF,
        listed_true: Z_ON_A_ON,
        z_enabled: Some(true),
        flip_supported: true,
    },
    Frame {
        name: "c header tables",
        false_doc: "[plugins.\"z@m\"]¶note = {V}{S}¶enabled = true¶[plugins.\"a@m\"]¶enabled = false¶",
        true_doc: "[plugins.\"z@m\"]¶note = {V}{S}¶enabled = true¶[plugins.\"a@m\"]¶enabled = true¶",
        listed_false: Z_ON_A_OFF,
        listed_true: Z_ON_A_ON,
        z_enabled: Some(true),
        flip_supported: true,
    },
    Frame {
        name: "d root dotted keys",
        false_doc: "plugins.\"z@m\".note = {V}{S}¶plugins.\"z@m\".enabled = true¶plugins.\"a@m\".enabled = false¶",
        true_doc: "plugins.\"z@m\".note = {V}{S}¶plugins.\"z@m\".enabled = true¶plugins.\"a@m\".enabled = true¶",
        listed_false: Z_ON_A_OFF,
        listed_true: Z_ON_A_ON,
        z_enabled: Some(true),
        flip_supported: true,
    },
    Frame {
        name: "e header tables where z has no enabled",
        false_doc: "[plugins.\"z@m\"]¶note = {V}{S}¶[plugins.\"a@m\"]¶enabled = false¶",
        true_doc: "[plugins.\"z@m\"]¶note = {V}{S}¶[plugins.\"a@m\"]¶enabled = true¶",
        listed_false: Z_NONE_A_OFF,
        listed_true: Z_NONE_A_ON,
        z_enabled: None,
        flip_supported: true,
    },
];

fn build(template: &str, value: &str, comment: &str, crlf: bool) -> String {
    let same_line = if comment.is_empty() { String::new() } else { format!(" {comment}") };
    let inline = if comment.is_empty() { " ".to_owned() } else { format!(" {comment}\n ") };
    let doc = template.replace('¶', "\n").replace("{V}", value).replace("{S}", &same_line).replace("{I}", &inline);
    if crlf {
        doc.replace('\n', "\r\n")
    } else {
        doc
    }
}

fn eol(crlf: bool) -> &'static str {
    if crlf {
        "crlf"
    } else {
        "lf"
    }
}

fn pairs(entries: Vec<dotskills::host::codex_apply::toml_edit::PluginEntry>) -> Vec<(String, Option<bool>)> {
    entries.into_iter().map(|e| (e.key, e.enabled)).collect()
}

fn expected(list: Listed) -> Vec<(String, Option<bool>)> {
    list.iter().map(|(k, e)| ((*k).to_owned(), *e)).collect()
}

fn normalized(text: &str) -> String {
    text.replace("\r\n", "\n")
}

#[test]
fn list_matches_toml_meaning_over_string_forms_table() {
    let all = pieces();
    assert!(all.len() >= 24, "문자열 조각은 24종 이상이어야 한다: {}", all.len());
    let mut fails = Fails::default();
    for frame in &FRAMES {
        for piece in &all {
            for crlf in [false, true] {
                let label = format!("{} / {} / {}", frame.name, piece.label, eol(crlf));
                let doc = build(frame.false_doc, &piece.value, &piece.comment, crlf);
                // 전제: 문서가 올바른 TOML 이고 toml 의 해석이 손으로 고정한 기대와 같다(독립 오라클).
                let parsed = match toml::from_str::<toml::Value>(&doc) {
                    Ok(v) => v,
                    Err(e) => {
                        fails.push(format!("[{label}] 전제 위반: toml 이 문서를 읽지 못한다: {e}\n  문서 {doc:?}"));
                        continue;
                    }
                };
                let table = parsed.get("plugins").and_then(|p| p.as_table());
                let toml_keys: BTreeSet<String> = table.map(|t| t.keys().cloned().collect()).unwrap_or_default();
                let want_keys: BTreeSet<String> = ["a@m", "z@m"].iter().map(|s| (*s).to_owned()).collect();
                if toml_keys != want_keys {
                    fails.push(format!("[{label}] 전제 위반: toml 이 읽은 plugins 키가 {toml_keys:?} 이다(기대 {want_keys:?})"));
                    continue;
                }
                let z = table.and_then(|t| t.get("z@m"));
                let a = table.and_then(|t| t.get("a@m"));
                if z.and_then(|v| v.get("enabled")).and_then(|v| v.as_bool()) != frame.z_enabled || a.and_then(|v| v.get("enabled")).and_then(|v| v.as_bool()) != Some(false) {
                    fails.push(format!("[{label}] 전제 위반: toml 이 읽은 enabled 가 기대(z {:?}, a Some(false))와 다르다", frame.z_enabled));
                }
                let note = z.and_then(|v| v.get("note")).and_then(|v| v.as_str()).map(normalized);
                if note.as_deref() != Some(piece.decoded.as_str()) {
                    fails.push(format!("[{label}] 전제 위반: toml 이 읽은 note 가 {note:?} 이다(기대 {:?})", piece.decoded));
                }
                // 본 검사: 목록은 파일 순서의 손으로 고정한 기대와 같고 키 집합이 toml 의 키 집합과 같다.
                match list_codex_plugins(Some(doc.as_bytes())) {
                    Ok(entries) => {
                        let got = pairs(entries);
                        let got_keys: BTreeSet<String> = got.iter().map(|(k, _)| k.clone()).collect();
                        if got_keys != toml_keys {
                            fails.push(format!("[{label}] 목록의 키 집합 {got_keys:?} 이 toml 의 키 집합 {toml_keys:?} 과 다르다\n  문서 {doc:?}"));
                        }
                        if got != expected(frame.listed_false) {
                            fails.push(format!("[{label}] 목록이 다르다: 기대 {:?} 실제 {got:?}\n  문서 {doc:?}", frame.listed_false));
                        }
                    }
                    Err(e) => fails.push(format!("[{label}] 목록이 오류 {}: 유효한 문서다\n  문서 {doc:?}", e.code)),
                }
            }
        }
    }
    fails.finish();
}

#[test]
fn plan_flip_over_string_forms_table() {
    let all = pieces();
    let mut fails = Fails::default();
    for frame in &FRAMES {
        for piece in &all {
            for crlf in [false, true] {
                let label = format!("{} / {} / {}", frame.name, piece.label, eol(crlf));
                let input = build(frame.false_doc, &piece.value, &piece.comment, crlf);
                let plan = plan_toml(Some(input.as_bytes()), &["a@m"], &[]);
                if !frame.flip_supported {
                    // 규칙 7: 최상위 `plugins = {…}` 인라인 표로 정의했는데 편집이 필요하면 `toml-unsupported`(쓰기 0).
                    match plan {
                        Err(e) if e.code == "toml-unsupported" => {}
                        Err(e) => fails.push(format!("[{label}] 오류 코드가 toml-unsupported 가 아니다: {}", e.code)),
                        Ok(p) => fails.push(format!("[{label}] toml-unsupported 여야 하는데 성공했다: {:?}", p.new_bytes.map(|b| String::from_utf8_lossy(&b).into_owned()))),
                    }
                    continue;
                }
                let want = build(frame.true_doc, &piece.value, &piece.comment, crlf);
                let plan = match plan {
                    Ok(p) => p,
                    Err(e) => {
                        fails.push(format!("[{label}] 뜻밖의 오류 {}\n  입력 {input:?}", e.code));
                        continue;
                    }
                };
                match &plan.new_bytes {
                    Some(got) if got.as_slice() == want.as_bytes() => {}
                    Some(got) => fails.push(format!("[{label}] 바이트가 다르다\n  기대 {want:?}\n  실제 {:?}", String::from_utf8_lossy(got))),
                    None => fails.push(format!("[{label}] 바뀌어야 하는데 new_bytes 가 None 이다\n  입력 {input:?}")),
                }
                if plan.changed_keys != vec!["a@m".to_owned()] {
                    fails.push(format!("[{label}] 바뀐 키 목록이 다르다: {:?}", plan.changed_keys));
                }
                let out: Vec<u8> = plan.new_bytes.unwrap_or_else(|| input.as_bytes().to_vec());
                // 결과도 올바른 TOML 이고 note 가 그대로이며 목록이 `a@m` 만 켜진 기대와 같다.
                match toml::from_str::<toml::Value>(&String::from_utf8_lossy(&out)) {
                    Ok(parsed) => {
                        let note = parsed.get("plugins").and_then(|p| p.get("z@m")).and_then(|v| v.get("note")).and_then(|v| v.as_str()).map(normalized);
                        if note.as_deref() != Some(piece.decoded.as_str()) {
                            fails.push(format!("[{label}] 결과에서 note 가 바뀌었다: {note:?}"));
                        }
                    }
                    Err(e) => fails.push(format!("[{label}] 결과가 올바른 TOML 이 아니다: {e}")),
                }
                match list_codex_plugins(Some(&out)) {
                    Ok(entries) => {
                        let got = pairs(entries);
                        if got != expected(frame.listed_true) {
                            fails.push(format!("[{label}] 결과의 목록이 다르다: 기대 {:?} 실제 {got:?}", frame.listed_true));
                        }
                    }
                    Err(e) => fails.push(format!("[{label}] 결과의 목록이 오류 {}", e.code)),
                }
                // 결과에 다시 적용하면 변화 0.
                match plan_toml(Some(&out), &["a@m"], &[]) {
                    Ok(again) => {
                        if again.new_bytes.is_some() || !again.changed_keys.is_empty() {
                            fails.push(format!("[{label}] 두 번째 적용이 변화 0 이 아니다: {again:?}"));
                        }
                    }
                    Err(e) => fails.push(format!("[{label}] 두 번째 적용이 오류 {}", e.code)),
                }
            }
        }
    }
    fails.finish();
}

/// 닫히지 않았거나 `toml` 이 거부하는 문자열 모양(값 부분). `¶` = 줄바꿈.
const MALFORMED: [(&str, &str); 9] = [
    ("unclosed multiline basic", r###""""x"###),
    ("unclosed multiline literal", r###"'''x"###),
    ("six closing quotes basic", r###""""x"""""""###),
    ("six closing quotes literal", r###"'''x''''''"###),
    ("newline in a single line basic string", "\"a¶b\""),
    ("newline in a single line literal string", "'a¶b'"),
    ("invalid escape", r###""\q""###),
    ("short unicode escape", r###""\u12""###),
    ("non hex unicode escape", r###""\uZZZZ""###),
];

#[test]
fn unterminated_or_malformed_string_forms_are_rejected_without_panic_table() {
    // 256 KiB 스택 스레드에서 돌린다(스택을 넘기거나 패닉하면 join 이 실패해 시험이 실패한다).
    let handle = std::thread::Builder::new()
        .stack_size(256 * 1024)
        .spawn(|| {
            let mut problems: Vec<String> = Vec::new();
            for frame in &FRAMES {
                for (name, value) in MALFORMED {
                    let value = value.replace('¶', "\n");
                    for crlf in [false, true] {
                        let label = format!("{} / {} / {}", frame.name, name, eol(crlf));
                        let doc = build(frame.false_doc, &value, "", crlf);
                        if toml::from_str::<toml::Value>(&doc).is_ok() {
                            problems.push(format!("[{label}] 전제 위반: toml 이 이 문서를 받아들인다\n  문서 {doc:?}"));
                            continue;
                        }
                        let on = ["a@m".to_owned()].into_iter().collect::<BTreeSet<String>>();
                        let off = BTreeSet::new();
                        match plan_codex_plugins(Some(doc.as_bytes()), &PluginsInput { on: &on, off: &off }) {
                            Err(e) if e.code == "toml-unparseable" => {}
                            Err(e) => problems.push(format!("[{label}] plan 의 오류 코드가 toml-unparseable 이 아니다: {}", e.code)),
                            Ok(p) => problems.push(format!("[{label}] plan 이 성공했다(쓰기 {}바이트)", p.new_bytes.map_or(0, |b| b.len()))),
                        }
                        match list_codex_plugins(Some(doc.as_bytes())) {
                            Err(e) if e.code == "toml-unparseable" => {}
                            Err(e) => problems.push(format!("[{label}] list 의 오류 코드가 toml-unparseable 이 아니다: {}", e.code)),
                            Ok(v) => problems.push(format!("[{label}] list 가 성공했다: {} 항목", v.len())),
                        }
                    }
                }
            }
            problems
        })
        .expect("spawn");
    let problems = handle.join().expect("스택을 넘겼거나 패닉했다");
    let mut fails = Fails::default();
    for p in problems {
        fails.push(p);
    }
    fails.finish();
}
