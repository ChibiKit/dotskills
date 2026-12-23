// ds11c1r 계약 시험 2/3: GPT 98-D-PRE · 99-D-PRE2 의 남은 지적을 "부류의 성질"로 고정한다(5건). 반례 하나가 아니라 부류 전체를 도는 행렬·불변식이다.
//
// 1) `inner_link_matrix_every_node_every_target_is_refused_and_recoverable` — 백업 안쪽 링크 행렬(R6).
//    노드 3종(`blobs` 폴더 · blob 파일 `blobs/b0` · 최상위 `manifest.json`) × 대상 3종(홈 밖 · 홈 안 · 끊어진 링크) = 9셀을 한 시험이 모두 돈다(셀마다 새 가짜 홈).
//    홈 밖·홈 안 대상에는 노드와 같은 바이트·같은 이름 구성의 미끼를 둔다(링크를 따라가 읽어도 해시가 맞아 성공해 버리는 입력).
//    홈 안 대상은 유닉스에서 *상대* 심볼릭 링크로 만든다: 절대 경로 링크는 `cap-std` 가 홈 *밖*으로 보고 거절해 버리므로, 샌드박스 안에 머무는 링크(진짜 "홈 안")를 따라가는지는 상대 링크로만 가려진다.
//    (Windows 정션은 절대 경로뿐이라 절대 경로 정션을 쓴다.) 셀마다: 링크를 심은 직후 `tree`·`tree_links` 를 얼린다 → `restore` 는 `Err(restore-failed)` → 거절 직후 둘이 그대로
//    → 원인을 치운다(링크 삭제 → 원래 노드 복구, 미끼 삭제) → 같은 id 로 `restore` 성공 + `assert_restored` → 이어서 `restore-already-done`.
//    허용 예외(링크 이동 중 정상 등록된 `linkstage` 안의 링크는 거절하지 않는다)는 아래 시험 2 의 상태 S2 가 실행으로 고정한다.
// 2) `interrupted_link_states_all_resume_to_completion` — 중단 상태 규약(명세 R7a). 링크 하나가 `기록(staged 등록)` → `rename 으로 linkstage` → (다른 항목 처리) → `rename 으로 목적지에 되옮김` → `completed 기록` 의
//    길을 갈 때 어디서 멈춰도 저장된 상태(매니페스트 + 파일 시스템)는 아래 중 하나이고, 모두 사람 손 없이 같은 id 의 `restore` 로 끝난다(링크는 한 번만 복원되고 `staged` 항목이 링크 수보다 늘지 않으며 끝난 뒤 `linkstage` 는 없거나 비어 있다).
//      S1 등록됨, 링크는 원래 자리(`archive/j`) · S2 등록됨, 링크는 `linkstage/0` · S3 등록됨, 링크가 목적지 `area/j` 에 되돌아와 있고 그 항목은 아직 `active` · S0(대조) 등록 없이 `linkstage` 에 링크 → 거절, 치우면 완료.
//    S1·S2·S3 는 경로 순서 둘(`Default` · `ArchiveFirst`)에서 각각 만든다. S3 는 순서에 따라 모양이 다르다: `ArchiveFirst` 면 `archive` 항목은 이미 끝났고(`completed`),
//    `Default` 면 `archive` 항목이 아직 남아 있어 그 항목의 현재 모습(링크가 빠진 빈 폴더)이 apply 직후 모습(링크가 든 폴더)과 다르다 — 링크가 이미 되돌아왔다는 사실이 `staged` 기록으로만 설명되므로 구현이 이를 읽어야 한다.
// 3) `interrupted_link_states_do_not_double_register_on_further_failures` — S1·S3 에서 시작해 이동 실패를 두 번 더 겪어도 `staged` 가 링크 수를 넘지 않고, 방해를 풀면 같은 id 로 끝난다.
//    실패 주입은 `hold_link`(주입이 먹혔는지 스스로 확인함). 먹히지 않는 환경이면 `SKIP(cannot-inject-failure)`; 먹히는데 `Ok` 면 시험 실패다.
// 4) `interrupted_link_state_tolerance_requires_evidence` — 99-D-PRE2 4번. 등록된 링크의 출발지 누락은 "목적지 항목이 `active`/`completed` 이고 목적지에 지금 등록된 대상과 같은 링크가 실제로 있다"는 근거가 있을 때만 허용한다.
//    정상 S3·S4(Default 순서; S4 = 링크가 되돌아왔고 그 항목이 `completed`, 출발지 `archive` 는 아직 처리 전)에 변조 넷 — 목적지 링크를 다른 대상으로 교체 · 목적지 링크 삭제(세 위치에서 모두 사라짐) · `archive` 에 `extra.txt` 추가 ·
//    `archive` 에 빈 폴더 추가 — 을 한 줄씩 가하면 `restore-conflict` 로 거절하고 홈 전체 트리·`tree_links`·`manifest.json` 바이트가 그대로이며, 되돌리면 같은 id 로 완료된다.
//    (S4 에서 `d/b.txt` 를 고치는 변조는 두지 않았다: 명세 정본 3회차는 `completed` 경로를 비교하지 않는다 — 그 뒤의 변경은 사용자 몫이다.)
// 5) `interrupted_multi_link_states_resume_by_move_not_by_target` — 99-D-PRE2 5번. 링크 둘(`area/j1`·`area/j2`) × 상태 표 (S1,S1)·(S2,S1)·(S2,S2)·(S3,S2)·(S4,S2)·(S4,S3)·(S4,S4) × 경로 순서 둘 × 같은 대상 / 다른 대상 = 28 셀(`ArchiveFirst` 는 S4 를 가질 수 없어 6 셀 건너뜀).
//    중복의 기준은 대상 문자열이 아니라 같은 이동 건(등록 이름 하나)이다.
//    같은 대상 문자열의 두 링크를 "이미 등록됨"으로 합쳐 하나만 옮기는 구현은 `same_target` 셀에서 빨강이다(둘째 링크가 `archive/j2` 에 남은 채 `archive` 항목이 지워지며 사라지거나 `area/j2` 로 돌아오지 않는다).
//    후보 코드 읽기(`take_links`·`restore`): 후보는 `needed` 를 대상 글자의 다중 집합으로 세므로 합치지는 않는다 — 대신 아래 이유로 빨강이다.
// 상태를 만드는 법: 끝난 백업(`Fx::new_ordered`; 시험 5 는 `Fx::new_multi`)에서 홈 파일을 손으로 중간 상태로 옮기고 매니페스트의 `progress`·`completed`·`active`·`staged`(ds11c1 명세가 고정한 최상위 필드)만 `serde_json` 으로 바꿔 쓴다.
// `staged` 는 `{"0": "<링크 대상 글자>"}`: 링크 대상 글자는 매니페스트 `area/j` 항목의 `before.target`(구현이 쓴 글자 그대로)에서 얻는다.
//
// 후보(dt/ds11c1 ebb35c8)에서 읽기로 본 바(실행한 것이 아니다):
//  - 시험 1: 후보는 링크를 알아보지 않고 따라가 읽으므로 대상이 살아 있는 6셀(홈 밖·홈 안 × 노드 3종)은 복원이 성공해 버려 빨강이다. 끊어진 링크 3셀은 대상을 읽지 못해 `restore-failed` 로 거절되므로 우연히 초록이다.
//  - 시험 2: S1 은 완료는 하지만 `take_links` 가 `staged` 에 같은 대상을 한 번 더 적어(`"0"` 과 `"1"`) 기록이 링크 수를 넘으므로 빨강이다. S2 는 `linkstage/0` 을 기록대로 받아 완료하므로 초록으로 읽힌다.
//    S3(ArchiveFirst)는 `active` 항목의 현재 모습이 옛 상태와 같아 계속되지만 링크를 한 번 더 등록하므로 `staged` 가 늘어 빨강이다. S3(Default)는 아직 남은 `archive` 항목이 비교에서 달라(`partial` 이 빠진 링크를 `staged` 대기열 없이 보아 거절) `restore-conflict` 로 거절되어 빨강이다.
//    S0 는 `unexpected linkstage entry` 로 거절하고 항목을 원래 자리에 돌려놓으면 완료하므로 초록이다.
//  - 시험 3: 후보는 S1 의 첫 추가 실패에서 이미 `staged` 가 둘이 되어 빨강이다. S3(Default)는 추가 실패 단계에서 이미 `restore-conflict` 로 거절된다.
//  - 가장 까다로운 곳: S3(Default). 이 상태도 "어느 사이에서 멈춰도"에 드는 합법 상태라 구현이 받아야 하지만, 구현 과제가 서로 모순이라고 보고하면 이 한 상태가 완화 후보다.
//  - 시험 4: 후보는 `partial` 이 `linkstage` 에서 읽은 `pool` 만으로 빠진 링크를 허용하므로 목적지에 되돌아온 링크는 근거로 세지 못한다. 그래서 정상 S3·S4(Default)가 이미 `restore-conflict` 로 거절된다.
//    변조 단계의 거절은 우연히 맞지만 변조를 되돌린 뒤에도 거절되므로 "되돌렸는데도 거절" 로 빨강이다. 근거를 보지 않고 출발지 누락을 무조건 허용하는 구현은 변조 단계에서 `Ok` 가 돌아와 빨강이다.
//  - 시험 5: 후보는 (S1,S1)·(S2,S1) 에서 `needed`(대상 다중 집합)에서 이미 `linkstage` 에 있는 것만 빼므로 등록된 S1 링크를 다시 `take_links` 로 등록해 `staged` 가 셋 이상이 된다(빨강). (S3,S2)·(S4,S2)·(S4,S3) 은 되돌아온 링크가
//    `needed` 에 남아 다시 옮겨지고(`ArchiveFirst`) 또는 `Default` 의 출발지 `archive` 항목이 `partial` 에서 거절된다(빨강). 초록으로 읽히는 것은 (S2,S2) 뿐이다(등록과 `linkstage` 가 일치).
// 링크가 필요한 시험은 만들 수 없으면 `SKIP(...)` 를 출력하고 통과한다. 시험마다 빌드 출력 폴더 아래 고유 이름의 가짜 홈을 쓴다.
// 구현 과제는 이 파일을 고칠 수 없다.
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
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

