// ds11c1 계약 시험 2/2: 라이브러리 `backup::snapshot` · `Snapshot::finish/abort` · `backup::restore` (호스트를 모르는 일반 API).
// 시험마다 빌드 출력 폴더(target) 아래 고유 이름의 가짜 홈을 쓴다. 실제 HOME·저장소를 건드리지 않는다.
// 구현 과제는 이 파일을 고칠 수 없다.
#![allow(non_snake_case)]
mod apply_common;
mod common;

use apply_common::*;
use common::*;
use dotskills::backup::{backups_dir, restore, snapshot};
use std::path::PathBuf;

fn strs(v: &[&str]) -> Vec<String> {
    v.iter().map(|s| s.to_string()).collect()
}

#[test]
fn snapshot_restore_roundtrips_bytes_empty_dirs_hangul_names_and_crlf() {
    let home = sandbox("c1lib-roundtrip");
    let dir = home.join("area/한글 폴더");
    std::fs::create_dir_all(dir.join("빈 폴더/안쪽")).unwrap();
    write_bytes(&dir.join("zero"), b"");
    write_text(&dir.join("한글 파일.txt"), "내용\r\n둘째 줄\n");
    write_bytes(&dir.join("binary.bin"), &[0, 255, 13, 10, 0, 1]);
    let file = home.join("area/single.txt");
    write_bytes(&file, b"\xEF\xBB\xBFBOM\r\nCRLF\r\n");
    let before = tree(&home, true);
    let snap = snapshot(&home, &[dir.clone(), file.clone()]).unwrap();
    let id = snap.id().to_owned();
    assert!(is_backup_id(&id) && id.starts_with("00000001-"), "{id}");
    assert!(backups_dir(&home).join(&id).is_dir(), "백업 폴더는 snapshot 때 이미 디스크에 있다");
    // "apply": 폴더를 지우고 새 파일, 파일은 다른 내용
    std::fs::remove_dir_all(&dir).unwrap();
    write_text(&dir.join("new.txt"), "새 파일\n");
    write_text(&file, "바뀜\n");
    assert_ne!(tree(&home, true), before);
    assert_eq!(snap.finish().unwrap(), Some(id.clone()));
    assert!(backups_dir(&home).join(&id).is_dir(), "finish 뒤에도 백업 폴더가 남는다");
    let restored = restore(&home, &id).unwrap();
    assert_eq!(restored, strs(&["area/single.txt", "area/한글 폴더"]));
    assert_eq!(tree(&home, true), before, "빈 폴더 · 0바이트 · 한글 이름 · CRLF · BOM 이 바이트까지 같아야 한다");
    assert!(backups_dir(&home).join(&id).is_dir(), "복원해도 백업 폴더는 남긴다");
}

#[test]
fn restore_deletes_paths_that_did_not_exist_and_the_parents_it_created() {
    let home = sandbox("c1lib-none");
    write_text(&home.join("keep/a.txt"), "a\n");
    let before = tree(&home, true);
    let new_dir = home.join("deep/er/new-skill"); // deep · deep/er 도 없다
    let new_file = home.join("keep/created.txt");
    let snap = snapshot(&home, &[new_dir.clone(), new_file.clone()]).unwrap();
    let id = snap.id().to_owned();
    write_text(&new_dir.join("SKILL.md"), "x\n");
    write_text(&new_file, "y\n");
    assert_eq!(snap.finish().unwrap(), Some(id.clone()));
    let restored = restore(&home, &id).unwrap();
    assert_eq!(restored, strs(&["deep/er/new-skill", "keep/created.txt"]));
    assert_eq!(tree(&home, true), before, "apply 가 만든 경로와 그 때문에 생긴 빈 부모 폴더(deep, deep/er)가 없어져야 한다");
}

