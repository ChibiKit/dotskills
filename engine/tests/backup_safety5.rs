// ds11c1r 계약 시험 1/3: 백업·복원 파일 작업을 cap-std(`Dir` 핸들) 위로 다시 얹은 구현이 지켜야 하는 동작 9건.
// (공용 도구는 `backup_common/mod.rs` 로 옮겼다. 동작은 그대로이고, 링크 이동 실패 주입 `hold_link` 가 주입이 정말 먹혔는지 스스로 확인한다.)
// 맞는 구현이 초록인 근거(지휘가 후보에 작은 패치를 얹어 실행으로 증명한다):
//  1·2) 무작위 이름의 임시 파일을 같은 디렉터리 핸들(cap-tempfile) 안에서 만들고 `replace` 로 게시하므로, `manifest.json.tmp` 자리의 링크(방해물)를 읽지도 쓰지도 따라가지도 않는다: 홈 밖 파일은 그대로고 복원·`finish` 는 성공한다.
//  3) `staged` 기록을 `rename` 이 성공한 뒤에만 쓰면 실패한 이동은 기록을 늘리지 않아, 방해를 치운 재시도가 기록과 링크 수를 맞춰 끝난다.
//  7) 임시 파일은 만든 직후 0600 으로 좁힌 뒤에 게시하므로 umask 와 무관하게 `manifest.json` 이 0600 이다(유닉스).
//  8) `inner_link_pointing_inside_the_home_is_refused`: 백업 안쪽 링크(`blobs` 폴더·blob 파일)가 홈 *안*을 가리켜도 링크를 따라가지 않고 거절한다(R6).
//     홈 안이라 `cap-std` 의 이탈 거절이 걸리지 않으므로, 링크 노드를 직접 알아보고 거절하는 구현만 초록이다.
//     후보(ebb35c8)는 링크를 따라가 읽고 해시만 확인하므로 빨강이다(복원이 성공해 버린다). 이 시험의 일반형(노드 3종 × 대상 3종)은 `backup_safety6` 의 행렬이 돈다.
//  9) `link_record_write_failure_after_the_move_retries_cleanly`: 링크를 `linkstage` 로 옮기는 단계의 진행 기록 쓰기가 실패해도(백업 폴더 쓰기 불가, 유닉스) 같은 id 재시도가 끝나고 링크는 한 번만 등록된다(I3).
//     기록을 이동 *앞*에 쓰는 구현은 쓰기 실패가 이동 앞에서 일어나 링크가 홈에 남는다: 중복 등록 없이 재시도하면 초록이다(후보 `take_links` 가 이 순서이고 이 시험은 초록이다; 중복 등록 결함은 위 3 이 잡는다).
//     기록을 이동 *뒤*에 쓰는 구현(R7)은 이동이 성공한 채 기록이 실패해 "링크는 `linkstage` 에 있는데 기록에 없다" 상태가 된다:
//     이 상태를 재시도가 이어받지 못하고 `unexpected linkstage entry` 로 영구 거절하면 빨강이다. 순서는 구현 자유이고 어느 쪽이든 끝나야 한다.
// 예상 밖 성공은 건너뜀이 아니라 실패다(GPT 98-D-PRE): 3·9 는 `hold_link` 가 `None`(이 환경은 이동 실패를 주입할 수 없음)이면 복원을 부르기 전에 `SKIP(cannot-inject-failure)` 를 찍고 통과하지만,
// `Some` 을 받은 뒤에 `restore` 가 `Ok` 면 시험 실패(`expect_injected_failure`)다.
// 후보(dt/ds11c1 ebb35c8)에서 읽기로 본 바(실행한 것이 아니다): 1~5·8 이 빨강이고 6(대조군)과 9 는 초록이어야 한다(7 은 새 구현의 권한 순서를 지키는지 본다).
//  3 은 후보가 `staged` 를 `rename` 앞에 쓰므로 실패 둘이 지난 뒤 기록이 한 대상에 둘이 되어 `invalid linkstage record` 로 거절된다 → 빨강. 이번 판의 실패 직후 단언(링크가 홈에 있음 · 홈 트리·링크 대상 글자가 시도 전과 같음)은 후보에서도 통과한다.
// 링크가 필요한 시험은 만들 수 없으면 `SKIP(...)` 를 출력하고 통과한다. 시험마다 빌드 출력 폴더 아래 고유 이름의 가짜 홈을 쓴다.
// 구현 과제는 이 파일을 고칠 수 없다.
#![allow(non_snake_case)]
#![allow(dead_code)]
#![allow(unused_imports)]
mod apply_common;
mod backup_common;
mod common;

