// ds12a 계약 시험 3/3: config.toml·AGENTS.md 공용 원자적 쓰기(`write_codex_file`)와 소스 정적 검사. `target/tmp` 아래 임시 폴더만 쓴다.
// 유닉스 전용 시험은 `#[cfg(unix)]`, 윈도 전용은 `#[cfg(windows)]`. 나머지는 두 곳에서 모두 돈다. 구현 과제는 이 파일을 고칠 수 없다.
// umask 는 프로세스 전체 상태라 umask 를 바꾸는 시험은 하나뿐이고, 나머지 시험은 모드 값을 umask 에 기대어 단정하지 않는다.
mod codex_edit_common;

use codex_edit_common::*;
use dotskills::host::codex_apply::file_io::write_codex_file;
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

fn mtime(p: &Path) -> std::time::SystemTime {
    std::fs::metadata(p).unwrap().modified().unwrap()
}

#[test]
fn existing_file_is_replaced_then_unchanged_and_leaves_no_temp() {
    let root = sandbox("io-replace");
    let path = root.join("config.toml");
    std::fs::write(&path, b"a = 1\n").unwrap();
    for create in [false, true] {
        assert!(write_codex_file(&path, b"\xEF\xBB\xBFa = 2\r\n# \xED\x95\x9C\xEA\xB8\x80", create).unwrap());
        assert_eq!(std::fs::read(&path).unwrap(), b"\xEF\xBB\xBFa = 2\r\n# \xED\x95\x9C\xEA\xB8\x80");
        assert_eq!(names_in(&root), vec!["config.toml".to_owned()], "임시 파일이 남았다");
        // 같은 바이트면 쓰지 않는다.
        let old = set_old_mtime(&path);
        assert!(!write_codex_file(&path, b"\xEF\xBB\xBFa = 2\r\n# \xED\x95\x9C\xEA\xB8\x80", create).unwrap());
        assert_eq!(mtime(&path), old, "변화가 없는데 다시 썼다(수정 시각이 바뀜)");
        assert_eq!(names_in(&root), vec!["config.toml".to_owned()]);
        std::fs::write(&path, b"a = 1\n").unwrap();
    }
    // 큰 파일, 빈 파일로 줄이기, 다시 채우기.
    let big = vec![b'z'; 1_500_000];
    assert!(write_codex_file(&path, &big, false).unwrap());
    assert_eq!(std::fs::read(&path).unwrap(), big);
    assert!(write_codex_file(&path, b"", false).unwrap());
    assert_eq!(std::fs::read(&path).unwrap(), b"");
    assert!(!write_codex_file(&path, b"", true).unwrap());
    assert!(write_codex_file(&path, b"x", true).unwrap());
    assert_eq!(names_in(&root), vec!["config.toml".to_owned()]);
}

#[test]
fn missing_file_is_created_only_when_allowed_and_atomically_named() {
    let root = sandbox("io-create");
    let path = root.join("AGENTS.md");
    assert!(write_codex_file(&path, b"# new\r\n", true).unwrap());
    assert_eq!(std::fs::read(&path).unwrap(), b"# new\r\n");
    assert_eq!(names_in(&root), vec!["AGENTS.md".to_owned()], "임시 파일이 남았다");
    // 이제 있는 파일이다: 같은 바이트는 false, create_if_missing 가 false 여도 갱신된다.
    assert!(!write_codex_file(&path, b"# new\r\n", true).unwrap());
    assert!(write_codex_file(&path, b"# newer\n", false).unwrap());
    assert_eq!(std::fs::read(&path).unwrap(), b"# newer\n");
    // 빈 바이트로 새 파일도 만든다(길이 0).
    let empty = root.join("empty.md");
    assert!(write_codex_file(&empty, b"", true).unwrap());
    assert_eq!(std::fs::read(&empty).unwrap(), b"");
    assert_eq!(names_in(&root), vec!["AGENTS.md".to_owned(), "empty.md".to_owned()]);
    // 1.5 MB 새 파일.
    let big = root.join("big.toml");
    let bytes = vec![b'q'; 1_500_000];
    assert!(write_codex_file(&big, &bytes, true).unwrap());
    assert_eq!(std::fs::read(&big).unwrap(), bytes);
    assert_eq!(names_in(&root), vec!["AGENTS.md".to_owned(), "big.toml".to_owned(), "empty.md".to_owned()]);
}

