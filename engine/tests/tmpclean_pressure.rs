// 자동 실행 간격(쿨다운 4시간·드라이브 사용률)과 보조 워크트리 보존 시험.
// tmpclean_auto.rs·tmpclean_safe.rs 는 고정된 계약 파일이라 새 시험은 이 파일에 둔다.
mod tmpclean_common;

use std::fs::{self, File};
use std::path::Path;
use std::process::Command;
use tmpclean_common::*;

const OLD: u64 = 5 * DAY;
// 실제 드라이브 사용률과 무관하게 만드는 값: 사용률은 늘 0% 보다 크고 100% 를 넘지 않는다.
const FULL: (&str, &str) = ("DOTSKILLS_TMP_CLEAN_DISK_PERCENT", "0");
const ROOMY: (&str, &str) = ("DOTSKILLS_TMP_CLEAN_DISK_PERCENT", "100");

/// `last` 에 돌았던 상태에서 자동 실행해 오래된 폴더가 지워졌는지 돌려준다.
fn auto_cleans(tag: &str, last: &str, envs: &[(&str, &str)]) -> bool {
    let b = box3(tag);
    let old = mk_tree(&b.os_tmp, "ds03-old", OLD);
    fs::create_dir_all(b.state_file().parent().unwrap()).unwrap();
    fs::write(b.state_file(), serde_json::json!({ "lastRun": last }).to_string()).unwrap();
    let o = b.run_env(&["--auto", "--now", NOW], envs);
    assert_eq!(code(&o), 0, "{}", err(&o));
    assert!(out(&o).is_empty() && err(&o).is_empty(), "[{}] [{}]", out(&o), err(&o));
    let state: serde_json::Value = serde_json::from_slice(&fs::read(b.state_file()).unwrap()).unwrap();
    assert_eq!(state["lastRun"] == NOW, !old.exists(), "돌았을 때만 기록한다: {state}");
    !old.exists()
}

#[test]
fn p01_cooldown_is_four_hours_when_the_drive_has_room() {
    assert!(!auto_cleans("p01a", "2026-11-21T08:01:00Z", &[ROOMY]));
    assert!(auto_cleans("p01b", "2026-11-21T08:00:00Z", &[ROOMY]));
    assert!(auto_cleans("p01c", "2026-11-21T11:00:00Z", &[ROOMY, ("DOTSKILLS_TMP_CLEAN_COOLDOWN_HOURS", "1")]));
}

#[test]
fn p02_full_drive_ignores_the_cooldown_but_keeps_a_minimum_interval() {
    assert!(auto_cleans("p02a", "2026-11-21T11:00:00Z", &[FULL]));
    assert!(!auto_cleans("p02b", "2026-11-21T11:31:00Z", &[FULL]), "가득 찬 채여도 30분 안에는 다시 돌지 않는다");
    assert!(auto_cleans("p02c", "2026-11-21T11:31:00Z", &[FULL, ("DOTSKILLS_TMP_CLEAN_PRESSURE_MINUTES", "10")]));
}

#[test]
fn p03_auto_run_yields_to_another_one_in_progress() {
    let b = box3("p03");
    let old = mk_tree(&b.os_tmp, "ds03-old", OLD);
    let lock = File::create(b.home.join("tmp-clean.lock")).unwrap();
    lock.lock().unwrap();
    let o = b.run(&["--auto", "--now", NOW]);
    assert_eq!(code(&o), 0, "{}", err(&o));
    assert!(old.exists() && !b.state_file().exists());
    drop(lock);
    assert_eq!(code(&b.run(&["--auto", "--now", NOW])), 0);
    assert!(!old.exists());
}

fn git(dir: &Path, args: &[&str]) {
    let o = Command::new("git")
        .arg("-C")
        .arg(dir)
        .args(["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "core.hooksPath=none"])
        .args(args)
        .output()
        .expect("run git");
    assert!(o.status.success(), "git {args:?}: {}", err(&o));
}
fn repo(dir: &Path) {
    fs::create_dir_all(dir).unwrap();
    git(dir, &["init", "-q"]);
    git(dir, &["commit", "-q", "--allow-empty", "-m", "init"]);
}

#[test]
fn p04_git_repositories_and_worktrees_are_never_removed() {
    let b = box3("p04");
    let outside = b.base.join("main");
    repo(&outside);
    let add = |main: &Path, dir: &Path| git(main, &["worktree", "add", "-q", "--detach", dir.to_str().unwrap()]);
    // 밖의 저장소에 이어진 워크트리
    let linked = b.root.join("ds03-linked");
    add(&outside, &linked.join("wt"));
    // 저장소와 워크트리가 함께 든 폴더
    let whole = b.root.join("ds03-whole");
    repo(&whole.join("main"));
    add(&whole.join("main"), &whole.join("wt"));
    // 이어진 저장소가 없어진 워크트리
    let gone = b.base.join("gone");
    repo(&gone);
    let orphan = b.root.join("ds03-orphan");
    add(&gone, &orphan);
    fs::rename(&gone, b.base.join("gone-moved")).unwrap();
    // 해석할 수 없는 .git 파일
    let broken = mk_tree(&b.root, "ds03-broken", OLD);
    fs::write(broken.join("sub").join(".git"), b"\xff not a pointer").unwrap();
    // 밖에 워크트리를 둔 bare 저장소
    let bare = b.root.join("ds03-bare");
    git(&outside, &["clone", "-q", "--bare", ".", bare.join("r.git").to_str().unwrap()]);
    add(&bare.join("r.git"), &b.base.join("owned"));
    let plain = mk_tree(&b.root, "ds03-plain", OLD);
    let kept = [linked, whole, orphan, broken, bare];
    for dir in &kept {
        set_tree_mtime(dir, ago(OLD));
    }

    let o = b.run(&["--root", b.root.to_str().unwrap(), "--json", "--now", NOW]);
    assert_eq!(code(&o), 0, "{} {}", out(&o), err(&o));
    let v: serde_json::Value = serde_json::from_str(out(&o).trim()).unwrap();
    assert!(kept.iter().all(|dir| dir.exists()), "{v}");
    assert!(!plain.exists(), "저장소가 아닌 폴더는 그대로 지운다: {v}");
    let skipped = v["skipped"].as_array().unwrap();
    assert!(skipped.len() == kept.len() && skipped.iter().all(|s| s["reason"] == "protected"), "{v}");
}

#[test]
fn p05_permanently_excluded_names_survive_all_true() {
    let b = box3("p05");
    b.write_local(serde_json::json!({ "protectBoth": ["big-project*"] }));
    let kept = ["big-project_v2", "cargo_target_x", "pinned-a"].map(|name| mk_tree(&b.root, name, OLD));
    let plain = mk_tree(&b.root, "plain", OLD);
    fs::write(
        b.config_file(),
        serde_json::json!({ "protect": [b.base.join("_box_keep")], "roots": [{ "path": b.root, "all": true, "days": 1 }] }).to_string(),
    )
    .unwrap();
    let env = [("DOTSKILLS_WORKTREE_EXCLUDE", "other; pinned-*")];
    let o = b.run_env(&["--now", NOW], &env);
    assert_eq!(code(&o), 0, "{}", err(&o));
    assert!(kept.iter().all(|dir| dir.exists()), "{}", out(&o));
    assert!(!plain.exists());
    let listed = out(&b.run_env(&["--list-protected"], &env));
    for pattern in ["big-project*", "cargo_target*", "pinned-*"] {
        assert!(listed.lines().any(|line| line == pattern), "{pattern}: {listed}");
    }
}