use apply_common::{code, err, tree, write_text, Ax, Tree};
use backup_common::*;
use common::sandbox;
use dotskills::backup::{backups_dir, restore, snapshot};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

/// 홈 트리와 링크 대상 글자(`.dotskills` 제외): 실패한 시도가 홈을 바꾸지 않았는지 보는 지문.
fn home_fingerprint(home: &Path) -> (Tree, BTreeMap<String, String>) {
    (tree(home, true), tree_links_skip(home, true))
}

// ---------------------------------------------------------------- Claude 5차 P2-2: 임시 매니페스트 자리의 링크

#[test]
fn manifest_tmp_link_not_followed_by_restore() {
    // ds11c1r 정정: 임시 매니페스트는 cap-tempfile 무작위 이름이므로 `manifest.json.tmp` 라는 이름은 구현이 읽지도 쓰지도 따라가지도 않는다.
    // 백업 폴더의 그 이름 자리가 홈 밖 파일로 가는 링크여도 복원은 막히지 않고(반드시 성공) 홈 밖 파일은 한 바이트도 바뀌지 않으며(핵심),
    // 링크 자체도 그대로 남는다(P-2: 심볼릭 링크, 가리키는 곳 불변).
    let fx = Fx::new("c1r-tmplink-restore", false).unwrap();
    let (outside, bytes) = victim(&fx.root);
    let tmp = fx.backup_dir().join("manifest.json.tmp");
    if !file_link(&tmp, &outside) {
        eprintln!("{SKIP_LINK}");
        return;
    }
    let done = restore(&fx.home, &fx.id).unwrap_or_else(|e| panic!("링크 방해물에 막혔다: {e}"));
    assert_eq!(std::fs::read(&outside).unwrap(), bytes, "홈 밖 파일이 바뀌었다(링크를 따라가 썼다)");
    fx.assert_restored(done, "방해물을 건드리지 않은 복원");
    assert!(std::fs::symlink_metadata(&tmp).is_ok_and(|m| m.file_type().is_symlink()), "방해물 링크는 링크로 남아 있어야 한다");
    assert_eq!(std::fs::read_link(&tmp).unwrap(), outside, "방해물 링크가 가리키는 곳이 바뀌면 안 된다");
    assert_eq!(restore(&fx.home, &fx.id).unwrap_err().code, "restore-already-done");
    assert_eq!(std::fs::read(&outside).unwrap(), bytes, "복원이 끝난 뒤에도 홈 밖 파일은 그대로");
}

#[test]
fn manifest_tmp_link_not_followed_by_finish() {
    // 같은 일을 `snapshot` 직후 `finish` 앞에서. `finish` 는 최종 매니페스트를 무작위 이름의 임시 파일(cap-tempfile)로 쓰고 `replace` 하므로
    // `manifest.json.tmp` 자리의 링크(방해물)를 건드리지 않고 반드시 성공한다.
    let root = sandbox("c1r-tmplink-finish");
    let home = root.join("home");
    write_text(&home.join("a.txt"), "옛 a\n");
    let snap = snapshot(&home, &[home.join("a.txt")]).unwrap();
    let id = snap.id().to_owned();
    let (outside, bytes) = victim(&root);
    let tmp = backups_dir(&home).join(&id).join("manifest.json.tmp");
    if !file_link(&tmp, &outside) {
        eprintln!("{SKIP_LINK}");
        return;
    }
    write_text(&home.join("a.txt"), "새 a\n");
    let found = snap.finish().unwrap_or_else(|e| panic!("링크 방해물에 막혔다: {e}"));
    assert_eq!(std::fs::read(&outside).unwrap(), bytes, "홈 밖 파일이 바뀌었다(링크를 따라가 썼다)");
    assert_eq!(found, Some(id.clone()));
    assert!(std::fs::symlink_metadata(&tmp).is_ok_and(|m| m.file_type().is_symlink()), "방해물 링크는 링크로 남아 있어야 한다");
    assert_eq!(std::fs::read_link(&tmp).unwrap(), outside, "방해물 링크가 가리키는 곳이 바뀌면 안 된다");
    assert_eq!(restore(&home, &id).unwrap(), strs(&["a.txt"]));
    assert_eq!(std::fs::read(home.join("a.txt")).unwrap(), "옛 a\n".as_bytes());
    assert_eq!(std::fs::read(&outside).unwrap(), bytes, "끝난 뒤에도 홈 밖 파일은 그대로");
}

