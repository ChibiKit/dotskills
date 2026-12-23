// ds11a1 계약 시험 보충(5회차, 상한 예외 1회; GPT 66-D 반려 P2 두 건).
// 1) 플러그인 키의 UTF-16 식별성: 외톨이 상위·하위 서로게이트, 실제 U+FFFD, 짝이 맞는 보충 문자는 서로 다른 키다.
// 2) 쓰기가 모두 끝난 뒤에도 원래 모드(setuid·setgid·sticky 포함)가 남는다(unix 전용).
// `target/tmp` 아래 임시 폴더만 쓴다. 구현 과제는 이 파일을 고칠 수 없다.
mod settings_edit_common;

use settings_edit_common::*;

/// `{"enabledPlugins":{"<키>":true|false,...}}` 한 줄 문서. 키는 JSON 이스케이프 글자 그대로(예: `\ud800@m`) 넣는다.
fn plugin_doc(entries: &[(&str, bool)], flags: &[bool]) -> String {
    let body: Vec<String> = entries
        .iter()
        .zip(flags)
        .map(|((key, _), on)| format!("\"{key}\":{on}"))
        .collect();
    format!("{{\"enabledPlugins\":{{{}}}}}", body.join(","))
}

fn env_with_canon(extra: &[&str]) -> Env {
    let mut env = Env::new();
    for name in extra {
        env.canon.insert((*name).to_owned());
    }
    env
}

const H: &str = r"\ud800@m"; // 외톨이 상위 서로게이트
const L: &str = r"\udc00@m"; // 외톨이 하위 서로게이트
const R: &str = r"�@m"; // 실제 U+FFFD
const PAIR: &str = r"😀@m"; // 짝이 맞는 보충 문자(U+1F600)

struct Row {
    name: &'static str,
    canon: &'static [&'static str],
    keys: &'static [(&'static str, bool)],
    /// 계획 뒤 각 키의 기대 값(바이트 순서 그대로).
    expect: &'static [bool],
    /// 동작 줄 머리말 목록(파일 순서).
    kinds: &'static [&'static str],
}

const DIS: &str = "disable-plugin";
const EN: &str = "enable-plugin";
const FFFD: &str = "\u{fffd}";

