// ds11c1r 계약 시험 4/4(5회차, GPT 100-D 반려 3건). 기존 시험·구조 시험은 한 줄도 바꾸지 않았다.
//
// 1) `active_item_with_right_content_but_wrong_permissions_is_not_done_early` — 반려 1번(정본 ds11c1 명세 75행).
//    진행 중이던(`active`) 경로의 내용이 옛 상태와 같아도 권한(mode)이 기록과 다르면 아직 끝난 것이 아니다. 복원은 권한까지 되돌린 뒤에야 `completed` 에 적는다.
//    셀마다 새 가짜 홈: 기록된 mode 와 다른 mode 둘(0600 / 0444; 기록과 같으면 0640) 각각.
// 2) `completed_item_made_unreadable_later_does_not_block_the_rest` — 반려 2번(정본 73행).
//    `completed` 에 적힌 경로는 비교도 읽기도 하지 않는다. 그 경로를 사용자가 읽을 수 없게 바꿔도(0000) 남은 경로의 복원은 끝난다. 그 경로는 건드리지 않는다(mode 0000 그대로).
//    유닉스 root 는 권한을 무시해 읽기가 막히지 않으므로 `SKIP_ROOT` 를 찍고 통과한다.
// 3) `ancestor_that_is_an_absolute_link_into_the_home_is_refused_and_nothing_changes` — 반려 3번(정본 67행 정정).
//    백업한 경로의 조상 폴더가 홈 *안*을 가리키는 *절대* 경로 링크로 바뀌었으면 `restore-conflict` 로 거절하고 홈·링크·링크 대상이 그대로다(거절은 백업을 소모하지 않는다: 링크를 치우면 같은 id 로 끝난다).
//    (cap-std 는 절대 경로 링크를 따라가지 않는다. 상대 경로 링크로 홈 안에 머무는 조상은 이 시험이 고정하지 않는다.)
// 링크가 필요한 시험 3 은 만들 수 없으면 `SKIP(...)` 를 찍고 통과한다. 구현 과제는 이 파일을 고칠 수 없다.
#![allow(non_snake_case)]
#![allow(dead_code)]
#![allow(unused_imports)]
mod apply_common;
mod backup_common;
mod common;

use apply_common::{tree, write_text, Tree};
use backup_common::*;
use dotskills::backup::restore;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

fn manifest_path(fx: &Fx) -> PathBuf {
    fx.backup_dir().join("manifest.json")
}

fn read_manifest(fx: &Fx) -> Value {
    serde_json::from_slice(&std::fs::read(manifest_path(fx)).unwrap()).unwrap()
}

/// 진행 기록(`progress`·`completed`·`active`·`staged`)만 바꿔 쓴다. 링크가 없으니 `staged` 는 빈 객체.
fn write_progress(fx: &Fx, completed: &[&str], active: Value) {
    let mut m = read_manifest(fx);
    let map = m.as_object_mut().expect("매니페스트는 JSON 객체");
    map.insert("progress".to_owned(), json!(true));
    map.insert("completed".to_owned(), json!(completed));
    map.insert("active".to_owned(), active);
    map.insert("staged".to_owned(), json!({}));
    std::fs::write(manifest_path(fx), serde_json::to_vec(&m).unwrap()).unwrap();
}

/// 매니페스트 `d/b.txt` 항목의 옛 상태 mode(구현이 쓴 값 그대로).
#[cfg(unix)]
fn recorded_mode(fx: &Fx, rel: &str) -> u32 {
    let m = read_manifest(fx);
    let item = m["paths"].as_array().unwrap().iter().find(|p| p["rel"] == rel).unwrap_or_else(|| panic!("{rel} 항목"));
    item["before"]["mode"].as_u64().expect("옛 상태 mode") as u32 & 0o7777
}

#[cfg(unix)]
fn mode_of(path: &Path) -> u32 {
    use std::os::unix::fs::PermissionsExt;
    std::fs::symlink_metadata(path).unwrap().permissions().mode() & 0o7777
}

#[cfg(unix)]
fn chmod(path: &Path, mode: u32) {
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode)).unwrap();
}

