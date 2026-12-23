// ds11c1 계약 시험 3/3 (2회차 보강): 백업·복원의 안전 경계 — 복원은 홈 밖을 쓰지 않는다 · 링크인 settings.json ·
// 되돌림이 실패하면 백업을 남긴다 · 백업 파일 권한(유닉스) · 상대 `--home`.
// 1회차 후보 구현이 GPT 검수(93-D)에서 반려된 다섯 지적을 시험으로 굳힌 것이다.
// 시험마다 빌드 출력 폴더(target) 아래 고유 이름의 가짜 홈을 쓴다. 실제 HOME·저장소를 건드리지 않는다.
// 구현 과제는 이 파일을 고칠 수 없다.
#![allow(non_snake_case)]
mod apply_common;
mod common;

use apply_common::*;
use common::*;
use dotskills::backup::{backups_dir, restore, snapshot};
use dotskills::host::claude_apply::{settle_backup, ApplyError};
use serde_json::Value;
use std::path::Path;

fn strs(v: &[&str]) -> Vec<String> {
    v.iter().map(|s| s.to_string()).collect()
}

/// 폴더 링크: Windows 는 정션(`mk_junction`), 유닉스는 심볼릭 링크. `link` 는 아직 없어야 한다.
fn dir_link(link: &Path, target: &Path) {
    #[cfg(windows)]
    mk_junction(link, target);
    #[cfg(unix)]
    {
        std::fs::create_dir_all(link.parent().unwrap()).unwrap();
        std::os::unix::fs::symlink(target, link).unwrap();
    }
}

/// 폴더 링크 자체만 지운다(대상 안은 건드리지 않는다).
fn remove_dir_link(link: &Path) {
    std::fs::remove_dir(link).or_else(|_| std::fs::remove_file(link)).unwrap();
}

/// 파일 링크. 만들 수 없는 환경(Windows 에서 심볼릭 링크 권한 없음)이면 false 를 돌려준다.
#[cfg(unix)]
fn file_link(link: &Path, target: &Path) -> bool {
    std::os::unix::fs::symlink(target, link).unwrap();
    true
}

#[cfg(windows)]
fn file_link(link: &Path, target: &Path) -> bool {
    match std::os::windows::fs::symlink_file(target, link) {
        Ok(()) => true,
        Err(e) if e.kind() == std::io::ErrorKind::PermissionDenied || e.raw_os_error() == Some(1314) => false,
        Err(e) => panic!("파일 심볼릭 링크를 만들지 못했다: {e}"),
    }
}

fn is_link(p: &Path) -> bool {
    std::fs::symlink_metadata(p).unwrap().file_type().is_symlink()
}

/// 매니페스트 JSON 안에서 `rel` 문자열 필드가 `from` 인 객체를 모두 `to` 로 바꾼다. 바꾼 개수.
fn rewrite_rel(v: &mut Value, from: &str, to: &str) -> usize {
    match v {
        Value::Object(map) => {
            let mut n = 0;
            if let Some(Value::String(s)) = map.get_mut("rel") {
                if s == from {
                    *s = to.to_owned();
                    n += 1;
                }
            }
            for (_, child) in map.iter_mut() {
                n += rewrite_rel(child, from, to);
            }
            n
        }
        Value::Array(items) => items.iter_mut().map(|c| rewrite_rel(c, from, to)).sum(),
        _ => 0,
    }
}

// ---------------------------------------------------------------- 결정 1: 복원은 홈 밖을 쓰지 않는다

