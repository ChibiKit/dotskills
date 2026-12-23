// ds11a1 계약 시험 보충(1회차 검수 반례): 원자적 쓰기가 파일 모드와 심볼릭 링크를 보존하는가.
// 1·2번은 unix 전용이다(독립 Linux 게이트 몫, Windows 에서는 컴파일만 확인). 3번은 모든 OS 대조군이다.
// `target/tmp` 아래 임시 폴더만 쓴다. 구현 과제는 이 파일을 고칠 수 없다.
mod settings_edit_common;

use dotskills::host::claude_apply::settings_edit::write_settings_atomic;
use settings_edit_common::*;

#[cfg(unix)]
#[test]
fn write_atomic_preserves_unix_file_mode() {
    use std::os::unix::fs::PermissionsExt;
    let root = sandbox("hold-mode");
    for (i, mode) in [0o600u32, 0o640, 0o664].into_iter().enumerate() {
        let path = root.join(format!("settings{i}.json"));
        std::fs::write(&path, b"{\"a\": 1}").unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(mode)).unwrap();
        let before = std::fs::metadata(&path).unwrap().permissions().mode() & 0o7777;
        assert_eq!(before, mode, "시험 준비 실패");
        // 새 바이트를 써도 모드가 그대로다.
        assert!(write_settings_atomic(&path, b"{\"a\": 2}").unwrap());
        assert_eq!(std::fs::read(&path).unwrap(), b"{\"a\": 2}");
        let after = std::fs::metadata(&path).unwrap().permissions().mode() & 0o7777;
        assert_eq!(after, mode, "쓴 뒤 파일 모드가 {mode:o} 에서 {after:o} 로 바뀌었다");
        // 같은 바이트면 쓰지 않고 모드도 그대로다.
        assert!(!write_settings_atomic(&path, b"{\"a\": 2}").unwrap());
        let same = std::fs::metadata(&path).unwrap().permissions().mode() & 0o7777;
        assert_eq!(same, mode);
    }
    let mut names = names_in(&root);
    names.sort();
    assert_eq!(names, vec!["settings0.json", "settings1.json", "settings2.json"], "임시 파일이 남았다");
}

#[cfg(unix)]
#[test]
fn write_through_symlink_keeps_link_and_updates_target() {
    use std::os::unix::fs::symlink;
    let root = sandbox("hold-symlink");
    let real_dir = root.join("real");
    std::fs::create_dir_all(&real_dir).unwrap();
    let real = real_dir.join("settings.json");
    std::fs::write(&real, b"{\"a\": 1}").unwrap();
    let link = root.join("settings.json");
    symlink(&real, &link).unwrap();

    assert!(write_settings_atomic(&link, b"{\"a\": 2}").unwrap());
    assert!(std::fs::symlink_metadata(&link).unwrap().file_type().is_symlink(), "링크가 일반 파일로 바뀌었다");
    assert_eq!(std::fs::read_link(&link).unwrap(), real, "링크가 다른 곳을 가리킨다");
    assert_eq!(std::fs::read(&real).unwrap(), b"{\"a\": 2}", "실제 파일 바이트가 바뀌지 않았다");
    assert_eq!(names_in(&root), vec!["real".to_owned(), "settings.json".to_owned()], "임시 파일이 남았다");
    assert_eq!(names_in(&real_dir), vec!["settings.json".to_owned()], "임시 파일이 남았다");
    // 같은 바이트면 쓰지 않는다.
    assert!(!write_settings_atomic(&link, b"{\"a\": 2}").unwrap());
    assert!(std::fs::symlink_metadata(&link).unwrap().file_type().is_symlink());

    // 끊어진 링크는 대상 파일이 없는 경우와 같다: write-failed, 아무것도 만들지 않는다.
    let broken_root = sandbox("hold-symlink-broken");
    let missing = broken_root.join("real").join("missing.json");
    let broken = broken_root.join("settings.json");
    symlink(&missing, &broken).unwrap();
    let e = write_settings_atomic(&broken, b"{}").expect_err("broken link target");
    assert_eq!(e.code, "write-failed");
    assert!(std::fs::symlink_metadata(&broken).unwrap().file_type().is_symlink());
    assert!(!missing.exists());
    assert!(!broken_root.join("real").exists(), "폴더를 만들었다");
    assert_eq!(names_in(&broken_root), vec!["settings.json".to_owned()]);
}

#[test]
fn write_atomic_regular_file_unchanged_behaviors() {
    let root = sandbox("hold-regular");
    let path = root.join("settings.json");
    std::fs::write(&path, b"{\"a\": 1}").unwrap();
    assert!(write_settings_atomic(&path, b"{\"a\": 2}").unwrap());
    assert_eq!(std::fs::read(&path).unwrap(), b"{\"a\": 2}");
    assert!(!write_settings_atomic(&path, b"{\"a\": 2}").unwrap());
    assert_eq!(std::fs::read(&path).unwrap(), b"{\"a\": 2}");
    assert!(!std::fs::symlink_metadata(&path).unwrap().file_type().is_symlink());
    assert_eq!(names_in(&root), vec!["settings.json".to_owned()], "임시 파일이 남았다");
}
