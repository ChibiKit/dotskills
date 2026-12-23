// tmpc2 계약 시험 1/3(cargo): `dotskills tmp-clean` 의 날짜·접두·dry-run·설정·출력.
// 구현 과제는 이 파일을 고칠 수 없다.
mod tmpclean_common;

use serde_json::Value;
use std::fs;
use tmpclean_common::*;

const OLD: u64 = 5 * DAY;
const NEW: u64 = 3600;

/// 내장 접두 목록(명세 '동작 (c)'). 접두마다 오래된 폴더 하나씩 지워져야 한다.
const BUILTIN: &[&str] = &[
    "ds01-", "ds03-", "ds03b-", "ds03kill-", "ds03bkill-", "ds1-", "ds1r-", "ds13a-gen-", "dsctx-", "dsenf3-", "dsenf3s-",
    "dsledger1-", "dsrun1-", "dswire1-", "dm1-", "dm3-", "dm4b-", "dm4h-", "dm5-", "dm6-", "dm7-", "dm8i-", "dm8m-", "dm8r-",
    "dmp-", "h43-", "h55-", "h55b-", "h92a-", "h92f-pg-", "kr-", "korean-reply-", "doc-code-", "cmode1-", "codemap-check-",
    "codemap-install-", "codemap-test-", "swcodex1-", "swarm-test-", "skill-gate-", "skill-review-", "skill-route-",
    "skill-sync-test-", "gate-fx-", "vendad1-", "vendimp1-", "vendrea1-", "vendteach1-", "vendyt1-", "tconc1-",
    "dotskills-dryrun-", "dotskills-gate-", "dotskills-test-", "dt-", "collect-guard-", "copy-gemini-", "jev-", "chatwait-",
    "office-install-", "pj-", "spector-", "dni-strict-", "toolc17-", "split-test-", "rwk-",
];

fn root_arg(b: &Box3) -> String {
    b.root.to_string_lossy().into_owned()
}

#[test]
fn c01_old_prefixed_dir_removed_and_others_kept() {
    let b = box3("c01");
    let old = mk_tree(&b.root, "ds03-old", OLD);
    let new = mk_tree(&b.root, "ds03-new", NEW);
    let other = mk_tree(&b.root, "notes-old", OLD);
    let o = b.run(&["--root", &root_arg(&b), "--now", NOW]);
    assert_eq!(code(&o), 0, "{} {}", out(&o), err(&o));
    assert!(!old.exists(), "오래된 접두 폴더는 지워진다");
    assert!(new.exists(), "최근 폴더는 남는다");
    assert!(other.exists(), "접두가 아니면 오래돼도 남는다");
    assert!(out(&o).contains("remove ") && out(&o).contains("ds03-old"), "{}", out(&o));
}

#[test]
fn c02_days_option_moves_the_cutoff() {
    let b = box3("c02");
    let two = mk_tree(&b.root, "ds03-two", 2 * DAY);
    let five = mk_tree(&b.root, "ds03-five", 5 * DAY);
    let r = root_arg(&b);
    assert_eq!(code(&b.run(&["--root", &r, "--now", NOW])), 0);
    assert!(two.exists(), "기본 3일: 2일 된 폴더는 남는다");
    assert!(!five.exists(), "기본 3일: 5일 된 폴더는 지워진다");
    let three = mk_tree(&b.root, "ds03-three", 3 * DAY + 600);
    let ten = mk_tree(&b.root, "ds03-ten", 8 * DAY);
    assert_eq!(code(&b.run(&["--root", &r, "--days", "10", "--now", NOW])), 0);
    assert!(three.exists() && ten.exists(), "--days 10: 8일 된 폴더도 남는다");
    assert_eq!(code(&b.run(&["--root", &r, "--days", "1", "--now", NOW])), 0);
    assert!(!two.exists() && !three.exists() && !ten.exists(), "--days 1: 1일보다 오래된 폴더는 지워진다");
}