// ---------------------------------------------------------------- 시험 1: 백업 안쪽 링크 행렬

/// `base` 아래에 있는 `link` 의 부모 폴더에서 `to` 로 가는 상대 경로(유닉스). 샌드박스(홈) 안에 머무는 심볼릭 링크를 만들려고 쓴다.
/// Windows 정션은 절대 경로뿐이라 `to` 를 그대로 돌려준다.
#[cfg(unix)]
fn relative_target(base: &Path, link: &Path, to: &Path) -> PathBuf {
    let up = link.parent().unwrap().strip_prefix(base).unwrap().components().count();
    let mut rel = PathBuf::new();
    for _ in 0..up {
        rel.push("..");
    }
    rel.join(to.strip_prefix(base).unwrap())
}

#[cfg(not(unix))]
fn relative_target(_base: &Path, _link: &Path, to: &Path) -> PathBuf {
    to.to_path_buf()
}

/// (셀 이름, 백업 폴더 기준 상대 경로, 폴더인가)
const NODES: [(&str, &str, bool); 3] = [("blobs-dir", "blobs", true), ("blob-file", "blobs/b0", false), ("manifest", "manifest.json", false)];
const TARGETS: [&str; 3] = ["outside", "inside", "dangling"];

#[test]
fn inner_link_matrix_every_node_every_target_is_refused_and_recoverable() {
    let mut problems: Vec<String> = Vec::new();
    let (mut ran, mut skipped) = (0usize, 0usize);
    for (nname, rel, is_dir) in NODES {
        for tname in TARGETS {
            let cell = format!("{nname} -> {tname}");
            let fx = Fx::new(&format!("c1r6-m-{nname}-{tname}"), false).unwrap();
            let node = fx.backup_dir().join(rel);
            // 미끼: 노드와 같은 바이트·같은 이름 구성. 홈 안 대상은 홈 아래에, 그 밖은 홈 밖에 둔다.
            let bait_root = if tname == "inside" { fx.home.join("decoy_bait") } else { fx.root.join("bait_outside") };
            std::fs::create_dir_all(&bait_root).unwrap();
            let bait_target = if is_dir {
                for entry in std::fs::read_dir(&node).unwrap() {
                    let entry = entry.unwrap();
                    std::fs::copy(entry.path(), bait_root.join(entry.file_name())).unwrap();
                }
                bait_root.clone()
            } else {
                let name = node.file_name().unwrap().to_owned();
                std::fs::copy(&node, bait_root.join(&name)).unwrap();
                bait_root.join(&name)
            };
            // 노드를 비켜 두고 그 자리에 링크를 심는다.
            let held = fx.root.join("held-node");
            std::fs::rename(&node, &held).unwrap();
            let link_target = if tname == "inside" { relative_target(&fx.home, &node, &bait_target) } else { bait_target.clone() };
            let made = if is_dir { dir_link(&node, &link_target) } else { file_link(&node, &link_target) };
            if !made {
                std::fs::rename(&held, &node).unwrap();
                let _ = std::fs::remove_dir_all(&bait_root);
                eprintln!("{SKIP_LINK} ({cell})");
                skipped += 1;
                continue;
            }
            if tname == "dangling" {
                std::fs::remove_dir_all(&bait_root).unwrap(); // 링크는 남고 대상이 사라진다
            }
            // ① 링크를 심은 직후를 얼린다.
            let frozen = tree(&fx.root, false);
            let frozen_links = tree_links(&fx.root);
            // ② 거절: 이탈 거절이든 링크 거절이든 코드는 `restore-failed` 하나다.
            match restore(&fx.home, &fx.id) {
                Ok(done) => {
                    problems.push(format!("[{cell}] 링크를 따라가고 복원이 성공했다(거절해야 한다): {done:?}"));
                    continue;
                }
                Err(e) => {
                    if e.code != "restore-failed" {
                        problems.push(format!("[{cell}] 오류 코드가 restore-failed 가 아니다: {e}"));
                    }
                }
            }
            // ③ 거절 직후: 전체 트리와 링크 대상 글자가 그대로(홈 밖·홈 안 미끼 포함).
            if tree(&fx.root, false) != frozen {
                problems.push(format!("[{cell}] 거절했는데 홈·홈 밖·백업 트리가 바뀌었다"));
            }
            if tree_links(&fx.root) != frozen_links {
                problems.push(format!("[{cell}] 거절했는데 링크가 가리키는 곳이 바뀌었다"));
            }
            // ④ 원인을 치운다: 링크 삭제 → 원래 노드 복구, 미끼 삭제.
            remove_link(&node);
            std::fs::rename(&held, &node).unwrap();
            if tname != "dangling" {
                std::fs::remove_dir_all(&bait_root).unwrap();
            }
            // ⑤ 같은 id 로 복원이 성공한다.
            match restore(&fx.home, &fx.id) {
                Ok(done) => {
                    fx.assert_restored(done, &cell);
                    // ⑥ 이어서 `restore-already-done`.
                    match restore(&fx.home, &fx.id) {
                        Err(e) if e.code == "restore-already-done" => {}
                        other => problems.push(format!("[{cell}] 두 번째 복원이 restore-already-done 이 아니다: {other:?}")),
                    }
                    ran += 1;
                }
                Err(e) => problems.push(format!("[{cell}] 원인을 치웠는데도 같은 id 의 복원이 거절됐다(거절이 백업을 소모했다): {e}")),
            }
        }
    }
    eprintln!("행렬: 실행한 셀 {ran}, 링크를 못 만들어 건너뛴 셀 {skipped}");
    assert!(problems.is_empty(), "{problems:#?}");
}