#[test]
fn restore_refuses_when_an_ancestor_became_a_link_that_leaves_the_home() {
    let home = sandbox("c1safe-ancestor");
    let outside = sandbox("c1safe-ancestor-out");
    let file = home.join("area/file.txt");
    write_text(&file, "옛 내용\n");
    let snap = snapshot(&home, std::slice::from_ref(&file)).unwrap();
    let id = snap.id().to_owned();
    write_text(&file, "apply 한 내용\n");
    assert_eq!(snap.finish().unwrap(), Some(id.clone()));
    // apply 뒤에 `area` 가 홈 밖 폴더 링크로 바뀌고, 그 바깥 파일 바이트가 apply 직후와 같다
    // (링크를 따라가 비교하면 "충돌 없음"으로 보이고, 따라가 쓰면 홈 밖 파일을 덮어쓴다).
    std::fs::remove_dir_all(home.join("area")).unwrap();
    write_text(&outside.join("file.txt"), "apply 한 내용\n");
    dir_link(&home.join("area"), &outside);
    let frozen_home = tree(&home, false);
    let frozen_outside = tree(&outside, false);
    let e = restore(&home, &id).unwrap_err();
    assert_eq!(e.code, "restore-conflict", "{e}");
    assert_eq!(tree(&home, false), frozen_home, "거절하면 홈 안(백업 표시 포함)은 그대로");
    assert_eq!(tree(&outside, false), frozen_outside, "홈 밖 파일은 한 바이트도 바뀌면 안 된다");
    assert_eq!(std::fs::read(outside.join("file.txt")).unwrap(), "apply 한 내용\n".as_bytes());
    // 거절은 백업을 소모하지 않는다: 링크를 치우고 제자리를 되살리면 같은 id 로 복원된다.
    remove_dir_link(&home.join("area"));
    write_text(&file, "apply 한 내용\n");
    assert_eq!(restore(&home, &id).unwrap(), strs(&["area/file.txt"]));
    assert_eq!(std::fs::read(&file).unwrap(), "옛 내용\n".as_bytes());
    assert_eq!(std::fs::read(outside.join("file.txt")).unwrap(), "apply 한 내용\n".as_bytes(), "복원 때도 홈 밖은 그대로");
}

#[test]
fn restore_refuses_manifest_paths_that_overlap() {
    let home = sandbox("c1safe-overlap");
    write_text(&home.join("other.txt"), "옛\n");
    write_text(&home.join("inner/file.txt"), "새\n");
    let hop = home.join("hop"); // 처음엔 없다
    let snap = snapshot(&home, &[hop.clone(), home.join("other.txt")]).unwrap();
    let id = snap.id().to_owned();
    // "apply": hop 을 홈 안 폴더(inner)로 가는 링크로 만들고 other.txt 를 새 내용으로
    dir_link(&hop, &home.join("inner"));
    write_text(&home.join("other.txt"), "새\n");
    assert_eq!(snap.finish().unwrap(), Some(id.clone()));
    // 수작업: 두 번째 항목의 경로를 `hop/file.txt` 로 고쳐 `hop`(링크)과 `hop/file.txt` 가 겹치게 한다.
    // 링크를 따라 보면 hop/file.txt 의 지금 내용("새\n")이 직후 상태와 같아 충돌처럼 보이지 않는다.
    let manifest = backups_dir(&home).join(&id).join("manifest.json");
    let mut v: Value = serde_json::from_slice(&std::fs::read(&manifest).unwrap()).unwrap();
    assert_eq!(rewrite_rel(&mut v, "other.txt", "hop/file.txt"), 1, "매니페스트에 rel 필드가 있어야 한다");
    assert_eq!(rewrite_rel(&mut v, "hop", "hop"), 1);
    std::fs::write(&manifest, serde_json::to_vec(&v).unwrap()).unwrap();
    let frozen = tree(&home, false);
    let e = restore(&home, &id).unwrap_err();
    assert_eq!(e.code, "restore-conflict", "{e}");
    assert_eq!(tree(&home, false), frozen, "겹치는 경로는 아무것도 바꾸지 않고 거절한다(백업 표시 포함)");
    assert!(is_link(&hop));
    assert_eq!(std::fs::read(home.join("inner/file.txt")).unwrap(), "새\n".as_bytes());
}

// ---------------------------------------------------------------- 결정 2: 링크인 settings.json