#[test]
fn missing_target_parent_or_directory_target_fails_creating_nothing() {
    let root = sandbox("io-missing");
    // create_if_missing=false: 없는 파일을 만들지 않는다.
    let path = root.join("config.toml");
    let e = write_codex_file(&path, b"a = 1\n", false).expect_err("absent target must not be created");
    assert_eq!(e.code, "write-failed");
    assert!(!e.message.is_empty());
    assert_eq!(names_in(&root), Vec::<String>::new());
    // 부모 폴더가 없다: create_if_missing=true 여도 폴더를 만들지 않는다.
    let deep = root.join("no-such-dir").join("config.toml");
    assert_eq!(write_codex_file(&deep, b"a = 1\n", true).expect_err("absent parent").code, "write-failed");
    assert_eq!(write_codex_file(&deep, b"a = 1\n", false).expect_err("absent parent").code, "write-failed");
    assert_eq!(names_in(&root), Vec::<String>::new());
    // 대상이 폴더다.
    let dir_target = root.join("config-dir");
    std::fs::create_dir_all(&dir_target).unwrap();
    for create in [false, true] {
        assert_eq!(write_codex_file(&dir_target, b"a = 1\n", create).expect_err("directory target").code, "write-failed");
    }
    assert_eq!(names_in(&root), vec!["config-dir".to_owned()]);
    assert_eq!(names_in(&dir_target), Vec::<String>::new());
    // 부모 자리에 파일이 있다.
    let file_parent = root.join("parent-is-file");
    std::fs::write(&file_parent, b"x").unwrap();
    assert_eq!(write_codex_file(&file_parent.join("config.toml"), b"a = 1\n", true).expect_err("parent is a file").code, "write-failed");
    assert_eq!(std::fs::read(&file_parent).unwrap(), b"x");
}

#[test]
fn readonly_existing_file_fails_untouched_unless_nothing_to_write() {
    let root = sandbox("io-readonly");
    let path = root.join("config.toml");
    std::fs::write(&path, b"a = 1\n").unwrap();
    let old = set_old_mtime(&path);
    set_readonly(&path, true);
    // 쓸 것이 없으면 오류가 아니다(비교가 먼저다).
    let same = write_codex_file(&path, b"a = 1\n", true);
    // 쓸 것이 있으면 create_if_missing 와 상관없이 write-failed 이고 대상은 그대로다.
    let r_false = write_codex_file(&path, b"a = 2\n", false);
    let r_true = write_codex_file(&path, b"a = 2\n", true);
    let still_ro = std::fs::metadata(&path).unwrap().permissions().readonly();
    set_readonly(&path, false);
    assert!(!same.unwrap());
    assert_eq!(r_false.expect_err("read-only file must not be replaced").code, "write-failed");
    assert_eq!(r_true.expect_err("read-only file must not be replaced").code, "write-failed");
    assert!(still_ro, "읽기 전용 속성이 사라졌다");
    assert_eq!(std::fs::read(&path).unwrap(), b"a = 1\n");
    assert_eq!(mtime(&path), old);
    assert_eq!(names_in(&root), vec!["config.toml".to_owned()], "임시 파일이 남았다");
}

#[cfg(windows)]
#[test]
fn exclusively_opened_target_fails_cleanly() {
    // 다른 프로세스가 독점(share_mode(0))으로 열어 둔 파일은 교체할 수 없다: write-failed, 원래 바이트·임시 파일 없음, 풀리면 다시 된다.
    use std::os::windows::fs::OpenOptionsExt;
    let root = sandbox("io-locked");
    let path = root.join("config.toml");
    std::fs::write(&path, b"a = 1\n").unwrap();
    let guard = std::fs::OpenOptions::new().read(true).share_mode(0).open(&path).unwrap();
    let r = write_codex_file(&path, b"a = 2\n", true);
    drop(guard);
    assert_eq!(r.expect_err("locked file must not be replaced").code, "write-failed");
    assert_eq!(std::fs::read(&path).unwrap(), b"a = 1\n");
    assert_eq!(names_in(&root), vec!["config.toml".to_owned()], "임시 파일이 남았다");
    assert!(write_codex_file(&path, b"a = 2\n", true).unwrap());
    assert_eq!(std::fs::read(&path).unwrap(), b"a = 2\n");
    assert_eq!(names_in(&root), vec!["config.toml".to_owned()]);
}

#[cfg(unix)]
unsafe extern "C" {
    fn umask(mask: u32) -> u32;
    fn geteuid() -> u32;
}