// ---------------------------------------------------------------- Claude 5차 P2-1: 재시도가 링크를 중복 등록하지 않는다

#[test]
fn link_move_retry_registers_each_link_once() {
    // 옛 상태에 폴더 링크가 있는 경로(`archive/j` → 옛 `area/j`)를 복원할 때, 복원은 그 링크를 `<백업>/linkstage` 로 옮겨 두었다가 되돌린다.
    // 옮기는 단계가 실패하면 진행 기록의 `staged` 에 링크를 이미 적어 둔 구현은, 같은 링크를 다시 옮기려는 재시도마다 기록을 한 줄씩 더해
    // 방해를 치운 뒤에도 `restore-failed: invalid linkstage record` 로 영구 거절한다. 기록은 사실(옮김) 뒤에 써야 한다.
    // 주입이 지원되지 않는 환경이면 복원을 부르기 전에 건너뛴다. 주입이 지원되는데 복원이 성공하면 시험 실패다(예상 밖 성공).
    let Some(fx) = Fx::new("c1r-linkmove-retry", true) else {
        eprintln!("{SKIP_LINK}");
        return;
    };
    let moved = fx.home.join("archive/j");
    let Some(hold) = hold_link(&moved) else {
        eprintln!("{SKIP_INJECT}");
        return;
    };
    let before = home_fingerprint(&fx.home);
    // 실패 1, 2: 링크는 옮겨지지 않고 홈에 그대로 있다(크래시로 중단된 것과 같은 상태). 매번 다시 시도한다.
    for attempt in 1..=2 {
        let e = expect_injected_failure(restore(&fx.home, &fx.id), &format!("실패 {attempt}"));
        assert_eq!(e.code, "restore-failed", "실패 {attempt}: {e}");
        assert!(
            std::fs::symlink_metadata(&moved).is_ok_and(|m| m.file_type().is_symlink() || m.is_dir()),
            "실패 {attempt}: 링크가 홈에 있어야 한다"
        );
        // 실패한 시도는 홈을 바꾸지 않는다(`.dotskills` 안의 진행 기록 갱신은 제외): 트리도, 링크가 가리키는 곳도 시도 전과 같다.
        let now = home_fingerprint(&fx.home);
        assert_eq!(now.0, before.0, "실패 {attempt}: 홈 트리가 시도 전과 같아야 한다");
        assert_eq!(now.1, before.1, "실패 {attempt}: 링크가 가리키는 곳이 시도 전과 같아야 한다");
    }
    // 방해를 치우고 같은 id 로 다시: 성공해야 한다.
    drop(hold);
    let done = restore(&fx.home, &fx.id).unwrap_or_else(|e| panic!("방해를 치운 뒤 재시도가 거절됐다: {e}"));
    fx.assert_restored(done, "재시도");
    assert_eq!(restore(&fx.home, &fx.id).unwrap_err().code, "restore-already-done");
}

// ---------------------------------------------------------------- 백업 안쪽은 신뢰하지 않는 입력이다 (R6)

