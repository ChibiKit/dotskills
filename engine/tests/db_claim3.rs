// ds13a2m: ds13a2 의 새 DB 소유권 방식(임시 이름 create_new → hard_link)이 만든 회귀 두 건.
// 구현 과제는 이 파일을 고칠 수 없다. 규칙은 `.dualtrack/ds13a2m/spec.md`.
//
// 결함 1: 새로 만드는 DB 파일의 모드가 SQLite 기본(0o644 에서 umask 를 뺀 값)과 다르다(임시 파일이 Rust 기본 0o666 으로 열린다).
//         규칙: 새 DB 의 모드는 `0o644 & !umask`. 기존 DB 의 모드는 건드리지 않는다.
// 결함 2: 임시 이름이 `.<DB 파일명>.claim-<pid>-<순번>` 이라 DB 파일명이 NAME_MAX(255바이트)에서 20바이트쯤 이내면 임시 이름이 255를 넘어 실패한다.
//         규칙: 임시 이름은 DB 파일명을 담지 않고 길이가 고정 상한이다(`.claim-` 포함, 예 `.claim-<pid>-<순번>`).
//
// 모드·긴 이름 시험은 유닉스 전용이다(Windows 는 모드가 없고, 전체 경로 한도 260 때문에 긴 이름을 만들 수 없다).
// 임시 폴더는 db_common 의 Work 가 쓰는 target/tmp 아래만 쓴다. 비 root 로 돌려도 통과한다.
#![allow(unused_imports, dead_code)]
mod db_common;

use db_common::*;
use std::path::{Path, PathBuf};
use std::process::Command;

fn claim_leftovers(dir: &Path) -> Vec<String> {
    listing(dir).into_iter().filter(|n| n.contains(".claim-")).collect()
}

/// 자식 프로세스로 `db build` 를 실행한다. umask 가 Some 이면 `sh` 가 그 값을 걸고 `exec` 한다(이 시험 프로세스의 umask 는 바꾸지 않는다).
fn build_at(w: &Work, db: &Path, umask: Option<&str>) -> std::process::Output {
    let (h, r, d) = (s(&w.home), s(&w.repo), s(db));
    let bin = env!("CARGO_BIN_EXE_dotskills");
    let mut cmd;
    match umask {
        Some(u) => {
            cmd = Command::new("sh");
            cmd.args(["-c", "um=\"$1\"; shift; umask \"$um\" && exec \"$@\"", "sh", u, bin]);
        }
        None => cmd = Command::new(bin),
    }
    cmd.args(["db", "build", "--home", &h, "--repo", &r, "--db", &d])
        .env_remove("DOTSKILLS_TEST_CLAIM_HOOK_DIR")
        .env_remove("DOTSKILLS_TEST_CLAIM_LINK_ERROR");
    cmd.output().expect("run dotskills")
}

#[cfg(unix)]
fn mode_of(p: &Path) -> u32 {
    use std::os::unix::fs::PermissionsExt;
    std::fs::metadata(p).expect("stat").permissions().mode() & 0o777
}

#[cfg(unix)]
fn set_mode(p: &Path, m: u32) {
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(p, std::fs::Permissions::from_mode(m)).expect("chmod");
}

/// [결함 1] 새로 만든 DB 의 모드 = 0o644 & !umask. 폴더에는 DB 하나뿐이다.
#[cfg(unix)]
#[test]
fn new_db_mode_follows_umask_table() {
    let table: [(&str, u32); 5] = [("000", 0o644), ("002", 0o644), ("022", 0o644), ("027", 0o640), ("077", 0o600)];
    for (um, want) in table {
        let w = Work::empty(&format!("ds13a2m-mode-{um}"));
        put_skill(&w.repo, "skills/alpha", "alpha", "desc a");
        let out = build_at(&w, &w.db, Some(um));
        assert_eq!(out.status.code(), Some(0), "umask {um}: {}", text(&out.stderr));
        assert_eq!(names(&w.db), ["alpha"], "umask {um}");
        let got = mode_of(&w.db);
        assert_eq!(got, want, "umask {um}: 새 DB 모드는 0o{want:o} 이어야 한다(0o{got:o}). 임시 파일이 Rust 기본 0o666 으로 열리면 umask 000 에서 666 이 된다");
        assert_eq!(listing(w.db.parent().unwrap()), ["skills.db"], "umask {um}");
    }
}

/// [결함 1] 끊어진 심볼릭 링크로 새 DB 를 만들어도 링크 대상 파일의 모드가 0o644 & !umask 다.
#[cfg(unix)]
#[test]
fn new_db_via_dangling_symlink_mode_follows_umask() {
    let w = Work::empty("ds13a2m-mode-link");
    put_skill(&w.repo, "skills/alpha", "alpha", "desc a");
    let real = w.root.join("real").join("skills.db");
    std::fs::create_dir_all(real.parent().unwrap()).unwrap();
    std::fs::create_dir_all(w.db.parent().unwrap()).unwrap();
    std::os::unix::fs::symlink(&real, &w.db).unwrap();
    let out = build_at(&w, &w.db, Some("027"));
    assert_eq!(out.status.code(), Some(0), "{}", text(&out.stderr));
    assert_eq!(names(&real), ["alpha"]);
    assert_eq!(mode_of(&real), 0o640, "링크 대상 새 DB 의 모드");
    assert_eq!(listing(real.parent().unwrap()), ["skills.db"]);
}