// ---------------------------------------------------------------- 시험 2·3: 중단 상태 규약

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum St {
    S1,
    S2,
    S3,
    /// 링크가 목적지에 되돌아와 있고 그 항목이 `completed` 에 든 뒤(남은 출발지 항목은 아직 처리 전). 시험 4·5 가 쓴다.
    S4,
}

fn manifest_path(fx: &Fx) -> PathBuf {
    fx.backup_dir().join("manifest.json")
}

fn read_manifest(fx: &Fx) -> Value {
    serde_json::from_slice(&std::fs::read(manifest_path(fx)).unwrap()).unwrap()
}

/// 진행 기록의 `staged` 항목 수(없으면 0).
fn staged_len(fx: &Fx) -> usize {
    read_manifest(fx).get("staged").and_then(Value::as_object).map_or(0, |m| m.len())
}

/// `linkstage` 직계 항목 수(없으면 0).
fn stage_count(fx: &Fx) -> usize {
    std::fs::read_dir(fx.stage()).map(|rd| rd.flatten().count()).unwrap_or(0)
}

/// 링크가 눈에 보이는 곳의 수: `archive/j` · `area/j` · `linkstage` 안.
fn link_places(fx: &Fx) -> usize {
    let here = |p: PathBuf| usize::from(std::fs::symlink_metadata(p).is_ok());
    here(fx.home.join("archive/j")) + here(fx.home.join("area/j")) + stage_count(fx)
}