#[test]
fn inner_blobs_dir_link_is_refused() {
    // 끝난 백업의 `blobs` 폴더를 지우고, 같은 이름·같은 바이트의 파일을 가진 홈 밖 폴더로 가는 링크로 바꾼다.
    // 바이트가 같아도 링크를 따라 읽으면 안 된다: `restore-failed`, 홈·홈 밖·백업은 불변.
    let fx = Fx::new("c1r-blobslink", false).unwrap();
    let blobs = fx.backup_dir().join("blobs");
    let copy = fx.root.join("outside/blobs-copy");
    std::fs::create_dir_all(&copy).unwrap();
    let mut names = Vec::new();
    for entry in std::fs::read_dir(&blobs).unwrap() {
        let entry = entry.unwrap();
        std::fs::copy(entry.path(), copy.join(entry.file_name())).unwrap();
        names.push(entry.file_name());
    }
    assert!(!names.is_empty(), "고정물에 blob 이 있어야 한다");
    std::fs::remove_dir_all(&blobs).unwrap();
    if !dir_link(&blobs, &copy) {
        eprintln!("{SKIP_LINK}");
        return;
    }
    let frozen = tree(&fx.root, false);
    let e = restore(&fx.home, &fx.id).unwrap_err();
    assert_eq!(e.code, "restore-failed", "{e}");
    assert_eq!(tree(&fx.root, false), frozen, "홈·홈 밖·백업이 바뀌면 안 된다");
    // 거절은 백업을 소모하지 않는다: 링크를 치우고 blob 을 돌려놓으면 같은 id 로 복원된다.
    remove_link(&blobs);
    std::fs::create_dir(&blobs).unwrap();
    for name in names {
        std::fs::copy(copy.join(&name), blobs.join(&name)).unwrap();
    }
    let done = restore(&fx.home, &fx.id).unwrap();
    fx.assert_restored(done, "링크를 치운 뒤 재시도");
}

#[test]
fn inner_blob_file_link_is_refused() {
    // blob 파일 하나를 같은 바이트의 홈 밖 파일로 가는 링크로 바꾼다. 해시가 맞아도 링크는 거절한다.
    let fx = Fx::new("c1r-bloblink", false).unwrap();
    let blob = fx.backup_dir().join("blobs/b0");
    let bytes = std::fs::read(&blob).unwrap();
    let held = fx.root.join("held-b0");
    let outside = fx.root.join("outside/b0-copy");
    std::fs::create_dir_all(outside.parent().unwrap()).unwrap();
    std::fs::write(&outside, &bytes).unwrap();
    std::fs::rename(&blob, &held).unwrap();
    if !file_link(&blob, &outside) {
        std::fs::rename(&held, &blob).unwrap();
        eprintln!("{SKIP_LINK}");
        return;
    }
    let frozen = tree(&fx.root, false);
    let e = restore(&fx.home, &fx.id).unwrap_err();
    assert_eq!(e.code, "restore-failed", "{e}");
    assert_eq!(tree(&fx.root, false), frozen, "홈·홈 밖·백업이 바뀌면 안 된다");
    assert_eq!(std::fs::read(&outside).unwrap(), bytes, "홈 밖 파일은 그대로");
    // 거절은 백업을 소모하지 않는다.
    remove_link(&blob);
    std::fs::rename(&held, &blob).unwrap();
    let done = restore(&fx.home, &fx.id).unwrap();
    fx.assert_restored(done, "링크를 치운 뒤 재시도");
}