/// [대조군] 이미 있는 DB 의 모드는 build(증분)로 바뀌지 않는다: 600 은 umask 000 에서도 600, 666 은 umask 077 에서도 666.
#[cfg(unix)]
#[test]
fn existing_db_mode_is_untouched_by_build() {
    for (first_umask, set, build_umask) in [("022", 0o600u32, "000"), ("022", 0o666, "077"), ("077", 0o640, "000")] {
        let w = Work::empty(&format!("ds13a2m-mode-keep-{set:o}-{build_umask}"));
        put_skill(&w.repo, "skills/alpha", "alpha", "desc a");
        let first = build_at(&w, &w.db, Some(first_umask));
        assert_eq!(first.status.code(), Some(0), "{}", text(&first.stderr));
        set_mode(&w.db, set);
        put_skill(&w.repo, "skills/beta", "beta", "desc b");
        let second = build_at(&w, &w.db, Some(build_umask));
        assert_eq!(second.status.code(), Some(0), "{}", text(&second.stderr));
        assert_eq!(names(&w.db), ["alpha", "beta"]);
        assert_eq!(mode_of(&w.db), set, "기존 DB(모드 0o{set:o})는 umask {build_umask} 의 build 뒤에도 그대로여야 한다");
        assert_eq!(listing(w.db.parent().unwrap()), ["skills.db"]);
    }
}

/// [대조군] 크기 0 으로 이미 있는 파일도 "이미 있는" 파일이라 모드를 건드리지 않는다.
#[cfg(unix)]
#[test]
fn existing_empty_file_mode_is_untouched_by_build() {
    let w = Work::empty("ds13a2m-mode-empty");
    put_skill(&w.repo, "skills/alpha", "alpha", "desc a");
    std::fs::create_dir_all(w.db.parent().unwrap()).unwrap();
    std::fs::write(&w.db, b"").unwrap();
    set_mode(&w.db, 0o640);
    let out = build_at(&w, &w.db, Some("000"));
    assert_eq!(out.status.code(), Some(0), "{}", text(&out.stderr));
    assert_eq!(names(&w.db), ["alpha"]);
    assert_eq!(mode_of(&w.db), 0o640, "이미 있던 빈 파일의 모드");
    assert_eq!(listing(w.db.parent().unwrap()), ["skills.db"]);
}

/// DB 파일명(바이트 길이 len, `a` 반복 + `.db`).
fn ascii_name(len: usize) -> String {
    format!("{}.db", "a".repeat(len - 3))
}

/// [결함 2] 새 DB 를 긴 이름으로 만든다: 종료 0, DB 가 만들어지고 폴더에 DB 하나뿐(.claim- 없음).
/// 최대 길이는 SQLite 가 쓰는 `-journal`(8바이트) 부속 이름이 NAME_MAX 안에 들어오는 247 까지다.
#[cfg(unix)]
#[test]
fn long_db_file_names_build_and_leave_no_claim_names() {
    for len in [200usize, 230, 245, 247] {
        let w = Work::empty(&format!("ds13a2m-long-{len}"));
        put_skill(&w.repo, "skills/alpha", "alpha", "desc a");
        let name = ascii_name(len);
        assert_eq!(name.len(), len);
        let db = w.root.join("out").join(&name);
        let out = build_at(&w, &db, None);
        let se = text(&out.stderr);
        assert_ne!(out.status.code(), Some(101), "길이 {len}: 패닉 {se:?}");
        assert_eq!(out.status.code(), Some(0), "길이 {len}: 임시 이름이 DB 파일명에 비례해 길어지면 255바이트를 넘어 실패한다: {se:?}");
        assert!(db.exists(), "길이 {len}: DB 가 만들어져야 한다");
        assert_eq!(names(&db), ["alpha"], "길이 {len}");
        let dir = db.parent().unwrap();
        assert!(claim_leftovers(dir).is_empty(), "길이 {len}: {:?}", listing(dir));
        assert_eq!(listing(dir), std::slice::from_ref(&name), "길이 {len}");
    }
}