#[test]
fn a_link_settings_json_that_must_change_is_refused_before_any_write() {
    let ax = Ax::new("c1safe-link-change");
    let real_dir = ax.home.join("real-claude");
    std::fs::create_dir_all(&real_dir).unwrap();
    let real = real_dir.join("settings.json");
    std::fs::rename(ax.settings(), &real).unwrap();
    if !file_link(&ax.settings(), &real) {
        std::fs::rename(&real, ax.settings()).unwrap();
        eprintln!("SKIP(no-file-symlink-privilege): 이 환경은 파일 심볼릭 링크를 만들 수 없다");
        return;
    }
    assert!(is_link(&ax.settings()));
    let before = ax.home_tree();
    let real_bytes = std::fs::read(&real).unwrap();
    for extra in [&[][..], &["--dry-run"][..]] {
        let o = ax.apply(extra);
        assert_eq!(code(&o), 1, "{extra:?}: {}", err(&o));
        assert!(has_error_code(&o, "settings-is-link"), "{extra:?}: {}", err(&o));
        assert!(lines(&o).is_empty(), "{extra:?}: 아무 동작 줄도 나오면 안 된다: {:?}", lines(&o));
        assert_eq!(ax.home_tree(), before, "{extra:?}: 스킬·설정 어느 것도 쓰지 않는다");
        assert!(!ax.dotskills().exists(), "{extra:?}: 백업도 .dotskills 도 남기지 않는다");
        assert_eq!(std::fs::read(&real).unwrap(), real_bytes, "{extra:?}: 링크 대상 파일은 그대로");
        assert!(is_link(&ax.settings()), "{extra:?}: 링크는 링크로 남는다");
    }
}

#[test]
fn a_link_settings_json_with_nothing_to_change_is_not_refused() {
    let ax = Ax::new("c1safe-link-nochange");
    let o = ax.apply(&[]);
    assert_eq!(code(&o), 0, "{}", err(&o));
    let ids = ax.backup_ids();
    assert_eq!(ids.len(), 1, "{ids:?}");
    // 수렴한 설정을 다른 폴더로 옮기고 그 자리에 링크를 둔다.
    let real_dir = ax.home.join("real-claude");
    std::fs::create_dir_all(&real_dir).unwrap();
    let real = real_dir.join("settings.json");
    std::fs::rename(ax.settings(), &real).unwrap();
    if !file_link(&ax.settings(), &real) {
        std::fs::rename(&real, ax.settings()).unwrap();
        eprintln!("SKIP(no-file-symlink-privilege): 이 환경은 파일 심볼릭 링크를 만들 수 없다");
        return;
    }
    let before = ax.home_tree();
    let o = ax.apply(&[]);
    assert_eq!(code(&o), 0, "바꿀 것이 없으면 링크여도 거절하지 않는다: {}", err(&o));
    let l = lines(&o);
    assert!(l.first().is_some_and(|x| x.starts_with("tokens claude ")), "{l:?}");
    assert_eq!(l.last().map(String::as_str), Some("nochange"), "{l:?}");
    assert!(!l.iter().any(|x| x.starts_with("backup ")), "변화 0 이면 백업 줄이 없다: {l:?}");
    assert_eq!(ax.backup_ids(), ids, "새 백업이 생기면 안 된다");
    assert_eq!(ax.home_tree(), before);
    assert!(is_link(&ax.settings()));
}

// ---------------------------------------------------------------- 결정 3: 되돌림이 실패하면 백업을 남긴다

#[test]
fn abort_if_keeps_the_backup_only_when_the_rollback_failed() {
    let home = sandbox("c1safe-abort-if");
    let file = home.join("a.txt");
    write_text(&file, "옛\n");
    // 되돌림 성공(true): abort 와 같다. 만든 .dotskills 도 남지 않는다.
    let snap = snapshot(&home, std::slice::from_ref(&file)).unwrap();
    assert!(snap.abort_if(true).is_none());
    assert!(!home.join(".dotskills").exists());
    // 되돌림 실패(false): 백업 폴더를 그대로 두고 그 경로를 알려 준다. 끝나지 않은 백업이라 `restore` 는 못 쓴다.
    let snap = snapshot(&home, std::slice::from_ref(&file)).unwrap();
    let id = snap.id().to_owned();
    assert!(id.starts_with("00000001-"), "{id}");
    write_text(&file, "되돌리지 못한 내용\n");
    let kept = snap.abort_if(false).expect("백업 폴더 경로");
    assert_eq!(kept, backups_dir(&home).join(&id));
    assert!(kept.is_dir() && kept.join("manifest.json").is_file(), "{kept:?}");
    assert_eq!(std::fs::read(&file).unwrap(), "되돌리지 못한 내용\n".as_bytes(), "홈은 건드리지 않는다");
    assert_eq!(restore(&home, &id).unwrap_err().code, "restore-failed");
    assert!(kept.is_dir(), "거절해도 남아 있다");
    // 보존한 백업은 일련번호를 차지하고, 다음 백업의 정리는 그것을 건드리지 않는다.
    let next = snapshot(&home, std::slice::from_ref(&file)).unwrap();
    assert!(next.id().starts_with("00000002-"), "{}", next.id());
    assert!(next.abort_if(true).is_none());
    assert!(kept.is_dir() && home.join(".dotskills").is_dir());
}