#[test]
fn c03_dry_run_changes_nothing_and_writes_no_state() {
    let b = box3("c03");
    let old = mk_tree(&b.root, "ds03-old", OLD);
    let o = b.run(&["--root", &root_arg(&b), "--dry-run", "--now", NOW]);
    assert_eq!(code(&o), 0, "{}", err(&o));
    assert!(old.join("sub").join("a.txt").exists(), "dry-run 은 아무것도 지우지 않는다");
    assert!(out(&o).contains("would-remove") && out(&o).contains("ds03-old"), "{}", out(&o));
    assert!(!b.state_file().exists(), "dry-run 은 마지막 실행 기록을 쓰지 않는다");
    let names: Vec<_> = fs::read_dir(&b.root).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
    assert_eq!(names, vec!["ds03-old".to_string()], "이름 바꾸기도 하지 않는다");
}

#[test]
fn c04_recent_file_deep_inside_keeps_the_dir() {
    let b = box3("c04");
    let d = mk_tree(&b.root, "ds03-live", OLD);
    let deep = d.join("x").join("y").join("z");
    fs::create_dir_all(&deep).unwrap();
    fs::write(deep.join("fresh.log"), b"f").unwrap();
    set_tree_mtime(&d.join("x"), ago(OLD));
    set_mtime(&deep.join("fresh.log"), ago(NEW));
    set_mtime(&d, ago(OLD));
    let o = b.run(&["--root", &root_arg(&b), "--now", NOW]);
    assert_eq!(code(&o), 0, "{}", err(&o));
    assert!(d.exists() && deep.join("fresh.log").exists(), "깊은 곳의 최근 파일이 폴더 나이를 정한다");
    assert!(out(&o).contains("skip recent"), "{}", out(&o));
}

#[test]
fn c05_prefixed_file_and_non_dir_untouched() {
    let b = box3("c05");
    let f = b.root.join("ds03-file.txt");
    fs::write(&f, b"x").unwrap();
    set_mtime(&f, ago(OLD));
    let o = b.run(&["--root", &root_arg(&b), "--now", NOW]);
    assert_eq!(code(&o), 0);
    assert!(f.exists(), "파일은 지우지 않는다(폴더만 대상)");
}

#[test]
fn c06_only_direct_children_are_candidates() {
    let b = box3("c06");
    let holder = mk_tree(&b.root, "keepme", OLD);
    let nested = mk_tree(&holder, "ds03-nested", OLD);
    let o = b.run(&["--root", &root_arg(&b), "--now", NOW]);
    assert_eq!(code(&o), 0);
    assert!(nested.exists(), "루트의 바로 아래 폴더만 본다. 더 안쪽의 접두 폴더는 건드리지 않는다");
}

#[test]
fn c07_prefix_option_replaces_builtin_prefixes() {
    let b = box3("c07");
    let zz = mk_tree(&b.root, "zz-old", OLD);
    let ds = mk_tree(&b.root, "ds03-old", OLD);
    let o = b.run(&["--root", &root_arg(&b), "--prefix", "zz-", "--now", NOW]);
    assert_eq!(code(&o), 0, "{}", err(&o));
    assert!(!zz.exists(), "--prefix 가 준 접두는 지운다");
    assert!(ds.exists(), "--prefix 를 주면 내장 접두는 쓰지 않는다");
}

#[test]
fn c08_every_builtin_prefix_is_cleaned_and_generic_names_are_not() {
    let b = box3("c08");
    let mut made = Vec::new();
    for p in BUILTIN {
        made.push(mk_tree(&b.root, &format!("{p}x1"), OLD));
    }
    let reorg = mk_tree(&b.root, "reorg-stop-dmem-test-x1", OLD);
    let keep: Vec<_> = ["home-x1", "repo-x1", "probe-x1", "nogit-x1", "notes-x1", "reorg-stop-dmem-checkout"].iter().map(|n| mk_tree(&b.root, n, OLD)).collect();
    let o = b.run(&["--root", &root_arg(&b), "--now", NOW]);
    assert_eq!(code(&o), 0, "{}", err(&o));
    for (p, d) in BUILTIN.iter().zip(&made) {
        assert!(!d.exists(), "내장 접두 {p} 폴더가 남았다");
    }
    assert!(!reorg.exists(), "reorg 시험 폴더가 남았다");
    for d in &keep {
        assert!(d.exists(), "일반 이름은 지우지 않는다: {}", d.display());
    }
}