/// 매니페스트 `rel` 항목의 옛 상태 링크 대상 글자(구현이 쓴 글자 그대로). 유닉스에서는 홈의 `source`(apply 가 링크를 옮겨 둔 자리)의 실제 링크와 같은지도 본다.
fn link_target_of(fx: &Fx, rel: &str, source: &str) -> String {
    let m = read_manifest(fx);
    let paths = m.get("paths").and_then(Value::as_array).expect("매니페스트 paths");
    let item = paths.iter().find(|p| p.get("rel").and_then(Value::as_str) == Some(rel)).unwrap_or_else(|| panic!("{rel} 항목"));
    let target = item.get("before").and_then(|b| b.get("target")).and_then(Value::as_str).expect("링크 대상 글자").to_owned();
    #[cfg(unix)]
    assert_eq!(std::fs::read_link(fx.home.join(source)).unwrap().to_str().unwrap(), target.as_str());
    #[cfg(not(unix))]
    let _ = source;
    target
}

/// 링크 하나짜리 고정물의 `area/j` 항목 링크 대상 글자.
fn link_target_text(fx: &Fx) -> String {
    link_target_of(fx, "area/j", "archive/j")
}

/// `linkstage` 를 만든다(유닉스는 0700).
fn make_stage(fx: &Fx) -> PathBuf {
    let stage = fx.stage();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        std::fs::DirBuilder::new().mode(0o700).create(&stage).unwrap();
    }
    #[cfg(not(unix))]
    std::fs::create_dir(&stage).unwrap();
    stage
}

/// 매니페스트의 진행 기록 필드만 바꿔 쓴다(다른 필드는 그대로).
fn write_progress_with(fx: &Fx, completed: &[&str], active: Value, staged: Value) {
    let mut m = read_manifest(fx);
    let map = m.as_object_mut().expect("매니페스트는 JSON 객체");
    map.insert("progress".to_owned(), json!(true));
    map.insert("completed".to_owned(), json!(completed));
    map.insert("active".to_owned(), active);
    map.insert("staged".to_owned(), staged);
    std::fs::write(manifest_path(fx), serde_json::to_vec(&m).unwrap()).unwrap();
}

/// 링크 하나짜리: `staged` 는 `{"0": target}`.
fn write_progress(fx: &Fx, completed: &[&str], active: Value, target: &str) {
    write_progress_with(fx, completed, active, json!({ "0": target }));
}

/// apply 직후 상태(`Fx::new_ordered`)에서 링크 하나의 길 위 한 지점으로 옮긴다.
/// S1: 등록만 됨(링크는 `archive/j`). S2: `linkstage/0` 로 옮겨짐. S3: 목적지 `area/j` 로 되옮겨짐 + 그 항목은 `active`
/// (`d/b.txt` 는 이미 옛 상태로 돌아왔고 `completed`; `ArchiveFirst` 면 `archive` 도 이미 지워져 `completed`).
/// S4: S3 와 같되 `area/j` 항목이 `completed` 에 들고 `active` 는 없다(`Default` 면 출발지 `archive` 항목이 아직 처리 전).
fn set_state(fx: &Fx, st: St, order: Order) {
    let target = link_target_text(fx);
    let src = fx.home.join("archive/j");
    let dest = fx.home.join("area/j");
    let mut completed: Vec<&str> = Vec::new();
    let mut active = Value::Null;
    if st != St::S1 {
        let stage = make_stage(fx);
        std::fs::rename(&src, stage.join("0")).unwrap();
        if st == St::S3 || st == St::S4 {
            std::fs::rename(stage.join("0"), &dest).unwrap();
            write_text(&fx.home.join("d/b.txt"), "옛 b\n");
            completed.push("d/b.txt");
            if order == Order::ArchiveFirst {
                std::fs::remove_dir(fx.home.join("archive")).unwrap();
                completed.push("archive");
            }
            if st == St::S3 {
                active = json!("area/j");
            } else {
                completed.push("area/j");
            }
        }
    }
    write_progress(fx, &completed, active, &target);
}

