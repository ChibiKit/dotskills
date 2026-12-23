// tmpc2 계약 시험 2/3(cargo): `dotskills tmp-clean` 의 안전 장치 — 보존 목록·사용 중·링크·긴 경로·루트 거부.
// 구현 과제는 이 파일을 고칠 수 없다.
mod tmpclean_common;

use std::fs;
#[cfg(windows)]
use std::process::{Command, Stdio};
use tmpclean_common::*;

const OLD: u64 = 5 * DAY;

#[test]
fn s01_protect_option_skips_candidate_inside_and_containing() {
    let b = box3("s01");
    let r = b.root.to_string_lossy().into_owned();
    let same = mk_tree(&b.root, "ds03-same", OLD);
    let holds = mk_tree(&b.root, "ds03-holds", OLD);
    let inner = holds.join("sub");
    let under = mk_tree(&b.root, "ds03-under", OLD);
    let o = b.run(&[
        "--root", &r, "--now", NOW,
        "--protect", same.to_str().unwrap(),
        "--protect", inner.to_str().unwrap(),
        "--protect", under.join("sub").to_str().unwrap(),
    ]);
    assert_eq!(code(&o), 0, "{}", err(&o));
    assert!(same.exists(), "보존 목록과 같은 경로는 남는다");
    assert!(holds.exists(), "보존 경로를 품은 폴더는 남는다");
    assert!(under.exists(), "보존 경로를 품은 폴더는 남는다(2)");
    assert!(out(&o).contains("skip protected"), "{}", out(&o));
}

#[test]
fn s02_protect_parent_of_root_skips_everything() {
    let b = box3("s02");
    let old = mk_tree(&b.root, "ds03-old", OLD);
    let o = b.run(&["--root", b.root.to_str().unwrap(), "--now", NOW, "--protect", b.base.to_str().unwrap()]);
    assert_eq!(code(&o), 0, "{}", err(&o));
    assert!(old.exists(), "보존 경로 아래에 있는 후보는 지우지 않는다");
}

#[test]
fn s03_config_protect_list_applies() {
    let b = box3("s03");
    let keep = mk_tree(&b.root, "ds03-keep", OLD);
    let gone = mk_tree(&b.root, "ds03-gone", OLD);
    fs::write(b.config_file(), serde_json::json!({ "protect": [keep] }).to_string()).unwrap();
    let o = b.run(&["--root", b.root.to_str().unwrap(), "--now", NOW]);
    assert_eq!(code(&o), 0, "{}", err(&o));
    assert!(keep.exists() && !gone.exists());
}

#[test]
fn s04_protect_match_is_case_insensitive_and_slash_agnostic() {
    let b = box3("s04");
    let keep = mk_tree(&b.root, "ds03-Keep", OLD);
    let weird = keep.to_string_lossy().to_uppercase().replace('\\', "/");
    let o = b.run(&["--root", b.root.to_str().unwrap(), "--now", NOW, "--protect", &weird]);
    assert_eq!(code(&o), 0, "{}", err(&o));
    #[cfg(windows)]
    assert!(keep.exists(), "윈도우 경로는 대소문자·슬래시 모양이 달라도 같은 경로로 본다");
}

#[test]
fn s05_configured_name_patterns_protect_every_component() {
    let b = box3("s05");
    let r1 = b.base.join("Big-Game");
    let r2 = b.base.join("ci-Vault-data");
    b.write_local(serde_json::json!({ "protectTmpclean": ["big-game", "*vault*"] }));
    fs::create_dir_all(&r1).unwrap();
    fs::create_dir_all(&r2).unwrap();
    let a = mk_tree(&r1, "ds03-a", OLD);
    let d = mk_tree(&r2, "ds03-d", OLD);
    let o = b.run(&["--root", r1.to_str().unwrap(), "--root", r2.to_str().unwrap(), "--now", NOW]);
    assert_eq!(code(&o), 0, "{}", err(&o));
    assert!(a.exists(), "이름이 규칙과 같은 폴더의 안쪽은 지우지 않는다");
    assert!(d.exists(), "이름에 규칙이 든 폴더의 안쪽은 지우지 않는다");
}