#[test]
fn finish_without_change_returns_none_and_leaves_no_dotskills_and_abort_does_too() {
    let home = sandbox("c1lib-nochange");
    write_text(&home.join("a/f.txt"), "f\n");
    let paths: Vec<PathBuf> = vec![home.join("a"), home.join("missing")];
    let before = tree(&home, false);
    // finish: 바뀐 것이 없다
    let snap = snapshot(&home, &paths).unwrap();
    assert!(backups_dir(&home).join(snap.id()).is_dir());
    assert_eq!(snap.finish().unwrap(), None);
    assert_eq!(tree(&home, false), before);
    assert!(!home.join(".dotskills").exists(), "시작 때 없던 .dotskills 는 남지 않는다");
    // abort: 같다 (그리고 일련번호는 다시 1 부터다 — 지운 폴더는 번호를 차지하지 않는다)
    let snap = snapshot(&home, &paths).unwrap();
    assert!(snap.id().starts_with("00000001-"), "{}", snap.id());
    write_text(&home.join("a/f.txt"), "바뀌었어도 abort 는 아무것도 안 남긴다\n");
    snap.abort();
    assert!(!home.join(".dotskills").exists());
    write_text(&home.join("a/f.txt"), "f\n");
    assert_eq!(tree(&home, false), before);
    // 빈 경로 목록도 된다
    assert_eq!(snapshot(&home, &[]).unwrap().finish().unwrap(), None);
    assert!(!home.join(".dotskills").exists());
    // .dotskills 가 이미 있었으면 그것은 남기고 우리가 만든 backups 만 치운다
    std::fs::create_dir_all(home.join(".dotskills")).unwrap();
    let before = tree(&home, false);
    assert_eq!(snapshot(&home, &paths).unwrap().finish().unwrap(), None);
    snapshot(&home, &paths).unwrap().abort();
    assert_eq!(tree(&home, false), before);
}

#[test]
fn ids_count_up_from_the_largest_well_formed_folder_name() {
    let home = sandbox("c1lib-ids");
    write_text(&home.join("a.txt"), "1\n");
    let b = backups_dir(&home);
    for name in ["00000007-20200101T000000Z", "junk", "00000099-20200101T000000", "0000000a-20200101T000000Z"] {
        std::fs::create_dir_all(b.join(name)).unwrap();
    }
    std::fs::write(b.join("00000500-20200101T000000Z"), "파일은 폴더가 아니다".as_bytes()).unwrap();
    let snap = snapshot(&home, &[home.join("a.txt")]).unwrap();
    let id1 = snap.id().to_owned();
    assert!(is_backup_id(&id1) && id1.starts_with("00000008-"), "{id1}");
    write_text(&home.join("a.txt"), "2\n");
    assert_eq!(snap.finish().unwrap(), Some(id1.clone()));
    let snap = snapshot(&home, &[home.join("a.txt")]).unwrap();
    let id2 = snap.id().to_owned();
    assert!(is_backup_id(&id2) && id2.starts_with("00000009-"), "{id2}");
    write_text(&home.join("a.txt"), "3\n");
    assert_eq!(snap.finish().unwrap(), Some(id2.clone()));
    assert!(id1 < id2);
    // 형식이 아닌 이름은 건드리지 않는다
    assert!(b.join("junk").is_dir() && b.join("00000099-20200101T000000").is_dir());
}

#[cfg(windows)]
#[test]
fn links_come_back_as_links_and_the_target_is_not_entered() {
    let home = sandbox("c1lib-link");
    let target = home.join("outside/target");
    write_text(&target.join("f.txt"), "바깥\n");
    let link = home.join("area/linked");
    mk_junction(&link, &target);
    let target_before = tree(&target, false);
    let before = tree(&home, true);
    assert!(before.contains_key("area/linked@"), "{:?}", before.keys().collect::<Vec<_>>());
    // "apply": 링크 자체를 다른 폴더(없던 area2)로 옮긴다
    let area2 = home.join("area2");
    let snap = snapshot(&home, &[link.clone(), area2.clone()]).unwrap();
    let id = snap.id().to_owned();
    std::fs::create_dir_all(&area2).unwrap();
    std::fs::rename(&link, area2.join("linked")).unwrap();
    assert!(tree(&home, true).contains_key("area2/linked@"));
    assert_eq!(snap.finish().unwrap(), Some(id.clone()));
    let restored = restore(&home, &id).unwrap();
    assert_eq!(restored, strs(&["area/linked", "area2"]));
    assert_eq!(tree(&home, true), before, "정션이 원래 자리에 정션으로 돌아오고 area2 는 없어져야 한다");
    assert_eq!(tree(&target, false), target_before, "링크 대상 안은 건드리지 않는다");
}