/// 끝난 복원이 규약대로인지 본다. 어긋난 것을 모아 돌려준다(패닉하지 않아 다른 상태의 결과도 함께 보인다).
fn finish_problems(fx: &Fx, done: Vec<String>, label: &str) -> Vec<String> {
    let mut p = Vec::new();
    if done != fx.expected {
        p.push(format!("[{label}] 반환 목록이 다르다: {done:?}"));
    }
    if tree(&fx.home, true) != fx.pre {
        p.push(format!("[{label}] 복원한 트리가 apply 앞과 같지 않다"));
    }
    let links: Vec<String> = tree_links_skip(&fx.home, true).keys().cloned().collect();
    if links != strs(&["area/j"]) {
        p.push(format!("[{label}] 복원한 홈의 링크가 area/j 하나여야 한다: {links:?}"));
    }
    match std::fs::read(fx.root.join("tgt/keep.txt")) {
        Ok(bytes) if bytes == "링크 대상 안\n".as_bytes() => {}
        other => p.push(format!("[{label}] 링크 대상 안이 바뀌었다: {other:?}")),
    }
    match restore(&fx.home, &fx.id) {
        Err(e) if e.code == "restore-already-done" => {}
        other => p.push(format!("[{label}] 두 번째 복원이 restore-already-done 이 아니다: {other:?}")),
    }
    let left = stage_count(fx);
    if left != 0 {
        p.push(format!("[{label}] 끝난 뒤 linkstage 에 항목 {left}개가 남았다"));
    }
    let staged = staged_len(fx);
    if staged > 1 {
        p.push(format!("[{label}] staged 항목이 {staged}개로 링크 수(1)보다 늘었다"));
    }
    p
}

#[test]
fn interrupted_link_states_all_resume_to_completion() {
    let mut problems: Vec<String> = Vec::new();
    for order in [Order::Default, Order::ArchiveFirst] {
        for st in [St::S1, St::S2, St::S3] {
            let label = format!("{st:?}/{order:?}");
            let Some(fx) = Fx::new_ordered(&format!("c1r6-int-{st:?}-{order:?}"), true, order) else {
                eprintln!("{SKIP_LINK}");
                return;
            };
            set_state(&fx, st, order);
            match restore(&fx.home, &fx.id) {
                Ok(done) => problems.extend(finish_problems(&fx, done, &label)),
                Err(e) => problems.push(format!("[{label}] 사람 손 없이 같은 id 의 restore 로 끝나야 하는 상태가 거절됐다: {e}")),
            }
        }
    }
    // S0(대조, 규약 밖): 등록 없이 `linkstage` 에 링크가 있다 → 거절(restore-failed), 전체 트리 불변. 그 항목을 치우면(원래 자리로) 같은 id 로 완료한다.
    {
        let label = "S0";
        let Some(fx) = Fx::new("c1r6-int-S0", true) else {
            eprintln!("{SKIP_LINK}");
            return;
        };
        let stage = make_stage(&fx);
        std::fs::rename(fx.home.join("archive/j"), stage.join("0")).unwrap();
        let frozen = tree(&fx.root, false);
        let frozen_links = tree_links(&fx.root);
        match restore(&fx.home, &fx.id) {
            Ok(done) => problems.push(format!("[{label}] 등록 없는 linkstage 링크가 있는데 복원이 성공했다: {done:?}")),
            Err(e) => {
                if e.code != "restore-failed" {
                    problems.push(format!("[{label}] 오류 코드가 restore-failed 가 아니다: {e}"));
                }
                if tree(&fx.root, false) != frozen || tree_links(&fx.root) != frozen_links {
                    problems.push(format!("[{label}] 거절했는데 전체 트리가 바뀌었다"));
                }
                std::fs::rename(stage.join("0"), fx.home.join("archive/j")).unwrap();
                match restore(&fx.home, &fx.id) {
                    Ok(done) => problems.extend(finish_problems(&fx, done, label)),
                    Err(e) => problems.push(format!("[{label}] 항목을 치웠는데도 같은 id 의 복원이 거절됐다: {e}")),
                }
            }
        }
    }
    assert!(problems.is_empty(), "{problems:#?}");
}