#[test]
fn s06_list_protected_prints_configured_and_builtin_keep_list() {
    let b = box3("s06");
    let dynamic_keep = b.base.join("discovered-repo");
    fs::write(
        b.config_file(),
        serde_json::json!({ "protect": [dynamic_keep] }).to_string(),
    )
    .unwrap();
    b.write_local(serde_json::json!({ "protectTmpclean": ["big-game"], "protectBoth": ["pair*"] }));
    let o = b.run_env(
        &["--list-protected"],
        &[("DOTSKILLS_HOME", b.home.to_str().unwrap())],
    );
    assert_eq!(code(&o), 0, "{}", err(&o));
    let text = out(&o).to_lowercase().replace('/', "\\");
    let expected = dynamic_keep.to_string_lossy().to_lowercase().replace('/', "\\");
    for needle in [expected.as_str(), "big-game", "pair*", "events.log", "cargo_target*"] {
        assert!(text.contains(needle), "보존 목록에 {needle} 가 없다:\n{text}");
    }
}

#[test]
fn s07_refuses_filesystem_root_and_home_as_root() {
    let b = box3("s07");
    let fs_root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).ancestors().last().unwrap().to_path_buf();
    let o = b.run(&["--root", fs_root.to_str().unwrap(), "--dry-run", "--now", NOW]);
    assert_eq!(code(&o), 2, "드라이브·파일시스템 루트는 정리 루트로 받지 않는다: {}", out(&o));
    assert!(err(&o).contains("tmp-clean-root"), "{}", err(&o));
    let o = b.run_env(&["--root", b.home.to_str().unwrap(), "--dry-run", "--now", NOW], &[("USERPROFILE", b.home.to_str().unwrap()), ("HOME", b.home.to_str().unwrap())]);
    assert_eq!(code(&o), 2, "홈 폴더 자체도 루트로 받지 않는다: {}", out(&o));
}

#[test]
fn s08_leftover_tmpclean_dirs_are_removed_regardless_of_age() {
    let b = box3("s08");
    let left = mk_tree(&b.root, ".tmpclean-123-ds03-x", 60);
    let o = b.run(&["--root", b.root.to_str().unwrap(), "--now", NOW]);
    assert_eq!(code(&o), 0, "{}", err(&o));
    assert!(!left.exists(), "이전 실행이 이름만 바꾸고 못 지운 폴더는 나이와 무관하게 지운다");
}

#[test]
fn s09_long_path_tree_over_260_chars_is_removed() {
    let b = box3("s09");
    let d = b.root.join("ds03-long");
    let mut deep = d.clone();
    for i in 0..5 {
        deep = deep.join(format!("{}-{}", "segment".repeat(14), i));
    }
    assert!(deep.to_string_lossy().len() > 400);
    fs::create_dir_all(verbatim(&deep)).unwrap();
    fs::write(verbatim(&deep).join("f.txt"), b"x").unwrap();
    // 안쪽부터 오래된 시각으로.
    let mut cur = deep.clone();
    loop {
        set_mtime(&verbatim(&cur), ago(OLD));
        if cur == d {
            break;
        }
        cur = cur.parent().unwrap().to_path_buf();
    }
    set_mtime(&verbatim(&deep.join("f.txt")), ago(OLD));
    let o = b.run(&["--root", b.root.to_str().unwrap(), "--now", NOW]);
    assert_eq!(code(&o), 0, "{} {}", out(&o), err(&o));
    assert!(!verbatim(&d).exists(), "260자를 넘는 경로가 든 폴더도 지운다");
}

#[test]
fn s10_read_only_files_are_removed() {
    let b = box3("s10");
    let d = mk_tree(&b.root, "ds03-ro", OLD);
    let f = d.join("sub").join("a.txt");
    let mut perm = fs::metadata(&f).unwrap().permissions();
    perm.set_readonly(true);
    fs::set_permissions(&f, perm).unwrap();
    let o = b.run(&["--root", b.root.to_str().unwrap(), "--now", NOW]);
    assert_eq!(code(&o), 0, "{} {}", out(&o), err(&o));
    assert!(!d.exists(), "읽기 전용 파일이 든 폴더도 지운다");
}