#[test]
fn inner_link_pointing_inside_the_home_is_refused() {
    // 위 두 시험은 링크가 홈 밖을 가리킬 때뿐이다. 홈 *안*을 가리키는 백업 내부 링크는 `cap-std` 의 이탈 거절이 걸리지 않으므로,
    // 구현이 R6 대로 링크를 따라가지 않고 거절해야만 막힌다. 이름·바이트·해시가 모두 맞는 미끼를 홈 안에 둔다.
    // (1) `blobs` 폴더 → 홈 안 `decoy_blobs`.
    {
        let fx = Fx::new("c1r-blobslink-home", false).unwrap();
        let blobs = fx.backup_dir().join("blobs");
        let decoy = fx.home.join("decoy_blobs");
        std::fs::create_dir_all(&decoy).unwrap();
        let mut names = Vec::new();
        for entry in std::fs::read_dir(&blobs).unwrap() {
            let entry = entry.unwrap();
            std::fs::copy(entry.path(), decoy.join(entry.file_name())).unwrap();
            names.push(entry.file_name());
        }
        assert!(!names.is_empty(), "고정물에 blob 이 있어야 한다");
        std::fs::remove_dir_all(&blobs).unwrap();
        if !dir_link(&blobs, &decoy) {
            eprintln!("{SKIP_LINK}");
            return;
        }
        let frozen = tree(&fx.root, false);
        let e = restore(&fx.home, &fx.id).unwrap_err();
        assert_eq!(e.code, "restore-failed", "{e}");
        assert_eq!(tree(&fx.root, false), frozen, "홈·decoy_blobs·백업이 바뀌면 안 된다");
        // 거절은 백업을 소모하지 않는다: 링크와 미끼를 치우고 blob 을 돌려놓으면 같은 id 로 복원된다.
        remove_link(&blobs);
        std::fs::create_dir(&blobs).unwrap();
        for name in names {
            std::fs::copy(decoy.join(&name), blobs.join(&name)).unwrap();
        }
        std::fs::remove_dir_all(&decoy).unwrap();
        let done = restore(&fx.home, &fx.id).unwrap();
        fx.assert_restored(done, "링크를 치운 뒤 재시도");
    }
    // (2) blob 파일 하나 → 홈 안 `decoy.txt`(같은 바이트).
    {
        let fx = Fx::new("c1r-bloblink-home", false).unwrap();
        let blob = fx.backup_dir().join("blobs/b0");
        let bytes = std::fs::read(&blob).unwrap();
        let held = fx.root.join("held-b0");
        let decoy = fx.home.join("decoy.txt");
        std::fs::write(&decoy, &bytes).unwrap();
        std::fs::rename(&blob, &held).unwrap();
        if !file_link(&blob, &decoy) {
            std::fs::rename(&held, &blob).unwrap();
            eprintln!("{SKIP_LINK}");
            return;
        }
        let frozen = tree(&fx.root, false);
        let e = restore(&fx.home, &fx.id).unwrap_err();
        assert_eq!(e.code, "restore-failed", "{e}");
        assert_eq!(tree(&fx.root, false), frozen, "홈·decoy.txt·백업이 바뀌면 안 된다");
        assert_eq!(std::fs::read(&decoy).unwrap(), bytes, "홈 안 미끼 파일은 그대로");
        remove_link(&blob);
        std::fs::rename(&held, &blob).unwrap();
        std::fs::remove_file(&decoy).unwrap();
        let done = restore(&fx.home, &fx.id).unwrap();
        fx.assert_restored(done, "링크를 치운 뒤 재시도");
    }
}