#[test]
fn interrupted_link_states_do_not_double_register_on_further_failures() {
    // S1(링크는 원래 자리): 링크가 든 `archive/j` 를 붙잡는다 — 링크를 옮기든 `archive` 를 지우든 구현은 막힌다.
    // S3(링크가 목적지에 되돌아옴, `Default` 순서라 `archive` 항목이 남아 있음): 남은 `archive` 를 붙잡는다 — 그 항목을 지우려면 구현은 막힌다.
    let cases: [(St, Order); 3] = [(St::S1, Order::Default), (St::S1, Order::ArchiveFirst), (St::S3, Order::Default)];
    let mut problems: Vec<String> = Vec::new();
    for (st, order) in cases {
        let label = format!("{st:?}/{order:?}");
        let Some(fx) = Fx::new_ordered(&format!("c1r6-further-{st:?}-{order:?}"), true, order) else {
            eprintln!("{SKIP_LINK}");
            return;
        };
        set_state(&fx, st, order);
        let blocked = match st {
            St::S1 => fx.home.join("archive/j"),
            _ => fx.home.join("archive"),
        };
        let Some(hold) = hold_link(&blocked) else {
            eprintln!("{SKIP_INJECT} ({label})");
            continue;
        };
        for attempt in 1..=2 {
            let e = expect_injected_failure(restore(&fx.home, &fx.id), &format!("[{label}] 추가 실패 {attempt}"));
            if !e.code.starts_with("restore-") {
                problems.push(format!("[{label}] 추가 실패 {attempt}: 복원 오류 코드가 아니다: {e}"));
            }
            let staged = staged_len(&fx);
            if staged > 1 {
                problems.push(format!("[{label}] 추가 실패 {attempt} 뒤 staged 가 {staged}개로 늘었다(링크는 하나)"));
            }
            if link_places(&fx) == 0 {
                problems.push(format!("[{label}] 추가 실패 {attempt} 뒤 링크가 사라졌다"));
            }
            if std::fs::read(fx.root.join("tgt/keep.txt")).ok().as_deref() != Some("링크 대상 안\n".as_bytes()) {
                problems.push(format!("[{label}] 추가 실패 {attempt} 뒤 링크 대상 안이 바뀌었다"));
            }
        }
        // 방해를 풀고 같은 id 로 다시: 끝나야 하고 링크는 한 번만 복원된다.
        drop(hold);
        match restore(&fx.home, &fx.id) {
            Ok(done) => problems.extend(finish_problems(&fx, done, &label)),
            Err(e) => problems.push(format!("[{label}] 방해를 푼 뒤 같은 id 의 복원이 거절됐다: {e}")),
        }
    }
    assert!(problems.is_empty(), "{problems:#?}");
}

// ---------------------------------------------------------------- 시험 4: 중단 상태 허용은 근거가 있는 누락만

/// S3·S4 에서 가하는 변조. 어느 것도 "목적지에 지금 등록된 대상과 같은 링크가 실제로 있다"는 근거를 지키지 못한다.
#[derive(Debug, Clone, Copy)]
enum Tamper {
    /// 목적지 링크를 다른 대상(존재하는 다른 폴더)을 가리키는 링크로 교체한다(대상 변조).
    Retarget,
    /// 목적지 링크를 지운다(출발지 · `linkstage` · 목적지 세 곳 모두에서 사라진다).
    Delete,
    /// 출발지 폴더 `archive` 에 파일 `extra.txt` 를 더한다(무관한 변경).
    ExtraFile,
    /// 출발지 폴더 `archive` 에 빈 하위 폴더 `sub` 를 더한다(무관한 변경의 다른 철자).
    ExtraDir,
}

#[test]
fn interrupted_link_state_tolerance_requires_evidence() {
    // 명세 R7a 정정: 등록(`staged`)된 링크의 출발지 누락은, 그 링크의 목적지 항목이 `active` 또는 `completed` 이고 목적지에 지금 등록된 대상과 같은 링크가 실제로 있을 때만 허용한다.
    // 정상 S3·S4(1 링크, Default 순서 — 출발지 `archive` 항목이 아직 남아 있다)를 만든 뒤 변조를 한 줄씩 가하면 `restore` 는 `restore-conflict`(명세 정본: apply 가 남긴 상태와 지금이 다름)로 거절하고
    // 홈 전체 트리·`tree_links`·`manifest.json` 바이트가 거절 전후 같다(쓰기 전 거절). 변조를 되돌리면 같은 id 로 완료된다.
    // 참고: 명세 정본(3회차)은 이미 `completed` 에 든 경로를 비교하지 않는다(그 뒤의 변경은 사용자 몫이다). 그래서 S4 에서 `d/b.txt`(이미 `completed`)를 고치는 변조는 두지 않았고,
    // 아직 처리 전인 출발지 `archive` 에 대한 무관한 변경 둘(파일 · 폴더)로 대신했다.
    let mut problems: Vec<String> = Vec::new();
    for st in [St::S3, St::S4] {
        for tamper in [Tamper::Retarget, Tamper::Delete, Tamper::ExtraFile, Tamper::ExtraDir] {
            let label = format!("{st:?}+{tamper:?}");
            let Some(fx) = Fx::new_ordered(&format!("c1r6-evid-{st:?}-{tamper:?}"), true, Order::Default) else {
                eprintln!("{SKIP_LINK}");
                return;
            };
            set_state(&fx, st, Order::Default);
            let dest = fx.home.join("area/j");
            let original = fx.root.join("tgt");
            let extra = fx.home.join("archive/extra.txt");
            let sub = fx.home.join("archive/sub");
            match tamper {
                Tamper::Retarget => {
                    let other = fx.root.join("tgt_other");
                    write_text(&other.join("keep.txt"), "다른 폴더\n");
                    remove_link(&dest);
                    if !dir_link(&dest, &other) {
                        eprintln!("{SKIP_LINK} ({label})");
                        continue;
                    }
                }
                Tamper::Delete => remove_link(&dest),
                Tamper::ExtraFile => write_text(&extra, "끼어든 파일\n"),
                Tamper::ExtraDir => std::fs::create_dir(&sub).unwrap(),
            }
            let frozen = tree(&fx.root, false);
            let frozen_links = tree_links(&fx.root);
            let frozen_manifest = std::fs::read(manifest_path(&fx)).unwrap();
            match restore(&fx.home, &fx.id) {
                Ok(done) => {
                    problems.push(format!("[{label}] 근거 없는 누락을 허용하고 복원이 성공했다(거절해야 한다): {done:?}"));
                    continue;
                }
                Err(e) => {
                    if e.code != "restore-conflict" {
                        problems.push(format!("[{label}] 오류 코드가 restore-conflict 가 아니다: {e}"));
                    }
                }
            }
            if tree(&fx.root, false) != frozen {
                problems.push(format!("[{label}] 거절했는데 홈·홈 밖·백업 트리가 바뀌었다(쓰기 전에 거절해야 한다)"));
            }
            if tree_links(&fx.root) != frozen_links {
                problems.push(format!("[{label}] 거절했는데 링크가 가리키는 곳이 바뀌었다"));
            }
            if std::fs::read(manifest_path(&fx)).ok().as_deref() != Some(frozen_manifest.as_slice()) {
                problems.push(format!("[{label}] 거절했는데 manifest.json 바이트가 바뀌었다"));
            }
            // 변조를 되돌린다.
            match tamper {
                Tamper::Retarget => {
                    remove_link(&dest);
                    let _ = dir_link(&dest, &original);
                }
                Tamper::Delete => {
                    let _ = dir_link(&dest, &original);
                }
                Tamper::ExtraFile => std::fs::remove_file(&extra).unwrap(),
                Tamper::ExtraDir => std::fs::remove_dir(&sub).unwrap(),
            }
            match restore(&fx.home, &fx.id) {
                Ok(done) => problems.extend(finish_problems(&fx, done, &label)),
                Err(e) => problems.push(format!("[{label}] 변조를 되돌렸는데도 같은 id 의 복원이 거절됐다(거절이 백업을 소모했다): {e}")),
            }
        }
    }
    assert!(problems.is_empty(), "{problems:#?}");
}