#[test]
fn lone_surrogate_and_replacement_char_plugin_keys_stay_distinct_table() {
    let rows: &[Row] = &[
        // 정본 이름 집합에 실제 U+FFFD 가 있는 경우.
        Row { name: "fffd_in_canon/h_on+r_off", canon: &[FFFD], keys: &[(H, true), (R, false)], expect: &[false, true], kinds: &[DIS, EN] },
        Row { name: "fffd_in_canon/r_off+h_on(swapped)", canon: &[FFFD], keys: &[(R, false), (H, true)], expect: &[true, false], kinds: &[EN, DIS] },
        Row { name: "fffd_in_canon/h_on+l_on+r_on", canon: &[FFFD], keys: &[(H, true), (L, true), (R, true)], expect: &[false, false, true], kinds: &[DIS, DIS] },
        Row { name: "fffd_in_canon/h_off+l_off+r_off", canon: &[FFFD], keys: &[(H, false), (L, false), (R, false)], expect: &[false, false, true], kinds: &[EN] },
        Row { name: "fffd_in_canon/h_on+l_off+r_off", canon: &[FFFD], keys: &[(H, true), (L, false), (R, false)], expect: &[false, false, true], kinds: &[DIS, EN] },
        Row { name: "fffd_in_canon/r_on+h_off+l_off(no change)", canon: &[FFFD], keys: &[(R, true), (H, false), (L, false)], expect: &[true, false, false], kinds: &[] },
        Row { name: "fffd_in_canon/l_on+r_off", canon: &[FFFD], keys: &[(L, true), (R, false)], expect: &[false, true], kinds: &[DIS, EN] },
        Row { name: "fffd_in_canon/l_off+h_off(no change)", canon: &[FFFD], keys: &[(L, false), (H, false)], expect: &[false, false], kinds: &[] },
        Row { name: "fffd_in_canon/r_on+h_on+l_on", canon: &[FFFD], keys: &[(R, true), (H, true), (L, true)], expect: &[true, false, false], kinds: &[DIS, DIS] },
        // 정본 이름 집합에 U+FFFD 가 없는 경우: 외톨이도, 실제 U+FFFD 도 정본이 아니다.
        Row { name: "no_fffd_in_canon/h_on+r_off", canon: &[], keys: &[(H, true), (R, false)], expect: &[false, false], kinds: &[DIS] },
        Row { name: "no_fffd_in_canon/all_off(no change)", canon: &[], keys: &[(H, false), (L, false), (R, false)], expect: &[false, false, false], kinds: &[] },
        Row { name: "no_fffd_in_canon/all_on", canon: &[], keys: &[(H, true), (L, true), (R, true)], expect: &[false, false, false], kinds: &[DIS, DIS, DIS] },
        Row { name: "no_fffd_in_canon/r_on_alone", canon: &[], keys: &[(R, true)], expect: &[false], kinds: &[DIS] },
        // U+FFFD 두 글자와 (하위, 상위) 순서의 외톨이 두 글자는 다르다.
        Row { name: "two_fffd/reversed_lone_pair_vs_two_fffd", canon: &["\u{fffd}\u{fffd}"], keys: &[(r"\ude00\ud83d@m", true), (r"��@m", false)], expect: &[false, true], kinds: &[DIS, EN] },
        Row { name: "two_fffd/lone_high_then_ascii", canon: &["\u{fffd}x"], keys: &[(r"\ud83dx@m", true), (r"�x@m", false)], expect: &[false, true], kinds: &[DIS, EN] },
        // 짝이 맞는 보충 문자는 외톨이와 섞여도 자기 식별성을 지킨다.
        Row { name: "pair_in_canon/pair_on+h_off(no change)", canon: &["\u{1F600}"], keys: &[(PAIR, true), (H, false)], expect: &[true, false], kinds: &[] },
        Row { name: "pair_in_canon/h_on+pair_off", canon: &["\u{1F600}"], keys: &[(H, true), (PAIR, false)], expect: &[false, true], kinds: &[DIS, EN] },
        Row { name: "pair_and_fffd_in_canon/pair_off+h_on+r_off", canon: &["\u{1F600}", FFFD], keys: &[(PAIR, false), (H, true), (R, false)], expect: &[true, false, true], kinds: &[EN, DIS, EN] },
    ];
    let mut failures = Vec::new();
    for row in rows {
        let env = env_with_canon(row.canon);
        let input = plugin_doc(row.keys, &row.keys.iter().map(|(_, on)| *on).collect::<Vec<_>>());
        let want = plugin_doc(row.keys, row.expect);
        let plan = plan_ok(input.as_bytes(), &env);
        let got = String::from_utf8(plan.new_bytes.clone().unwrap_or_else(|| input.clone().into_bytes())).expect("utf-8 result");
        let kinds: Vec<&str> = plan.actions.iter().map(|a| a.split(' ').next().unwrap_or("")).collect();
        if got != want || kinds != row.kinds {
            failures.push(format!("[{}] 입력 {input} → 결과 {got} (기대 {want}); 동작 {kinds:?} (기대 {:?})", row.name, row.kinds));
        }
        if row.kinds.is_empty() && plan.new_bytes.is_some() {
            failures.push(format!("[{}] 바꿀 것이 없는데 새 바이트가 나왔다", row.name));
        }
    }
    assert!(failures.is_empty(), "{}개 행이 틀렸다:\n{}", failures.len(), failures.join("\n"));
}