#[test]
fn c09_default_roots_are_env_test_tmp_dirs_and_os_temp() {
    let b = box3("c09");
    let accept = b.base.join("accept");
    let test_tmp = b.base.join("testtmp");
    fs::create_dir_all(&accept).unwrap();
    fs::create_dir_all(&test_tmp).unwrap();
    let a = mk_tree(&accept, "ds03-a", OLD);
    let t = mk_tree(&test_tmp, "ds03-t", OLD);
    let w = mk_tree(&b.os_tmp, "ds03-w", OLD);
    let outside = mk_tree(&b.root, "ds03-outside", OLD);
    let o = b.run_env(
        &["--now", NOW],
        &[("ACCEPT_TMP", accept.to_str().unwrap()), ("DOTSKILLS_TEST_TMP", test_tmp.to_str().unwrap())],
    );
    assert_eq!(code(&o), 0, "{}", err(&o));
    assert!(!a.exists() && !t.exists() && !w.exists(), "ACCEPT_TMP·DOTSKILLS_TEST_TMP·TEMP 아래 오래된 접두 폴더는 지워진다");
    assert!(outside.exists(), "목록에 없는 폴더는 건드리지 않는다");
}

#[test]
fn c10_config_roots_prefixes_all_and_days() {
    let b = box3("c10");
    let extra = b.base.join("extra");
    let verify = b.base.join("verify");
    fs::create_dir_all(&extra).unwrap();
    fs::create_dir_all(&verify).unwrap();
    let cargo_old = mk_tree(&extra, "cargo-old", 4 * DAY);
    let cargo_new = mk_tree(&extra, "cargo-new", 2 * DAY);
    let misc = mk_tree(&extra, "misc-old", 9 * DAY);
    let v_old = mk_tree(&verify, "anything-old", 4 * DAY);
    let v_new = mk_tree(&verify, "anything-new", DAY);
    let cfg = serde_json::json!({
        "days": 3,
        "protect": [b.base.join("_box_keep")],
        "roots": [
            { "path": extra, "prefixes": ["cargo-"] },
            { "path": verify, "all": true }
        ]
    });
    fs::write(b.config_file(), cfg.to_string()).unwrap();
    let o = b.run(&["--now", NOW]);
    assert_eq!(code(&o), 0, "{} {}", out(&o), err(&o));
    assert!(!cargo_old.exists() && cargo_new.exists(), "설정의 접두 루트: 3일 기준");
    assert!(misc.exists(), "설정의 접두가 아니면 남는다");
    assert!(!v_old.exists() && v_new.exists(), "all=true 루트: 바로 아래 폴더 전부, 3일 기준");
}

#[test]
fn c11_config_days_default_and_option_wins() {
    let b = box3("c11");
    fs::write(
        b.config_file(),
        serde_json::json!({ "days": 1, "protect": [b.base.join("_box_keep")] }).to_string(),
    )
    .unwrap();
    let two = mk_tree(&b.root, "ds03-two", 2 * DAY);
    let r = root_arg(&b);
    assert_eq!(code(&b.run(&["--root", &r, "--days", "5", "--now", NOW])), 0);
    assert!(two.exists(), "--days 가 설정의 days 보다 앞선다");
    assert_eq!(code(&b.run(&["--root", &r, "--now", NOW])), 0);
    assert!(!two.exists(), "설정의 days(1)가 기본값 3 을 대신한다");
}

#[test]
fn c12_broken_config_exit2_and_nothing_deleted() {
    let b = box3("c12");
    let old = mk_tree(&b.root, "ds03-old", OLD);
    fs::write(b.config_file(), "{ not json").unwrap();
    let o = b.run(&["--root", &root_arg(&b), "--now", NOW]);
    assert_eq!(code(&o), 2, "{}", out(&o));
    assert!(err(&o).contains("tmp-clean-config"), "{}", err(&o));
    assert!(old.exists(), "설정을 못 읽으면 아무것도 지우지 않는다");
}

#[test]
fn c13_usage_errors_exit2() {
    let b = box3("c13");
    for args in [vec!["--days", "abc"], vec!["--days", "0"], vec!["--now", "yesterday"], vec!["--bogus"], vec!["--root"]] {
        let o = b.run(&args);
        assert_eq!(code(&o), 2, "{args:?}: {} {}", out(&o), err(&o));
        assert!(err(&o).contains("usage"), "{args:?}: {}", err(&o));
    }
}