// ---------------------------------------------------------------- 시험 5: 복수 링크 × 중단 상태 표

/// 링크 둘의 상태 조합(링크1, 링크2). 링크1 이 링크2 보다 늘 앞서거나 같은 길 위에 있다(복원은 항목을 경로 순서로 처리한다).
const COMBOS: [(St, St); 7] = [
    (St::S1, St::S1),
    (St::S2, St::S1),
    (St::S2, St::S2),
    (St::S3, St::S2),
    (St::S4, St::S2),
    (St::S4, St::S3),
    (St::S4, St::S4),
];

/// S4 는 "남은 출발지 항목이 아직 처리 전" 이어야 한다. `ArchiveFirst` 는 출발지 `archive` 를 링크 항목들보다 먼저 처리하므로 S4 를 가질 수 없다.
fn order_allows(order: Order, a: St, b: St) -> bool {
    order == Order::Default || (a != St::S4 && b != St::S4)
}

/// 링크 둘의 apply 직후 상태(`Fx::new_multi`)를 `a`(링크1)·`b`(링크2) 상태로 옮긴다. `staged` 는 링크마다 이름 하나: `{"0": T1, "1": T2}`(S2 면 그 이름의 링크가 `linkstage` 에 있다).
/// S3·S4 가 하나라도 있으면 `d/b.txt` 는 이미 옛 상태로 돌아와 `completed` 이고, `ArchiveFirst` 면 `archive` 도 이미 지워져 `completed` 다.
fn set_multi_state(fx: &Fx, order: Order, a: St, b: St) {
    let t1 = link_target_of(fx, "area/j1", "archive/j1");
    let t2 = link_target_of(fx, "area/j2", "archive/j2");
    let beyond = |s: St| matches!(s, St::S3 | St::S4);
    if a != St::S1 || b != St::S1 {
        let _ = make_stage(fx);
    }
    for (n, st) in [(1usize, a), (2usize, b)] {
        if st == St::S1 {
            continue;
        }
        let slot = fx.stage().join((n - 1).to_string());
        std::fs::rename(fx.home.join(format!("archive/j{n}")), &slot).unwrap();
        if beyond(st) {
            std::fs::rename(&slot, fx.home.join(format!("area/j{n}"))).unwrap();
        }
    }
    let mut completed: Vec<&str> = Vec::new();
    let mut active = Value::Null;
    if beyond(a) {
        write_text(&fx.home.join("d/b.txt"), "옛 b\n");
        completed.push("d/b.txt");
        if order == Order::ArchiveFirst {
            std::fs::remove_dir(fx.home.join("archive")).unwrap();
            completed.push("archive");
        }
    }
    for (rel, st) in [("area/j1", a), ("area/j2", b)] {
        match st {
            St::S3 => active = json!(rel),
            St::S4 => completed.push(rel),
            _ => {}
        }
    }
    write_progress_with(fx, &completed, active, json!({ "0": t1, "1": t2 }));
}