#[test]
fn lone_surrogate_keys_with_real_fffd_in_canonical_set() {
    // GPT 입력 그대로: 서로 다른 두 키다. 정본에 U+FFFD 이름이 있으므로 둘째만 정본이다.
    let env = env_with_canon(&[FFFD]);
    let input = r#"{"enabledPlugins":{"\ud800@m":true,"�@m":false}}"#;
    let plan = plan_ok(input.as_bytes(), &env);
    assert_eq!(plan.actions.len(), 2, "두 동작이 있어야 한다(첫째 비활성화·둘째 활성화): {:?}", plan.actions);
    assert!(plan.actions[0].starts_with("disable-plugin "), "첫 동작: {:?}", plan.actions[0]);
    assert_eq!(plan.actions[1], "enable-plugin \u{fffd}@m", "둘째 동작이 실제 U+FFFD 키를 활성화해야 한다");
    let new = String::from_utf8(plan.new_bytes.expect("바뀐 바이트가 있어야 한다")).unwrap();
    assert_eq!(new, r#"{"enabledPlugins":{"\ud800@m":false,"�@m":true}}"#);

    // 둘 다 꺼져 있으면 정본인 둘째만 켠다(잘못된 첫 플러그인을 켜면 안 된다).
    let both_off = r#"{"enabledPlugins":{"\ud800@m":false,"�@m":false}}"#;
    let plan = plan_ok(both_off.as_bytes(), &env);
    assert_eq!(plan.actions, vec!["enable-plugin \u{fffd}@m".to_owned()]);
    let new = String::from_utf8(plan.new_bytes.expect("바뀐 바이트가 있어야 한다")).unwrap();
    assert_eq!(new, r#"{"enabledPlugins":{"\ud800@m":false,"�@m":true}}"#);

    // 정본에 U+FFFD 가 없으면 첫째만 끈다.
    let env = Env::new();
    let plan = plan_ok(input.as_bytes(), &env);
    assert_eq!(plan.actions.len(), 1, "{:?}", plan.actions);
    let new = String::from_utf8(plan.new_bytes.expect("바뀐 바이트가 있어야 한다")).unwrap();
    assert_eq!(new, r#"{"enabledPlugins":{"\ud800@m":false,"�@m":false}}"#);
}

#[test]
fn normal_utf16_pairs_and_ascii_keys_unchanged() {
    // 대조군: 짝이 맞는 보충 문자 키·ASCII 키·글자 그대로 쓴 보충 문자 키는 보통 키로 동작한다.
    let env = env_with_canon(&["\u{1F600}"]);
    let input = format!(
        "{{\"enabledPlugins\":{{\"{PAIR}\":true,\"codemap@m\":true,\"ghost@m\":true,\"superpowers@m\":false,\"\u{1F600}@x\":false,\"\\ud83d\\ude00@y\":true}}}}"
    );
    let plan = plan_ok(input.as_bytes(), &env);
    let kinds: Vec<&str> = plan.actions.iter().map(|a| a.as_str()).collect();
    assert_eq!(kinds, vec!["disable-plugin ghost@m", "enable-plugin superpowers@m"], "{:?}", plan.actions);
    let new = String::from_utf8(plan.new_bytes.expect("바뀐 바이트가 있어야 한다")).unwrap();
    let want = format!(
        "{{\"enabledPlugins\":{{\"{PAIR}\":true,\"codemap@m\":true,\"ghost@m\":false,\"superpowers@m\":true,\"\u{1F600}@x\":false,\"\\ud83d\\ude00@y\":true}}}}"
    );
    assert_eq!(new, want);

    // 짝 문자 키가 꺼져 있고 정본이면 켠다. 정본이 아니면 켜진 것을 끈다.
    let off = format!("{{\"enabledPlugins\":{{\"{PAIR}\":false}}}}");
    assert_eq!(result_text(off.as_bytes(), &env), format!("{{\"enabledPlugins\":{{\"{PAIR}\":true}}}}"));
    let on = format!("{{\"enabledPlugins\":{{\"{PAIR}\":true}}}}");
    assert_eq!(result_text(on.as_bytes(), &Env::new()), format!("{{\"enabledPlugins\":{{\"{PAIR}\":false}}}}"));
}

#[cfg(unix)]
fn mode_of(path: &std::path::Path) -> u32 {
    use std::os::unix::fs::PermissionsExt;
    std::fs::metadata(path).unwrap().permissions().mode() & 0o7777
}

#[cfg(unix)]
fn make_file(path: &std::path::Path, bytes: &[u8], mode: u32) {
    use std::os::unix::fs::PermissionsExt;
    std::fs::write(path, bytes).unwrap();
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode)).unwrap();
    assert_eq!(mode_of(path), mode, "시험 준비 실패: {mode:o} 로 바꾸지 못했다");
}

#[cfg(unix)]
#[test]
fn special_mode_bits_survive_write_table() {
    use dotskills::host::claude_apply::settings_edit::write_settings_atomic;
    let root = sandbox("hold2-special");
    let mut failures = Vec::new();
    let modes = [0o4700u32, 0o2700, 0o6700, 0o1700];
    for (i, mode) in modes.into_iter().enumerate() {
        let path = root.join(format!("settings{i}.json"));
        make_file(&path, b"{\"a\": 1}", mode);
        match write_settings_atomic(&path, b"{\"a\": 2}") {
            Ok(true) => {}
            other => failures.push(format!("[{mode:o}] 반환값이 Ok(true) 가 아니다: {other:?}")),
        }
        if std::fs::read(&path).unwrap() != b"{\"a\": 2}" {
            failures.push(format!("[{mode:o}] 바이트가 바뀌지 않았다"));
        }
        let after = mode_of(&path);
        if after != mode {
            failures.push(format!("[{mode:o}] 쓴 뒤 모드가 {after:o} 로 바뀌었다"));
        }
        // 같은 바이트면 쓰지 않고 모드도 그대로다.
        match write_settings_atomic(&path, b"{\"a\": 2}") {
            Ok(false) => {}
            other => failures.push(format!("[{mode:o}] 같은 바이트 반환값이 Ok(false) 가 아니다: {other:?}")),
        }
        if mode_of(&path) != mode {
            failures.push(format!("[{mode:o}] 같은 바이트 쓰기 뒤 모드가 바뀌었다"));
        }
    }
    let names = names_in(&root);
    if names.len() != 4 {
        failures.push(format!("임시 파일이 남았다: {names:?}"));
    }
    assert!(failures.is_empty(), "{}건 실패:\n{}", failures.len(), failures.join("\n"));
}

#[cfg(unix)]
#[test]
fn special_mode_bits_survive_when_edit_restores_original_bytes() {
    use dotskills::host::claude_apply::settings_edit::{plan_settings, write_settings_atomic};
    let root = sandbox("hold2-restore");
    let env = Env::new();
    let original: &[u8] = br#"{"enabledPlugins": {"ghost@m": true, "codemap@m": true}}"#;
    let mut failures = Vec::new();
    for (i, mode) in [0o4700u32, 0o2700, 0o6700, 0o1700].into_iter().enumerate() {
        let path = root.join(format!("settings{i}.json"));
        make_file(&path, original, mode);
        // 편집: 계획이 만든 새 바이트를 쓴다.
        let plan = plan_settings(Some(original), &env.input()).unwrap();
        let edited = plan.new_bytes.expect("ghost 는 정본이 아니니 바뀌어야 한다");
        match write_settings_atomic(&path, &edited) {
            Ok(true) => {}
            other => failures.push(format!("[{mode:o}] 편집 쓰기가 Ok(true) 가 아니다: {other:?}")),
        }
        if mode_of(&path) != mode {
            failures.push(format!("[{mode:o}] 편집 뒤 모드가 {:o} 로 바뀌었다", mode_of(&path)));
        }
        // 되돌림: 원래 바이트로 다시 쓴다. 모드는 처음 그대로여야 한다.
        match write_settings_atomic(&path, original) {
            Ok(true) => {}
            other => failures.push(format!("[{mode:o}] 되돌림 쓰기가 Ok(true) 가 아니다: {other:?}")),
        }
        if std::fs::read(&path).unwrap() != original {
            failures.push(format!("[{mode:o}] 되돌린 바이트가 원본과 다르다"));
        }
        if mode_of(&path) != mode {
            failures.push(format!("[{mode:o}] 되돌린 뒤 모드가 {:o} 로 바뀌었다", mode_of(&path)));
        }
        // 대조: 이미 원본 바이트인 파일에 원본을 쓰면 쓰기를 생략하고 모드는 그대로다.
        match write_settings_atomic(&path, original) {
            Ok(false) => {}
            other => failures.push(format!("[{mode:o}] 같은 바이트 쓰기가 Ok(false) 가 아니다: {other:?}")),
        }
        if mode_of(&path) != mode {
            failures.push(format!("[{mode:o}] 생략한 쓰기 뒤 모드가 바뀌었다"));
        }
    }
    assert_eq!(names_in(&root).len(), 4, "임시 파일이 남았다");
    assert!(failures.is_empty(), "{}건 실패:\n{}", failures.len(), failures.join("\n"));
}

#[cfg(unix)]
#[test]
fn plain_modes_still_preserved_after_write() {
    use dotskills::host::claude_apply::settings_edit::write_settings_atomic;
    let root = sandbox("hold2-plain");
    for (i, mode) in [0o600u32, 0o755, 0o644].into_iter().enumerate() {
        let path = root.join(format!("settings{i}.json"));
        make_file(&path, b"{\"a\": 1}", mode);
        assert!(write_settings_atomic(&path, b"{\"a\": 2}").unwrap());
        assert_eq!(std::fs::read(&path).unwrap(), b"{\"a\": 2}");
        assert_eq!(mode_of(&path), mode, "쓴 뒤 모드가 {mode:o} 에서 {:o} 로 바뀌었다", mode_of(&path));
    }
    assert_eq!(names_in(&root).len(), 3, "임시 파일이 남았다");
}
