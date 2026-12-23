// ds11a1 계약 시험 3/3: settings.json 읽기·원자적 쓰기(파일 시스템) · 소스 정적 검사. `target/tmp` 아래 임시 폴더만 쓴다.
// 구현 과제는 이 파일을 고칠 수 없다.
mod settings_edit_common;

use dotskills::host::claude_apply::settings_edit::{read_settings, write_settings_atomic};
use settings_edit_common::*;
use std::path::Path;

fn set_readonly(p: &Path, ro: bool) {
    let mut perm = std::fs::metadata(p).unwrap().permissions();
    perm.set_readonly(ro);
    std::fs::set_permissions(p, perm).unwrap();
}

fn set_old_mtime(p: &Path) -> std::time::SystemTime {
    let old = std::time::UNIX_EPOCH + std::time::Duration::from_secs(1_000_000_000); // 2001-09-09
    let f = std::fs::OpenOptions::new().write(true).open(p).unwrap();
    f.set_modified(old).unwrap();
    old
}

#[test]
fn read_settings_absent_is_none_and_not_created() {
    let root = sandbox("read-absent");
    let path = root.join(".claude").join("settings.json"); // 부모 폴더도 없다
    assert_eq!(read_settings(&path).expect("absent is ok"), None);
    assert!(!root.join(".claude").exists(), "읽기만 하는데 폴더를 만들었다");
    std::fs::create_dir_all(root.join(".claude")).unwrap();
    assert_eq!(read_settings(&path).expect("absent is ok"), None);
    assert!(!path.exists(), "settings.json 을 새로 만들었다");
    assert_eq!(names_in(&root.join(".claude")), Vec::<String>::new());
}

#[test]
fn read_settings_returns_exact_bytes_and_rejects_unreadable() {
    let root = sandbox("read-bytes");
    let path = root.join("settings.json");
    // 바이트를 해석하지 않고 그대로 돌려준다(BOM·CRLF·잘못된 UTF-8·빈 파일도). 오류는 validate/plan 의 일이다.
    for bytes in [
        b"\xef\xbb\xbf{\r\n}\r\n".to_vec(),
        b"{\"a\": \"\xff\"}".to_vec(),
        b"".to_vec(),
        "{\"한글\": \"\u{a0}\u{2028}\"}".as_bytes().to_vec(),
        vec![b'x'; 1_500_000],
    ] {
        std::fs::write(&path, &bytes).unwrap();
        assert_eq!(read_settings(&path).unwrap(), Some(bytes));
    }
    // 폴더이거나 읽을 수 없으면 settings-unparseable.
    let dir_path = root.join("settings-dir");
    std::fs::create_dir_all(&dir_path).unwrap();
    let e = read_settings(&dir_path).expect_err("a directory is not readable as settings");
    assert_eq!(e.code, "settings-unparseable");
}

#[test]
fn write_atomic_replaces_and_leaves_no_temp() {
    let root = sandbox("write-basic");
    let path = root.join("settings.json");
    std::fs::write(&path, b"{\"a\": 1}").unwrap();
    assert!(write_settings_atomic(&path, b"{\"a\": 2}\r\n").unwrap());
    assert_eq!(std::fs::read(&path).unwrap(), b"{\"a\": 2}\r\n");
    assert_eq!(names_in(&root), vec!["settings.json".to_owned()], "임시 파일이 남았다");
    // 같은 바이트면 쓰지 않는다.
    assert!(!write_settings_atomic(&path, b"{\"a\": 2}\r\n").unwrap());
    // 큰 파일·BOM·비 ASCII 도 그대로 들어간다.
    let mut big = vec![0xef, 0xbb, 0xbf];
    big.extend("{\"pad\": \"".bytes());
    big.extend(std::iter::repeat_n(b'z', 1_500_000));
    big.extend("\", \"s\": \"한글\u{2028}\"}".bytes());
    assert!(write_settings_atomic(&path, &big).unwrap());
    assert_eq!(std::fs::read(&path).unwrap(), big);
    assert_eq!(names_in(&root), vec!["settings.json".to_owned()]);
    // 되돌리기: 원래 바이트로 다시 부르면 그대로 돌아온다.
    assert!(write_settings_atomic(&path, b"{\"a\": 1}").unwrap());
    assert_eq!(std::fs::read(&path).unwrap(), b"{\"a\": 1}");
    assert_eq!(names_in(&root), vec!["settings.json".to_owned()]);
}

#[test]
fn write_unchanged_keeps_mtime() {
    let root = sandbox("write-mtime");
    let path = root.join("settings.json");
    std::fs::write(&path, b"{\"a\": 1}").unwrap();
    let old = set_old_mtime(&path);
    assert_eq!(std::fs::metadata(&path).unwrap().modified().unwrap(), old);
    assert!(!write_settings_atomic(&path, b"{\"a\": 1}").unwrap());
    assert_eq!(std::fs::metadata(&path).unwrap().modified().unwrap(), old, "변화가 없는데 다시 썼다(수정 시각이 바뀜)");
    assert_eq!(names_in(&root), vec!["settings.json".to_owned()]);
    // 읽기 전용이어도 쓸 것이 없으면 오류가 아니다(비교가 먼저다).
    set_readonly(&path, true);
    let r = write_settings_atomic(&path, b"{\"a\": 1}");
    set_readonly(&path, false);
    assert!(!r.unwrap());
    // 바뀌는 바이트면 수정 시각도 바뀐다.
    assert!(write_settings_atomic(&path, b"{\"a\": 2}").unwrap());
    assert_ne!(std::fs::metadata(&path).unwrap().modified().unwrap(), old);
}