/// 복수 링크 고정물의 끝난 복원이 규약대로인지 본다(패닉하지 않고 어긋난 것을 모아 돌려준다).
fn multi_finish_problems(fx: &Fx, done: Vec<String>, label: &str, same_target: bool) -> Vec<String> {
    let mut p = Vec::new();
    if done != fx.expected {
        p.push(format!("[{label}] 반환 목록이 다르다: {done:?}"));
    }
    if tree(&fx.home, true) != fx.pre {
        p.push(format!("[{label}] 복원한 트리가 apply 앞과 같지 않다"));
    }
    let links: Vec<String> = tree_links_skip(&fx.home, true).keys().cloned().collect();
    if links != strs(&["area/j1", "area/j2"]) {
        p.push(format!("[{label}] 복원한 홈의 링크가 area/j1·area/j2 둘이어야 한다: {links:?}"));
    }
    // 두 링크가 각각 원래 대상으로 이어지는지 링크를 지나 읽어 본다(같은 대상이든 다른 대상이든).
    let second = if same_target { "링크 대상 안\n" } else { "링크 대상 둘째 안\n" };
    for (rel, want) in [("area/j1", "링크 대상 안\n"), ("area/j2", second)] {
        match std::fs::read(fx.home.join(rel).join("keep.txt")) {
            Ok(bytes) if bytes == want.as_bytes() => {}
            other => p.push(format!("[{label}] {rel} 링크가 원래 대상으로 이어지지 않는다: {other:?}")),
        }
    }
    let mut keeps = vec![("tgt/keep.txt", "링크 대상 안\n")];
    if !same_target {
        keeps.push(("tgt2/keep.txt", "링크 대상 둘째 안\n"));
    }
    for (rel, want) in keeps {
        match std::fs::read(fx.root.join(rel)) {
            Ok(bytes) if bytes == want.as_bytes() => {}
            other => p.push(format!("[{label}] 링크 대상 안 {rel} 이 바뀌었다: {other:?}")),
        }
    }
    match restore(&fx.home, &fx.id) {
        Err(e) if e.code == "restore-already-done" => {}
        other => p.push(format!("[{label}] 두 번째 복원이 restore-already-done 이 아니다: {other:?}")),
    }
    let left = stage_count(fx);
    if left != 0 {
        p.push(format!("[{label}] 끝난 뒤 linkstage 에 항목 {left}개가 남았다"));
    }
    let staged = staged_len(fx);
    if staged > 2 {
        p.push(format!("[{label}] staged 항목이 {staged}개로 링크 수(2)보다 늘었다"));
    }
    p
}

#[test]
fn interrupted_multi_link_states_resume_by_move_not_by_target() {
    // 링크 둘(`area/j1`·`area/j2`)이 각자 길을 간다: S1(등록·출발지에 그대로) · S2(등록·`linkstage/<이름>`) · S3(등록·목적지에 되돌아옴·그 항목 `active`) · S4(S3 와 같되 그 항목 `completed`, 남은 출발지 항목은 아직 처리 전).
    // 조합 표 (링크1, 링크2) = COMBOS 일곱 개 × 경로 순서 둘(`Default` · `ArchiveFirst`) × 같은 대상 / 다른 대상 = 28 셀. `ArchiveFirst` 는 S4 를 가질 수 없어(`order_allows`) 그 6 셀을 건너뛰고 건너뛴 수를 출력한다.
    // 각 셀: 상태를 만든 뒤 `restore` 가 끝나고(두 링크 모두 원래 대상으로 한 번씩) `restore-already-done`, `staged` 항목 수 ≤ 2, `linkstage` 비거나 없음.
    // 중복의 기준은 대상 문자열이 아니라 같은 이동 건(등록 이름 하나)이다. 같은 대상 문자열의 서로 다른 두 링크를 "이미 등록됨"으로 합쳐 하나만 옮기는 구현은 `same_target` 셀의
    // (S1,S1)·(S2,S1) 에서 둘째 링크가 `archive/j2` 에 남은 채 `archive` 항목을 지울 때 사라지거나 `area/j2` 로 돌아오지 않아 반환 목록·트리·링크 읽기에서 빨강이다.
    let mut problems: Vec<String> = Vec::new();
    let (mut ran, mut skipped) = (0usize, 0usize);
    for order in [Order::Default, Order::ArchiveFirst] {
        for same_target in [true, false] {
            for (a, b) in COMBOS {
                if !order_allows(order, a, b) {
                    skipped += 1;
                    continue;
                }
                let label = format!("{order:?}/same_target={same_target}/({a:?},{b:?})");
                let kind = if same_target { "same" } else { "diff" };
                let Some(fx) = Fx::new_multi(&format!("c1r6-multi-{order:?}-{kind}-{a:?}{b:?}"), order, same_target) else {
                    eprintln!("{SKIP_LINK}");
                    return;
                };
                set_multi_state(&fx, order, a, b);
                match restore(&fx.home, &fx.id) {
                    Ok(done) => problems.extend(multi_finish_problems(&fx, done, &label, same_target)),
                    Err(e) => problems.push(format!("[{label}] 사람 손 없이 같은 id 의 restore 로 끝나야 하는 상태가 거절됐다: {e}")),
                }
                ran += 1;
            }
        }
    }
    eprintln!("복수 링크 표: 실행한 셀 {ran}, 순서가 허용하지 않아 건너뛴 셀 {skipped}");
    assert!(problems.is_empty(), "{problems:#?}");
}