#[cfg(unix)]
#[test]
fn unwritable_folder_fails_cleanly_for_replace_and_create() {
    use std::os::unix::fs::PermissionsExt;
    // SAFETY: geteuid 는 인자가 없고 실패하지 않는 libc 함수다.
    if unsafe { geteuid() } == 0 {
        eprintln!("root 로 돌고 있어 폴더 권한이 막지 못한다: 시험을 건너뛴다");
        return;
    }
    let root = sandbox("io-unwritable-dir");
    let dir = root.join("locked");
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("config.toml");
    std::fs::write(&path, b"a = 1\n").unwrap();
    std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o500)).unwrap();
    let replace = write_codex_file(&path, b"a = 2\n", true);
    let create = write_codex_file(&dir.join("new.md"), b"x", true);
    std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o755)).unwrap();
    assert_eq!(replace.expect_err("folder is not writable").code, "write-failed");
    assert_eq!(create.expect_err("folder is not writable").code, "write-failed");
    assert_eq!(std::fs::read(&path).unwrap(), b"a = 1\n");
    assert_eq!(names_in(&dir), vec!["config.toml".to_owned()], "임시 파일이나 새 파일이 남았다");
}

#[cfg(unix)]
#[test]
fn symlink_is_kept_and_target_is_updated() {
    use std::os::unix::fs::symlink;
    let root = sandbox("io-symlink");
    let real_dir = root.join("dotfiles");
    std::fs::create_dir_all(&real_dir).unwrap();
    let real = real_dir.join("config.toml");
    std::fs::write(&real, b"a = 1\n").unwrap();
    let link = root.join("config.toml");
    symlink(&real, &link).unwrap();
    for create in [false, true] {
        assert!(write_codex_file(&link, b"a = 2\n", create).unwrap());
        assert!(std::fs::symlink_metadata(&link).unwrap().file_type().is_symlink(), "링크가 일반 파일로 바뀌었다");
        assert_eq!(std::fs::read_link(&link).unwrap(), real, "링크가 다른 곳을 가리킨다");
        assert_eq!(std::fs::read(&real).unwrap(), b"a = 2\n");
        assert!(!write_codex_file(&link, b"a = 2\n", create).unwrap());
        std::fs::write(&real, b"a = 1\n").unwrap();
    }
    assert_eq!(names_in(&real_dir), vec!["config.toml".to_owned()], "대상 폴더에 임시 파일이 남았다");
    assert_eq!(names_in(&root), vec!["config.toml".to_owned(), "dotfiles".to_owned()]);
    // 링크의 링크, 상대 링크도 따라간다.
    let rel = root.join("rel.toml");
    symlink("config.toml", &rel).unwrap();
    assert!(write_codex_file(&rel, b"a = 3\n", false).unwrap());
    assert!(std::fs::symlink_metadata(&rel).unwrap().file_type().is_symlink());
    assert!(std::fs::symlink_metadata(&link).unwrap().file_type().is_symlink());
    assert_eq!(std::fs::read(&real).unwrap(), b"a = 3\n");
    // 대상이 없는 링크(끊어진 링크): create_if_missing 가 true 여도 대상을 만들지 않고 링크도 그대로다.
    let missing = root.join("nowhere").join("config.toml");
    let broken = root.join("broken.toml");
    symlink(&missing, &broken).unwrap();
    for create in [false, true] {
        assert_eq!(write_codex_file(&broken, b"a = 1\n", create).expect_err("broken link").code, "write-failed");
    }
    assert!(std::fs::symlink_metadata(&broken).unwrap().file_type().is_symlink());
    assert!(!root.join("nowhere").exists());
    // 폴더를 가리키는 링크.
    let dir_link = root.join("dir-link.toml");
    symlink(&real_dir, &dir_link).unwrap();
    assert_eq!(write_codex_file(&dir_link, b"a = 1\n", true).expect_err("link to a directory").code, "write-failed");
    assert!(std::fs::symlink_metadata(&dir_link).unwrap().file_type().is_symlink());
}