#[test]
fn settle_backup_keeps_the_original_code_and_reports_the_kept_backup() {
    // `apply` 가 쓰던 중 실패해 되돌릴 때 호출부가 쓰는 정리 함수. 코드는 원래 실패 코드 그대로다.
    let home = sandbox("c1safe-settle");
    let file = home.join("a.txt");
    write_text(&file, "옛\n");
    let failure = || ApplyError { code: "write-failed", message: "boom".to_owned() };
    // 되돌림 성공: 오류는 그대로, 백업과 .dotskills 는 남지 않는다.
    let snap = snapshot(&home, std::slice::from_ref(&file)).unwrap();
    let e = settle_backup(Some(snap), failure(), true);
    assert_eq!(e, failure());
    assert!(!home.join(".dotskills").exists());
    // 되돌림 실패: 코드는 그대로, 메시지는 원래 글로 시작하고 `backup kept <id>` 와 백업 경로를 담는다.
    let snap = snapshot(&home, std::slice::from_ref(&file)).unwrap();
    let id = snap.id().to_owned();
    write_text(&file, "되돌리지 못한 내용\n");
    let e = settle_backup(Some(snap), failure(), false);
    let dir = backups_dir(&home).join(&id);
    assert_eq!(e.code, "write-failed");
    assert!(e.message.starts_with("boom"), "{}", e.message);
    assert!(!e.message.contains('\n'), "한 줄이어야 한다: {}", e.message);
    assert!(e.message.contains(&format!("backup kept {id}")), "{}", e.message);
    assert!(e.message.contains(&dir.display().to_string()), "{}", e.message);
    assert!(dir.join("manifest.json").is_file());
    // 백업이 없던 apply(`None`)는 어느 쪽이든 오류를 그대로 돌려준다.
    assert_eq!(settle_backup(None, failure(), true), failure());
    assert_eq!(settle_backup(None, failure(), false), failure());
}

#[test]
fn a_failed_apply_that_rolled_back_cleanly_leaves_no_backup_and_no_dotskills() {
    // 실제 apply 흐름: 읽기 전용 settings.json 에 쓰기가 실패한다(바뀐 것이 없으니 되돌림도 깨끗하다).
    let ax = Ax::new("c1safe-clean-failure");
    let original_permissions = std::fs::metadata(ax.settings()).unwrap().permissions();
    let mut perm = original_permissions.clone();
    perm.set_readonly(true);
    std::fs::set_permissions(ax.settings(), perm).unwrap();
    let before = ax.home_tree();
    let o = ax.apply(&[]);
    std::fs::set_permissions(ax.settings(), original_permissions).unwrap();
    assert_eq!(code(&o), 1, "{}", text(&o.stdout));
    assert!(has_error_code(&o, "write-failed"), "{}", err(&o));
    assert!(!err(&o).contains("backup kept"), "되돌림이 성공했으면 보존 알림이 없다: {}", err(&o));
    assert_eq!(ax.home_tree(), before);
    assert!(!ax.dotskills().exists(), "새 백업 폴더도 시작 때 없던 .dotskills 도 남지 않는다");
    assert!(ax.backup_ids().is_empty());
}

// ---------------------------------------------------------------- 결정 4: 권한 (유닉스 전용)

