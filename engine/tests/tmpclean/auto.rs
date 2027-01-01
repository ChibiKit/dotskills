// tmpc2 계약 시험 3/3(cargo): `dotskills tmp-clean --auto` 하루 1회 실행과 마지막 실행 기록.
// 구현 과제는 이 파일을 고칠 수 없다.

use serde_json::Value;
use std::fs;
use crate::tmpclean_common::*;

const OLD: u64 = 5 * DAY;

fn read_state(b: &Box3) -> Value {
    serde_json::from_str(&fs::read_to_string(b.state_file()).expect("state file")).expect("state json")
}
fn write_state(b: &Box3, last_run: &str) {
    fs::create_dir_all(b.state_file().parent().unwrap()).unwrap();
    fs::write(b.state_file(), serde_json::json!({ "lastRun": last_run }).to_string()).unwrap();
}
fn auto_env(b: &Box3) -> (String, Vec<(&'static str, String)>) {
    (b.root.to_string_lossy().into_owned(), vec![("ACCEPT_TMP", b.root.to_string_lossy().into_owned())])
}
fn run_auto(b: &Box3, extra: &[&str]) -> std::process::Output {
    let (_, envs) = auto_env(b);
    let envs: Vec<(&str, &str)> = envs.iter().map(|(k, v)| (*k, v.as_str())).collect();
    let mut args = vec!["--auto", "--now", NOW];
    args.extend_from_slice(extra);
    b.run_env(&args, &envs)
}

#[test]
fn a01_first_auto_run_cleans_and_records_last_run() {
    let b = box3("a01");
    let old = mk_tree(&b.root, "ds03-old", OLD);
    let o = run_auto(&b, &[]);
    assert_eq!(code(&o), 0, "{}", err(&o));
    assert!(!old.exists(), "기록이 없으면 바로 정리한다");
    let s = read_state(&b);
    assert_eq!(s["lastRun"], NOW, "마지막 실행 시각은 --now(RFC3339)로 적는다: {s}");
}

#[test]
fn a02_auto_within_24h_does_nothing_and_keeps_state() {
    let b = box3("a02");
    let old = mk_tree(&b.root, "ds03-old", OLD);
    write_state(&b, "2026-11-21T11:00:00Z");
    // 드라이브가 80% 넘게 찬 PC 에서도 쿨다운만 보도록 압박 기준을 끈다(사용률은 100% 를 넘지 않는다).
    let root = b.root.to_string_lossy().into_owned();
    let o = b.run_env(&["--auto", "--now", NOW], &[("ACCEPT_TMP", &root), ("DOTSKILLS_TMP_CLEAN_DISK_PERCENT", "100")]);
    assert_eq!(code(&o), 0, "{}", err(&o));
    assert!(old.exists(), "24시간 안에 이미 돌았으면 지우지 않는다");
    assert_eq!(read_state(&b)["lastRun"], "2026-11-21T11:00:00Z", "기록도 그대로");
    assert!(out(&o).is_empty() && err(&o).is_empty(), "조용히 끝난다: [{}] [{}]", out(&o), err(&o));
}

#[test]
fn a03_auto_after_24h_runs_again_and_updates_last_run() {
    let b = box3("a03");
    let old = mk_tree(&b.root, "ds03-old", OLD);
    write_state(&b, "2026-11-20T11:00:00Z");
    let o = run_auto(&b, &[]);
    assert_eq!(code(&o), 0, "{}", err(&o));
    assert!(!old.exists());
    assert_eq!(read_state(&b)["lastRun"], NOW);
}

#[test]
fn a04_corrupt_or_future_state_runs_and_rewrites() {
    let b = box3("a04");
    fs::create_dir_all(b.state_file().parent().unwrap()).unwrap();
    fs::write(b.state_file(), "garbage{").unwrap();
    let old = mk_tree(&b.root, "ds03-old", OLD);
    let o = run_auto(&b, &[]);
    assert_eq!(code(&o), 0, "{}", err(&o));
    assert!(!old.exists(), "기록이 깨졌으면 없는 것으로 보고 돈다");
    assert_eq!(read_state(&b)["lastRun"], NOW);
    write_state(&b, "2027-01-01T00:00:00Z");
    let old2 = mk_tree(&b.root, "ds03-old2", OLD);
    assert_eq!(code(&run_auto(&b, &[])), 0);
    assert!(!old2.exists(), "미래 시각 기록(시계 오류)은 믿지 않고 돈다");
    assert_eq!(read_state(&b)["lastRun"], NOW);
}

#[test]
fn a05_auto_is_silent_on_success_and_leaves_no_temp_files() {
    let b = box3("a05");
    mk_tree(&b.root, "ds03-old", OLD);
    let o = run_auto(&b, &[]);
    assert_eq!(code(&o), 0);
    assert!(out(&o).is_empty() && err(&o).is_empty(), "[{}] [{}]", out(&o), err(&o));
    let names: Vec<_> = fs::read_dir(b.state_file().parent().unwrap()).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
    assert!(names.iter().all(|n| n == "tmp-clean.json" || n == "tmp-clean.log"), "상태 폴더에 임시 파일이 남지 않는다: {names:?}");
}

#[test]
fn a06_manual_run_records_last_run_but_dry_run_does_not() {
    let b = box3("a06");
    mk_tree(&b.root, "ds03-old", OLD);
    let r = b.root.to_string_lossy().into_owned();
    assert_eq!(code(&b.run(&["--root", &r, "--dry-run", "--now", NOW])), 0);
    assert!(!b.state_file().exists());
    assert_eq!(code(&b.run(&["--root", &r, "--now", NOW])), 0);
    assert_eq!(read_state(&b)["lastRun"], NOW, "수동 실행도 마지막 실행을 적는다");
}

#[test]
fn a07_auto_dry_run_neither_cleans_nor_records() {
    let b = box3("a07");
    let old = mk_tree(&b.root, "ds03-old", OLD);
    let o = run_auto(&b, &["--dry-run"]);
    assert_eq!(code(&o), 0, "{}", err(&o));
    assert!(old.exists() && !b.state_file().exists());
}

#[test]
fn a08_auto_with_env_off_switch_does_nothing() {
    let b = box3("a08");
    let old = mk_tree(&b.root, "ds03-old", OLD);
    let (_, envs) = auto_env(&b);
    let mut e: Vec<(&str, &str)> = envs.iter().map(|(k, v)| (*k, v.as_str())).collect();
    for off in [("DOTSKILLS_TMP_CLEAN", "0"), ("DOTSKILLS_SKIP_HOOKS", "1")] {
        e.push(off);
        let o = b.run_env(&["--auto", "--now", NOW], &e);
        e.pop();
        assert_eq!(code(&o), 0, "{}", err(&o));
        assert!(old.exists() && !b.state_file().exists(), "{off:?} 이면 자동 실행은 아무것도 하지 않는다");
    }
}

#[test]
fn a09_auto_error_is_reported_in_log_and_exit_stays_zero_for_skips() {
    let b = box3("a09");
    fs::write(b.config_file(), "{ not json").unwrap();
    let old = mk_tree(&b.root, "ds03-old", OLD);
    let o = run_auto(&b, &[]);
    assert_eq!(code(&o), 2, "설정이 깨졌으면 자동 실행도 종료 코드 2: {}", err(&o));
    assert!(old.exists());
    assert!(!b.state_file().exists() || read_state(&b).get("lastRun").is_none(), "실패한 실행은 마지막 실행으로 적지 않는다");
}