#[test]
fn restore_refuses_a_changed_state_and_changes_nothing() {
    let home = sandbox("c1lib-conflict");
    write_text(&home.join("a.txt"), "원래 a\n");
    write_text(&home.join("d/x.txt"), "원래 x\n");
    let before = tree(&home, true);
    let snap = snapshot(&home, &[home.join("a.txt"), home.join("d")]).unwrap();
    let id = snap.id().to_owned();
    write_text(&home.join("a.txt"), "apply 한 a\n");
    write_text(&home.join("d/x.txt"), "apply 한 x\n");
    assert_eq!(snap.finish().unwrap(), Some(id.clone()));
    // 없는 id · 형식이 아닌 id
    for bad in ["nope", "", "00000009-20260101T000000Z", "../x"] {
        let e = restore(&home, bad).unwrap_err();
        assert_eq!(e.code, "restore-unknown-backup", "{bad:?}: {e}");
    }
    // 사용자가 apply 뒤에 d/x.txt 를 또 고쳤다 → 거절, 아무것도 바꾸지 않는다(a.txt 도, 백업 폴더도)
    write_text(&home.join("d/x.txt"), "사용자가 고친 x\n");
    let frozen = tree(&home, false);
    let e = restore(&home, &id).unwrap_err();
    assert_eq!(e.code, "restore-conflict", "{e}");
    assert_eq!(tree(&home, false), frozen);
    // 새 파일이 생겨도 충돌이다
    write_text(&home.join("d/x.txt"), "apply 한 x\n");
    write_text(&home.join("d/new.txt"), "끼어든 파일\n");
    let e = restore(&home, &id).unwrap_err();
    assert_eq!(e.code, "restore-conflict", "{e}");
    // 끼어든 것을 치우면 같은 백업이 복원된다(거절은 백업을 소모하지 않는다). 두 번째는 이미 되돌림.
    std::fs::remove_file(home.join("d/new.txt")).unwrap();
    assert_eq!(restore(&home, &id).unwrap(), strs(&["a.txt", "d"]));
    assert_eq!(tree(&home, true), before);
    assert_eq!(restore(&home, &id).unwrap_err().code, "restore-already-done");
}

#[test]
fn snapshot_refuses_paths_outside_the_home_or_overlapping_and_creates_nothing() {
    let home = sandbox("c1lib-bad");
    let outside = sandbox("c1lib-bad-outside");
    write_text(&home.join("a/f.txt"), "f\n");
    let bad: Vec<(&str, Vec<PathBuf>)> = vec![
        ("홈 밖", vec![outside.join("x")]),
        ("홈 자신", vec![home.clone()]),
        ("상대 경로", vec![PathBuf::from("relative/x")]),
        ("같은 경로 두 번", vec![home.join("a"), home.join("a")]),
        ("포함 관계", vec![home.join("a"), home.join("a/f.txt")]),
        ("포함 관계(순서 반대)", vec![home.join("a/f.txt"), home.join("a")]),
        ("점점", vec![home.join("a/../a/f.txt")]),
        (".dotskills 아래", vec![home.join(".dotskills/backups")]),
    ];
    let before = tree(&home, false);
    for (name, paths) in bad {
        let e = snapshot(&home, &paths).unwrap_err();
        assert_eq!(e.code, "backup-failed", "{name}: {e}");
        assert_eq!(tree(&home, false), before, "{name}: 거절하면 아무것도 남기지 않는다");
    }
}

#[test]
fn only_changed_paths_are_kept_and_readonly_files_stay_readonly() {
    let home = sandbox("c1lib-changed");
    write_text(&home.join("u/untouched.txt"), "그대로\n");
    write_text(&home.join("c/changed.txt"), "옛 내용\n");
    let ro = home.join("r.txt");
    write_text(&ro, "읽기 전용 옛 내용\n");
    let original_permissions = std::fs::metadata(&ro).unwrap().permissions();
    let mut perm = original_permissions.clone();
    perm.set_readonly(true);
    std::fs::set_permissions(&ro, perm).unwrap();
    let before = tree(&home, true);
    let snap = snapshot(&home, &[home.join("u"), home.join("c"), ro.clone()]).unwrap();
    let id = snap.id().to_owned();
    write_text(&home.join("c/changed.txt"), "새 내용\n");
    std::fs::set_permissions(&ro, original_permissions.clone()).unwrap();
    write_text(&ro, "새 내용\n");
    assert_eq!(snap.finish().unwrap(), Some(id.clone()));
    let restored = restore(&home, &id).unwrap();
    assert_eq!(restored, strs(&["c", "r.txt"]), "바뀌지 않은 u 는 백업에도 복원 목록에도 없다");
    assert_eq!(tree(&home, true), before);
    let readonly_again = std::fs::metadata(&ro).unwrap().permissions().readonly();
    // 정리: 읽기 전용을 풀어 둔다(다음 실행의 sandbox 삭제가 막히지 않게)
    std::fs::set_permissions(&ro, original_permissions).unwrap();
    assert!(readonly_again, "읽기 전용 속성도 되돌아와야 한다");
}