#[test]
fn link_record_write_failure_after_the_move_retries_cleanly() {
    // 링크(`archive/j`)를 `<백업>/linkstage` 로 옮기는 단계에서 진행 기록 쓰기가 실패하는 경우다. 기록은 백업 폴더에 임시 파일을 만들어 쓰므로
    // 백업 폴더를 0555 로 막으면 실패한다. 이동 자체는 홈의 `archive` 와 `linkstage` 에 쓰기 권한만 있으면 되어 백업 폴더가 막혀도 성공하므로,
    // 기록을 이동 뒤에 쓰는 구현은 "링크는 `linkstage` 에 있는데 기록에 없다" 상태로 멈춘다. 기록을 앞에 쓰는 구현은 링크가 홈에 남은 채 멈춘다.
    // 어느 쪽이든 막힘을 푼 뒤 같은 id 로 다시 부르면 끝나야 하고, 링크는 한 번만 되돌아와야 한다(I3).
    // 주입 방법: (a) 홈 `archive` 를 막아 첫 시도를 링크 이동에서 실패시킨다. 이때 복원 시작 표시(`progress`)는 이미 써진 뒤라 매니페스트가 정본 진행 기록 상태가 된다
    // (구현이 쓴 모양 그대로이므로 매니페스트를 손으로 고치지 않는다). (b) `linkstage` 를 빈 0700 폴더로 만들어 두고(비어 있는 보통 `linkstage` 는 거절 대상이 아니다)
    // `archive` 를 풀고 백업 폴더를 0555 로 막은 채 다시 부른다: 이번엔 시작 표시를 다시 쓸 필요가 없으므로 첫 기록 쓰기가 링크 등록이다.
    // 불확실한 점: 구현이 시도마다 매니페스트를 먼저 다시 써서 (b) 가 링크 단계에 닿기 전에 실패하면 이 시험은 그 약한 형태로 통과한다(단언은 모두 참이다).
    // 유닉스 전용(Windows 에서는 본문을 건너뛴다). 유닉스 root 는 권한을 무시하므로 주입이 안 되어 `SKIP_INJECT` 를 출력하고 통과한다.
    // 주입이 지원되는데(`hold_link` 가 `Some`) 첫 시도가 성공하면 시험 실패다(예상 밖 성공).
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        let Some(fx) = Fx::new("c1r-linkrecord-retry", true) else {
            eprintln!("{SKIP_LINK}");
            return;
        };
        let moved = fx.home.join("archive/j");
        let backup = fx.backup_dir();
        let stage = backup.join("linkstage");
        // (a) 첫 시도: 링크 이동 단계에서 실패한다.
        let Some(hold) = hold_link(&moved) else {
            eprintln!("{SKIP_INJECT}");
            return;
        };
        let e = expect_injected_failure(restore(&fx.home, &fx.id), "첫 시도");
        assert_eq!(e.code, "restore-failed", "첫 시도: {e}");
        assert!(std::fs::symlink_metadata(&moved).is_ok(), "첫 시도 뒤 링크가 홈에 있어야 한다");
        drop(hold);
        // (b) 이동은 가능하고 기록 쓰기는 불가능하게 만든다.
        if std::fs::symlink_metadata(&stage).is_err() {
            std::fs::DirBuilder::new().mode(0o700).create(&stage).unwrap();
        }
        let Some(block) = hold_link(&backup.join("manifest.json")) else {
            eprintln!("{SKIP_INJECT}");
            return;
        };
        match restore(&fx.home, &fx.id) {
            Err(e) => assert_eq!(e.code, "restore-failed", "기록 쓰기가 막힌 시도: {e}"),
            Ok(_) => panic!("백업 폴더에 쓸 수 없는데 복원이 성공했다"),
        }
        // 링크는 홈에 있거나 `linkstage` 에 있다: 사라지거나 둘로 늘면 안 된다.
        let at_home = usize::from(std::fs::symlink_metadata(&moved).is_ok());
        let in_stage = std::fs::read_dir(&stage).map(|rd| rd.flatten().count()).unwrap_or(0);
        assert_eq!(at_home + in_stage, 1, "링크는 홈 또는 linkstage 중 한 곳에 하나만 있어야 한다(홈 {at_home}, linkstage {in_stage})");
        assert_eq!(std::fs::read(fx.root.join("tgt/keep.txt")).unwrap(), "링크 대상 안\n".as_bytes(), "링크 대상 안은 그대로");
        // 막힘을 풀고 같은 id 로 다시: 성공해야 한다.
        drop(block);
        let done = restore(&fx.home, &fx.id).unwrap_or_else(|e| panic!("막힘을 푼 뒤 재시도가 거절됐다: {e}"));
        fx.assert_restored(done, "재시도");
        assert_eq!(restore(&fx.home, &fx.id).unwrap_err().code, "restore-already-done");
        match std::fs::read_dir(&stage) {
            Err(_) => {}
            Ok(rd) => assert_eq!(rd.count(), 0, "끝난 뒤 linkstage 는 비어 있어야 한다"),
        }
    }
}

// ---------------------------------------------------------------- 임시 매니페스트의 게시 권한 (유닉스)