/// [결함 2] 이름이 NAME_MAX 에 더 가까운 248~255바이트: SQLite 의 `-journal` 이름이 255를 넘을 수 있어 성공 여부는 묻지 않는다.
/// 하지만 패닉하지 않고(101 아님), 실패면 `error[` 한 줄이며, 어느 쪽이든 폴더에 `.claim-` 임시 이름이 남지 않는다.
#[cfg(unix)]
#[test]
fn near_name_max_never_panics_and_leaves_no_claim_names() {
    for len in [248usize, 250, 251, 255] {
        let w = Work::empty(&format!("ds13a2m-near-{len}"));
        put_skill(&w.repo, "skills/alpha", "alpha", "desc a");
        let name = ascii_name(len);
        let db = w.root.join("out").join(&name);
        let out = build_at(&w, &db, None);
        let se = text(&out.stderr);
        assert_ne!(out.status.code(), Some(101), "길이 {len}: 패닉 {se:?}");
        assert!(matches!(out.status.code(), Some(0) | Some(1)), "길이 {len}: {:?} {se:?}", out.status.code());
        if out.status.code() == Some(1) {
            assert!(se.starts_with("error[") && se.lines().count() == 1, "길이 {len}: {se:?}");
        }
        let dir = db.parent().unwrap();
        if dir.exists() {
            assert!(claim_leftovers(dir).is_empty(), "길이 {len}: {:?}", listing(dir));
        }
    }
}

/// [결함 2] 한글 이름(80자 + `.db` = 243바이트)도 같다. 임시 이름은 이름의 바이트 길이에 영향받지 않는다.
#[cfg(unix)]
#[test]
fn long_non_ascii_db_file_name_builds_and_leaves_no_claim_names() {
    let w = Work::empty("ds13a2m-long-hangul");
    put_skill(&w.repo, "skills/alpha", "alpha", "desc a");
    let name = format!("{}.db", "가".repeat(80));
    assert_eq!(name.len(), 243);
    let db = w.root.join("out").join(&name);
    let out = build_at(&w, &db, None);
    let se = text(&out.stderr);
    assert_ne!(out.status.code(), Some(101), "{se:?}");
    assert_eq!(out.status.code(), Some(0), "{se:?}");
    assert_eq!(names(&db), ["alpha"]);
    let dir = db.parent().unwrap();
    assert!(claim_leftovers(dir).is_empty(), "{:?}", listing(dir));
    assert_eq!(listing(dir), [name]);
}

/// [대조군] 이미 있는 긴 이름 DB 에 build 도 성공하고(증분, 임시 이름 없음) 모드도 그대로다.
#[cfg(unix)]
#[test]
fn existing_long_name_db_builds_again() {
    let w = Work::empty("ds13a2m-long-existing");
    put_skill(&w.repo, "skills/alpha", "alpha", "desc a");
    let name = ascii_name(245);
    let db = w.root.join("out").join(&name);
    let first = build_at(&w, &db, Some("022"));
    assert_eq!(first.status.code(), Some(0), "{}", text(&first.stderr));
    set_mode(&db, 0o600);
    put_skill(&w.repo, "skills/beta", "beta", "desc b");
    let second = build_at(&w, &db, Some("000"));
    assert_eq!(second.status.code(), Some(0), "{}", text(&second.stderr));
    assert_eq!(names(&db), ["alpha", "beta"]);
    assert_eq!(mode_of(&db), 0o600);
    let dir = db.parent().unwrap();
    assert_eq!(listing(dir), [name]);
}

/// [대조군] 이름이 NAME_MAX 를 넘는 경로(256·300바이트)는 `db-write` 로 끝난다: 종료 1, `error[db-write]: ` 한 줄, stdout 비어 있음,
/// 패닉하지 않고, 폴더에 아무것도(.claim- 임시 이름 포함) 남지 않는다.
#[cfg(unix)]
#[test]
fn name_longer_than_name_max_is_db_write_and_leaves_nothing() {
    for len in [256usize, 300] {
        let w = Work::empty(&format!("ds13a2m-toolong-{len}"));
        put_skill(&w.repo, "skills/alpha", "alpha", "desc a");
        let db = w.root.join("out").join(ascii_name(len));
        let out = build_at(&w, &db, None);
        let se = text(&out.stderr);
        assert_ne!(out.status.code(), Some(101), "길이 {len}: 패닉 {se:?}");
        assert_eq!(out.status.code(), Some(1), "길이 {len}: {se:?}");
        assert!(se.starts_with("error[db-write]: ") && se.lines().count() == 1, "길이 {len}: {se:?}");
        assert_eq!(text(&out.stdout), "", "길이 {len}");
        let dir = db.parent().unwrap();
        if dir.exists() {
            assert!(listing(dir).is_empty(), "길이 {len}: 폴더에 아무것도 없어야 한다: {:?}", listing(dir));
        }
    }
}

/// [대조군, 모든 OS] 보통 길이 이름의 새 DB 는 성공하고 폴더에 DB 하나뿐이다.
#[test]
fn ordinary_name_new_db_builds_and_leaves_no_claim_names() {
    let w = Work::empty("ds13a2m-ordinary");
    put_skill(&w.repo, "skills/alpha", "alpha", "desc a");
    let out = build_at_plain(&w);
    assert_eq!(out.status.code(), Some(0), "{}", text(&out.stderr));
    assert_eq!(names(&w.db), ["alpha"]);
    assert_eq!(listing(w.db.parent().unwrap()), ["skills.db"]);
}

fn build_at_plain(w: &Work) -> std::process::Output {
    build_at(w, &w.db, None)
}