#[test]
fn s11_candidate_that_is_a_link_is_skipped_and_target_kept() {
    let b = box3("s11");
    let target = mk_tree(&b.base, "precious", OLD);
    let link = b.root.join("ds03-link");
    make_dir_link(&link, &target);
    let o = b.run(&["--root", b.root.to_str().unwrap(), "--now", NOW]);
    assert_eq!(code(&o), 0, "{}", err(&o));
    assert!(target.join("b.txt").exists() && target.join("sub").join("a.txt").exists(), "링크 대상 내용은 그대로");
    assert!(out(&o).contains("skip link"), "{}", out(&o));
}

#[test]
fn s12_link_inside_candidate_is_unlinked_not_followed() {
    let b = box3("s12");
    let target = mk_tree(&b.base, "precious", OLD);
    let d = mk_tree(&b.root, "ds03-has-link", OLD);
    make_dir_link(&d.join("pointer"), &target);
    // 링크를 만들면 폴더 시각이 바뀌므로 다시 오래된 시각으로(링크 자신은 건드리지 않는다).
    set_mtime(&d, ago(OLD));
    let o = b.run(&["--root", b.root.to_str().unwrap(), "--now", NOW]);
    assert_eq!(code(&o), 0, "{} {}", out(&o), err(&o));
    assert!(!d.exists(), "후보는 지워진다");
    assert!(target.join("b.txt").exists() && target.join("sub").join("a.txt").exists(), "안쪽 링크의 대상은 지우지 않는다");
}

#[cfg(windows)]
#[test]
fn s13_dir_in_use_by_a_process_is_skipped_then_removed_after_it_exits() {
    let b = box3("s13");
    let busy = mk_tree(&b.root, "ds03-busy", OLD);
    // cmd 를 거치면 child.kill() 이 cmd 만 죽이고 ping 이 작업 폴더를 계속 잡으므로 ping 을 직접 띄운다.
    let mut child = Command::new("ping")
        .args(["-n", "30", "127.0.0.1"])
        .current_dir(busy.join("sub"))
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .expect("spawn child that uses the dir as cwd");
    std::thread::sleep(std::time::Duration::from_millis(800));
    let o = b.run(&["--root", b.root.to_str().unwrap(), "--now", NOW]);
    assert_eq!(code(&o), 0, "사용 중이라 못 지운 것은 오류가 아니다: {} {}", out(&o), err(&o));
    assert!(busy.join("sub").join("a.txt").exists() && busy.join("b.txt").exists(), "사용 중인 폴더는 한 파일도 지우지 않는다");
    assert!(out(&o).contains("skip in-use"), "{}", out(&o));
    let names: Vec<_> = fs::read_dir(&b.root).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
    assert_eq!(names, vec!["ds03-busy".to_string()], "이름도 바뀌지 않은 채 남는다: {names:?}");
    child.kill().ok();
    child.wait().ok();
    std::thread::sleep(std::time::Duration::from_millis(300));
    let o2 = b.run(&["--root", b.root.to_str().unwrap(), "--now", NOW]);
    assert_eq!(code(&o2), 0, "{}", err(&o2));
    assert!(!busy.exists(), "프로세스가 끝나면 다음 실행이 지운다");
}