#[cfg(unix)]
#[test]
fn original_mode_including_special_bits_survives_a_replace() {
    use std::os::unix::fs::PermissionsExt;
    let root = sandbox("io-modes");
    // 소유자 읽기·쓰기가 있는 모드만(읽기 전용 모드는 `readonly_existing_file_fails_untouched_unless_nothing_to_write` 가 본다).
    for (i, mode) in [0o600u32, 0o640, 0o644, 0o660, 0o755, 0o4700].into_iter().enumerate() {
        let path = root.join(format!("f{i}.toml"));
        std::fs::write(&path, b"a = 1\n").unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(mode)).unwrap();
        let before = std::fs::metadata(&path).unwrap().permissions().mode() & 0o7777;
        assert_eq!(before, mode, "시험 준비 실패: {mode:o} 로 바꾸지 못했다");
        for create in [false, true] {
            assert!(write_codex_file(&path, format!("a = {}\n", i + 2 + usize::from(create)).as_bytes(), create).unwrap());
            let after = std::fs::metadata(&path).unwrap().permissions().mode() & 0o7777;
            assert_eq!(after, mode, "원본 모드 {mode:o} 가 {after:o} 로 바뀌었다(create_if_missing={create})");
        }
    }
    assert_eq!(names_in(&root).len(), 6, "임시 파일이 남았다");
}

#[cfg(unix)]
mod exposure {
    use super::*;
    use std::collections::BTreeMap;
    use std::os::unix::fs::PermissionsExt;

    /// umask 를 바꾸고 버려질 때(패닉 포함) 원래 값으로 되돌린다.
    struct UmaskGuard {
        original: u32,
    }

    impl UmaskGuard {
        fn new() -> UmaskGuard {
            // SAFETY: umask 는 인자 하나를 받는 libc 함수이고 실패하지 않는다.
            let original = unsafe { umask(0o022) } & 0o777;
            UmaskGuard { original }
        }
        fn set(&self, mask: u32) {
            // SAFETY: 위와 같다.
            unsafe { umask(mask) };
        }
    }

    impl Drop for UmaskGuard {
        fn drop(&mut self) {
            // SAFETY: 위와 같다.
            unsafe { umask(self.original) };
        }
    }

    fn mode_of(path: &Path) -> u32 {
        std::fs::metadata(path).unwrap().permissions().mode() & 0o7777
    }

    /// 폴더를 한 번 훑는다: 임시 파일(`.dotskills-*.tmp`)의 모드를 세고, 대상 이름이 보이면 길이를 확인하며, 그 밖의 이름은 위반으로 모은다.
    fn scan(dir: &Path, target: &str, expect_len: usize, new_file: bool, seen: &mut BTreeMap<u32, u64>, problems: &mut Vec<String>) {
        let Ok(entries) = std::fs::read_dir(dir) else { return };
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.starts_with(".dotskills-") && name.ends_with(".tmp") {
                if let Ok(meta) = std::fs::symlink_metadata(entry.path()) {
                    *seen.entry(meta.permissions().mode() & 0o7777).or_insert(0) += 1;
                }
            } else if name == target {
                // 새 파일은 완성되기 전에는 이 이름으로 보이면 안 된다(반쯤 쓴 파일 노출 금지).
                if new_file {
                    if let Ok(meta) = std::fs::metadata(entry.path()) {
                        if meta.len() as usize != expect_len && problems.len() < 5 {
                            problems.push(format!("대상 이름이 완성되기 전에 보였다(길이 {} / {expect_len})", meta.len()));
                        }
                    }
                }
            } else if problems.len() < 5 {
                problems.push(format!("예상 밖의 이름이 보였다: {name}"));
            }
        }
    }

    #[test]
    fn temp_stays_private_and_new_file_mode_follows_umask_under_every_umask() {
        let umask_guard = UmaskGuard::new();
        let root = sandbox("io-exposure");
        let new_bytes: Vec<u8> = vec![b'x'; 64 * 1024 * 1024];
        let mut failures = Vec::new();
        for mask in [0o000u32, 0o022, 0o077] {
            // 첫 세 가지는 원본이 있는 교체, 마지막은 새 파일 만들기다.
            for scenario in [Some(0o600u32), Some(0o640), Some(0o644), None] {
                let tag = match scenario {
                    Some(m) => format!("umask {mask:03o} / 원본 {m:o}"),
                    None => format!("umask {mask:03o} / 새 파일"),
                };
                umask_guard.set(mask);
                let dir = root.join(format!("u{mask:03o}-{}", scenario.map_or("new".to_owned(), |m| format!("m{m:o}"))));
                std::fs::create_dir(&dir).unwrap();
                std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o755)).unwrap();
                let path = dir.join("config.toml");
                if let Some(m) = scenario {
                    std::fs::write(&path, b"a = 1\n").unwrap();
                    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(m)).unwrap();
                }
                let mut seen: BTreeMap<u32, u64> = BTreeMap::new();
                let mut problems: Vec<String> = Vec::new();
                let outcome = std::thread::scope(|s| {
                    let writer = s.spawn(|| write_codex_file(&path, &new_bytes, true));
                    while !writer.is_finished() {
                        scan(&dir, "config.toml", new_bytes.len(), scenario.is_none(), &mut seen, &mut problems);
                    }
                    scan(&dir, "config.toml", new_bytes.len(), scenario.is_none(), &mut seen, &mut problems);
                    writer.join().expect("쓰기 스레드가 패닉했다")
                });
                // ① 임시 파일을 한 번도 못 봤다면 관찰 실패다(통과로 착각하지 않는다).
                if seen.is_empty() {
                    failures.push(format!("[{tag}] 쓰는 동안 임시 파일을 한 번도 보지 못했다(관찰 실패)"));
                }
                // ② 본 모든 모드는 최종 모드가 가진 비트와 소유자 읽기·쓰기 비트(0600)만 가질 수 있다.
                let final_mode = match scenario {
                    Some(m) => m,
                    None => 0o644 & !mask,
                };
                for (seen_mode, count) in &seen {
                    if seen_mode & !(final_mode | 0o600) != 0 {
                        failures.push(format!("[{tag}] 임시 파일이 {seen_mode:o} 모드로 노출됐다(최종 {final_mode:o}보다 넓음, {count}번 관찰)"));
                    }
                }
                failures.extend(problems.into_iter().map(|p| format!("[{tag}] {p}")));
                // ③ 결과: 쓰기 성공, 최종 모드, 새 내용, 임시 이름 잔존 없음.
                match outcome {
                    Ok(true) => {}
                    other => failures.push(format!("[{tag}] 반환값이 Ok(true) 가 아니다: {other:?}")),
                }
                let after = mode_of(&path);
                if after != final_mode {
                    failures.push(format!("[{tag}] 쓴 뒤 모드가 {after:o} (기대 {final_mode:o})"));
                }
                if std::fs::read(&path).unwrap() != new_bytes {
                    failures.push(format!("[{tag}] 쓴 뒤 내용이 새 바이트와 다르다"));
                }
                let names = names_in(&dir);
                if names != vec!["config.toml".to_owned()] {
                    failures.push(format!("[{tag}] 폴더에 다른 이름이 남았다: {names:?}"));
                }
                std::fs::remove_dir_all(&dir).unwrap();
            }
        }
        drop(umask_guard);
        assert!(failures.is_empty(), "{}건 실패:\n{}", failures.len(), failures.join("\n"));
    }
}