#[test]
fn backup_folder_and_files_are_private_under_any_umask() {
    // Windows 에서는 컴파일만 되고 본문은 건너뛴다(권한 비트가 없다).
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        use std::path::PathBuf;
        use std::process::Command;
        fn walk(dir: &Path, out: &mut Vec<(PathBuf, bool, u32)>) {
            for e in std::fs::read_dir(dir).unwrap().flatten() {
                let md = std::fs::symlink_metadata(e.path()).unwrap();
                let mode = md.permissions().mode() & 0o777;
                out.push((e.path(), md.is_dir(), mode));
                if md.is_dir() {
                    walk(&e.path(), out);
                }
            }
        }
        for mask in ["000", "022", "077"] {
            let ax = Ax::new(&format!("c1safe-umask-{mask}"));
            let mut perm = std::fs::metadata(ax.settings()).unwrap().permissions();
            perm.set_mode(0o600); // 비공개 원본: 백업된 사본도 비공개여야 한다
            std::fs::set_permissions(ax.settings(), perm).unwrap();
            let o = Command::new("/bin/sh")
                .args(["-c", "umask \"$1\"; shift; exec \"$@\"", "sh", mask, env!("CARGO_BIN_EXE_dotskills")])
                .args(["apply", "--host", "claude", "--repo", ax.repo.to_str().unwrap(), "--home", ax.home.to_str().unwrap()])
                .env_clear()
                .output()
                .expect("run dotskills under sh");
            assert_eq!(code(&o), 0, "umask {mask}: {}", err(&o));
            let ids = ax.backup_ids();
            assert_eq!(ids.len(), 1, "umask {mask}: {ids:?}");
            let dir = ax.backups().join(&ids[0]);
            let mode = std::fs::metadata(&dir).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o700, "umask {mask}: 백업 폴더 {dir:?}");
            let mut found = Vec::new();
            walk(&dir, &mut found);
            assert!(found.iter().any(|(_, is_dir, _)| !is_dir), "umask {mask}: 백업 안에 파일이 있어야 한다");
            for (path, is_dir, mode) in found {
                let want = if is_dir { 0o700 } else { 0o600 };
                assert_eq!(mode, want, "umask {mask}: {path:?} 는 {want:o} 여야 한다(지금 {mode:o})");
            }
        }
    }
}

// ---------------------------------------------------------------- 결정 5: 상대 `--home`

#[test]
fn apply_and_restore_accept_a_relative_home() {
    // (작업 폴더를 어디로 줄지, 홈을 어떻게 적을지). 자식 프로세스의 작업 폴더로 상대 경로를 만든다.
    let cases: [(&str, &str); 4] = [("root", "home dir"), ("home", "."), ("home", "./sub/.."), ("elsewhere", "")];
    for (n, (cwd_kind, rel)) in cases.iter().enumerate() {
        let ax = Ax::new(&format!("c1safe-rel{n}"));
        std::fs::create_dir_all(ax.home.join("sub")).unwrap();
        std::fs::create_dir_all(ax.root.join("elsewhere")).unwrap();
        let (cwd, rel) = match *cwd_kind {
            "root" => (ax.root.clone(), rel.to_string()),
            "home" => (ax.home.clone(), rel.to_string()),
            _ => (ax.root.join("elsewhere"), Path::new("..").join("home dir").to_string_lossy().into_owned()),
        };
        let before = ax.home_tree_wo_state();
        let o = ax
            .command(&["apply", "--host", "claude", "--repo", ax.repo.to_str().unwrap(), "--home", &rel])
            .current_dir(&cwd)
            .output()
            .expect("run dotskills");
        assert_eq!(code(&o), 0, "--home {rel:?} (cwd {cwd:?}): {}", err(&o));
        let id = backup_id_of(&o);
        assert_eq!(ax.backup_ids(), vec![id.clone()], "--home {rel:?}: 백업은 홈 아래에 만들어진다");
        assert_ne!(ax.home_tree_wo_state(), before);
        let r = ax
            .command(&["apply", "--restore", &id, "--home", &rel])
            .current_dir(&cwd)
            .output()
            .expect("run dotskills");
        assert_eq!(code(&r), 0, "--restore --home {rel:?}: {}", err(&r));
        assert_eq!(lines(&r).first().cloned(), Some(format!("restore {id}")));
        assert_eq!(ax.home_tree_wo_state(), before, "--home {rel:?}: 되돌린 트리가 원래와 같아야 한다");
    }
}