#[test]
fn write_readonly_fails_untouched() {
    let root = sandbox("write-readonly");
    let path = root.join("settings.json");
    std::fs::write(&path, b"{\"a\": 1}").unwrap();
    let old = set_old_mtime(&path);
    set_readonly(&path, true);
    let r = write_settings_atomic(&path, b"{\"a\": 2}");
    let still_ro = std::fs::metadata(&path).unwrap().permissions().readonly();
    set_readonly(&path, false);
    let e = r.expect_err("read-only file must not be replaced");
    assert_eq!(e.code, "write-failed");
    assert!(still_ro, "읽기 전용 속성이 사라졌다");
    assert_eq!(std::fs::read(&path).unwrap(), b"{\"a\": 1}");
    assert_eq!(std::fs::metadata(&path).unwrap().modified().unwrap(), old);
    assert_eq!(names_in(&root), vec!["settings.json".to_owned()], "임시 파일이 남았다");
}

#[test]
fn write_missing_target_or_parent_fails_creating_nothing() {
    let root = sandbox("write-missing");
    // 대상 파일이 없다: 새로 만들지 않는다.
    let path = root.join("settings.json");
    assert_eq!(write_settings_atomic(&path, b"{}").expect_err("absent target").code, "write-failed");
    assert_eq!(names_in(&root), Vec::<String>::new());
    // 부모 폴더가 없다: 폴더도 만들지 않는다.
    let deep = root.join("no-such-dir").join("settings.json");
    assert_eq!(write_settings_atomic(&deep, b"{}").expect_err("absent parent").code, "write-failed");
    assert_eq!(names_in(&root), Vec::<String>::new());
    // 대상이 폴더다.
    let dir_target = root.join("settings-dir");
    std::fs::create_dir_all(&dir_target).unwrap();
    assert_eq!(write_settings_atomic(&dir_target, b"{}").expect_err("directory target").code, "write-failed");
    assert_eq!(names_in(&root), vec!["settings-dir".to_owned()]);
    assert_eq!(names_in(&dir_target), Vec::<String>::new());
}

#[cfg(windows)]
#[test]
fn write_exclusively_opened_target_fails_cleanly() {
    // 다른 프로세스가 독점(share_mode(0))으로 열어 둔 파일은 교체할 수 없다: write-failed, 원래 바이트·임시 파일 없음, 풀리면 다시 된다.
    use std::os::windows::fs::OpenOptionsExt;
    let root = sandbox("write-locked");
    let path = root.join("settings.json");
    std::fs::write(&path, b"{\"a\": 1}").unwrap();
    let guard = std::fs::OpenOptions::new().read(true).share_mode(0).open(&path).unwrap();
    let r = write_settings_atomic(&path, b"{\"a\": 2}");
    drop(guard);
    let e = r.expect_err("locked file must not be replaced");
    assert_eq!(e.code, "write-failed");
    assert_eq!(std::fs::read(&path).unwrap(), b"{\"a\": 1}");
    assert_eq!(names_in(&root), vec!["settings.json".to_owned()], "임시 파일이 남았다");
    assert!(write_settings_atomic(&path, b"{\"a\": 2}").unwrap());
    assert_eq!(std::fs::read(&path).unwrap(), b"{\"a\": 2}");
}

#[test]
fn settings_edit_source_obeys_the_format_rules() {
    // 정적 검사(원본 시험이 소스를 훑던 방식): 구현이 뼈대가 아니고, 환경 변수·TEMP/TMP·현재 폴더·자식 프로세스를 쓰지 않고,
    // 설정을 serde_json 으로 다시 직렬화하지 않는다. 주석 줄은 건너뛴다.
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("src/host/claude_apply/settings_edit.rs");
    let text = std::fs::read_to_string(&path).expect("settings_edit.rs");
    let code: String = text
        .lines()
        .filter(|l| !l.trim_start().starts_with("//"))
        .map(|l| l.split(" // ").next().unwrap_or(l))
        .collect::<Vec<_>>()
        .join("\n");
    assert!(!code.contains("todo!("), "아직 뼈대다");
    for bad in [
        "std::env",
        "env::var",
        "env!(",
        "temp_dir",
        "TEMP",
        "TMP",
        "DUALTRACK",
        "current_dir",
        "set_current_dir",
        "std::process",
        "Command::new",
        "serde_json::to_string",
        "serde_json::to_vec",
        "serde_json::to_writer",
        "to_string_pretty",
    ] {
        assert!(!code.contains(bad), "금지된 사용: {bad}");
    }
}