#[test]
fn s15_missing_protect_list_removes_only_owned_folders() {
    let b = box3("s15");
    let others = mk_tree(&b.root, "ds03-old", OLD);
    let root = b.root.to_str().unwrap();

    // protect 가 비었거나 설정 파일이 없어도 멈추지 않는다. dotskills 가 만든 접두사만 지운다.
    fs::write(b.config_file(), serde_json::json!({ "protect": [] }).to_string()).unwrap();
    let env = [("ACCEPT_TMP", root)];
    for (step, args) in [
        ("빈 protect", vec!["--root", root, "--now", NOW]),
        ("설정 없는 --auto", vec!["--auto", "--now", NOW]),
        ("설정 없는 수동 실행", vec!["--root", root, "--now", NOW]),
    ] {
        let owned = mk_tree(&b.root, "dotskills-test-old", OLD);
        let o = b.run_env(&args, &env);
        assert_eq!(code(&o), 0, "{step}: {} {}", out(&o), err(&o));
        assert!(!owned.exists(), "{step}: 직접 만든 임시 폴더는 지운다");
        assert!(others.exists(), "{step}: 누가 만들었는지 모르는 폴더는 남긴다");
        let _ = fs::remove_file(b.config_file());
        let _ = fs::remove_file(b.state_file()); // --auto 의 재실행 간격을 건너뛴다.
    }

    // all:true 도 폴더 스스로 disposable 이라고 선언하기 전에는 넓게 지우지 않는다.
    let config = serde_json::json!({ "roots": [{ "path": b.root, "all": true, "days": 1 }] });
    fs::write(b.config_file(), config.to_string()).unwrap();
    let o = b.run(&["--now", NOW]);
    assert_eq!(code(&o), 0, "{}", err(&o));
    assert!(others.exists(), "{}", out(&o));
    fs::write(b.root.join(".dotskills.json"), r#"{"tmpclean":{"disposable":true}}"#).unwrap();
    let o = b.run(&["--now", NOW]);
    assert_eq!(code(&o), 0, "{}", err(&o));
    assert!(!others.exists(), "{}", out(&o));
}

#[test]
fn s16_invalid_config_stops_before_deleting() {
    let b = box3("s16");
    let old = mk_tree(&b.root, "ds03-old", OLD);
    fs::write(b.home.join("config.json"), r#"{"version":1,"typo":true}"#).unwrap();
    let o = b.run(&["--root", b.root.to_str().unwrap(), "--now", NOW]);
    assert_eq!(code(&o), 2, "{}", out(&o));
    assert!(err(&o).contains("tmp-clean-config"), "{}", err(&o));
    assert!(old.exists());
}

#[test]
fn s17_markers_protect_candidates_from_every_side() {
    let b = box3("s17");
    let full = mk_tree(&b.root, "ds03-full", OLD);
    fs::write(full.join(".dotskills-protect"), "").unwrap();
    let inner = mk_tree(&b.root, "ds03-inner", OLD);
    fs::write(inner.join("sub").join(".dotskills.json"), r#"{"tmpclean":{"protected":true}}"#).unwrap();
    let other = mk_tree(&b.root, "ds03-worktree-only", OLD);
    fs::write(other.join(".dotskills.json"), r#"{"worktreeCleanup":{"protected":true}}"#).unwrap();
    for dir in [&full, &inner, &other] {
        set_tree_mtime(dir, ago(OLD));
    }
    let args = ["--root", b.root.to_str().unwrap(), "--now", NOW];
    let o = b.run(&args);
    assert_eq!(code(&o), 0, "{}", err(&o));
    assert!(full.exists() && inner.exists(), "{}", out(&o));
    assert!(!other.exists(), "worktreeCleanup 선언은 tmp-clean 을 막지 않는다");

    fs::remove_file(full.join(".dotskills-protect")).unwrap();
    fs::write(b.root.join(".dotskills-protect"), "").unwrap();
    set_tree_mtime(&full, ago(OLD));
    let o = b.run(&args);
    assert_eq!(code(&o), 0, "{}", err(&o));
    assert!(full.exists(), "바깥 폴더의 선언도 보호한다");
}

#[test]
fn s18_project_config_can_only_slow_down_or_stop_cleaning() {
    let b = box3("s18");
    let old = mk_tree(&b.root, "ds03-old", OLD);
    let project = b.base.join("project");
    fs::create_dir_all(project.join(".dotskills")).unwrap();
    fs::create_dir_all(project.join(".git")).unwrap();
    let clean = |body: &str, args: &[&str]| {
        fs::write(project.join(".dotskills").join("config.json"), body).unwrap();
        b.run_in(&project, args)
    };
    let root = b.root.to_str().unwrap();
    let args = ["--root", root, "--now", NOW];
    let o = clean(r#"{"version":1,"tmpClean":{"days":30}}"#, &args);
    assert_eq!(code(&o), 0, "{}", err(&o));
    assert!(old.exists(), "프로젝트 설정은 기다리는 날을 늘린다: {}", out(&o));
    let o = clean(r#"{"version":1,"tmpClean":{"days":1}}"#, &["--root", root, "--dry-run", "--now", "2026-11-18T12:00:00Z"]);
    assert_eq!(code(&o), 0, "{}", err(&o));
    assert!(out(&o).contains("skip recent"), "더 빨리 지우게 할 수는 없다: {}", out(&o));
}