#[test]
fn codex_apply_source_obeys_the_format_rules() {
    // 정적 검사(주석 줄은 건너뛴다): 구현이 뼈대가 아니고, 환경 변수·TEMP/TMP·현재 폴더·자식 프로세스를 쓰지 않으며,
    // 기존 파일 쓰기는 착지한 `write_settings_atomic` 을 다시 쓴다(원자적 쓰기를 새로 만들지 않는다). 새 크레이트·TOML 다시 직렬화 금지.
    let host = Path::new(env!("CARGO_MANIFEST_DIR")).join("src/host");
    let mut files = vec![host.join("codex_apply.rs")];
    for entry in std::fs::read_dir(host.join("codex_apply")).expect("codex_apply 폴더").flatten() {
        let p = entry.path();
        if p.extension().is_some_and(|e| e == "rs") {
            files.push(p);
        } else if p.is_dir() {
            for inner in std::fs::read_dir(&p).expect("하위 폴더").flatten() {
                files.push(inner.path());
            }
        }
    }
    assert!(files.len() >= 4, "codex_apply 소스 파일을 찾지 못했다: {files:?}");
    let mut all = String::new();
    for file in &files {
        let text = std::fs::read_to_string(file).unwrap_or_else(|e| panic!("{}: {e}", file.display()));
        let code: String = text
            .lines()
            .filter(|l| !l.trim_start().starts_with("//"))
            .map(|l| l.split(" // ").next().unwrap_or(l))
            .collect::<Vec<_>>()
            .join("\n");
        assert!(!code.contains("todo!("), "{} 는 아직 뼈대다", file.display());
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
            "toml::to_string",
            "toml::ser",
            "to_string_pretty",
            "serde_json::to_string",
        ] {
            assert!(!code.contains(bad), "{}: 금지된 사용 {bad}", file.display());
        }
        all.push_str(&code);
        all.push('\n');
    }
    let io_code = std::fs::read_to_string(host.join("codex_apply").join("file_io.rs")).unwrap();
    assert!(io_code.contains("write_settings_atomic"), "file_io.rs 가 write_settings_atomic 을 재사용하지 않는다");
}