#[test]
fn c14_json_output_shape() {
    let b = box3("c14");
    let old = mk_tree(&b.root, "ds03-old", OLD);
    let new = mk_tree(&b.root, "ds03-new", NEW);
    let o = b.run(&["--root", &root_arg(&b), "--dry-run", "--json", "--now", NOW]);
    assert_eq!(code(&o), 0, "{}", err(&o));
    let v: Value = serde_json::from_str(out(&o).trim()).expect("stdout 은 JSON 한 개");
    assert_eq!(v["dryRun"], true);
    assert_eq!(v["days"], 3);
    assert!(v["wouldRemove"].as_array().unwrap().iter().any(|p| p.as_str().unwrap().ends_with("ds03-old")));
    assert!(v["removed"].as_array().unwrap().is_empty());
    let skipped = v["skipped"].as_array().unwrap();
    assert!(skipped.iter().any(|s| s["reason"] == "recent" && s["path"].as_str().unwrap().ends_with("ds03-new")), "{v}");
    assert!(v["errors"].as_array().unwrap().is_empty());
    assert!(old.exists() && new.exists());
    let o2 = b.run(&["--root", &root_arg(&b), "--json", "--now", NOW]);
    let v2: Value = serde_json::from_str(out(&o2).trim()).unwrap();
    assert_eq!(v2["dryRun"], false);
    assert!(v2["removed"].as_array().unwrap().iter().any(|p| p.as_str().unwrap().ends_with("ds03-old")));
    assert!(!old.exists());
}

#[test]
fn c15_missing_root_is_skipped_not_an_error() {
    let b = box3("c15");
    let missing = b.base.join("nope");
    let o = b.run(&["--root", missing.to_str().unwrap(), "--now", NOW]);
    assert_eq!(code(&o), 0, "{}", err(&o));
    assert!(!missing.exists(), "없는 루트를 만들지 않는다");
}

#[test]
fn c17_prefix_option_also_narrows_all_roots_from_config() {
    // Neon 검수 1회차 P1([A]): `--prefix` 를 줬는데 설정의 all=true 루트가 접두와 무관하게 전부 지웠다.
    let b = box3("c17");
    let verify = b.base.join("verify");
    fs::create_dir_all(&verify).unwrap();
    let notes = mk_tree(&verify, "notes-old", OLD);
    let ds = mk_tree(&verify, "ds03-old", OLD);
    let zz = mk_tree(&verify, "zz-old", OLD);
    fs::write(
        b.config_file(),
        serde_json::json!({ "protect": [b.base.join("_box_keep")], "roots": [{ "path": verify, "all": true }] }).to_string(),
    )
    .unwrap();
    let o = b.run(&["--prefix", "ds03-", "--now", NOW]);
    assert_eq!(code(&o), 0, "{} {}", out(&o), err(&o));
    assert!(notes.exists() && zz.exists(), "--prefix 를 주면 all 루트도 그 접두가 아닌 폴더는 남긴다");
    assert!(!ds.exists(), "접두에 맞는 폴더는 지워진다");
}

#[test]
fn c18_explicit_config_file_that_does_not_exist_is_an_error() {
    // Neon 검수 1회차 [C]: 오타 난 --config 가 조용히 기본값(보존 목록 없음)으로 돌면 안 된다.
    let b = box3("c18");
    let old = mk_tree(&b.root, "ds03-old", OLD);
    let missing = b.base.join("no-such-config.json");
    let o = b.run(&["--root", &root_arg(&b), "--config", missing.to_str().unwrap(), "--now", NOW]);
    assert_eq!(code(&o), 2, "{}", out(&o));
    assert!(err(&o).contains("tmp-clean-config"), "{}", err(&o));
    assert!(old.exists());
    // 기본 위치의 설정 파일은 없어도 된다.
    let o2 = b.run(&["--root", &root_arg(&b), "--now", NOW]);
    assert_eq!(code(&o2), 0, "{}", err(&o2));
    assert!(!old.exists());
}

#[test]
fn c16_list_prefixes_prints_builtin_list() {
    let b = box3("c16");
    let o = b.run(&["--list-prefixes"]);
    assert_eq!(code(&o), 0, "{}", err(&o));
    let lines: Vec<String> = out(&o).lines().map(|l| l.trim().to_string()).collect();
    for p in BUILTIN {
        assert!(lines.iter().any(|l| l == p), "내장 접두 목록에 {p} 가 없다");
    }
}