#[cfg(unix)]
#[test]
fn active_item_with_right_content_but_wrong_permissions_is_not_done_early() {
    let mut problems: Vec<String> = Vec::new();
    for wrong in [0o600u32, 0o444, 0o640] {
        let fx = Fx::new(&format!("c1r7-active-{wrong:o}"), false).unwrap();
        let recorded = recorded_mode(&fx, "d/b.txt");
        if wrong == recorded {
            continue;
        }
        let b = fx.home.join("d/b.txt");
        // 앞선 시도가 내용은 옛 상태로 돌려놓았지만 마지막 권한 되돌리기 전에 멈췄다.
        write_text(&b, "옛 b\n");
        chmod(&b, wrong);
        write_progress(&fx, &[], json!("d/b.txt"));
        let label = format!("권한 {wrong:o} (기록 {recorded:o})");
        match restore(&fx.home, &fx.id) {
            Ok(done) => {
                if done != fx.expected {
                    problems.push(format!("[{label}] 반환 목록이 다르다: {done:?}"));
                }
                if mode_of(&b) != recorded {
                    problems.push(format!("[{label}] 권한이 되돌아오지 않았다: {:o}", mode_of(&b)));
                }
                if tree(&fx.home, true) != fx.pre {
                    problems.push(format!("[{label}] 복원한 트리가 apply 앞과 같지 않다"));
                }
                match restore(&fx.home, &fx.id) {
                    Err(e) if e.code == "restore-already-done" => {}
                    other => problems.push(format!("[{label}] 두 번째 복원이 restore-already-done 이 아니다: {other:?}")),
                }
            }
            Err(e) => problems.push(format!("[{label}] 사람 손 없이 같은 id 의 restore 로 끝나야 하는 상태가 거절됐다: {e}")),
        }
    }
    assert!(problems.is_empty(), "{problems:#?}");
}

#[cfg(unix)]
#[test]
fn completed_item_made_unreadable_later_does_not_block_the_rest() {
    let fx = Fx::new("c1r7-completed-unreadable", false).unwrap();
    let b = fx.home.join("d/b.txt");
    // `d/b.txt` 는 이미 돌려놓아 `completed` 에 적혀 있고, 그 뒤 사용자가 읽을 수 없게 바꿨다. `n/new.txt` 는 아직 남아 있다.
    write_text(&b, "옛 b\n");
    chmod(&b, 0o000);
    if std::fs::read(&b).is_ok() {
        chmod(&b, 0o644);
        eprintln!("{SKIP_ROOT}");
        return;
    }
    write_progress(&fx, &["d/b.txt"], Value::Null);
    let result = restore(&fx.home, &fx.id);
    let kept = mode_of(&b);
    chmod(&b, 0o644); // 결과를 보기 전에 풀어 둔다(패닉해도 샌드박스가 남지 않게)
    let done = result.unwrap_or_else(|e| panic!("완료로 적힌 경로를 읽지 못해 남은 복원이 막혔다: {e}"));
    assert_eq!(done, fx.expected, "반환은 백업의 모든 경로(바이트 순)");
    assert_eq!(kept, 0o000, "완료로 적힌 경로는 건드리지 않는다(사용자 몫)");
    assert_eq!(std::fs::read(&b).unwrap(), "옛 b\n".as_bytes());
    assert!(!fx.home.join("n").exists(), "남아 있던 경로가 복원돼 빈 조상까지 치워져야 한다");
    match restore(&fx.home, &fx.id) {
        Err(e) if e.code == "restore-already-done" => {}
        other => panic!("두 번째 복원이 restore-already-done 이 아니다: {other:?}"),
    }
}

#[test]
fn ancestor_that_is_an_absolute_link_into_the_home_is_refused_and_nothing_changes() {
    let fx = Fx::new("c1r7-abs-ancestor", false).unwrap();
    // apply 뒤 조상 `d` 를 홈 안 폴더 `dreal` 을 가리키는 절대 경로 링크로 바꾼다(`dreal/b.txt` 는 apply 직후와 같은 바이트).
    let real = fx.home.join("dreal");
    std::fs::rename(fx.home.join("d"), &real).unwrap();
    if !dir_link(&fx.home.join("d"), &real) {
        std::fs::rename(&real, fx.home.join("d")).unwrap();
        eprintln!("{SKIP_LINK}");
        return;
    }
    let frozen = tree(&fx.root, false);
    let frozen_links = tree_links(&fx.root);
    match restore(&fx.home, &fx.id) {
        Ok(done) => panic!("홈 안을 가리키는 절대 링크 조상을 따라가 복원이 성공했다(거절해야 한다): {done:?}"),
        Err(e) => assert_eq!(e.code, "restore-conflict", "{e}"),
    }
    assert_eq!(tree(&fx.root, false), frozen, "거절했는데 트리가 바뀌었다");
    assert_eq!(tree_links(&fx.root), frozen_links, "거절했는데 링크가 가리키는 곳이 바뀌었다");
    // 원인을 치우면 같은 id 로 끝난다(거절이 백업을 소모하지 않았다).
    remove_link(&fx.home.join("d"));
    std::fs::rename(&real, fx.home.join("d")).unwrap();
    let done = restore(&fx.home, &fx.id).unwrap_or_else(|e| panic!("원인을 치웠는데도 같은 id 의 복원이 거절됐다: {e}"));
    fx.assert_restored(done, "절대 링크 조상을 치운 뒤");
}