#[cfg(unix)]
fn assert_backup_tree_private(dir: &Path, what: &str) {
    use std::os::unix::fs::PermissionsExt;
    let mut stack = vec![dir.to_path_buf()];
    let mut seen = 0;
    while let Some(d) = stack.pop() {
        for e in std::fs::read_dir(&d).unwrap().flatten() {
            let md = std::fs::symlink_metadata(e.path()).unwrap();
            let mode = md.permissions().mode() & 0o777;
            let want = if md.is_dir() { 0o700 } else { 0o600 };
            assert_eq!(mode, want, "{what}: {:?} 는 {want:o} 여야 한다(지금 {mode:o})", e.path());
            seen += 1;
            if md.is_dir() {
                stack.push(e.path());
            }
        }
    }
    assert!(seen > 0, "{what}: 백업 폴더에 항목이 있어야 한다");
}

#[test]
fn manifest_publication_keeps_private_mode_under_any_umask() {
    // cap-tempfile 의 임시 파일 기본 모드는 `0666 & !umask` 다. 구현은 만든 직후·바이트를 쓰기 전·`replace` 게시 앞에서 0600 으로 좁혀야 한다.
    // 이 시험은 결과를 본다: umask 000·022·077 어느 것에서 백업(apply)을 하든, 이어서 복원(진행 기록을 담은 `manifest.json` 을 다시 게시)을 하든
    // `manifest.json` 은 0600 이고 백업 폴더 아래에 0600(파일)·0700(폴더)이 아닌 항목이 없다.
    // 게시 순간의 창(게시 뒤에 chmod 하는 구현)은 정적 시험(`backup_structure`)이 순서로 고정한다.
    // Windows 에서는 컴파일만 되고 본문은 건너뛴다(권한 비트가 없다).
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        use std::process::Command;
        let mode = |p: &Path| std::fs::metadata(p).unwrap().permissions().mode() & 0o777;
        for mask in ["000", "022", "077"] {
            let ax = Ax::new(&format!("c1r-manifest-umask-{mask}"));
            let mut perm = std::fs::metadata(ax.settings()).unwrap().permissions();
            perm.set_mode(0o600); // 비공개 원본
            std::fs::set_permissions(ax.settings(), perm).unwrap();
            let run = |args: &[&str]| {
                Command::new("/bin/sh")
                    .args(["-c", "umask \"$1\"; shift; exec \"$@\"", "sh", mask, env!("CARGO_BIN_EXE_dotskills")])
                    .args(args)
                    .env_clear()
                    .output()
                    .expect("run dotskills under sh")
            };
            let o = run(&["apply", "--host", "claude", "--repo", ax.repo.to_str().unwrap(), "--home", ax.home.to_str().unwrap()]);
            assert_eq!(code(&o), 0, "umask {mask}: {}", err(&o));
            let ids = ax.backup_ids();
            assert_eq!(ids.len(), 1, "umask {mask}: {ids:?}");
            let dir = ax.backups().join(&ids[0]);
            assert_eq!(mode(&dir.join("manifest.json")), 0o600, "umask {mask}: 백업 직후 manifest.json");
            assert_backup_tree_private(&dir, &format!("umask {mask} 백업 직후"));
            let o = run(&["apply", "--restore", ids[0].as_str(), "--home", ax.home.to_str().unwrap()]);
            assert_eq!(code(&o), 0, "umask {mask}: {}", err(&o));
            assert_eq!(mode(&dir.join("manifest.json")), 0o600, "umask {mask}: 복원 뒤 manifest.json(진행 기록 갱신)");
            assert_backup_tree_private(&dir, &format!("umask {mask} 복원 뒤"));
        }
    }
}

// ---------------------------------------------------------------- 대조군

#[test]
fn control_normal_backup_still_restores() {
    // 링크가 없는 평범한 백업은 복원되고(홈이 apply 앞과 같음), 두 번째 복원은 `restore-already-done` 이다.
    let fx = Fx::new("c1r-control", false).unwrap();
    let done = restore(&fx.home, &fx.id).unwrap();
    fx.assert_restored(done, "평범한 백업");
    assert_eq!(restore(&fx.home, &fx.id).unwrap_err().code, "restore-already-done");
}
